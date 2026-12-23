use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::codecs::png::PngEncoder;
use image::{ExtendedColorType, ImageEncoder};
use serde::Serialize;
use std::thread;
use std::time::Duration;
use tauri::{
    menu::{MenuBuilder, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use xcap::Monitor;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResult {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub monitor_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: u32,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

fn capture_monitor_internal(target_id: Option<u32>) -> Result<CaptureResult, String> {
    let monitors = Monitor::all().map_err(|e| format!("Nepodařilo se načíst monitory: {e}"))?;
    if monitors.is_empty() {
        return Err("Nebyl nalezen žádný monitor.".to_string());
    }

    let monitor = match target_id {
        Some(id) => monitors
            .into_iter()
            .find(|m| m.id().map(|mid| mid == id).unwrap_or(false))
            .ok_or_else(|| format!("Monitor s ID {id} nebyl nalezen."))?,
        None => {
            let mut fallback = None;
            let mut primary = None;
            for m in monitors {
                if m.is_primary().unwrap_or(false) {
                    primary = Some(m);
                    break;
                }
                if fallback.is_none() {
                    fallback = Some(m);
                }
            }
            primary
                .or(fallback)
                .ok_or_else(|| "Nebyl nalezen primární monitor.".to_string())?
        }
    };

    let monitor_name = monitor
        .name()
        .unwrap_or_else(|_| "Obrazovka".to_string());

    let rgba = monitor
        .capture_image()
        .map_err(|e| format!("Snímání obrazovky selhalo: {e}"))?;

    let width = rgba.width();
    let height = rgba.height();

    let mut png_bytes: Vec<u8> = Vec::with_capacity((width * height) as usize);
    let encoder = PngEncoder::new(&mut png_bytes);
    encoder
        .write_image(rgba.as_raw(), width, height, ExtendedColorType::Rgba8)
        .map_err(|e| format!("Kódování PNG selhalo: {e}"))?;

    let encoded = STANDARD.encode(&png_bytes);
    Ok(CaptureResult {
        data_url: format!("data:image/png;base64,{encoded}"),
        width,
        height,
        monitor_name,
    })
}

fn run_capture_with_window_toggle(
    app: &AppHandle,
    target_id: Option<u32>,
    hide_window: bool,
    delay_ms: u64,
) -> Result<CaptureResult, String> {
    let main_window = app.get_webview_window("main");
    let was_visible = main_window
        .as_ref()
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);

    if hide_window {
        if let Some(ref w) = main_window {
            let _ = w.hide();
        }
        // Krátká pauza, aby Windows stihl překreslit pozadí pod oknem SnipMark
        thread::sleep(Duration::from_millis(240));
    }

    if delay_ms > 0 {
        thread::sleep(Duration::from_millis(delay_ms));
    }

    let result = capture_monitor_internal(target_id);

    if let Some(ref w) = main_window {
        if hide_window || !was_visible {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
    }

    result
}

#[tauri::command]
async fn list_monitors() -> Result<Vec<MonitorInfo>, String> {
    let monitors = Monitor::all().map_err(|e| format!("Nepodařilo se načíst monitory: {e}"))?;
    let mut items = Vec::with_capacity(monitors.len());
    for (idx, m) in monitors.into_iter().enumerate() {
        items.push(MonitorInfo {
            id: m.id().unwrap_or(idx as u32),
            name: m
                .name()
                .unwrap_or_else(|_| format!("Monitor {}", idx + 1)),
            width: m.width().unwrap_or(0),
            height: m.height().unwrap_or(0),
            is_primary: m.is_primary().unwrap_or(false),
        });
    }
    Ok(items)
}

#[tauri::command]
async fn capture_primary_screen(
    app: AppHandle,
    hide_window: Option<bool>,
    delay_ms: Option<u64>,
) -> Result<CaptureResult, String> {
    let hide = hide_window.unwrap_or(true);
    let delay = delay_ms.unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || {
        run_capture_with_window_toggle(&app, None, hide, delay)
    })
    .await
    .map_err(|e| format!("Chyba vlákna snímání: {e}"))?
}

#[tauri::command]
async fn capture_monitor(
    app: AppHandle,
    monitor_id: u32,
    hide_window: Option<bool>,
    delay_ms: Option<u64>,
) -> Result<CaptureResult, String> {
    let hide = hide_window.unwrap_or(true);
    let delay = delay_ms.unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || {
        run_capture_with_window_toggle(&app, Some(monitor_id), hide, delay)
    })
    .await
    .map_err(|e| format!("Chyba vlákna snímání: {e}"))?
}

fn trigger_background_capture(app: AppHandle) {
    thread::spawn(move || {
        if let Ok(shot) = run_capture_with_window_toggle(&app, None, true, 0) {
            let _ = app.emit("snipmark://capture-ready", shot);
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            list_monitors,
            capture_primary_screen,
            capture_monitor
        ])
        .setup(|app| {
            // 1. Ikona v systémové liště (tray) pro rychlé snímání i minimalizovanou práci
            let capture_item = MenuItem::with_id(
                app,
                "capture",
                "Nový snímek obrazovky (Ctrl+Shift+S)",
                true,
                None::<&str>,
            )?;
            let show_item = MenuItem::with_id(app, "show", "Otevřít SnipMark", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Ukončit", true, None::<&str>)?;

            let tray_menu = MenuBuilder::new(app)
                .item(&capture_item)
                .item(&show_item)
                .separator()
                .item(&quit_item)
                .build()?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&tray_menu)
                .tooltip("SnipMark — Ctrl+Shift+S pro snímek")
                .show_menu_on_left_click(true)
                .on_menu_event(|app_handle, event| match event.id.as_ref() {
                    "capture" => trigger_background_capture(app_handle.clone()),
                    "show" => {
                        if let Some(window) = app_handle.get_webview_window("main") {
                            let _ = window.unminimize();
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => app_handle.exit(0),
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _tray = tray_builder.build(app)?;

            // 2. Globální klávesová zkratka Ctrl+Shift+S (funguje nad libovolnou aplikací ve Windows)
            let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyS);
            if let Err(err) =
                app.global_shortcut()
                    .on_shortcut(shortcut, |app_handle, _shortcut, event| {
                        if event.state() == ShortcutState::Pressed {
                            trigger_background_capture(app_handle.clone());
                        }
                    })
            {
                eprintln!("Globální zkratku Ctrl+Shift+S se nepodařilo zaregistrovat: {err}");
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Chyba při spuštění desktopové aplikace SnipMark");
}
