use std::time::Duration;

/// Sends an `sd_notify` state line when running under systemd with `Type=notify`.
#[cfg(unix)]
pub fn notify_systemd(state: &str) {
    let Some(socket_path) = std::env::var_os("NOTIFY_SOCKET") else {
        return;
    };
    let result = std::os::unix::net::UnixDatagram::unbound()
        .and_then(|sock| sock.send_to(state.as_bytes(), &socket_path).map(|_| ()));
    if let Err(err) = result {
        tracing::warn!(error = %err, state, "sd_notify failed");
    }
}

#[cfg(not(unix))]
pub fn notify_systemd(_state: &str) {}

/// Pings the systemd watchdog at half the configured `WATCHDOG_USEC` for the life of the process.
pub fn spawn_watchdog() {
    let Some(usec) = std::env::var("WATCHDOG_USEC")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|&v| v > 0)
    else {
        return;
    };
    let period = Duration::from_micros(usec / 2);
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(period);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticker.tick().await;
            notify_systemd("WATCHDOG=1");
        }
    });
}
