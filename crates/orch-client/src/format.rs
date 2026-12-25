use chrono::{DateTime, NaiveDate};

fn trim_trailing_zero(value: String) -> String {
    match value.strip_suffix(".0") {
        Some(stripped) => stripped.to_string(),
        None => value,
    }
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn format_relative_time_ms(epoch_ms: i64, now_ms: i64) -> String {
    if epoch_ms <= 0 {
        return String::new();
    }
    let ms = if epoch_ms < 1_000_000_000_000 {
        epoch_ms.saturating_mul(1000)
    } else {
        epoch_ms
    };
    let diff_sec = (now_ms - ms).max(0) / 1000;
    if diff_sec < 60 {
        "now".to_string()
    } else if diff_sec < 3600 {
        format!("{}m", diff_sec / 60)
    } else if diff_sec < 86_400 {
        format!("{}h", diff_sec / 3600)
    } else {
        format!("{}d", diff_sec / 86_400)
    }
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn format_relative_iso(iso_ts: &str, now_ms: i64) -> String {
    let Ok(parsed) = DateTime::parse_from_rfc3339(iso_ts.trim()) else {
        return String::new();
    };
    format_relative_time_ms(parsed.timestamp_millis(), now_ms)
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn format_tokens(tokens: i64) -> String {
    if tokens <= 0 {
        return "0".to_string();
    }
    if tokens < 1_000 {
        return tokens.to_string();
    }
    if tokens < 1_000_000 {
        let thousands = tokens as f64 / 1_000.0;
        return if thousands < 100.0 {
            format!("{}k", trim_trailing_zero(format!("{thousands:.1}")))
        } else {
            format!("{}k", thousands.round() as i64)
        };
    }
    let millions = tokens as f64 / 1_000_000.0;
    format!("{}M", trim_trailing_zero(format!("{millions:.1}")))
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn format_duration_seconds(ms: Option<i64>, live: bool) -> Option<String> {
    let ms = ms.filter(|&v| v >= 0)?;
    if ms < 1000 {
        return (!live).then(|| "<1s".to_string());
    }
    let total_sec = (ms as f64 / 1000.0).round() as i64;
    let hours = total_sec / 3600;
    let mins = (total_sec % 3600) / 60;
    let secs = total_sec % 60;
    if hours > 0 {
        Some(if mins > 0 {
            format!("{hours}h {mins}m")
        } else {
            format!("{hours}h")
        })
    } else if mins > 0 {
        Some(if secs > 0 {
            format!("{mins}m {secs}s")
        } else {
            format!("{mins}m")
        })
    } else {
        Some(format!("{secs}s"))
    }
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn format_usd(amount: f64) -> String {
    if !amount.is_finite() {
        return "$0.00".to_string();
    }
    if amount < 0.0 {
        format!("-${:.2}", -amount)
    } else {
        format!("${amount:.2}")
    }
}

#[cfg_attr(not(target_arch = "wasm32"), uniffi::export)]
#[must_use]
pub fn format_budget_reset_date(month_start: &str) -> String {
    let mut parts = month_start.split('-');
    let Some(year) = parts.next().and_then(|s| s.parse::<i32>().ok()) else {
        return month_start.to_string();
    };
    let Some(month) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
        return month_start.to_string();
    };
    if !(1..=12).contains(&month) {
        return month_start.to_string();
    }
    let (next_year, next_month) = if month == 12 {
        (year + 1, 1)
    } else {
        (year, month + 1)
    };
    let Some(dt) = NaiveDate::from_ymd_opt(next_year, next_month, 1) else {
        return month_start.to_string();
    };
    dt.format("%b %-d").to_string()
}
