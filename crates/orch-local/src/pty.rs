use std::io::{Read, Write};
use std::path::Path;
use std::sync::Arc;

use bytes::Bytes;
use orch_core::error::{AppError, AppResult};
use parking_lot::Mutex;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};
use tokio::sync::mpsc;

use crate::env::login_shell_path;

pub struct LocalPtySession {
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    child: Arc<Mutex<Box<dyn Child + Send + Sync>>>,
    pub output_rx: mpsc::Receiver<Bytes>,
}

impl LocalPtySession {
    pub fn write(&self, data: &[u8]) -> AppResult<()> {
        let mut w = self.writer.lock();
        w.write_all(data)
            .and_then(|_| w.flush())
            .map_err(|e| AppError::other(format!("PTY write failed: {e}")))
    }

    pub fn resize(&self, cols: u16, rows: u16) -> AppResult<()> {
        self.master
            .lock()
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| AppError::other(format!("PTY resize failed: {e}")))
    }

    pub fn kill(&self) {
        let mut child = self.child.lock();
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        let _ = child.kill();
        if let Ok(Some(_)) = child.try_wait() {
            return;
        }
        let child_arc = self.child.clone();
        std::thread::spawn(move || {
            let _ = child_arc.lock().wait();
        });
    }
}

impl Drop for LocalPtySession {
    fn drop(&mut self) {
        self.kill();
    }
}

pub fn spawn_local_pty(cwd: &Path, cols: u16, rows: u16) -> AppResult<LocalPtySession> {
    let pty_system = native_pty_system();
    let pair = pty_system
        .openpty(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| AppError::other(format!("Failed to open PTY: {e}")))?;

    #[cfg(windows)]
    let mut cmd = CommandBuilder::new("powershell.exe");
    #[cfg(not(windows))]
    let mut cmd = {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty() && Path::new(s).exists())
            .unwrap_or_else(|| "/bin/sh".to_string());
        let mut c = CommandBuilder::new(shell);
        c.arg("-l");
        c
    };
    cmd.cwd(cwd);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    if let Some(path) = login_shell_path() {
        cmd.env("PATH", path);
    }

    let child = pair
        .slave
        .spawn_command(cmd)
        .map_err(|e| AppError::other(format!("Failed to spawn shell in PTY: {e}")))?;
    drop(pair.slave);

    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| AppError::other(format!("Failed to clone PTY reader: {e}")))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| AppError::other(format!("Failed to acquire PTY writer: {e}")))?;

    let (tx, rx) = mpsc::channel::<Bytes>(256);
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if tx.blocking_send(Bytes::copy_from_slice(&buf[..n])).is_err() {
                        break;
                    }
                }
            }
        }
    });

    Ok(LocalPtySession {
        writer: Arc::new(Mutex::new(writer)),
        master: Arc::new(Mutex::new(pair.master)),
        child: Arc::new(Mutex::new(child)),
        output_rx: rx,
    })
}
