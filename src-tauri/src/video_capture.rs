use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
};

use crate::{close_all_capture_overlays, restore_main_window, MonitorInfo};

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoRecordingSettings {
    pub fps: u32,
    pub audio_mode: String, // "none" | "mic" | "system" | "both"
    pub countdown_seconds: u32,
    pub highlight_clicks: bool,
    pub show_keystrokes: bool,
    pub enable_webcam_pip: bool,
    pub webcam_corner: String,
    pub enable_live_annotations: bool,
}

impl Default for VideoRecordingSettings {
    fn default() -> Self {
        Self {
            fps: 15,
            audio_mode: "none".to_string(),
            countdown_seconds: 3,
            highlight_clicks: true,
            show_keystrokes: true,
            enable_webcam_pip: false,
            webcam_corner: "bottom-right".to_string(),
            enable_live_annotations: true,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoBlurRegionDto {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub blur_radius: f64,
    pub mode: String, // "gaussian" | "pixelate"
    pub start_time: f64,
    pub end_time: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopVideoExportRequest {
    pub input_path: String,
    pub format: String, // "mp4" | "webm" | "gif"
    pub trim_start: f64,
    pub trim_end: f64,
    pub fps: u32,
    pub mute_audio: bool,
    pub blur_regions: Vec<VideoBlurRegionDto>,
    pub suggested_name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopVideoExportResult {
    pub saved_path: Option<String>,
    pub cancelled: bool,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopFfmpegCheck {
    pub available: bool,
    pub path: Option<String>,
    pub audio_devices: Vec<String>,
    pub has_system_loopback: bool,
    pub system_loopback_device: Option<String>,
    pub default_mic_device: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopVideoStatus {
    pub phase: String, // "idle" | "countdown" | "recording" | "paused" | "finalizing" | "error"
    pub countdown_remaining: u32,
    pub elapsed_ms: u64,
    pub fps: u32,
    pub width: u32,
    pub height: u32,
    pub file_size_bytes: u64,
    pub mic_enabled: bool,
    pub system_audio_enabled: bool,
    pub highlight_clicks: bool,
    pub show_keystrokes: bool,
    pub enable_webcam_pip: bool,
    pub webcam_corner: String,
    pub live_draw_mode: bool,
    pub source_title: String,
    pub capture_x: i32,
    pub capture_y: i32,
    pub monitor_x: i32,
    pub monitor_y: i32,
    pub monitor_width: u32,
    pub monitor_height: u32,
    pub message: Option<String>,
}

impl Default for DesktopVideoStatus {
    fn default() -> Self {
        Self {
            phase: "idle".to_string(),
            countdown_remaining: 0,
            elapsed_ms: 0,
            fps: 15,
            width: 1280,
            height: 720,
            file_size_bytes: 0,
            mic_enabled: false,
            system_audio_enabled: false,
            highlight_clicks: true,
            show_keystrokes: true,
            enable_webcam_pip: false,
            webcam_corner: "bottom-right".to_string(),
            live_draw_mode: false,
            source_title: String::new(),
            capture_x: 0,
            capture_y: 0,
            monitor_x: 0,
            monitor_y: 0,
            monitor_width: 1920,
            monitor_height: 1080,
            message: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopVideoReadyPayload {
    pub file_path: String,
    pub stream_url: String,
    pub title: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub duration_sec: f64,
    pub size_bytes: u64,
    pub has_audio: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopVideoInputFxEvent {
    kind: String, // "click" | "key"
    x: Option<i32>,
    y: Option<i32>,
    button: Option<String>,
    label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopVideoExportProgress {
    percent: u32,
    stage: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoControlCommand {
    Pause,
    Resume,
    Stop,
    Cancel,
    ToggleMic,
    ToggleSystemAudio,
    ToggleLiveDraw,
}

#[derive(Debug, Clone)]
pub struct VideoCaptureTarget {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub title: String,
    pub monitor: MonitorInfo,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
enum DesktopCaptureBackend {
    DdaGrab { output_idx: u32 },
    GdiGrab,
}

struct ActiveVideoRecording {
    ffmpeg_path: PathBuf,
    temp_dir: PathBuf,
    target: VideoCaptureTarget,
    settings: VideoRecordingSettings,
    capture_backend: DesktopCaptureBackend,
    keep_fx_overlay_open: bool,
    mic_device: Option<String>,
    loopback_device: Option<String>,
    segments: Vec<PathBuf>,
    current_child: Option<Child>,
    started_segment_at: Option<Instant>,
    accumulated_ms: u64,
    main_was_visible: bool,
    status: DesktopVideoStatus,
    stop_flag: Arc<AtomicBool>,
    cancelled: bool,
    has_audio: bool,
}

struct LocalMediaServerState {
    port: u16,
    current_token: Arc<Mutex<String>>,
    current_file: Arc<Mutex<Option<PathBuf>>>,
}

#[derive(Default)]
pub struct AppVideoState {
    active: Mutex<Option<Arc<Mutex<ActiveVideoRecording>>>>,
    last_status: Mutex<DesktopVideoStatus>,
    last_video_dims: Mutex<(u32, u32)>,
    media_server: Mutex<Option<LocalMediaServerState>>,
}

fn new_silent_command(program: &Path) -> Command {
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Vyhledá binárku `ffmpeg` v přibalených zdrojích aplikace, v AppData nebo v systémovém PATH.
pub fn resolve_ffmpeg_path(app: &AppHandle) -> Option<PathBuf> {
    let binary_name = if cfg!(target_os = "windows") {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };

    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join(binary_name));
        candidates.push(res_dir.join("resources").join(binary_name));
        candidates.push(res_dir.join("bin").join(binary_name));
    }

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join(binary_name));
            candidates.push(exe_dir.join("resources").join(binary_name));
            candidates.push(exe_dir.join("bin").join(binary_name));
        }
    }

    if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local_app).join("SnipMark").join("bin").join(binary_name));
    }

    for path in candidates {
        if path.is_file() {
            return Some(path);
        }
    }

    // Zkouška systémového PATH
    let path_bin = PathBuf::from(binary_name);
    let ok = new_silent_command(&path_bin)
        .arg("-version")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);

    if ok {
        Some(path_bin)
    } else {
        None
    }
}

fn detect_dshow_audio_devices(ffmpeg_path: &Path) -> Vec<String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = ffmpeg_path;
        return Vec::new();
    }

    #[cfg(target_os = "windows")]
    {
        let output = match new_silent_command(ffmpeg_path)
            .args(["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"])
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
        {
            Ok(out) => out,
            Err(_) => return Vec::new(),
        };

        let stderr_text = String::from_utf8_lossy(&output.stderr);
        let mut devices: Vec<String> = Vec::new();
        let mut in_audio_section = false;

        for line in stderr_text.lines() {
            let trimmed = line.trim();
            if trimmed.contains("DirectShow audio devices") {
                in_audio_section = true;
                continue;
            }
            if trimmed.contains("DirectShow video devices") {
                in_audio_section = false;
                continue;
            }
            if trimmed.contains("Alternative name") {
                continue;
            }

            let is_audio_line = trimmed.contains("(audio)") || in_audio_section;
            if is_audio_line {
                if let Some(first_quote) = trimmed.find('"') {
                    let rest = &trimmed[first_quote + 1..];
                    if let Some(second_quote) = rest.find('"') {
                        let dev_name = rest[..second_quote].trim();
                        if !dev_name.is_empty() && !devices.iter().any(|d| d == dev_name) {
                            devices.push(dev_name.to_string());
                        }
                    }
                }
            }
        }

        devices
    }
}

fn classify_audio_devices(devices: &[String]) -> (Option<String>, Option<String>) {
    let loopback_keywords = [
        "stereo mix",
        "směšovač stereo",
        "smesovac stereo",
        "what u hear",
        "cable output",
        "virtual-audio",
        "loopback",
        "wave out mix",
    ];

    let mut loopback: Option<String> = None;
    let mut mic: Option<String> = None;

    for dev in devices {
        let lower = dev.to_lowercase();
        let is_loopback = loopback_keywords.iter().any(|kw| lower.contains(kw));
        if is_loopback {
            if loopback.is_none() {
                loopback = Some(dev.clone());
            }
        } else if mic.is_none() {
            mic = Some(dev.clone());
        }
    }

    (mic, loopback)
}

pub fn check_desktop_ffmpeg_info(app: &AppHandle) -> DesktopFfmpegCheck {
    let Some(ffmpeg_path) = resolve_ffmpeg_path(app) else {
        return DesktopFfmpegCheck {
            available: false,
            path: None,
            audio_devices: Vec::new(),
            has_system_loopback: false,
            system_loopback_device: None,
            default_mic_device: None,
        };
    };

    let audio_devices = detect_dshow_audio_devices(&ffmpeg_path);
    let (default_mic_device, system_loopback_device) = classify_audio_devices(&audio_devices);
    DesktopFfmpegCheck {
        available: true,
        path: Some(ffmpeg_path.to_string_lossy().to_string()),
        audio_devices,
        has_system_loopback: system_loopback_device.is_some(),
        system_loopback_device,
        default_mic_device,
    }
}

// =========================================================================
// Lokální HTTP byte-range media server (127.0.0.1) pro okamžité přehrávání
// a seekování velkých MP4 souborů přímo ve WebView2 bez načítání do RAM
// =========================================================================

fn serve_video_connection(
    mut stream: TcpStream,
    expected_token: &Arc<Mutex<String>>,
    current_file: &Arc<Mutex<Option<PathBuf>>>,
) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut req_buf = [0u8; 4096];
    let n = match stream.read(&mut req_buf) {
        Ok(n) if n > 0 => n,
        _ => return,
    };
    let req_str = String::from_utf8_lossy(&req_buf[..n]);
    let mut lines = req_str.lines();
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let path = parts.next().unwrap_or("");

    if method == "OPTIONS" {
        let _ = stream.write_all(
            b"HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\n\r\n",
        );
        return;
    }

    if method != "GET" && method != "HEAD" {
        let _ = stream.write_all(b"HTTP/1.1 405 Method Not Allowed\r\n\r\n");
        return;
    }

    let token = expected_token
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let expected_path = format!("/video/{token}.mp4");
    if path != expected_path {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\n\r\n");
        return;
    }

    let file_path = current_file.lock().ok().and_then(|g| g.clone());
    let Some(file_path) = file_path else {
        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\n\r\n");
        return;
    };

    let mut file = match File::open(&file_path) {
        Ok(f) => f,
        Err(_) => {
            let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\n\r\n");
            return;
        }
    };
    let file_len = match file.metadata() {
        Ok(m) => m.len(),
        Err(_) => return,
    };

    let mut range_header: Option<String> = None;
    for line in lines {
        if let Some(val) = line.strip_prefix("Range:").or_else(|| line.strip_prefix("range:")) {
            range_header = Some(val.trim().to_string());
            break;
        }
    }

    let (start, end, is_partial) = if let Some(rh) = range_header {
        if let Some(spec) = rh.strip_prefix("bytes=") {
            let mut segs = spec.split('-');
            let s = segs
                .next()
                .and_then(|v| v.trim().parse::<u64>().ok())
                .unwrap_or(0);
            let e = segs
                .next()
                .and_then(|v| v.trim().parse::<u64>().ok())
                .unwrap_or(file_len.saturating_sub(1))
                .min(file_len.saturating_sub(1));
            if s <= e && s < file_len {
                (s, e, true)
            } else {
                (0, file_len.saturating_sub(1), false)
            }
        } else {
            (0, file_len.saturating_sub(1), false)
        }
    } else {
        (0, file_len.saturating_sub(1), false)
    };

    let content_len = if file_len == 0 { 0 } else { end - start + 1 };
    let header = if is_partial {
        format!(
            "HTTP/1.1 206 Partial Content\r\n\
             Content-Type: video/mp4\r\n\
             Accept-Ranges: bytes\r\n\
             Content-Range: bytes {start}-{end}/{file_len}\r\n\
             Content-Length: {content_len}\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Cache-Control: no-store\r\n\
             Connection: close\r\n\r\n"
        )
    } else {
        format!(
            "HTTP/1.1 200 OK\r\n\
             Content-Type: video/mp4\r\n\
             Accept-Ranges: bytes\r\n\
             Content-Length: {content_len}\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Cache-Control: no-store\r\n\
             Connection: close\r\n\r\n"
        )
    };

    if stream.write_all(header.as_bytes()).is_err() || method == "HEAD" {
        return;
    }

    if file.seek(SeekFrom::Start(start)).is_err() {
        return;
    }

    let mut remaining = content_len;
    let mut chunk = [0u8; 65536];
    while remaining > 0 {
        let to_read = (remaining as usize).min(chunk.len());
        match file.read(&mut chunk[..to_read]) {
            Ok(0) => break,
            Ok(read_n) => {
                if stream.write_all(&chunk[..read_n]).is_err() {
                    break;
                }
                remaining = remaining.saturating_sub(read_n as u64);
            }
            Err(_) => break,
        }
    }
}

fn register_video_for_playback(app: &AppHandle, file_path: PathBuf) -> Result<String, String> {
    let state = app.state::<AppVideoState>();
    let mut server_guard = state
        .media_server
        .lock()
        .map_err(|_| "Nepodařilo se uzamknout media server.".to_string())?;

    let token = format!(
        "v{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(1)
    );

    if let Some(ref srv) = *server_guard {
        if let Ok(mut tok) = srv.current_token.lock() {
            *tok = token.clone();
        }
        if let Ok(mut f) = srv.current_file.lock() {
            *f = Some(file_path);
        }
        return Ok(format!("http://127.0.0.1:{}/video/{token}.mp4", srv.port));
    }

    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|e| format!("Nepodařilo se spustit lokální video server: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Nelze zjistit port media serveru: {e}"))?
        .port();

    let token_arc = Arc::new(Mutex::new(token.clone()));
    let file_arc = Arc::new(Mutex::new(Some(file_path)));

    let token_for_thread = token_arc.clone();
    let file_for_thread = file_arc.clone();

    thread::spawn(move || {
        for conn in listener.incoming() {
            if let Ok(stream) = conn {
                let t = token_for_thread.clone();
                let f = file_for_thread.clone();
                thread::spawn(move || serve_video_connection(stream, &t, &f));
            }
        }
    });

    *server_guard = Some(LocalMediaServerState {
        port,
        current_token: token_arc,
        current_file: file_arc,
    });

    Ok(format!("http://127.0.0.1:{port}/video/{token}.mp4"))
}

// =========================================================================
// Správa plovoucího HUD a transparentní FX vrstvy
// =========================================================================

pub fn close_video_windows(app: &AppHandle) {
    for label in ["capture-video-hud", "capture-video-fx", "capture-video-border"] {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.hide();
            let _ = win.close();
        }
    }
}

fn open_video_hud_window(app: &AppHandle, monitor: &MonitorInfo) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("capture-video-hud") {
        let _ = existing.close();
    }

    let hud_w: u32 = 472;
    let hud_h: u32 = 54;

    let win = WebviewWindowBuilder::new(
        app,
        "capture-video-hud",
        WebviewUrl::App("index.html?mode=capture-video-hud".into()),
    )
    .title("SnipMark — Nahrávání videa")
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .inner_size(hud_w as f64, hud_h as f64)
    .build()
    .map_err(|e| format!("Nepodařilo se otevřít ovládací lištu videa: {e}"))?;

    // Vyloučíme ovládací HUD ze záznamu obrazovky (WDA_EXCLUDEFROMCAPTURE na Windows 10/11)
    let _ = win.set_content_protected(true);

    let scale = win.scale_factor().unwrap_or(1.0);
    let phys_w = ((hud_w as f64) * scale).round() as i32;
    let phys_h = ((hud_h as f64) * scale).round() as i32;
    let margin = (20.0 * scale).round() as i32;
    let taskbar_pad = (52.0 * scale).round() as i32;
    let px = (monitor.x + (monitor.width as i32) - phys_w - margin).max(monitor.x + 8);
    let py =
        (monitor.y + (monitor.height as i32) - phys_h - margin - taskbar_pad).max(monitor.y + 8);
    let _ = win.set_position(PhysicalPosition::new(px, py));
    let _ = win.show();
    Ok(())
}

fn open_video_fx_overlay_window(app: &AppHandle, monitor: &MonitorInfo) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("capture-video-fx") {
        let _ = existing.close();
    }

    let win = WebviewWindowBuilder::new(
        app,
        "capture-video-fx",
        WebviewUrl::App("index.html?mode=capture-video-fx".into()),
    )
    .title("SnipMark — Video FX")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .build()
    .map_err(|e| format!("Nepodařilo se otevřít průhlednou FX vrstvu videa: {e}"))?;

    // Vrstva je ve výchozím stavu kliknutím průchozí (uživatel normálně ovládá aplikace pod ní)
    let _ = win.set_ignore_cursor_events(true);
    let _ = win.set_position(PhysicalPosition::new(monitor.x, monitor.y));
    let _ = win.set_size(PhysicalSize::new(monitor.width, monitor.height));
    let _ = win.set_position(PhysicalPosition::new(monitor.x, monitor.y));
    let _ = win.show();
    Ok(())
}

fn open_video_border_window(app: &AppHandle, monitor: &MonitorInfo) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window("capture-video-border") {
        let _ = existing.close();
    }

    let win = WebviewWindowBuilder::new(
        app,
        "capture-video-border",
        WebviewUrl::App("index.html?mode=capture-video-border".into()),
    )
    .title("SnipMark — Rámeček záznamu")
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .build()
    .map_err(|e| format!("Nepodařilo se otevřít rámeček snímané oblasti: {e}"))?;

    // Rámeček je vyloučený ze záznamu (WDA_EXCLUDEFROMCAPTURE) a vždy kliknutím průchozí
    let _ = win.set_content_protected(true);
    let _ = win.set_ignore_cursor_events(true);
    let _ = win.set_position(PhysicalPosition::new(monitor.x, monitor.y));
    let _ = win.set_size(PhysicalSize::new(monitor.width, monitor.height));
    let _ = win.set_position(PhysicalPosition::new(monitor.x, monitor.y));
    let _ = win.show();
    Ok(())
}

// =========================================================================
// Globální Windows monitor kliknutí myší a kláves pro FX vrstvu
// =========================================================================

#[cfg(target_os = "windows")]
fn spawn_windows_input_fx_watcher(app: AppHandle, stop_flag: Arc<AtomicBool>) {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    thread::spawn(move || {
        let mut prev_mouse = [false; 3];
        let mut prev_keys = [false; 256];

        let mouse_vks: [(i32, &str); 3] = [(0x01, "left"), (0x02, "right"), (0x04, "middle")];

        let watched_keys: &[(i32, &str)] = &[
            (0x0D, "Enter"),
            (0x1B, "Esc"),
            (0x09, "Tab"),
            (0x08, "Backspace"),
            (0x2E, "Delete"),
            (0x20, "Mezerník"),
            (0x70, "F1"),
            (0x71, "F2"),
            (0x72, "F3"),
            (0x73, "F4"),
            (0x74, "F5"),
            (0x75, "F6"),
            (0x76, "F7"),
            (0x77, "F8"),
            (0x78, "F9"),
            (0x79, "F10"),
            (0x7A, "F11"),
            (0x7B, "F12"),
        ];

        while !stop_flag.load(Ordering::Relaxed) {
            unsafe {
                // 1. Kliknutí myší
                for (idx, (vk, btn_name)) in mouse_vks.iter().enumerate() {
                    let down = (GetAsyncKeyState(*vk) as u16 & 0x8000) != 0;
                    if down && !prev_mouse[idx] {
                        let mut pt = POINT { x: 0, y: 0 };
                        if GetCursorPos(&mut pt) != 0 {
                            let _ = app.emit(
                                "snipmark://video-input-fx",
                                DesktopVideoInputFxEvent {
                                    kind: "click".to_string(),
                                    x: Some(pt.x),
                                    y: Some(pt.y),
                                    button: Some((*btn_name).to_string()),
                                    label: None,
                                },
                            );
                        }
                    }
                    prev_mouse[idx] = down;
                }

                // 2. Klávesové zkratky a speciální klávesy
                let ctrl = (GetAsyncKeyState(0x11) as u16 & 0x8000) != 0;
                let alt = (GetAsyncKeyState(0x12) as u16 & 0x8000) != 0;
                let shift = (GetAsyncKeyState(0x10) as u16 & 0x8000) != 0;

                let emit_key = |key_name: &str| {
                    let mut parts: Vec<&str> = Vec::new();
                    if ctrl {
                        parts.push("Ctrl");
                    }
                    if alt {
                        parts.push("Alt");
                    }
                    if shift && key_name.len() > 1 {
                        parts.push("Shift");
                    } else if shift && (ctrl || alt) {
                        parts.push("Shift");
                    }
                    parts.push(key_name);
                    let _ = app.emit(
                        "snipmark://video-input-fx",
                        DesktopVideoInputFxEvent {
                            kind: "key".to_string(),
                            x: None,
                            y: None,
                            button: None,
                            label: Some(parts.join(" + ")),
                        },
                    );
                };

                for &(vk, name) in watched_keys {
                    let down = (GetAsyncKeyState(vk) as u16 & 0x8000) != 0;
                    if down && !prev_keys[vk as usize] {
                        emit_key(name);
                    }
                    prev_keys[vk as usize] = down;
                }

                // Písmena A–Z a číslice 0–9 zobrazujeme při zkratce (Ctrl/Alt) nebo běžném stisku
                for vk in 0x30i32..=0x39i32 {
                    let down = (GetAsyncKeyState(vk) as u16 & 0x8000) != 0;
                    if down && !prev_keys[vk as usize] {
                        if ctrl || alt {
                            let s = ((vk as u8) as char).to_string();
                            emit_key(&s);
                        }
                    }
                    prev_keys[vk as usize] = down;
                }
                for vk in 0x41i32..=0x5Ai32 {
                    let down = (GetAsyncKeyState(vk) as u16 & 0x8000) != 0;
                    if down && !prev_keys[vk as usize] {
                        if ctrl || alt {
                            let s = ((vk as u8) as char).to_string();
                            emit_key(&s);
                        }
                    }
                    prev_keys[vk as usize] = down;
                }
            }
            thread::sleep(Duration::from_millis(24));
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn spawn_windows_input_fx_watcher(_app: AppHandle, _stop_flag: Arc<AtomicBool>) {}

// =========================================================================
// Detekce a spuštění FFmpeg segmentu (primárně GPU ddagrab, fallback gdigrab)
// =========================================================================

#[cfg(target_os = "windows")]
fn parse_ddagrab_dimensions(stderr_text: &str) -> Option<(u32, u32)> {
    for line in stderr_text.lines() {
        if let Some(idx) = line.find("with dimensions ") {
            let rest = &line[idx + "with dimensions ".len()..];
            let token = rest.split_whitespace().next()?;
            let (w_str, h_str) = token.split_once('x')?;
            let w = w_str.trim().parse::<u32>().ok()?;
            let h = h_str.trim().parse::<u32>().ok()?;
            if w > 0 && h > 0 {
                return Some((w, h));
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn probe_ddagrab_graph(ffmpeg_path: &Path, graph: &str) -> Option<Option<(u32, u32)>> {
    let output = new_silent_command(ffmpeg_path)
        .args([
            "-hide_banner",
            "-loglevel",
            "verbose",
            "-f",
            "lavfi",
            "-i",
            graph,
            "-frames:v",
            "1",
            "-f",
            "null",
            "-",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .ok()?;

    if !output.status.success() {
        return None;
    }

    let stderr_text = String::from_utf8_lossy(&output.stderr);
    Some(parse_ddagrab_dimensions(&stderr_text))
}

#[cfg(target_os = "windows")]
fn detect_desktop_capture_backend(
    ffmpeg_path: &Path,
    target: &VideoCaptureTarget,
) -> DesktopCaptureBackend {
    let rel_x = target.x - target.monitor.x;
    let rel_y = target.y - target.monitor.y;
    let even_w = (target.width & !1).max(16);
    let even_h = (target.height & !1).max(16);

    // Pokud vybraná oblast přesahuje hranice jediného monitoru, použijeme kompatibilní gdigrab
    if rel_x < 0
        || rel_y < 0
        || (rel_x as u32).saturating_add(even_w) > target.monitor.width
        || (rel_y as u32).saturating_add(even_h) > target.monitor.height
    {
        return DesktopCaptureBackend::GdiGrab;
    }

    let rx = rel_x as u32;
    let ry = rel_y as u32;

    if target.monitor.is_primary {
        let crop_graph = format!(
            "ddagrab=output_idx=0:framerate=15:draw_mouse=1:dup_frames=1:offset_x={rx}:offset_y={ry}:video_size={even_w}x{even_h},hwdownload,format=bgra,format=yuv420p"
        );
        if let Some(parsed_dims) = probe_ddagrab_graph(ffmpeg_path, &crop_graph) {
            if let Some((w, h)) = parsed_dims {
                if w != target.monitor.width || h != target.monitor.height {
                    return DesktopCaptureBackend::GdiGrab;
                }
            }
            return DesktopCaptureBackend::DdaGrab { output_idx: 0 };
        }
        return DesktopCaptureBackend::GdiGrab;
    }

    // Sekundární monitor: použijeme ddagrab pouze tehdy, pokud má dané rozlišení jednoznačný DXGI výstup
    let mut matching_indices: Vec<u32> = Vec::new();
    for idx in 0u32..4u32 {
        let probe_graph = format!(
            "ddagrab=output_idx={idx}:framerate=15:draw_mouse=1:dup_frames=1,hwdownload,format=bgra,format=yuv420p"
        );
        match probe_ddagrab_graph(ffmpeg_path, &probe_graph) {
            Some(Some((w, h))) => {
                if w == target.monitor.width && h == target.monitor.height {
                    matching_indices.push(idx);
                }
            }
            Some(None) => {}
            None => break,
        }
    }

    if matching_indices.len() == 1 {
        let candidate_idx = matching_indices[0];
        let crop_graph = format!(
            "ddagrab=output_idx={candidate_idx}:framerate=15:draw_mouse=1:dup_frames=1:offset_x={rx}:offset_y={ry}:video_size={even_w}x{even_h},hwdownload,format=bgra,format=yuv420p"
        );
        if probe_ddagrab_graph(ffmpeg_path, &crop_graph).is_some() {
            return DesktopCaptureBackend::DdaGrab {
                output_idx: candidate_idx,
            };
        }
    }

    DesktopCaptureBackend::GdiGrab
}

#[cfg(not(target_os = "windows"))]
fn detect_desktop_capture_backend(
    _ffmpeg_path: &Path,
    _target: &VideoCaptureTarget,
) -> DesktopCaptureBackend {
    DesktopCaptureBackend::GdiGrab
}

fn spawn_ffmpeg_segment(rec: &mut ActiveVideoRecording) -> Result<(), String> {
    let seg_index = rec.segments.len();
    let seg_path = rec.temp_dir.join(format!("seg_{seg_index}.mp4"));
    let even_w = (rec.target.width & !1).max(16);
    let even_h = (rec.target.height & !1).max(16);
    let fps = rec.settings.fps.clamp(6, 60);

    let mut cmd = new_silent_command(&rec.ffmpeg_path);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);

    // Video vstup: primárně GPU Desktop Duplication (ddagrab), jinak optimalizovaný gdigrab
    #[cfg(target_os = "windows")]
    {
        match rec.capture_backend {
            DesktopCaptureBackend::DdaGrab { output_idx } => {
                let rel_x = (rec.target.x - rec.target.monitor.x).max(0);
                let rel_y = (rec.target.y - rec.target.monitor.y).max(0);
                let dda_graph = format!(
                    "ddagrab=output_idx={output_idx}:framerate={fps}:draw_mouse=1:dup_frames=1:offset_x={rel_x}:offset_y={rel_y}:video_size={even_w}x{even_h},hwdownload,format=bgra,format=yuv420p"
                );
                cmd.args([
                    "-thread_queue_size",
                    "1024",
                    "-f",
                    "lavfi",
                    "-i",
                    &dda_graph,
                ]);
            }
            DesktopCaptureBackend::GdiGrab => {
                cmd.args([
                    "-thread_queue_size",
                    "1024",
                    "-f",
                    "gdigrab",
                    "-rtbufsize",
                    "256M",
                    "-framerate",
                    &fps.to_string(),
                    "-offset_x",
                    &rec.target.x.to_string(),
                    "-offset_y",
                    &rec.target.y.to_string(),
                    "-video_size",
                    &format!("{even_w}x{even_h}"),
                    "-draw_mouse",
                    "1",
                    "-i",
                    "desktop",
                ]);
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        return Err("Nativní desktopové nahrávání videa je určeno pro Windows.".to_string());
    }

    let mut audio_inputs: Vec<String> = Vec::new();
    if rec.status.mic_enabled {
        if let Some(ref mic) = rec.mic_device {
            audio_inputs.push(mic.clone());
        }
    }
    if rec.status.system_audio_enabled {
        if let Some(ref lb) = rec.loopback_device {
            if !audio_inputs.iter().any(|d| d == lb) {
                audio_inputs.push(lb.clone());
            }
        }
    }

    for dev in &audio_inputs {
        cmd.args([
            "-thread_queue_size",
            "1024",
            "-f",
            "dshow",
            "-rtbufsize",
            "256M",
            "-i",
            &format!("audio={dev}"),
        ]);
    }

    if audio_inputs.len() == 2 {
        cmd.args([
            "-filter_complex",
            "[1:a]aresample=async=1:first_pts=0[a1];[2:a]aresample=async=1:first_pts=0[a2];[a1][a2]amix=inputs=2:duration=longest:dropout_transition=0[aout]",
            "-map",
            "0:v:0",
            "-map",
            "[aout]",
        ]);
    } else if audio_inputs.len() == 1 {
        cmd.args([
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-af",
            "aresample=async=1:first_pts=0",
        ]);
    } else {
        cmd.args(["-map", "0:v:0", "-an"]);
    }

    let fps_str = fps.to_string();
    cmd.args([
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-crf",
        "21",
        "-pix_fmt",
        "yuv420p",
        "-fps_mode",
        "cfr",
        "-r",
        &fps_str,
        "-g",
        &fps_str,
        "-movflags",
        "+faststart",
    ]);

    if !audio_inputs.is_empty() {
        rec.has_audio = true;
        cmd.args(["-c:a", "aac", "-b:a", "128k"]);
    }

    cmd.arg(&seg_path);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    let child = cmd
        .spawn()
        .map_err(|e| format!("Nepodařilo se spustit záznam FFmpeg: {e}"))?;

    rec.segments.push(seg_path);
    rec.current_child = Some(child);
    rec.started_segment_at = Some(Instant::now());
    Ok(())
}

fn stop_active_ffmpeg_segment(rec: &mut ActiveVideoRecording) {
    if let Some(started) = rec.started_segment_at.take() {
        rec.accumulated_ms = rec
            .accumulated_ms
            .saturating_add(started.elapsed().as_millis() as u64);
    }

    if let Some(mut child) = rec.current_child.take() {
        // Korektní ukončení FFmpeg zapsáním 'q' na stdin (zapíše platný MP4 moov atom)
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(b"q\n");
            let _ = stdin.flush();
        }

        let wait_start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(_)) => break,
                Ok(None) => {
                    if wait_start.elapsed() > Duration::from_secs(4) {
                        let _ = child.kill();
                        let _ = child.wait();
                        break;
                    }
                    thread::sleep(Duration::from_millis(40));
                }
                Err(_) => break,
            }
        }
    }
}

fn compute_segments_size(segments: &[PathBuf]) -> u64 {
    segments
        .iter()
        .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
        .sum()
}

fn emit_video_status(app: &AppHandle, status: &DesktopVideoStatus) {
    if let Some(video_state) = app.try_state::<AppVideoState>() {
        if let Ok(mut guard) = video_state.last_status.lock() {
            *guard = status.clone();
        };
    }
    let _ = app.emit("snipmark://video-status", status);
}

pub fn start_video_recording_workflow(
    app: AppHandle,
    target: VideoCaptureTarget,
    settings: VideoRecordingSettings,
    main_was_visible: bool,
) -> Result<(), String> {
    let ffmpeg_path = resolve_ffmpeg_path(&app).ok_or_else(|| {
        "Nativní kodér FFmpeg nebyl nalezen. Nainstalujte produkční verzi SnipMark nebo přidejte ffmpeg.exe do PATH.".to_string()
    })?;

    // Pokud již probíhá předchozí záznam, korektně ho zrušíme
    let _ = handle_video_control_command(&app, VideoControlCommand::Cancel);

    close_all_capture_overlays(&app);

    let audio_devices = detect_dshow_audio_devices(&ffmpeg_path);
    let (mic_device, loopback_device) = classify_audio_devices(&audio_devices);

    let want_mic = settings.audio_mode == "mic" || settings.audio_mode == "both";
    let want_sys = settings.audio_mode == "system" || settings.audio_mode == "both";

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let temp_dir = std::env::temp_dir().join(format!("snipmark_video_{ts}"));
    fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("Nepodařilo se vytvořit dočasnou složku pro záznam: {e}"))?;

    let even_w = (target.width & !1).max(16);
    let even_h = (target.height & !1).max(16);

    let initial_status = DesktopVideoStatus {
        phase: if settings.countdown_seconds > 0 {
            "countdown".to_string()
        } else {
            "recording".to_string()
        },
        countdown_remaining: settings.countdown_seconds,
        elapsed_ms: 0,
        fps: settings.fps.clamp(6, 60),
        width: even_w,
        height: even_h,
        file_size_bytes: 0,
        mic_enabled: want_mic && mic_device.is_some(),
        system_audio_enabled: want_sys && loopback_device.is_some(),
        highlight_clicks: settings.highlight_clicks,
        show_keystrokes: settings.show_keystrokes,
        enable_webcam_pip: settings.enable_webcam_pip,
        webcam_corner: settings.webcam_corner.clone(),
        live_draw_mode: false,
        source_title: target.title.clone(),
        capture_x: target.x,
        capture_y: target.y,
        monitor_x: target.monitor.x,
        monitor_y: target.monitor.y,
        monitor_width: target.monitor.width,
        monitor_height: target.monitor.height,
        message: None,
    };

    let stop_flag = Arc::new(AtomicBool::new(false));
    let ffmpeg_for_probe = ffmpeg_path.clone();
    let target_for_probe = target.clone();
    let active_arc = Arc::new(Mutex::new(ActiveVideoRecording {
        ffmpeg_path,
        temp_dir,
        target: target.clone(),
        settings: settings.clone(),
        capture_backend: DesktopCaptureBackend::GdiGrab,
        keep_fx_overlay_open: false,
        mic_device,
        loopback_device,
        segments: Vec::new(),
        current_child: None,
        started_segment_at: None,
        accumulated_ms: 0,
        main_was_visible,
        status: initial_status.clone(),
        stop_flag: stop_flag.clone(),
        cancelled: false,
        has_audio: false,
    }));

    {
        let state = app.state::<AppVideoState>();
        if let Ok(mut guard) = state.active.lock() {
            *guard = Some(active_arc.clone());
        };
    }

    emit_video_status(&app, &initial_status);

    // Otevřeme ovládací HUD a jemný rámeček snímané oblasti (obojí vyloučeno ze záznamu); FX vrstvu otevřeme až podle dostupného GPU backendu
    open_video_hud_window(&app, &target.monitor)?;
    let _ = open_video_border_window(&app, &target.monitor);

    let app_clone = app.clone();
    thread::spawn(move || {
        // Sonda ddagrab běží souběžně s odpočtem, aby nezpozdila start záznamu
        let probe_handle = thread::spawn(move || {
            detect_desktop_capture_backend(&ffmpeg_for_probe, &target_for_probe)
        });

        // 1. Odpočet před začátkem
        let countdown = settings.countdown_seconds;
        if countdown > 0 {
            for rem in (1..=countdown).rev() {
                if stop_flag.load(Ordering::Relaxed) {
                    return;
                }
                if let Ok(mut rec) = active_arc.lock() {
                    if rec.cancelled {
                        return;
                    }
                    rec.status.phase = "countdown".to_string();
                    rec.status.countdown_remaining = rem;
                    let st = rec.status.clone();
                    drop(rec);
                    emit_video_status(&app_clone, &st);
                }
                for _ in 0..10 {
                    if stop_flag.load(Ordering::Relaxed) {
                        return;
                    }
                    thread::sleep(Duration::from_millis(100));
                }
            }
        }

        if stop_flag.load(Ordering::Relaxed) {
            return;
        }

        let detected_backend = probe_handle
            .join()
            .unwrap_or(DesktopCaptureBackend::GdiGrab);

        if stop_flag.load(Ordering::Relaxed) {
            return;
        }

        // V režimu ddagrab (GPU) mohou kliknutí i klávesy běžet plynule (overlay v klidu nespouští rAF).
        // V nouzovém gdigrab režimu pasivní celoobrazovkové průhledné okno neotevíráme,
        // aby CAPTUREBLT nesrážel záznam na ~3 fps (Kreslit ho otevře až na vyžádání).
        let passive_fx_requested = settings.highlight_clicks || settings.show_keystrokes;
        let open_fx_now = match detected_backend {
            DesktopCaptureBackend::DdaGrab { .. } => {
                passive_fx_requested || settings.enable_webcam_pip
            }
            DesktopCaptureBackend::GdiGrab => settings.enable_webcam_pip,
        };

        if open_fx_now {
            let _ = open_video_fx_overlay_window(&app_clone, &target.monitor);
            if passive_fx_requested {
                spawn_windows_input_fx_watcher(app_clone.clone(), stop_flag.clone());
            }
        }

        // 2. Spuštění FFmpeg nahrávání
        {
            let Ok(mut rec) = active_arc.lock() else {
                return;
            };
            if rec.cancelled {
                return;
            }
            rec.capture_backend = detected_backend;
            rec.keep_fx_overlay_open = open_fx_now;
            if let Err(err) = spawn_ffmpeg_segment(&mut rec) {
                rec.status.phase = "error".to_string();
                rec.status.message = Some(err);
                let st = rec.status.clone();
                drop(rec);
                emit_video_status(&app_clone, &st);
                return;
            }
            rec.status.phase = "recording".to_string();
            rec.status.countdown_remaining = 0;
            let st = rec.status.clone();
            drop(rec);
            emit_video_status(&app_clone, &st);
        }

        // 3. Periodický update času a velikosti souboru do HUD
        while !stop_flag.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(300));
            if stop_flag.load(Ordering::Relaxed) {
                break;
            }
            let status_snapshot = {
                let Ok(mut rec) = active_arc.lock() else {
                    break;
                };
                if rec.status.phase == "recording" {
                    let cur_seg_ms = rec
                        .started_segment_at
                        .map(|t| t.elapsed().as_millis() as u64)
                        .unwrap_or(0);
                    rec.status.elapsed_ms = rec.accumulated_ms.saturating_add(cur_seg_ms);
                    rec.status.file_size_bytes = compute_segments_size(&rec.segments);
                    Some(rec.status.clone())
                } else {
                    None
                }
            };
            if let Some(st) = status_snapshot {
                emit_video_status(&app_clone, &st);
            }
        }
    });

    Ok(())
}

pub fn get_current_video_status(app: &AppHandle) -> DesktopVideoStatus {
    if let Some(state) = app.try_state::<AppVideoState>() {
        let cloned = state.last_status.lock().ok().map(|guard| guard.clone());
        if let Some(status) = cloned {
            return status;
        }
    }
    DesktopVideoStatus::default()
}

pub fn handle_video_control_command(
    app: &AppHandle,
    cmd: VideoControlCommand,
) -> Result<(), String> {
    let active_arc = {
        let state = app.state::<AppVideoState>();
        let guard = state
            .active
            .lock()
            .map_err(|_| "Nepodařilo se uzamknout stav nahrávání.".to_string())?;
        guard.clone()
    };

    let Some(active_arc) = active_arc else {
        close_video_windows(app);
        return Ok(());
    };

    match cmd {
        VideoControlCommand::ToggleLiveDraw => {
            let (next_draw, monitor, keep_fx, session_stop_flag) = {
                let mut rec = active_arc
                    .lock()
                    .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                rec.status.live_draw_mode = !rec.status.live_draw_mode;
                let st = rec.status.clone();
                let mon = rec.target.monitor.clone();
                let keep = rec.keep_fx_overlay_open;
                let flag = rec.stop_flag.clone();
                drop(rec);
                emit_video_status(app, &st);
                (st.live_draw_mode, mon, keep, flag)
            };

            if next_draw {
                if app.get_webview_window("capture-video-fx").is_none() {
                    let _ = open_video_fx_overlay_window(app, &monitor);
                }
                if let Some(fx_win) = app.get_webview_window("capture-video-fx") {
                    let _ = fx_win.set_ignore_cursor_events(false);
                    let _ = fx_win.set_focus();
                }
            } else {
                if let Some(fx_win) = app.get_webview_window("capture-video-fx") {
                    let _ = fx_win.set_ignore_cursor_events(true);
                }
                if !keep_fx {
                    // Po dokončení vyblednutí tahů (cca 3 s) zavřeme dočasné FX okno, aby nezatěžovalo GDI/DWM
                    let app_clone = app.clone();
                    let active_clone = active_arc.clone();
                    thread::spawn(move || {
                        thread::sleep(Duration::from_millis(3100));
                        if session_stop_flag.load(Ordering::Relaxed) {
                            return;
                        }
                        let should_close = active_clone
                            .lock()
                            .map(|r| !r.status.live_draw_mode && !r.keep_fx_overlay_open)
                            .unwrap_or(false);
                        if should_close {
                            if let Some(fx_win) = app_clone.get_webview_window("capture-video-fx") {
                                let _ = fx_win.hide();
                                let _ = fx_win.close();
                            }
                        }
                    });
                }
            }
        }
        VideoControlCommand::ToggleMic => {
            let mut rec = active_arc
                .lock()
                .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
            if rec.mic_device.is_some() {
                rec.status.mic_enabled = !rec.status.mic_enabled;
                // Pokud právě nahráváme, plynule rozdělíme segment s novým stavem mikrofonu
                if rec.status.phase == "recording" {
                    stop_active_ffmpeg_segment(&mut rec);
                    let _ = spawn_ffmpeg_segment(&mut rec);
                }
                let st = rec.status.clone();
                drop(rec);
                emit_video_status(app, &st);
            }
        }
        VideoControlCommand::ToggleSystemAudio => {
            let mut rec = active_arc
                .lock()
                .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
            if rec.loopback_device.is_some() {
                rec.status.system_audio_enabled = !rec.status.system_audio_enabled;
                if rec.status.phase == "recording" {
                    stop_active_ffmpeg_segment(&mut rec);
                    let _ = spawn_ffmpeg_segment(&mut rec);
                }
                let st = rec.status.clone();
                drop(rec);
                emit_video_status(app, &st);
            }
        }
        VideoControlCommand::Pause => {
            let mut rec = active_arc
                .lock()
                .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
            if rec.status.phase == "recording" {
                stop_active_ffmpeg_segment(&mut rec);
                rec.status.phase = "paused".to_string();
                rec.status.elapsed_ms = rec.accumulated_ms;
                rec.status.file_size_bytes = compute_segments_size(&rec.segments);
                let st = rec.status.clone();
                drop(rec);
                emit_video_status(app, &st);
            }
        }
        VideoControlCommand::Resume => {
            let mut rec = active_arc
                .lock()
                .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
            if rec.status.phase == "paused" {
                spawn_ffmpeg_segment(&mut rec)?;
                rec.status.phase = "recording".to_string();
                let st = rec.status.clone();
                drop(rec);
                emit_video_status(app, &st);
            }
        }
        VideoControlCommand::Cancel => {
            {
                let state = app.state::<AppVideoState>();
                if let Ok(mut guard) = state.active.lock() {
                    *guard = None;
                };
            }
            let (temp_dir, main_was_visible) = {
                let mut rec = active_arc
                    .lock()
                    .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                rec.cancelled = true;
                rec.stop_flag.store(true, Ordering::Relaxed);
                stop_active_ffmpeg_segment(&mut rec);
                (rec.temp_dir.clone(), rec.main_was_visible)
            };
            close_video_windows(app);
            let _ = fs::remove_dir_all(&temp_dir);
            emit_video_status(app, &DesktopVideoStatus::default());
            if main_was_visible {
                restore_main_window(app);
            }
        }
        VideoControlCommand::Stop => {
            {
                let state = app.state::<AppVideoState>();
                if let Ok(mut guard) = state.active.lock() {
                    *guard = None;
                };
            }

            let app_clone = app.clone();
            thread::spawn(move || {
                let (
                    ffmpeg_path,
                    temp_dir,
                    segments,
                    title,
                    width,
                    height,
                    fps,
                    elapsed_ms,
                    has_audio,
                ) = {
                    let Ok(mut rec) = active_arc.lock() else {
                        return;
                    };
                    rec.stop_flag.store(true, Ordering::Relaxed);
                    rec.status.phase = "finalizing".to_string();
                    let st = rec.status.clone();
                    emit_video_status(&app_clone, &st);

                    stop_active_ffmpeg_segment(&mut rec);
                    (
                        rec.ffmpeg_path.clone(),
                        rec.temp_dir.clone(),
                        rec.segments.clone(),
                        rec.target.title.clone(),
                        rec.status.width,
                        rec.status.height,
                        rec.status.fps,
                        rec.accumulated_ms.max(200),
                        rec.has_audio,
                    )
                };

                close_video_windows(&app_clone);

                let valid_segments: Vec<PathBuf> = segments
                    .into_iter()
                    .filter(|p| fs::metadata(p).map(|m| m.len() > 256).unwrap_or(false))
                    .collect();

                if valid_segments.is_empty() {
                    let _ = fs::remove_dir_all(&temp_dir);
                    restore_main_window(&app_clone);
                    return;
                }

                let final_path = if valid_segments.len() == 1 {
                    valid_segments[0].clone()
                } else {
                    let list_path = temp_dir.join("concat.txt");
                    let merged_path = temp_dir.join("merged.mp4");
                    let list_content: String = valid_segments
                        .iter()
                        .map(|p| {
                            let escaped = p.to_string_lossy().replace('\'', "'\\''");
                            format!("file '{escaped}'\n")
                        })
                        .collect();
                    let _ = fs::write(&list_path, list_content);

                    let concat_ok = new_silent_command(&ffmpeg_path)
                        .args([
                            "-y",
                            "-hide_banner",
                            "-loglevel",
                            "error",
                            "-f",
                            "concat",
                            "-safe",
                            "0",
                            "-i",
                        ])
                        .arg(&list_path)
                        .args(["-c", "copy", "-movflags", "+faststart"])
                        .arg(&merged_path)
                        .stdout(Stdio::null())
                        .stderr(Stdio::null())
                        .status()
                        .map(|s| s.success())
                        .unwrap_or(false);

                    if concat_ok && merged_path.is_file() {
                        merged_path
                    } else {
                        valid_segments[0].clone()
                    }
                };

                let size_bytes = fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
                if let Some(video_state) = app_clone.try_state::<AppVideoState>() {
                    if let Ok(mut dims) = video_state.last_video_dims.lock() {
                        *dims = (width, height);
                    };
                }

                match register_video_for_playback(&app_clone, final_path.clone()) {
                    Ok(stream_url) => {
                        let payload = DesktopVideoReadyPayload {
                            file_path: final_path.to_string_lossy().to_string(),
                            stream_url,
                            title,
                            width,
                            height,
                            fps,
                            duration_sec: (elapsed_ms as f64) / 1000.0,
                            size_bytes,
                            has_audio,
                        };
                        emit_video_status(&app_clone, &DesktopVideoStatus::default());
                        restore_main_window(&app_clone);
                        let _ = app_clone.emit("snipmark://video-ready", payload);
                    }
                    Err(err) => {
                        eprintln!("Nepodařilo se zpřístupnit nahrané video: {err}");
                        restore_main_window(&app_clone);
                    }
                }
            });
        }
    }

    Ok(())
}

// =========================================================================
// Nativní export upraveného videa přes FFmpeg (ořez + statické rozmazání + MP4/WebM/GIF)
// =========================================================================

pub fn export_desktop_video_internal(
    app: &AppHandle,
    req: DesktopVideoExportRequest,
) -> Result<DesktopVideoExportResult, String> {
    let ffmpeg_path = resolve_ffmpeg_path(app)
        .ok_or_else(|| "Kodér FFmpeg nebyl nalezen.".to_string())?;

    let input_path = PathBuf::from(&req.input_path);
    if !input_path.is_file() {
        return Err("Zdrojový soubor záznamu nebyl nalezen.".to_string());
    }

    let (filter_label, ext) = match req.format.as_str() {
        "gif" => ("Animovaný GIF", "gif"),
        "webm" => ("WebM video", "webm"),
        _ => ("MP4 video", "mp4"),
    };

    let save_path = rfd::FileDialog::new()
        .set_title("Exportovat video SnipMark")
        .set_file_name(&req.suggested_name)
        .add_filter(filter_label, &[ext])
        .save_file();

    let Some(target_path) = save_path else {
        return Ok(DesktopVideoExportResult {
            saved_path: None,
            cancelled: true,
            size_bytes: 0,
        });
    };

    let _ = app.emit(
        "snipmark://video-export-progress",
        DesktopVideoExportProgress {
            percent: 12,
            stage: "Připravuji nativní export FFmpeg…".to_string(),
        },
    );

    let (vid_w, vid_h) = if let Some(s) = app.try_state::<AppVideoState>() {
        let dims = s.last_video_dims.lock().ok().map(|d| *d);
        dims.unwrap_or((1920, 1080))
    } else {
        (1920, 1080)
    };

    let safe_start = req.trim_start.max(0.0);
    let safe_end = req.trim_end.max(safe_start + 0.1);
    let clip_duration = safe_end - safe_start;

    // Sestavíme filter_complex pro všechna statická rozmazání citlivých údajů
    let mut filter_parts: Vec<String> = Vec::new();
    let mut current_v = "[0:v]".to_string();

    for (idx, r) in req.blur_regions.iter().enumerate() {
        let rx = ((r.x.clamp(0.0, 1.0) * (vid_w as f64)).round() as u32)
            .min(vid_w.saturating_sub(4));
        let ry = ((r.y.clamp(0.0, 1.0) * (vid_h as f64)).round() as u32)
            .min(vid_h.saturating_sub(4));
        let rw = (((r.width.clamp(0.005, 1.0) * (vid_w as f64)).round() as u32) & !1)
            .max(4)
            .min((vid_w - rx) & !1)
            .max(4);
        let rh = (((r.height.clamp(0.005, 1.0) * (vid_h as f64)).round() as u32) & !1)
            .max(4)
            .min((vid_h - ry) & !1)
            .max(4);

        let base_lbl = format!("[b{idx}]");
        let crop_lbl = format!("[c{idx}]");
        let blur_lbl = format!("[f{idx}]");
        let out_lbl = format!("[v{idx}]");

        filter_parts.push(format!("{current_v}split=2{base_lbl}{crop_lbl}"));

        if r.mode == "pixelate" {
            let block = (r.blur_radius.round() as u32).clamp(6, 28);
            let small_w = (rw / block).max(2);
            let small_h = (rh / block).max(2);
            filter_parts.push(format!(
                "{crop_lbl}crop={rw}:{rh}:{rx}:{ry},scale={small_w}:{small_h}:flags=area,scale={rw}:{rh}:flags=neighbor{blur_lbl}"
            ));
        } else {
            let max_safe_r = (rw.min(rh) / 2).saturating_sub(1).max(1);
            let rad = (r.blur_radius.round() as u32).clamp(2, 30).min(max_safe_r);
            filter_parts.push(format!(
                "{crop_lbl}crop={rw}:{rh}:{rx}:{ry},boxblur={rad}:2{blur_lbl}"
            ));
        }

        let rel_start = (r.start_time - safe_start).max(0.0);
        let rel_end = (r.end_time - safe_start).clamp(rel_start, clip_duration + 0.5);

        filter_parts.push(format!(
            "{base_lbl}{blur_lbl}overlay={rx}:{ry}:enable='between(t,{rel_start:.3},{rel_end:.3})'{out_lbl}"
        ));
        current_v = out_lbl;
    }

    let mut cmd = new_silent_command(&ffmpeg_path);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    cmd.args(["-ss", &format!("{safe_start:.3}"), "-i"]);
    cmd.arg(&input_path);
    cmd.args(["-t", &format!("{clip_duration:.3}")]);

    let _ = app.emit(
        "snipmark://video-export-progress",
        DesktopVideoExportProgress {
            percent: 38,
            stage: match ext {
                "gif" => "Generuji optimalizovanou paletu GIF…".to_string(),
                "webm" => "Kóduji video do WebM…".to_string(),
                _ => "Kóduji video do MP4 (H.264)…".to_string(),
            },
        },
    );

    if ext == "gif" {
        let gif_fps = req.fps.clamp(4, 15);
        let gif_chain = format!(
            "{current_v}fps={gif_fps},scale='min(900,iw)':-1:flags=lanczos,split[gs0][gs1];[gs0]palettegen=stats_mode=diff[gp];[gs1][gp]paletteuse=dither=bayer:bayer_scale=3[gifout]"
        );
        filter_parts.push(gif_chain);
        cmd.args(["-filter_complex", &filter_parts.join(";"), "-map", "[gifout]", "-an"]);
    } else {
        if !filter_parts.is_empty() {
            cmd.args(["-filter_complex", &filter_parts.join(";"), "-map", &current_v]);
        } else {
            cmd.args(["-map", "0:v:0"]);
        }

        if req.mute_audio {
            cmd.arg("-an");
        } else {
            cmd.args(["-map", "0:a?"]);
        }

        if ext == "webm" {
            cmd.args([
                "-c:v",
                "libvpx-vp9",
                "-crf",
                "32",
                "-b:v",
                "0",
                "-deadline",
                "good",
                "-cpu-used",
                "4",
            ]);
            if !req.mute_audio {
                cmd.args(["-c:a", "libopus", "-b:a", "96k"]);
            }
        } else {
            let export_fps = req.fps.clamp(6, 60).to_string();
            cmd.args([
                "-c:v",
                "libx264",
                "-preset",
                "fast",
                "-crf",
                "22",
                "-pix_fmt",
                "yuv420p",
                "-fps_mode",
                "cfr",
                "-r",
                &export_fps,
                "-g",
                &export_fps,
                "-movflags",
                "+faststart",
            ]);
            if !req.mute_audio {
                cmd.args(["-c:a", "aac", "-b:a", "128k"]);
            }
        }
    }

    cmd.arg(&target_path)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

    let output = cmd
        .output()
        .map_err(|e| format!("Spuštění FFmpeg při exportu selhalo: {e}"))?;

    if !output.status.success() {
        let err_msg = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Export FFmpeg selhal: {}", err_msg.trim()));
    }

    let _ = app.emit(
        "snipmark://video-export-progress",
        DesktopVideoExportProgress {
            percent: 100,
            stage: "Hotovo".to_string(),
        },
    );

    let size_bytes = fs::metadata(&target_path).map(|m| m.len()).unwrap_or(0);
    Ok(DesktopVideoExportResult {
        saved_path: Some(target_path.to_string_lossy().to_string()),
        cancelled: false,
        size_bytes,
    })
}

pub fn discard_desktop_video_file(file_path: &str) {
    let p = PathBuf::from(file_path);
    if let Some(parent) = p.parent() {
        if let Some(name) = parent.file_name().and_then(|n| n.to_str()) {
            if name.starts_with("snipmark_video_") {
                let _ = fs::remove_dir_all(parent);
                return;
            }
        }
    }
    let _ = fs::remove_file(p);
}
