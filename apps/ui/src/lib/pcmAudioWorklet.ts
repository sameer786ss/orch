import workletUrl from "./pcmWorklet.processor.js?url&no-inline";

export interface PcmCaptureHandle {
  stop(): Promise<void>;
}

export async function startPcm16Capture(
  onChunk: (pcm16: ArrayBuffer) => void,
): Promise<PcmCaptureHandle> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });
  const ctx = new AudioContext({ sampleRate: 16000 });
  try {
    await ctx.audioWorklet.addModule(workletUrl);
    const source = ctx.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(ctx, "orch-pcm16-downsampler");
    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    node.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
      if (ev.data instanceof ArrayBuffer && ev.data.byteLength > 0) {
        onChunk(ev.data);
      }
    };
    source.connect(node);
    node.connect(silentGain);
    silentGain.connect(ctx.destination);
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    let stopped = false;
    return {
      async stop() {
        if (stopped) return;
        stopped = true;
        node.port.onmessage = null;
        source.disconnect();
        node.disconnect();
        silentGain.disconnect();
        for (const track of stream.getTracks()) track.stop();
        await ctx.close();
      },
    };
  } catch (err) {
    for (const track of stream.getTracks()) track.stop();
    await ctx.close().catch(() => undefined);
    throw err;
  }
}
