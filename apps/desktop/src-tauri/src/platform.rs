#[cfg(target_os = "windows")]
pub fn setup_native_window(window: &tauri::WebviewWindow) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{
        DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
        DwmSetWindowAttribute,
    };
    if let Ok(hwnd_ptr) = window.hwnd() {
        let hwnd = HWND(hwnd_ptr.0 as _);
        unsafe {
            let use_dark_mode: u32 = 1;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &use_dark_mode as *const _ as _,
                std::mem::size_of::<u32>() as u32,
            );
            let corner_pref: u32 = DWMWCP_ROUND.0 as u32;
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &corner_pref as *const _ as _,
                std::mem::size_of::<u32>() as u32,
            );
        }
    }
}

#[cfg(target_os = "macos")]
pub fn setup_native_window(window: &tauri::WebviewWindow) {
    use std::ffi::{CStr, c_char};
    use objc2::runtime::{AnyClass, AnyObject};
    use objc2::{msg_send, sel};

    let _ = window.set_theme(Some(tauri::Theme::Dark));

    let _ = window.with_webview(|webview| {
        unsafe {
            let ns_window_ptr = webview.ns_window() as *mut AnyObject;
            if !ns_window_ptr.is_null() {
                let ns_window = &*ns_window_ptr;
                if let Some(ns_color_cls) = AnyClass::get(c"NSColor") {
                    let bg_color: *mut AnyObject = msg_send![
                        ns_color_cls,
                        colorWithSRGBRed: 10.0_f64 / 255.0_f64,
                        green: 9.0_f64 / 255.0_f64,
                        blue: 9.0_f64 / 255.0_f64,
                        alpha: 1.0_f64
                    ];
                    if !bg_color.is_null() {
                        let _: () = msg_send![ns_window, setBackgroundColor: &*bg_color];
                    }
                }
                let _: () = msg_send![ns_window, setOpaque: true];
                let content_view: *mut AnyObject = msg_send![ns_window, contentView];
                if !content_view.is_null() {
                    let _: () = msg_send![&*content_view, setWantsLayer: true];
                }
            }

            let wk_webview_ptr = webview.inner() as *mut AnyObject;
            if wk_webview_ptr.is_null() {
                return;
            }
            let wk_webview = &*wk_webview_ptr;
            let _: () = msg_send![wk_webview, setWantsLayer: true];

            let config_ptr: *mut AnyObject = msg_send![wk_webview, configuration];
            if config_ptr.is_null() {
                return;
            }
            let prefs_ptr: *mut AnyObject = msg_send![&*config_ptr, preferences];
            if prefs_ptr.is_null() {
                return;
            }
            let prefs = &*prefs_ptr;

            let Some(prefs_cls) = AnyClass::get(c"WKPreferences") else {
                return;
            };

            let has_features: bool = msg_send![prefs_cls, respondsToSelector: sel!(_features)];
            let has_set_feature: bool = msg_send![prefs, respondsToSelector: sel!(_setEnabled:forFeature:)];
            if !has_features || !has_set_feature {
                return;
            }
            let list_ptr: *mut AnyObject = msg_send![prefs_cls, _features];
            if list_ptr.is_null() {
                return;
            }
            let list = &*list_ptr;
            let count: usize = msg_send![list, count];
            for i in 0..count {
                let feature_ptr: *mut AnyObject = msg_send![list, objectAtIndex: i];
                if feature_ptr.is_null() {
                    continue;
                }
                let feature = &*feature_ptr;
                let has_key: bool = msg_send![feature, respondsToSelector: sel!(key)];
                if !has_key {
                    continue;
                }
                let key_ptr: *mut AnyObject = msg_send![feature, key];
                if key_ptr.is_null() {
                    continue;
                }
                let utf8: *const c_char = msg_send![&*key_ptr, UTF8String];
                if utf8.is_null() {
                    continue;
                }
                if CStr::from_ptr(utf8).to_bytes() == b"PreferPageRenderingUpdatesNear60FPSEnabled" {
                    let _: () = msg_send![prefs, _setEnabled: false, forFeature: feature];
                    return;
                }
            }
        }
    });
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn setup_native_window(_window: &tauri::WebviewWindow) {}
