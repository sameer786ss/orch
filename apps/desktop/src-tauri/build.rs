const REQUIRED_HTTPS: &[&str] = &["GCP_FUNCTIONS_URL"];
const REQUIRED_VARS: &[&str] = &["FIREBASE_API_KEY"];
const OPTIONAL_VARS: &[&str] = &["SENTRY_DSN"];

fn main() {
    load_dotenv_for_compile();

    let target = std::env::var("TARGET").unwrap_or_default();
    let mut attrs = tauri_build::Attributes::new();

    if target.contains("windows") {
        let windows = tauri_build::WindowsAttributes::new()
            .app_manifest(include_str!("orch.exe.manifest"));
        attrs = attrs.windows_attributes(windows);
        println!("cargo:rerun-if-changed=orch.exe.manifest");
    }

    tauri_build::try_build(attrs).expect("failed to run tauri build");
}

fn load_dotenv_for_compile() {
    if dotenvy::from_path("../.env").is_err() {
        let _ = dotenvy::dotenv();
    }

    for key in REQUIRED_HTTPS {
        let value = std::env::var(key)
            .unwrap_or_else(|_| panic!("{key} is not set: define it in .env or the build environment"));
        let value = value.trim().trim_end_matches('/');
        if !value.starts_with("https://") {
            panic!("{key} must be an https:// URL, got: {value}");
        }
        println!("cargo:rustc-env={key}={value}");
        println!("cargo:rerun-if-env-changed={key}");
    }

    for key in REQUIRED_VARS {
        let value = std::env::var(key)
            .unwrap_or_else(|_| panic!("{key} is not set: define it in .env or the build environment"));
        let value = value.trim().to_string();
        if value.is_empty() {
            panic!("{key} must not be empty: define a non-empty value in .env or the build environment");
        }
        println!("cargo:rustc-env={key}={value}");
        println!("cargo:rerun-if-env-changed={key}");
    }

    for key in OPTIONAL_VARS {
        let value = std::env::var(key).unwrap_or_default();
        let value = value.trim().to_string();
        println!("cargo:rustc-env={key}={value}");
        println!("cargo:rerun-if-env-changed={key}");
    }

    for dotenv_path in ["../.env", ".env"] {
        if std::path::Path::new(dotenv_path).exists() {
            println!("cargo:rerun-if-changed={dotenv_path}");
        }
    }
}
