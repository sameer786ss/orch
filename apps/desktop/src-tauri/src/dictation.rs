use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use orch_client_core::dictation::DictationManager;
use orch_client_core::http::OrchHttpClient;
use orch_engine::error::{AppError, AppResult};
use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::HeapRb;
use rubato::{Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction};
use tauri::ipc::Channel;

use crate::config::DICTATION_TARGET_SAMPLE_RATE;
use crate::state::{map_core_err, require_token_str, TokenHandle};
use crate::types::DictationEvent;

const MAX_SECONDS: u32 = 60;
const CHUNK_SAMPLES_16K: usize = 1600;
const MIN_CHUNK_SAMPLES_16K: usize = 800;
const RESAMPLER_INPUT_CHUNK: usize = 1024;

pub struct DictationHandle {
    recording: Arc<AtomicBool>,
    cancelled: Arc<AtomicBool>,
    stop_signal: Arc<(parking_lot::Mutex<bool>, parking_lot::Condvar)>,
    manager: Arc<DictationManager>,
}

impl DictationHandle {
    pub fn stop(&self) {
        self.recording.store(false, Ordering::SeqCst);
        *self.stop_signal.0.lock() = true;
        self.stop_signal.1.notify_all();
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.recording.store(false, Ordering::SeqCst);
        *self.stop_signal.0.lock() = true;
        self.stop_signal.1.notify_all();
        self.manager.cancel();
    }
}

pub async fn start(
    core: OrchHttpClient,
    token: TokenHandle,
    channel: Channel<DictationEvent>,
) -> AppResult<DictationHandle> {
    let tok = require_token_str(&token)?;
    let manager = Arc::new(DictationManager::new());
    let cancelled = Arc::new(AtomicBool::new(false));
    let cb_cancelled = cancelled.clone();
    let cb_channel = channel.clone();

    let recording = Arc::new(AtomicBool::new(true));
    let stop_signal = Arc::new((parking_lot::Mutex::new(false), parking_lot::Condvar::new()));
    let cb_recording = recording.clone();
    let cb_stop_signal = stop_signal.clone();

    manager
        .start(&core, &tok, "en-US", move |ev| {
            if matches!(ev, DictationEvent::Stopped | DictationEvent::Error { .. }) {
                cb_recording.store(false, Ordering::SeqCst);
                *cb_stop_signal.0.lock() = true;
                cb_stop_signal.1.notify_all();
            }
            if !cb_cancelled.load(Ordering::SeqCst) {
                let _ = cb_channel.send(ev);
            }
        })
        .await
        .map_err(map_core_err)?;

    {
        let recording = recording.clone();
        let cancelled = cancelled.clone();
        let stop_signal = stop_signal.clone();
        let manager = manager.clone();
        std::thread::spawn(move || {
            if let Err(e) = capture_and_stream(&recording, &cancelled, &stop_signal, &manager) {
                sentry::capture_error(&e);
                recording.store(false, Ordering::SeqCst);
                manager.cancel();
                if !cancelled.swap(true, Ordering::SeqCst) {
                    let _ = channel.send(DictationEvent::Error {
                        message: e.to_string(),
                    });
                }
            } else if !cancelled.load(Ordering::SeqCst) {
                manager.stop();
            }
        });
    }

    Ok(DictationHandle {
        recording,
        cancelled,
        stop_signal,
        manager,
    })
}

fn push_pcm_chunks(out_pcm: &mut Vec<i16>, manager: &DictationManager, flush_all: bool) {
    while out_pcm.len() >= CHUNK_SAMPLES_16K {
        let mut bytes = Vec::with_capacity(CHUNK_SAMPLES_16K * 2);
        for s in out_pcm.drain(..CHUNK_SAMPLES_16K) {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        manager.push_pcm(bytes);
    }
    if flush_all && !out_pcm.is_empty() {
        if out_pcm.len() < MIN_CHUNK_SAMPLES_16K {
            out_pcm.resize(MIN_CHUNK_SAMPLES_16K, 0);
        }
        let mut bytes = Vec::with_capacity(out_pcm.len() * 2);
        for s in out_pcm.drain(..) {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        manager.push_pcm(bytes);
    }
}

fn build_resampler(from_rate: u32, to_rate: u32) -> AppResult<Option<SincFixedIn<f32>>> {
    if from_rate == to_rate {
        return Ok(None);
    }
    let params = SincInterpolationParameters {
        sinc_len: 64,
        f_cutoff: 0.95,
        interpolation: SincInterpolationType::Linear,
        oversampling_factor: 128,
        window: WindowFunction::Hann,
    };
    SincFixedIn::<f32>::new(
        to_rate as f64 / from_rate as f64,
        2.0,
        params,
        RESAMPLER_INPUT_CHUNK,
        1,
    )
    .map(Some)
    .map_err(|e| AppError::Other(format!("audio resampler init failed: {e}")))
}

fn capture_and_stream(
    recording: &Arc<AtomicBool>,
    cancelled: &Arc<AtomicBool>,
    stop_signal: &Arc<(parking_lot::Mutex<bool>, parking_lot::Condvar)>,
    manager: &Arc<DictationManager>,
) -> AppResult<()> {
    let host = cpal::default_host();
    let device = host
        .default_input_device()
        .ok_or_else(|| AppError::Other("no input device found".to_string()))?;
    let supported = device
        .default_input_config()
        .map_err(|e| AppError::Other(format!("no default input config: {e}")))?;

    let sr = supported.sample_rate().0;
    if sr == 0 {
        return Err(AppError::Other("input device reported a zero sample rate".to_string()));
    }
    let channels = supported.channels().max(1) as usize;
    let max_samples = (sr as usize).saturating_mul(MAX_SECONDS as usize);
    let mut resampler = build_resampler(sr, DICTATION_TARGET_SAMPLE_RATE)?;

    let config: cpal::StreamConfig = supported.config();
    let err_fn = |err| {
        tracing::error!(error = %err, "dictation input stream error");
        sentry::capture_message(
            &format!("dictation input stream error: {err}"),
            sentry::Level::Error,
        );
    };

    let rb = HeapRb::<i16>::new(65536);
    let (mut prod, mut cons) = rb.split();
    let rec_worker = recording.clone();
    let cancel_worker = cancelled.clone();
    let stop_worker = stop_signal.clone();
    let mgr_worker = manager.clone();

    let worker = std::thread::spawn(move || {
        let mut total_in = 0usize;
        let mut in_f32: Vec<f32> = Vec::with_capacity(RESAMPLER_INPUT_CHUNK * 2);
        let mut out_pcm: Vec<i16> = Vec::with_capacity(CHUNK_SAMPLES_16K * 2);

        'pump: while rec_worker.load(Ordering::SeqCst) || !cons.is_empty() {
            if cancel_worker.load(Ordering::SeqCst) {
                return;
            }
            let mut had = false;
            while let Some(sample) = cons.try_pop() {
                had = true;
                total_in += 1;
                if total_in >= max_samples {
                    rec_worker.store(false, Ordering::SeqCst);
                    *stop_worker.0.lock() = true;
                    stop_worker.1.notify_all();
                    break 'pump;
                }
                if resampler.is_some() {
                    in_f32.push(sample as f32 / 32768.0);
                } else {
                    out_pcm.push(sample);
                }
            }
            if let Some(ref mut r) = resampler {
                while in_f32.len() >= r.input_frames_next() {
                    let needed = r.input_frames_next();
                    let chunk: Vec<f32> = in_f32.drain(..needed).collect();
                    if let Ok(res) = r.process(&[&chunk], None) {
                        if let Some(ch) = res.first() {
                            for &s in ch {
                                out_pcm.push((s.clamp(-1.0, 1.0) * 32767.0).round() as i16);
                            }
                        }
                    }
                }
            }
            push_pcm_chunks(&mut out_pcm, &mgr_worker, false);
            if !had && rec_worker.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        if cancel_worker.load(Ordering::SeqCst) {
            return;
        }
        if let Some(ref mut r) = resampler {
            if !in_f32.is_empty() {
                let needed = r.input_frames_next();
                in_f32.resize(needed, 0.0);
                if let Ok(res) = r.process(&[&in_f32], None) {
                    if let Some(ch) = res.first() {
                        for &s in ch {
                            out_pcm.push((s.clamp(-1.0, 1.0) * 32767.0).round() as i16);
                        }
                    }
                }
            }
        }
        push_pcm_chunks(&mut out_pcm, &mgr_worker, true);
    });

    let stream = match supported.sample_format() {
        cpal::SampleFormat::F32 => {
            let rec = recording.clone();
            device.build_input_stream(
                &config,
                move |data: &[f32], _: &cpal::InputCallbackInfo| {
                    if !rec.load(Ordering::SeqCst) {
                        return;
                    }
                    for frame in data.chunks(channels) {
                        let acc: i32 = frame
                            .iter()
                            .map(|&s| (s.clamp(-1.0, 1.0) * 32767.0) as i32)
                            .sum();
                        let _ = prod.try_push((acc / channels as i32) as i16);
                    }
                },
                err_fn,
                None,
            )
        }
        cpal::SampleFormat::I16 => {
            let rec = recording.clone();
            device.build_input_stream(
                &config,
                move |data: &[i16], _: &cpal::InputCallbackInfo| {
                    if !rec.load(Ordering::SeqCst) {
                        return;
                    }
                    for frame in data.chunks(channels) {
                        let acc: i32 = frame.iter().map(|&s| s as i32).sum();
                        let _ = prod.try_push((acc / channels as i32) as i16);
                    }
                },
                err_fn,
                None,
            )
        }
        cpal::SampleFormat::U16 => {
            let rec = recording.clone();
            device.build_input_stream(
                &config,
                move |data: &[u16], _: &cpal::InputCallbackInfo| {
                    if !rec.load(Ordering::SeqCst) {
                        return;
                    }
                    for frame in data.chunks(channels) {
                        let acc: i32 = frame.iter().map(|&s| s as i32 - 32768).sum();
                        let _ = prod.try_push((acc / channels as i32) as i16);
                    }
                },
                err_fn,
                None,
            )
        }
        other => {
            return Err(AppError::Other(format!(
                "unsupported sample format: {other:?}"
            )));
        }
    }
    .map_err(|e| AppError::Other(format!("failed to build input stream: {e}")))?;

    stream
        .play()
        .map_err(|e| AppError::Other(format!("failed to start stream: {e}")))?;

    let (lock, cvar) = &**stop_signal;
    let mut stopped = lock.lock();
    while recording.load(Ordering::SeqCst) && !*stopped {
        cvar.wait(&mut stopped);
    }
    let _ = stream.pause();
    drop(stream);
    let _ = worker.join();
    Ok(())
}
