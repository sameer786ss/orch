use sentry::integrations::tracing::{BreadcrumbLayer, ErrorLayer};
use tracing_subscriber::EnvFilter;
use tracing_subscriber::filter::{LevelFilter, filter_fn};
use tracing_subscriber::prelude::*;

/// JSON logs filtered by `RUST_LOG` (default `info`), with WARN breadcrumbs and ERROR events forwarded to Sentry.
pub fn init_tracing() {
    let filter = EnvFilter::builder()
        .with_default_directive(LevelFilter::INFO.into())
        .from_env_lossy();
    tracing_subscriber::registry()
        .with(filter)
        .with(
            tracing_subscriber::fmt::layer()
                .json()
                .with_target(true)
                .with_current_span(false),
        )
        .with(BreadcrumbLayer::new().with_filter(filter_fn(|meta| *meta.level() == LevelFilter::WARN)))
        .with(ErrorLayer::new().with_filter(LevelFilter::ERROR))
        .init();
}
