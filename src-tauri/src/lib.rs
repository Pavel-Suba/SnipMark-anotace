mod scroll_capture;
mod video_capture;

use arboard::{Clipboard, ImageData};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::{ExtendedColorType, ImageEncoder};
use rfd::FileDialog;
use scroll_capture::{
    close_scroll_hud_window, run_scrolling_capture_workflow, ScrollCaptureStatusPayload,
    ScrollCommand, ScrollControl,
};
use serde::{Deserialize, Serialize};
use video_capture::{
    check_desktop_ffmpeg_info, close_video_windows, discard_desktop_video_file,
    export_desktop_video_internal, get_current_video_status, handle_video_control_command,
    start_video_recording_workflow, take_pending_video_ready, AppVideoState, DesktopFfmpegCheck,
    DesktopVideoExportRequest, DesktopVideoExportResult, DesktopVideoReadyPayload,
    DesktopVideoStatus, VideoCaptureTarget, VideoControlCommand, VideoRecordingSettings,
};
use std::borrow::Cow;
use std::fs;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{
    menu::{MenuBuilder, MenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_updater::{Update, UpdaterExt};
use xcap::{Monitor, Window};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResult {
    pub data_url: String,
    pub width: u32,
    pub height: u32,
    pub monitor_name: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub id: u32,
    pub index: usize,
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub is_primary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub id: u32,
    pub title: String,
    pub app_name: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub monitor_id: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverlayInitData {
    pub monitor: MonitorInfo,
    pub backdrop_data_url: String,
    pub monitors: Vec<MonitorInfo>,
    pub windows: Vec<WindowInfo>,
    pub initial_mode: String,
    pub scroll_window_enabled: bool,
    pub video_mode_enabled: bool,
    pub video_settings: VideoRecordingSettings,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuickActionSummary {
    pub preview_data_url: String,
    pub width: u32,
    pub height: u32,
    pub title: String,
    pub notice: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegionRatio {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

struct StoredMonitor {
    info: MonitorInfo,
    rgba: Vec<u8>,
    backdrop_data_url: String,
}

pub(crate) struct CaptureSession {
    monitors: Vec<StoredMonitor>,
    windows: Vec<WindowInfo>,
    main_was_visible: bool,
    active_mode: String,
    scroll_window_enabled: bool,
    video_mode_enabled: bool,
    video_settings: VideoRecordingSettings,
}

struct PendingCapture {
    rgba: Vec<u8>,
    png_bytes: Vec<u8>,
    preview_data_url: String,
    width: u32,
    height: u32,
    title: String,
    notice: Option<String>,
    source_monitor_name: String,
    main_was_visible: bool,
}

#[derive(Default)]
pub struct AppCaptureState {
    pub(crate) session: Mutex<Option<CaptureSession>>,
    pending_capture: Mutex<Option<PendingCapture>>,
    pub(crate) scroll_control: Mutex<Option<Arc<ScrollControl>>>,
}

#[derive(Default)]
pub struct AppUpdateState {
    pending_update: Mutex<Option<Update>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub status: String,
    pub current_version: String,
    pub version: Option<String>,
    pub date: Option<String>,
    pub notes: Option<String>,
    pub message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressPayload {
    pub phase: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub percent: Option<f64>,
}

fn encode_rgba_to_png(rgba: &[u8], width: u32, height: u32) -> Result<Vec<u8>, String> {
    let mut png_bytes: Vec<u8> = Vec::with_capacity((width * height) as usize);
    let encoder = PngEncoder::new(&mut png_bytes);
    encoder
        .write_image(rgba, width, height, ExtendedColorType::Rgba8)
        .map_err(|e| format!("Kódování PNG selhalo: {e}"))?;
    Ok(png_bytes)
}

fn encode_rgba_to_jpeg(rgba: &[u8], width: u32, height: u32, quality: u8) -> Result<Vec<u8>, String> {
    let mut rgb = Vec::with_capacity((width as usize) * (height as usize) * 3);
    for px in rgba.chunks_exact(4) {
        rgb.push(px[0]);
        rgb.push(px[1]);
        rgb.push(px[2]);
    }
    let mut jpg_bytes: Vec<u8> = Vec::with_capacity((width * height / 3) as usize);
    let encoder = JpegEncoder::new_with_quality(&mut jpg_bytes, quality);
    encoder
        .write_image(&rgb, width, height, ExtendedColorType::Rgb8)
        .map_err(|e| format!("Kódování JPEG selhalo: {e}"))?;
    Ok(jpg_bytes)
}

fn build_popup_preview_data_url(
    rgba: &[u8],
    png_bytes: &[u8],
    width: u32,
    height: u32,
) -> String {
    // U velmi vysokých nebo velkých snímků vytvoříme rychlou miniaturu pro malé akční okno
    let max_dim = 320u32;
    if width <= max_dim && height <= max_dim {
        return format!("data:image/png;base64,{}", STANDARD.encode(png_bytes));
    }

    let scale = (max_dim as f64 / width.max(1) as f64)
        .min(max_dim as f64 / height.max(1) as f64)
        .min(1.0);
    let tw = ((width as f64 * scale).round() as u32).max(1);
    let th = ((height as f64 * scale).round() as u32).max(1);

    let mut thumb_rgba = Vec::with_capacity((tw as usize) * (th as usize) * 4);
    for ty in 0..th {
        let sy = (((ty as u64) * (height as u64)) / (th as u64)).min((height - 1) as u64) as usize;
        for tx in 0..tw {
            let sx = (((tx as u64) * (width as u64)) / (tw as u64)).min((width - 1) as u64) as usize;
            let idx = (sy * (width as usize) + sx) * 4;
            if idx + 3 < rgba.len() {
                thumb_rgba.extend_from_slice(&rgba[idx..idx + 4]);
            } else {
                thumb_rgba.extend_from_slice(&[15, 23, 42, 255]);
            }
        }
    }

    if let Ok(jpg) = encode_rgba_to_jpeg(&thumb_rgba, tw, th, 85) {
        format!("data:image/jpeg;base64,{}", STANDARD.encode(&jpg))
    } else {
        format!("data:image/png;base64,{}", STANDARD.encode(png_bytes))
    }
}

pub(crate) fn crop_rgba_buffer(
    rgba: &[u8],
    src_w: u32,
    src_h: u32,
    crop_x: u32,
    crop_y: u32,
    crop_w: u32,
    crop_h: u32,
) -> (Vec<u8>, u32, u32) {
    let x0 = crop_x.min(src_w.saturating_sub(1));
    let y0 = crop_y.min(src_h.saturating_sub(1));
    let w = crop_w.max(1).min(src_w.saturating_sub(x0));
    let h = crop_h.max(1).min(src_h.saturating_sub(y0));

    let mut out = Vec::with_capacity((w as usize) * (h as usize) * 4);
    let stride = (src_w as usize) * 4;
    let row_bytes = (w as usize) * 4;
    let x_offset = (x0 as usize) * 4;

    for row in 0..(h as usize) {
        let start = ((y0 as usize) + row) * stride + x_offset;
        let end = start + row_bytes;
        if end <= rgba.len() {
            out.extend_from_slice(&rgba[start..end]);
        }
    }
    (out, w, h)
}

fn is_ignorable_system_window(title: &str, app_name: &str) -> bool {
    let t = title.trim();
    let a = app_name.trim().to_lowercase();
    if t.is_empty() {
        return true;
    }
    if a.contains("snipmark") || t.eq_ignore_ascii_case("SnipMark") {
        return true;
    }
    let blocked_titles = [
        "Program Manager",
        "Default IME",
        "MSCTFIME UI",
        "Windows Input Experience",
        "Task Switching",
        "Microsoft Text Input Application",
        "Search",
        "Start",
    ];
    blocked_titles.iter().any(|b| t.eq_ignore_ascii_case(b))
}

fn find_monitor_for_rect(
    monitors: &[MonitorInfo],
    x: i32,
    y: i32,
    width: u32,
    height: u32,
) -> Option<u32> {
    let cx = x + (width as i32) / 2;
    let cy = y + (height as i32) / 2;
    for m in monitors {
        if cx >= m.x && cx < m.x + (m.width as i32) && cy >= m.y && cy < m.y + (m.height as i32) {
            return Some(m.id);
        }
    }
    monitors.first().map(|m| m.id)
}

pub(crate) fn close_all_capture_overlays(app: &AppHandle) {
    let windows = app.webview_windows();
    for (label, win) in windows {
        if label.starts_with("capture-overlay-") {
            let _ = win.hide();
            let _ = win.close();
        }
    }
}

fn close_quick_action_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("capture-action") {
        let _ = win.hide();
        let _ = win.close();
    }
}

pub(crate) fn restore_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn open_quick_action_popup(
    app: &AppHandle,
    target_monitor: Option<&MonitorInfo>,
    has_notice: bool,
) -> Result<(), String> {
    close_quick_action_window(app);

    let popup_w: u32 = 432;
    let popup_h: u32 = if has_notice { 204 } else { 176 };

    let win = WebviewWindowBuilder::new(
        app,
        "capture-action",
        WebviewUrl::App("index.html?mode=capture-action".into()),
    )
    .title("SnipMark — Akce výstřižku")
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .inner_size(popup_w as f64, popup_h as f64)
    .build()
    .map_err(|e| format!("Nepodařilo se otevřít akční okno: {e}"))?;

    if let Some(m) = target_monitor {
        let scale = win.scale_factor().unwrap_or(1.0);
        let phys_w = ((popup_w as f64) * scale).round() as i32;
        let phys_h = ((popup_h as f64) * scale).round() as i32;
        let px = m.x + ((m.width as i32) - phys_w) / 2;
        let py = m.y + ((m.height as i32) - phys_h) / 2;
        let _ = win.set_position(PhysicalPosition::new(px, py));
    } else {
        let _ = win.center();
    }

    let _ = win.show();
    let _ = win.set_focus();
    Ok(())
}

pub(crate) fn finalize_and_show_action_popup(
    app: &AppHandle,
    rgba: Vec<u8>,
    width: u32,
    height: u32,
    title: String,
    source_monitor_name: String,
    target_monitor: Option<MonitorInfo>,
    main_was_visible: bool,
    notice: Option<String>,
) -> Result<(), String> {
    let png_bytes = encode_rgba_to_png(&rgba, width, height)?;
    let preview_data_url = build_popup_preview_data_url(&rgba, &png_bytes, width, height);
    let has_notice = notice.is_some();

    {
        let state = app.state::<AppCaptureState>();
        if let Ok(mut pending) = state.pending_capture.lock() {
            *pending = Some(PendingCapture {
                rgba,
                png_bytes,
                preview_data_url,
                width,
                height,
                title,
                notice,
                source_monitor_name,
                main_was_visible,
            });
        }
        // Uvolníme paměť všech zamrzlých monitorů okamžitě po výběru
        if let Ok(mut session) = state.session.lock() {
            *session = None;
        };
    }

    close_all_capture_overlays(app);
    close_scroll_hud_window(app);
    open_quick_action_popup(app, target_monitor.as_ref(), has_notice)
}

#[cfg(target_os = "windows")]
fn snap_borderless_window_to_monitor(win: &tauri::WebviewWindow, m: &MonitorInfo) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, SetWindowPos, GWL_EXSTYLE, GWL_STYLE, HWND_TOPMOST,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, WS_BORDER, WS_CAPTION, WS_DLGFRAME, WS_EX_CLIENTEDGE,
        WS_EX_DLGMODALFRAME, WS_EX_WINDOWEDGE, WS_POPUP, WS_THICKFRAME,
    };

    if let Ok(raw_hwnd) = win.hwnd() {
        let hwnd = raw_hwnd.0 as HWND;
        unsafe {
            let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            let clean_style =
                (style & !(WS_CAPTION | WS_THICKFRAME | WS_BORDER | WS_DLGFRAME)) | WS_POPUP;
            if clean_style != style {
                SetWindowLongW(hwnd, GWL_STYLE, clean_style as i32);
            }

            let ex_style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            let clean_ex =
                ex_style & !(WS_EX_DLGMODALFRAME | WS_EX_CLIENTEDGE | WS_EX_WINDOWEDGE);
            if clean_ex != ex_style {
                SetWindowLongW(hwnd, GWL_EXSTYLE, clean_ex as i32);
            }

            SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                m.x,
                m.y,
                m.width as i32,
                m.height as i32,
                SWP_FRAMECHANGED | SWP_NOACTIVATE,
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn snap_borderless_window_to_monitor(_win: &tauri::WebviewWindow, _m: &MonitorInfo) {}

pub(crate) fn position_fullscreen_overlay_window(win: &tauri::WebviewWindow, m: &MonitorInfo) {
    // Nejprve fyzická pozice, pak fyzická velikost + odstranění případného Win32 neviditelného DWM rámečku
    let _ = win.set_position(PhysicalPosition::new(m.x, m.y));
    let _ = win.set_size(PhysicalSize::new(m.width, m.height));
    snap_borderless_window_to_monitor(win, m);
    let _ = win.show();
    // Po zobrazení (po případném WM_DPICHANGED mezi monitory) znovu zarovnáme na přesné fyzické hranice
    snap_borderless_window_to_monitor(win, m);
    let _ = win.set_size(PhysicalSize::new(m.width, m.height));
    if let (Ok(outer), Ok(inner)) = (win.outer_position(), win.inner_position()) {
        let dx = inner.x - outer.x;
        let dy = inner.y - outer.y;
        let _ = win.set_position(PhysicalPosition::new(m.x - dx, m.y - dy));
    } else {
        let _ = win.set_position(PhysicalPosition::new(m.x, m.y));
    }
}

fn start_capture_session_internal(
    app: &AppHandle,
    delay_ms: u64,
    video_mode_enabled: bool,
    video_settings: VideoRecordingSettings,
) -> Result<(), String> {
    {
        let state = app.state::<AppCaptureState>();
        if let Ok(mut scroll_slot) = state.scroll_control.lock() {
            if let Some(ctrl) = scroll_slot.take() {
                ctrl.send_command(ScrollCommand::Cancel);
            }
        };
    }
    let _ = handle_video_control_command(app, VideoControlCommand::Cancel);
    close_video_windows(app);
    close_scroll_hud_window(app);
    close_all_capture_overlays(app);
    close_quick_action_window(app);

    let main_window = app.get_webview_window("main");
    let main_was_visible = main_window
        .as_ref()
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);

    if let Some(ref w) = main_window {
        let _ = w.hide();
    }

    // Krátká pauza na čisté skrytí okna SnipMark + volitelné zpoždění
    thread::sleep(Duration::from_millis(120 + delay_ms));

    let raw_monitors =
        Monitor::all().map_err(|e| format!("Nepodařilo se načíst připojené monitory: {e}"))?;
    if raw_monitors.is_empty() {
        if main_was_visible {
            restore_main_window(app);
        }
        return Err("Nebyl nalezen žádný aktivní monitor.".to_string());
    }

    let mut stored_monitors: Vec<StoredMonitor> = Vec::with_capacity(raw_monitors.len());
    let mut monitor_infos: Vec<MonitorInfo> = Vec::with_capacity(raw_monitors.len());

    for (idx, m) in raw_monitors.into_iter().enumerate() {
        let id = m.id().unwrap_or(idx as u32);
        let x = m.x().unwrap_or(0);
        let y = m.y().unwrap_or(0);
        let is_primary = m.is_primary().unwrap_or(idx == 0);
        let raw_name = m.name().unwrap_or_else(|_| format!("Monitor {}", idx + 1));

        let rgba_img = match m.capture_image() {
            Ok(img) => img,
            Err(_) => continue,
        };
        let width = rgba_img.width();
        let height = rgba_img.height();
        let rgba_raw = rgba_img.into_raw();

        // JPEG pro okamžité vykreslení celoobrazovkového pozadí přes 1–3 monitory; bezztrátové RGBA držíme v paměti
        let backdrop_data_url = match encode_rgba_to_jpeg(&rgba_raw, width, height, 90) {
            Ok(jpg) => format!("data:image/jpeg;base64,{}", STANDARD.encode(&jpg)),
            Err(_) => {
                let png = encode_rgba_to_png(&rgba_raw, width, height)?;
                format!("data:image/png;base64,{}", STANDARD.encode(&png))
            }
        };

        let info = MonitorInfo {
            id,
            index: idx + 1,
            name: if raw_name.trim().is_empty() {
                format!("Monitor {}", idx + 1)
            } else {
                raw_name
            },
            x,
            y,
            width,
            height,
            is_primary,
        };

        monitor_infos.push(info.clone());
        stored_monitors.push(StoredMonitor {
            info,
            rgba: rgba_raw,
            backdrop_data_url,
        });
    }

    if stored_monitors.is_empty() {
        if main_was_visible {
            restore_main_window(app);
        }
        return Err("Nepodařilo se zachytit obraz žádného monitoru.".to_string());
    }

    // Získání seznamu všech otevřených (neminimalizovaných) oken aplikací
    let mut window_infos: Vec<WindowInfo> = Vec::new();
    if let Ok(all_windows) = Window::all() {
        for w in all_windows {
            if w.is_minimized().unwrap_or(true) {
                continue;
            }
            let width = w.width().unwrap_or(0);
            let height = w.height().unwrap_or(0);
            if width < 80 || height < 60 {
                continue;
            }
            let title = w.title().unwrap_or_default();
            let app_name = w.app_name().unwrap_or_default();
            if is_ignorable_system_window(&title, &app_name) {
                continue;
            }
            let x = w.x().unwrap_or(0);
            let y = w.y().unwrap_or(0);
            let id = w.id().unwrap_or(0);
            let monitor_id = find_monitor_for_rect(&monitor_infos, x, y, width, height);

            window_infos.push(WindowInfo {
                id,
                title,
                app_name: if app_name.trim().is_empty() {
                    "Aplikace".to_string()
                } else {
                    app_name
                },
                x,
                y,
                width,
                height,
                monitor_id,
            });
        }
    }

    let infos_for_spawn = monitor_infos.clone();
    {
        let state = app.state::<AppCaptureState>();
        if let Ok(mut session) = state.session.lock() {
            *session = Some(CaptureSession {
                monitors: stored_monitors,
                windows: window_infos,
                main_was_visible,
                active_mode: "region".to_string(),
                scroll_window_enabled: false,
                video_mode_enabled,
                video_settings,
            });
        };
    }

    // Otevřeme bezrámečkové zamrzlé overlay okno současně na KAŽDÉM připojeném monitoru
    let mut primary_win = None;
    for m in &infos_for_spawn {
        let label = format!("capture-overlay-{}", m.id);
        let url = format!("index.html?mode=capture-overlay&monitorId={}", m.id);
        let builder = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(url.into()))
            .title("SnipMark Overlay")
            .decorations(false)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .visible(false);

        if let Ok(win) = builder.build() {
            position_fullscreen_overlay_window(&win, m);
            if m.is_primary || primary_win.is_none() {
                primary_win = Some(win);
            }
        }
    }

    if let Some(win) = primary_win {
        let _ = win.set_focus();
    }

    Ok(())
}

#[tauri::command]
async fn start_capture_session(app: AppHandle, delay_ms: Option<u64>) -> Result<(), String> {
    let delay = delay_ms.unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || {
        start_capture_session_internal(&app, delay, false, VideoRecordingSettings::default())
    })
    .await
    .map_err(|e| format!("Chyba vlákna snímání: {e}"))?
}

#[tauri::command]
async fn start_video_capture_session(
    app: AppHandle,
    settings: VideoRecordingSettings,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        start_capture_session_internal(&app, 0, true, settings)
    })
    .await
    .map_err(|e| format!("Chyba vlákna spuštění video výběru: {e}"))?
}

#[tauri::command]
async fn get_overlay_init_data(
    state: State<'_, AppCaptureState>,
    monitor_id: u32,
) -> Result<OverlayInitData, String> {
    let guard = state
        .session
        .lock()
        .map_err(|_| "Nepodařilo se uzamknout relaci snímání.".to_string())?;
    let session = guard
        .as_ref()
        .ok_or_else(|| "Relace snímání není aktivní.".to_string())?;

    let target = session
        .monitors
        .iter()
        .find(|m| m.info.id == monitor_id)
        .or_else(|| session.monitors.first())
        .ok_or_else(|| "Monitor nebyl v relaci nalezen.".to_string())?;

    let monitors: Vec<MonitorInfo> = session.monitors.iter().map(|m| m.info.clone()).collect();

    Ok(OverlayInitData {
        monitor: target.info.clone(),
        backdrop_data_url: target.backdrop_data_url.clone(),
        monitors,
        windows: session.windows.clone(),
        initial_mode: session.active_mode.clone(),
        scroll_window_enabled: session.scroll_window_enabled,
        video_mode_enabled: session.video_mode_enabled,
        video_settings: session.video_settings.clone(),
    })
}

#[tauri::command]
async fn set_overlay_mode(
    app: AppHandle,
    state: State<'_, AppCaptureState>,
    mode: String,
) -> Result<(), String> {
    if let Ok(mut guard) = state.session.lock() {
        if let Some(ref mut session) = *guard {
            session.active_mode = mode.clone();
        }
    }
    let _ = app.emit("snipmark://overlay-mode", mode);
    Ok(())
}

#[tauri::command]
async fn set_overlay_scroll_mode(
    app: AppHandle,
    state: State<'_, AppCaptureState>,
    enabled: bool,
) -> Result<(), String> {
    if let Ok(mut guard) = state.session.lock() {
        if let Some(ref mut session) = *guard {
            session.scroll_window_enabled = enabled;
            if enabled {
                session.video_mode_enabled = false;
            }
        }
    }
    let _ = app.emit("snipmark://overlay-scroll-mode", enabled);
    Ok(())
}

#[tauri::command]
async fn set_overlay_video_mode(
    app: AppHandle,
    state: State<'_, AppCaptureState>,
    enabled: bool,
) -> Result<(), String> {
    if let Ok(mut guard) = state.session.lock() {
        if let Some(ref mut session) = *guard {
            session.video_mode_enabled = enabled;
            if enabled {
                session.scroll_window_enabled = false;
            }
        }
    }
    let _ = app.emit("snipmark://overlay-video-mode", enabled);
    Ok(())
}

#[tauri::command]
async fn set_overlay_video_settings(
    app: AppHandle,
    state: State<'_, AppCaptureState>,
    settings: VideoRecordingSettings,
) -> Result<(), String> {
    if let Ok(mut guard) = state.session.lock() {
        if let Some(ref mut session) = *guard {
            session.video_settings = settings.clone();
        }
    }
    let _ = app.emit("snipmark://overlay-video-settings", settings);
    Ok(())
}

#[tauri::command]
async fn focus_overlay_monitor(app: AppHandle, monitor_id: u32) -> Result<(), String> {
    let label = format!("capture-overlay-{monitor_id}");
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.set_focus();
    }
    let _ = app.emit("snipmark://overlay-active-monitor", monitor_id);
    Ok(())
}

#[tauri::command]
async fn cancel_capture_session(app: AppHandle) -> Result<(), String> {
    let main_was_visible = {
        let state = app.state::<AppCaptureState>();
        let mut guard = state
            .session
            .lock()
            .map_err(|_| "Nepodařilo se uzamknout relaci snímání.".to_string())?;
        let was_visible = guard.as_ref().map(|s| s.main_was_visible).unwrap_or(false);
        *guard = None;
        was_visible
    };

    close_all_capture_overlays(&app);
    if main_was_visible {
        restore_main_window(&app);
    }
    Ok(())
}

#[tauri::command]
async fn commit_region_capture(
    app: AppHandle,
    monitor_id: u32,
    region: RegionRatio,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (rgba, width, height, monitor_info, main_was_visible) = {
            let state = app.state::<AppCaptureState>();
            let guard = state
                .session
                .lock()
                .map_err(|_| "Nepodařilo se uzamknout relaci snímání.".to_string())?;
            let session = guard
                .as_ref()
                .ok_or_else(|| "Relace snímání již byla ukončena.".to_string())?;
            let mon = session
                .monitors
                .iter()
                .find(|m| m.info.id == monitor_id)
                .ok_or_else(|| "Vybraný monitor nebyl nalezen.".to_string())?;

            let rx = region.x.clamp(0.0, 1.0);
            let ry = region.y.clamp(0.0, 1.0);
            let rw = region.width.clamp(0.0, 1.0 - rx);
            let rh = region.height.clamp(0.0, 1.0 - ry);

            let crop_x = (rx * (mon.info.width as f64)).round() as u32;
            let crop_y = (ry * (mon.info.height as f64)).round() as u32;
            let crop_w = ((rw * (mon.info.width as f64)).round() as u32).max(2);
            let crop_h = ((rh * (mon.info.height as f64)).round() as u32).max(2);

            let (cropped, cw, ch) = crop_rgba_buffer(
                &mon.rgba,
                mon.info.width,
                mon.info.height,
                crop_x,
                crop_y,
                crop_w,
                crop_h,
            );
            (cropped, cw, ch, mon.info.clone(), session.main_was_visible)
        };

        let title = format!("Výřez oblasti · Monitor {}", monitor_info.index);
        finalize_and_show_action_popup(
            &app,
            rgba,
            width,
            height,
            title,
            monitor_info.name.clone(),
            Some(monitor_info),
            main_was_visible,
            None,
        )
    })
    .await
    .map_err(|e| format!("Chyba vlákna ořezu: {e}"))?
}

#[tauri::command]
async fn commit_monitor_capture(app: AppHandle, monitor_id: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let (rgba, width, height, monitor_info, main_was_visible) = {
            let state = app.state::<AppCaptureState>();
            let guard = state
                .session
                .lock()
                .map_err(|_| "Nepodařilo se uzamknout relaci snímání.".to_string())?;
            let session = guard
                .as_ref()
                .ok_or_else(|| "Relace snímání již byla ukončena.".to_string())?;
            let mon = session
                .monitors
                .iter()
                .find(|m| m.info.id == monitor_id)
                .ok_or_else(|| "Vybraný monitor nebyl nalezen.".to_string())?;

            (
                mon.rgba.clone(),
                mon.info.width,
                mon.info.height,
                mon.info.clone(),
                session.main_was_visible,
            )
        };

        let title = format!("Monitor {} ({}×{})", monitor_info.index, width, height);
        finalize_and_show_action_popup(
            &app,
            rgba,
            width,
            height,
            title,
            monitor_info.name.clone(),
            Some(monitor_info),
            main_was_visible,
            None,
        )
    })
    .await
    .map_err(|e| format!("Chyba zachycení monitoru: {e}"))?
}

#[tauri::command]
async fn commit_window_capture(app: AppHandle, window_id: u32) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        // Získáme metadata okna i fallback výřez z uloženého monitoru
        let (win_meta, fallback_crop, target_monitor, main_was_visible) = {
            let state = app.state::<AppCaptureState>();
            let guard = state
                .session
                .lock()
                .map_err(|_| "Nepodařilo se uzamknout relaci snímání.".to_string())?;
            let session = guard
                .as_ref()
                .ok_or_else(|| "Relace snímání již byla ukončena.".to_string())?;

            let win_info = session
                .windows
                .iter()
                .find(|w| w.id == window_id)
                .cloned()
                .ok_or_else(|| "Vybrané okno nebylo nalezeno.".to_string())?;

            let mon = win_info
                .monitor_id
                .and_then(|mid| session.monitors.iter().find(|m| m.info.id == mid))
                .or_else(|| session.monitors.first());

            let fallback = mon.map(|m| {
                let rel_x = (win_info.x - m.info.x).max(0) as u32;
                let rel_y = (win_info.y - m.info.y).max(0) as u32;
                crop_rgba_buffer(
                    &m.rgba,
                    m.info.width,
                    m.info.height,
                    rel_x,
                    rel_y,
                    win_info.width,
                    win_info.height,
                )
            });

            (
                win_info,
                fallback,
                mon.map(|m| m.info.clone()),
                session.main_was_visible,
            )
        };

        // Nejprve zkusíme nativní pixel-perfect zachycení konkrétního okna přes xcap::Window
        let direct_capture = Window::all()
            .ok()
            .and_then(|list| list.into_iter().find(|w| w.id().ok() == Some(window_id)))
            .and_then(|w| w.capture_image().ok())
            .filter(|img| img.width() >= 16 && img.height() >= 16);

        let (rgba, width, height) = if let Some(img) = direct_capture {
            let w = img.width();
            let h = img.height();
            (img.into_raw(), w, h)
        } else if let Some(fb) = fallback_crop {
            fb
        } else {
            return Err("Vybrané okno se nepodařilo zachytit.".to_string());
        };

        let short_title = if win_meta.title.chars().count() > 36 {
            let trimmed: String = win_meta.title.chars().take(36).collect();
            format!("{}…", trimmed)
        } else {
            win_meta.title.clone()
        };
        let title = format!("{} · {}", win_meta.app_name, short_title);

        finalize_and_show_action_popup(
            &app,
            rgba,
            width,
            height,
            title,
            win_meta.app_name,
            target_monitor,
            main_was_visible,
            None,
        )
    })
    .await
    .map_err(|e| format!("Chyba zachycení okna: {e}"))?
}

#[tauri::command]
async fn start_scrolling_window_capture(app: AppHandle, window_id: u32) -> Result<(), String> {
    let (win_meta, target_monitor, main_was_visible) = {
        let state = app.state::<AppCaptureState>();
        let guard = state
            .session
            .lock()
            .map_err(|_| "Nepodařilo se uzamknout relaci snímání.".to_string())?;
        let session = guard
            .as_ref()
            .ok_or_else(|| "Relace snímání již byla ukončena.".to_string())?;

        let win_info = session
            .windows
            .iter()
            .find(|w| w.id == window_id)
            .cloned()
            .ok_or_else(|| "Vybrané okno nebylo nalezeno.".to_string())?;

        let mon = win_info
            .monitor_id
            .and_then(|mid| session.monitors.iter().find(|m| m.info.id == mid))
            .or_else(|| session.monitors.first())
            .map(|m| m.info.clone());

        (win_info, mon, session.main_was_visible)
    };

    run_scrolling_capture_workflow(app, win_meta, target_monitor, main_was_visible)
}

#[tauri::command]
async fn get_scroll_capture_status(
    state: State<'_, AppCaptureState>,
) -> Result<ScrollCaptureStatusPayload, String> {
    let guard = state
        .scroll_control
        .lock()
        .map_err(|_| "Nepodařilo se načíst stav rolujícího snímání.".to_string())?;
    let control = guard
        .as_ref()
        .ok_or_else(|| "Rolující snímání není aktivní.".to_string())?;
    Ok(control.current_status())
}

#[tauri::command]
async fn control_scroll_capture(
    state: State<'_, AppCaptureState>,
    action: String,
) -> Result<(), String> {
    let cmd = match action.as_str() {
        "continue" => ScrollCommand::Continue,
        "finish" => ScrollCommand::Finish,
        "cancel" => ScrollCommand::Cancel,
        _ => return Err("Neznámý příkaz pro rolující snímání.".to_string()),
    };

    let guard = state
        .scroll_control
        .lock()
        .map_err(|_| "Nepodařilo se uzamknout řízení rolování.".to_string())?;
    if let Some(control) = guard.as_ref() {
        control.send_command(cmd);
    }
    Ok(())
}

#[tauri::command]
async fn check_desktop_ffmpeg(app: AppHandle) -> Result<DesktopFfmpegCheck, String> {
    tauri::async_runtime::spawn_blocking(move || check_desktop_ffmpeg_info(&app))
        .await
        .map_err(|e| format!("Chyba kontroly FFmpeg: {e}"))
}

#[tauri::command]
async fn start_desktop_video_region(
    app: AppHandle,
    monitor_id: u32,
    region: RegionRatio,
    settings: VideoRecordingSettings,
) -> Result<(), String> {
    let (target, main_was_visible) = {
        let state = app.state::<AppCaptureState>();
        let mut guard = state
            .session
            .lock()
            .map_err(|_| "Nepodařilo se uzamknout relaci snímání.".to_string())?;
        let session = guard
            .as_ref()
            .ok_or_else(|| "Relace snímání již byla ukončena.".to_string())?;
        let mon = session
            .monitors
            .iter()
            .find(|m| m.info.id == monitor_id)
            .ok_or_else(|| "Vybraný monitor nebyl nalezen.".to_string())?;

        let rx = region.x.clamp(0.0, 1.0);
        let ry = region.y.clamp(0.0, 1.0);
        let rw = region.width.clamp(0.0, 1.0 - rx);
        let rh = region.height.clamp(0.0, 1.0 - ry);

        let mon_w = mon.info.width.max(16);
        let mon_h = mon.info.height.max(16);
        let rel_x = ((rx * (mon_w as f64)).round() as u32).min(mon_w.saturating_sub(16));
        let rel_y = ((ry * (mon_h as f64)).round() as u32).min(mon_h.saturating_sub(16));
        let max_w = mon_w.saturating_sub(rel_x).max(16);
        let max_h = mon_h.saturating_sub(rel_y).max(16);
        let cap_x = mon.info.x + (rel_x as i32);
        let cap_y = mon.info.y + (rel_y as i32);
        let cap_w = ((rw * (mon_w as f64)).round() as u32).clamp(16, max_w);
        let cap_h = ((rh * (mon_h as f64)).round() as u32).clamp(16, max_h);

        let target = VideoCaptureTarget {
            x: cap_x,
            y: cap_y,
            width: cap_w,
            height: cap_h,
            title: format!("Video oblasti · Monitor {}", mon.info.index),
            monitor: mon.info.clone(),
        };
        let was_vis = session.main_was_visible;
        *guard = None;
        (target, was_vis)
    };

    start_video_recording_workflow(app, target, settings, main_was_visible)
}

#[tauri::command]
async fn start_desktop_video_monitor(
    app: AppHandle,
    monitor_id: u32,
    settings: VideoRecordingSettings,
) -> Result<(), String> {
    let (target, main_was_visible) = {
        let state = app.state::<AppCaptureState>();
        let mut guard = state
            .session
            .lock()
            .map_err(|_| "Nepodařilo se uzamknout relaci snímání.".to_string())?;
        let session = guard
            .as_ref()
            .ok_or_else(|| "Relace snímání již byla ukončena.".to_string())?;
        let mon = session
            .monitors
            .iter()
            .find(|m| m.info.id == monitor_id)
            .ok_or_else(|| "Vybraný monitor nebyl nalezen.".to_string())?;

        let target = VideoCaptureTarget {
            x: mon.info.x,
            y: mon.info.y,
            width: mon.info.width,
            height: mon.info.height,
            title: format!("Video · Monitor {} ({}×{})", mon.info.index, mon.info.width, mon.info.height),
            monitor: mon.info.clone(),
        };
        let was_vis = session.main_was_visible;
        *guard = None;
        (target, was_vis)
    };

    start_video_recording_workflow(app, target, settings, main_was_visible)
}

#[tauri::command]
async fn start_desktop_video_window(
    app: AppHandle,
    window_id: u32,
    settings: VideoRecordingSettings,
) -> Result<(), String> {
    let (target, main_was_visible) = {
        let state = app.state::<AppCaptureState>();
        let mut guard = state
            .session
            .lock()
            .map_err(|_| "Nepodařilo se uzamknout relaci snímání.".to_string())?;
        let session = guard
            .as_ref()
            .ok_or_else(|| "Relace snímání již byla ukončena.".to_string())?;
        let win_info = session
            .windows
            .iter()
            .find(|w| w.id == window_id)
            .cloned()
            .ok_or_else(|| "Vybrané okno nebylo nalezeno.".to_string())?;
        let mon = win_info
            .monitor_id
            .and_then(|mid| session.monitors.iter().find(|m| m.info.id == mid))
            .or_else(|| session.monitors.first())
            .ok_or_else(|| "Monitor okna nebyl nalezen.".to_string())?;

        let cap_x = win_info.x.max(mon.info.x);
        let cap_y = win_info.y.max(mon.info.y);
        let max_w = ((mon.info.x + (mon.info.width as i32)) - cap_x).max(16) as u32;
        let max_h = ((mon.info.y + (mon.info.height as i32)) - cap_y).max(16) as u32;
        let cap_w = win_info.width.min(max_w).max(16);
        let cap_h = win_info.height.min(max_h).max(16);

        let target = VideoCaptureTarget {
            x: cap_x,
            y: cap_y,
            width: cap_w,
            height: cap_h,
            title: format!("Video · {}", win_info.app_name),
            monitor: mon.info.clone(),
        };
        let was_vis = session.main_was_visible;
        *guard = None;
        (target, was_vis)
    };

    start_video_recording_workflow(app, target, settings, main_was_visible)
}

#[tauri::command]
async fn get_desktop_video_status(app: AppHandle) -> Result<DesktopVideoStatus, String> {
    Ok(get_current_video_status(&app))
}

#[tauri::command]
async fn control_desktop_video(app: AppHandle, action: String) -> Result<(), String> {
    let cmd = match action.as_str() {
        "pause" => VideoControlCommand::Pause,
        "resume" => VideoControlCommand::Resume,
        "stop" => VideoControlCommand::Stop,
        "cancel" => VideoControlCommand::Cancel,
        "toggle-mic" => VideoControlCommand::ToggleMic,
        "toggle-system-audio" => VideoControlCommand::ToggleSystemAudio,
        "toggle-live-draw" => VideoControlCommand::ToggleLiveDraw,
        _ => return Err("Neznámý příkaz pro nahrávání videa.".to_string()),
    };
    handle_video_control_command(&app, cmd)
}

#[tauri::command]
async fn export_desktop_video(
    app: AppHandle,
    request: DesktopVideoExportRequest,
) -> Result<DesktopVideoExportResult, String> {
    tauri::async_runtime::spawn_blocking(move || export_desktop_video_internal(&app, request))
        .await
        .map_err(|e| format!("Chyba vlákna exportu videa: {e}"))?
}

#[tauri::command]
async fn discard_desktop_video(file_path: String) -> Result<(), String> {
    discard_desktop_video_file(&file_path);
    Ok(())
}

#[tauri::command]
async fn take_pending_desktop_video(
    app: AppHandle,
) -> Result<Option<DesktopVideoReadyPayload>, String> {
    Ok(take_pending_video_ready(&app))
}

#[tauri::command]
async fn get_pending_capture_summary(
    state: State<'_, AppCaptureState>,
) -> Result<QuickActionSummary, String> {
    let guard = state
        .pending_capture
        .lock()
        .map_err(|_| "Nepodařilo se načíst náhled výstřižku.".to_string())?;
    let pending = guard
        .as_ref()
        .ok_or_else(|| "Žádný čekající výstřižek není k dispozici.".to_string())?;

    Ok(QuickActionSummary {
        preview_data_url: pending.preview_data_url.clone(),
        width: pending.width,
        height: pending.height,
        title: pending.title.clone(),
        notice: pending.notice.clone(),
    })
}

#[tauri::command]
async fn complete_capture_action(app: AppHandle, action: String) -> Result<(), String> {
    close_quick_action_window(&app);

    let pending = {
        let state = app.state::<AppCaptureState>();
        let mut guard = state
            .pending_capture
            .lock()
            .map_err(|_| "Nepodařilo se načíst výstřižek.".to_string())?;
        guard.take()
    };

    let Some(capture) = pending else {
        return Ok(());
    };

    match action.as_str() {
        "copy" => {
            tauri::async_runtime::spawn_blocking(move || {
                let mut clipboard = Clipboard::new()
                    .map_err(|e| format!("Nepodařilo se otevřít schránku Windows: {e}"))?;
                let img = ImageData {
                    width: capture.width as usize,
                    height: capture.height as usize,
                    bytes: Cow::Owned(capture.rgba),
                };
                clipboard
                    .set_image(img)
                    .map_err(|e| format!("Kopírování do schránky selhalo: {e}"))?;
                Ok::<(), String>(())
            })
            .await
            .map_err(|e| format!("Chyba vlákna schránky: {e}"))??;
        }
        "edit" => {
            let full_data_url = format!("data:image/png;base64,{}", STANDARD.encode(&capture.png_bytes));
            let payload = CaptureResult {
                data_url: full_data_url,
                width: capture.width,
                height: capture.height,
                monitor_name: capture.source_monitor_name,
                title: capture.title,
            };
            restore_main_window(&app);
            let _ = app.emit("snipmark://capture-ready", payload);
        }
        "save" => {
            tauri::async_runtime::spawn_blocking(move || {
                let ts = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let default_name = format!("snipmark-{ts}.png");

                let path = FileDialog::new()
                    .set_title("Uložit výstřižek SnipMark")
                    .set_file_name(&default_name)
                    .add_filter("PNG obrázek", &["png"])
                    .add_filter("JPEG obrázek", &["jpg", "jpeg"])
                    .save_file();

                if let Some(target_path) = path {
                    let is_jpg = target_path
                        .extension()
                        .and_then(|e| e.to_str())
                        .map(|ext| {
                            ext.eq_ignore_ascii_case("jpg") || ext.eq_ignore_ascii_case("jpeg")
                        })
                        .unwrap_or(false);

                    let bytes = if is_jpg {
                        encode_rgba_to_jpeg(&capture.rgba, capture.width, capture.height, 92)?
                    } else {
                        capture.png_bytes
                    };

                    fs::write(&target_path, bytes)
                        .map_err(|e| format!("Nepodařilo se uložit soubor na disk: {e}"))?;
                }
                Ok::<(), String>(())
            })
            .await
            .map_err(|e| format!("Chyba ukládání souboru: {e}"))??;
        }
        _ => {
            if capture.main_was_visible {
                restore_main_window(&app);
            }
        }
    }

    Ok(())
}

fn trigger_background_capture_session(app: AppHandle) {
    thread::spawn(move || {
        if let Err(err) =
            start_capture_session_internal(&app, 0, false, VideoRecordingSettings::default())
        {
            eprintln!("Spuštění relace snímání selhalo: {err}");
        }
    });
}

fn trigger_background_video_session(app: AppHandle) {
    thread::spawn(move || {
        if let Err(err) =
            start_capture_session_internal(&app, 0, true, VideoRecordingSettings::default())
        {
            eprintln!("Spuštění relace nahrávání videa selhalo: {err}");
        }
    });
}

#[tauri::command]
fn get_app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
async fn check_for_update(
    app: AppHandle,
    state: State<'_, AppUpdateState>,
) -> Result<UpdateCheckResult, String> {
    let current_version = app.package_info().version.to_string();
    let has_updater_config = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);

    if !has_updater_config {
        if let Ok(mut guard) = state.pending_update.lock() {
            *guard = None;
        }
        return Ok(UpdateCheckResult {
            status: "unconfigured".to_string(),
            current_version,
            version: None,
            date: None,
            notes: None,
            message: Some(
                "Automatické aktualizace ještě nejsou v tomto sestavení aktivovány (chybí podpisový klíč v GitHub Actions)."
                    .to_string(),
            ),
        });
    }

    let updater = app
        .updater()
        .map_err(|e| format!("Nepodařilo se inicializovat aktualizátor: {e}"))?;

    match updater.check().await {
        Ok(Some(update)) => {
            let version = update.version.clone();
            let date = update.date.map(|d| d.to_string());
            let notes = update.body.clone();
            if let Ok(mut guard) = state.pending_update.lock() {
                *guard = Some(update);
            }
            Ok(UpdateCheckResult {
                status: "available".to_string(),
                current_version,
                version: Some(version),
                date,
                notes,
                message: None,
            })
        }
        Ok(None) => {
            if let Ok(mut guard) = state.pending_update.lock() {
                *guard = None;
            }
            Ok(UpdateCheckResult {
                status: "up-to-date".to_string(),
                current_version,
                version: None,
                date: None,
                notes: None,
                message: Some("Používáte nejnovější verzi aplikace SnipMark.".to_string()),
            })
        }
        Err(e) => {
            if let Ok(mut guard) = state.pending_update.lock() {
                *guard = None;
            }
            Err(format!("Nepodařilo se zkontrolovat aktualizace: {e}"))
        }
    }
}

#[tauri::command]
async fn download_and_install_update(
    app: AppHandle,
    state: State<'_, AppUpdateState>,
) -> Result<(), String> {
    let update = {
        let mut guard = state
            .pending_update
            .lock()
            .map_err(|_| "Nepodařilo se uzamknout stav aktualizace.".to_string())?;
        guard.take()
    };

    let Some(update) = update else {
        return Err("Není připravena žádná aktualizace ke stažení. Zkontrolujte aktualizace znovu.".to_string());
    };

    let _ = app.emit(
        "snipmark://update-progress",
        UpdateProgressPayload {
            phase: "downloading".to_string(),
            downloaded: 0,
            total: None,
            percent: Some(0.0),
        },
    );

    let app_for_progress = app.clone();
    let app_for_finish = app.clone();
    let mut downloaded: u64 = 0;

    update
        .download_and_install(
            move |chunk_length, content_length| {
                downloaded = downloaded.saturating_add(chunk_length as u64);
                let percent = content_length
                    .filter(|t| *t > 0)
                    .map(|total| ((downloaded as f64 / total as f64) * 100.0).min(100.0));
                let _ = app_for_progress.emit(
                    "snipmark://update-progress",
                    UpdateProgressPayload {
                        phase: "downloading".to_string(),
                        downloaded,
                        total: content_length,
                        percent,
                    },
                );
            },
            move || {
                let _ = app_for_finish.emit(
                    "snipmark://update-progress",
                    UpdateProgressPayload {
                        phase: "installing".to_string(),
                        downloaded,
                        total: Some(downloaded),
                        percent: Some(100.0),
                    },
                );
            },
        )
        .await
        .map_err(|e| format!("Stažení nebo instalace aktualizace selhala: {e}"))?;

    app.restart();
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(AppCaptureState::default())
        .manage(AppVideoState::default())
        .manage(AppUpdateState::default())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            start_capture_session,
            start_video_capture_session,
            get_overlay_init_data,
            set_overlay_mode,
            set_overlay_scroll_mode,
            set_overlay_video_mode,
            set_overlay_video_settings,
            focus_overlay_monitor,
            cancel_capture_session,
            commit_region_capture,
            commit_monitor_capture,
            commit_window_capture,
            start_scrolling_window_capture,
            get_scroll_capture_status,
            control_scroll_capture,
            check_desktop_ffmpeg,
            start_desktop_video_region,
            start_desktop_video_monitor,
            start_desktop_video_window,
            get_desktop_video_status,
            control_desktop_video,
            export_desktop_video,
            discard_desktop_video,
            take_pending_desktop_video,
            get_pending_capture_summary,
            complete_capture_action,
            get_app_version,
            check_for_update,
            download_and_install_update
        ])
        .setup(|app| {
            let capture_item = MenuItem::with_id(
                app,
                "capture",
                "Nový výstřižek (Ctrl+Shift+S)",
                true,
                None::<&str>,
            )?;
            let video_item = MenuItem::with_id(
                app,
                "video",
                "Nahrát video (Ctrl+Shift+R)",
                true,
                None::<&str>,
            )?;
            let show_item = MenuItem::with_id(app, "show", "Otevřít SnipMark", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Ukončit", true, None::<&str>)?;

            let tray_menu = MenuBuilder::new(app)
                .item(&capture_item)
                .item(&video_item)
                .item(&show_item)
                .separator()
                .item(&quit_item)
                .build()?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&tray_menu)
                .tooltip("SnipMark — Ctrl+Shift+S výstřižek · Ctrl+Shift+R video")
                .show_menu_on_left_click(true)
                .on_menu_event(|app_handle, event| match event.id.as_ref() {
                    "capture" => trigger_background_capture_session(app_handle.clone()),
                    "video" => trigger_background_video_session(app_handle.clone()),
                    "show" => restore_main_window(app_handle),
                    "quit" => app_handle.exit(0),
                    _ => {}
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }

            let _tray = tray_builder.build(app)?;

            let shortcut_snip = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyS);
            if let Err(err) =
                app.global_shortcut()
                    .on_shortcut(shortcut_snip, |app_handle, _shortcut, event| {
                        if event.state() == ShortcutState::Pressed {
                            trigger_background_capture_session(app_handle.clone());
                        }
                    })
            {
                eprintln!("Globální zkratku Ctrl+Shift+S se nepodařilo zaregistrovat: {err}");
            }

            let shortcut_video = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyR);
            if let Err(err) =
                app.global_shortcut()
                    .on_shortcut(shortcut_video, |app_handle, _shortcut, event| {
                        if event.state() == ShortcutState::Pressed {
                            trigger_background_video_session(app_handle.clone());
                        }
                    })
            {
                eprintln!("Globální zkratku Ctrl+Shift+R se nepodařilo zaregistrovat: {err}");
            }

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Chyba při spuštění desktopové aplikace SnipMark");
}
