use std::time::Duration;

#[cfg(unix)]
pub fn notify_systemd(state: &str) {
    let Ok(socket_path) = std::env::var("NOTIFY_SOCKET") else {
        return;
    };
    let trimmed = socket_path.trim();
    if trimmed.is_empty() {
        return;
    }
    if let Ok(sock) = std::os::unix::net::UnixDatagram::unbound() {
        let _ = sock.send_to(state.as_bytes(), trimmed);
    }
}

#[cfg(not(unix))]
pub fn notify_systemd(_state: &str) {}

pub fn spawn_watchdog_if_configured() -> Option<tokio::sync::watch::Sender<bool>> {
    let usec = std::env::var("WATCHDOG_USEC")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|&v| v > 0)?;

    let interval_ms = (usec / 2_000).max(5_000);
    let (stop_tx, mut stop_rx) = tokio::sync::watch::channel(false);

    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_millis(interval_ms));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = stop_rx.changed() => {
                    if *stop_rx.borrow() {
                        break;
                    }
                }
                _ = ticker.tick() => {
                    notify_systemd("WATCHDOG=1");
                }
            }
        }
    });

    Some(stop_tx)
}
