use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "windows")]
use std::sync::atomic::{AtomicIsize, AtomicU64};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder,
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
            fps: 30,
            audio_mode: "both".to_string(),
            countdown_seconds: 3,
            highlight_clicks: false,
            show_keystrokes: false,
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
    #[serde(default)]
    pub width: Option<u32>,
    #[serde(default)]
    pub height: Option<u32>,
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
            fps: 30,
            width: 1280,
            height: 720,
            file_size_bytes: 0,
            mic_enabled: false,
            system_audio_enabled: false,
            highlight_clicks: false,
            show_keystrokes: false,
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
    DdaGrab {
        adapter_idx: Option<u32>,
        output_idx: u32,
    },
    GdiGrab,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
enum DesktopVideoEncoder {
    NvencD3d11,      // NVIDIA NVENC s přímým D3D11 vstupem z ddagrab (0 CPU kopií)
    Nvenc,           // NVIDIA NVENC se staženým NV12 vstupem (hybridní iGPU+dGPU nebo gdigrab)
    AmfD3d11Nv12,    // AMD AMF s GPU konverzí scale_d3d11=format=nv12 (0 CPU kopií)
    AmfD3d11Direct,  // AMD AMF s přímým D3D11 BGRA vstupem z ddagrab (0 CPU kopií)
    Amf,             // AMD AMF se softwarovým NV12 vstupem (gdigrab nebo starší FFmpeg)
    Qsv,             // Intel QuickSync H.264
    MediaFoundation, // Windows Media Foundation H.264
    Libx264,         // Vícevláknový CPU x264 (ultrafast, bez zerolatency)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ProbedEncoderConfig {
    encoder: DesktopVideoEncoder,
    amf_low_latency: bool,
    supports_scale_d3d11: bool,
    supports_mux_thread_queue_size: bool,
}

impl Default for ProbedEncoderConfig {
    fn default() -> Self {
        Self {
            encoder: DesktopVideoEncoder::Libx264,
            amf_low_latency: false,
            supports_scale_d3d11: false,
            supports_mux_thread_queue_size: false,
        }
    }
}

#[derive(Debug, Clone)]
struct RecordedSegmentMeta {
    path: PathBuf,
    has_audio: bool,
    encoder: DesktopVideoEncoder,
}

struct ActiveVideoRecording {
    ffmpeg_path: PathBuf,
    temp_dir: PathBuf,
    target: VideoCaptureTarget,
    settings: VideoRecordingSettings,
    capture_backend: DesktopCaptureBackend,
    encoder_config: ProbedEncoderConfig,
    hud_overlaps_capture: bool,
    keep_fx_overlay_open: bool,
    fx_watcher_stop: Arc<AtomicBool>,
    mic_device: Option<String>,
    loopback_device: Option<String>,
    segments: Vec<RecordedSegmentMeta>,
    current_child: Option<Child>,
    last_ffmpeg_stderr: Arc<Mutex<String>>,
    started_segment_at: Option<Instant>,
    accumulated_ms: u64,
    main_was_visible: bool,
    status: DesktopVideoStatus,
    stop_flag: Arc<AtomicBool>,
    cancelled: bool,
    has_audio: bool,
}

#[derive(Clone)]
struct CachedFfmpegEnv {
    ffmpeg_path: PathBuf,
    audio_devices: Vec<String>,
    default_mic: Option<String>,
    system_loopback: Option<String>,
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
    cached_ffmpeg: Mutex<Option<CachedFfmpegEnv>>,
    cached_backends: Mutex<HashMap<u32, DesktopCaptureBackend>>,
    cached_encoder_configs: Mutex<HashMap<u32, ProbedEncoderConfig>>,
    pending_ready_video: Mutex<Option<DesktopVideoReadyPayload>>,
}

#[cfg(target_os = "windows")]
static HIGH_RES_TIMER_ACTIVE: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "windows")]
fn enable_windows_high_res_timer() {
    if !HIGH_RES_TIMER_ACTIVE.swap(true, Ordering::SeqCst) {
        unsafe {
            windows_sys::Win32::Media::timeBeginPeriod(1);
        }
    }
}

#[cfg(target_os = "windows")]
fn disable_windows_high_res_timer() {
    if HIGH_RES_TIMER_ACTIVE.swap(false, Ordering::SeqCst) {
        unsafe {
            windows_sys::Win32::Media::timeEndPeriod(1);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn enable_windows_high_res_timer() {}

#[cfg(not(target_os = "windows"))]
fn disable_windows_high_res_timer() {}

#[cfg(target_os = "windows")]
#[derive(Debug, Clone, Copy)]
struct DxgiMonitorMatch {
    adapter_idx: u32,
    output_idx: u32,
    vendor_id: u32,
    is_rotated_portrait: bool,
}

#[cfg(target_os = "windows")]
fn find_dxgi_output_for_monitor(monitor: &MonitorInfo) -> Option<DxgiMonitorMatch> {
    use windows::Win32::Graphics::Dxgi::Common::{
        DXGI_MODE_ROTATION_ROTATE90, DXGI_MODE_ROTATION_ROTATE270,
    };
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};

    let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1().ok()? };
    let target_cx = monitor.x + (monitor.width as i32) / 2;
    let target_cy = monitor.y + (monitor.height as i32) / 2;
    let mut center_fallback: Option<DxgiMonitorMatch> = None;

    for adapter_idx in 0..16u32 {
        let Ok(adapter) = (unsafe { factory.EnumAdapters1(adapter_idx) }) else {
            break;
        };
        let vendor_id = unsafe { adapter.GetDesc1() }
            .map(|d| d.VendorId)
            .unwrap_or(0);

        for output_idx in 0..16u32 {
            let Ok(output) = (unsafe { adapter.EnumOutputs(output_idx) }) else {
                break;
            };
            let Ok(desc) = (unsafe { output.GetDesc() }) else {
                continue;
            };
            if !desc.AttachedToDesktop.as_bool() {
                continue;
            }

            let rc = desc.DesktopCoordinates;
            let w = (rc.right - rc.left).max(0) as u32;
            let h = (rc.bottom - rc.top).max(0) as u32;
            let is_rotated_portrait = desc.Rotation == DXGI_MODE_ROTATION_ROTATE90
                || desc.Rotation == DXGI_MODE_ROTATION_ROTATE270;

            let candidate = DxgiMonitorMatch {
                adapter_idx,
                output_idx,
                vendor_id,
                is_rotated_portrait,
            };

            if (rc.left - monitor.x).abs() <= 2
                && (rc.top - monitor.y).abs() <= 2
                && w.abs_diff(monitor.width) <= 2
                && h.abs_diff(monitor.height) <= 2
            {
                return Some(candidate);
            }

            if center_fallback.is_none()
                && target_cx >= rc.left
                && target_cx < rc.right
                && target_cy >= rc.top
                && target_cy < rc.bottom
            {
                center_fallback = Some(candidate);
            }
        }
    }

    center_fallback
}

#[cfg(target_os = "windows")]
fn detect_dxgi_adapter_vendor(adapter_idx: u32) -> u32 {
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};

    let Ok(factory) = (unsafe { CreateDXGIFactory1::<IDXGIFactory1>() }) else {
        return 0;
    };
    let Ok(adapter) = (unsafe { factory.EnumAdapters1(adapter_idx) }) else {
        return 0;
    };
    unsafe { adapter.GetDesc1() }
        .map(|d| d.VendorId)
        .unwrap_or(0)
}

#[cfg(not(target_os = "windows"))]
fn detect_dxgi_adapter_vendor(_adapter_idx: u32) -> u32 {
    0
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

fn cache_encoder_config(app: &AppHandle, adapter_key: u32, cfg: ProbedEncoderConfig) {
    if let Some(state) = app.try_state::<AppVideoState>() {
        if let Ok(mut guard) = state.cached_encoder_configs.lock() {
            guard.insert(adapter_key, cfg);
        };
    }
}

fn get_cached_encoder_config(app: &AppHandle, adapter_key: u32) -> Option<ProbedEncoderConfig> {
    let state = app.try_state::<AppVideoState>()?;
    let val = state
        .cached_encoder_configs
        .lock()
        .ok()
        .and_then(|g| g.get(&adapter_key).copied());
    val
}

#[cfg(target_os = "windows")]
fn test_ffmpeg_mux_thread_queue_size(ffmpeg_path: &Path) -> bool {
    new_silent_command(ffmpeg_path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "anullsrc=r=48000:cl=mono",
            "-frames:a",
            "1",
            "-c:a",
            "pcm_s16le",
            "-thread_queue_size",
            "64",
            "-f",
            "null",
            "-",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn test_ffmpeg_d3d11_filter(ffmpeg_path: &Path, adapter_idx: u32, filter_chain: &str) -> bool {
    let hw_spec = if adapter_idx == 0 {
        "d3d11va=dda".to_string()
    } else {
        format!("d3d11va=dda:{adapter_idx}")
    };
    new_silent_command(ffmpeg_path)
        .args([
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-init_hw_device",
            &hw_spec,
            "-filter_hw_device",
            "dda",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=256x256:r=30:d=0.1",
            "-frames:v",
            "1",
            "-vf",
            filter_chain,
            "-f",
            "null",
            "-",
        ])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn test_ffmpeg_d3d11_encoder(
    ffmpeg_path: &Path,
    adapter_idx: u32,
    filter_tail: &str,
    encoder_args: &[&str],
) -> bool {
    let hw_spec = if adapter_idx == 0 {
        "d3d11va=dda".to_string()
    } else {
        format!("d3d11va=dda:{adapter_idx}")
    };
    let vf = if filter_tail.is_empty() {
        "format=bgra,hwupload".to_string()
    } else {
        format!("format=bgra,hwupload,{filter_tail}")
    };
    let mut cmd = new_silent_command(ffmpeg_path);
    cmd.args([
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-init_hw_device",
        &hw_spec,
        "-filter_hw_device",
        "dda",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:r=30:d=0.1",
        "-frames:v",
        "1",
        "-vf",
        &vf,
    ]);
    cmd.args(encoder_args);
    cmd.args(["-f", "null", "-"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn test_ffmpeg_encoder(ffmpeg_path: &Path, encoder_args: &[&str]) -> bool {
    let mut cmd = new_silent_command(ffmpeg_path);
    cmd.args([
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=black:s=256x256:r=30:d=0.1",
        "-frames:v",
        "1",
        "-pix_fmt",
        "nv12",
    ]);
    cmd.args(encoder_args);
    cmd.args(["-f", "null", "-"])
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.status().map(|s| s.success()).unwrap_or(false)
}

#[cfg(target_os = "windows")]
fn probe_encoder_for_adapter(
    ffmpeg_path: &Path,
    adapter_idx: u32,
    vendor_id: u32,
) -> ProbedEncoderConfig {
    let supports_mux_thread_queue_size = test_ffmpeg_mux_thread_queue_size(ffmpeg_path);
    let encoders_out = match new_silent_command(ffmpeg_path)
        .args(["-hide_banner", "-encoders"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
    {
        Ok(out) => String::from_utf8_lossy(&out.stdout).to_string(),
        Err(_) => {
            return ProbedEncoderConfig {
                encoder: DesktopVideoEncoder::Libx264,
                amf_low_latency: false,
                supports_scale_d3d11: false,
                supports_mux_thread_queue_size,
            };
        }
    };

    let has_nvenc = encoders_out.contains("h264_nvenc");
    let has_amf = encoders_out.contains("h264_amf");
    let has_qsv = encoders_out.contains("h264_qsv");
    let has_mf = encoders_out.contains("h264_mf");

    let nvenc_args: &[&str] = &[
        "-c:v",
        "h264_nvenc",
        "-preset",
        "p1",
        "-tune",
        "ll",
        "-rc",
        "vbr",
        "-cq",
        "23",
        "-b:v",
        "0",
    ];
    let amf_ll_args: &[&str] = &[
        "-c:v",
        "h264_amf",
        "-usage",
        "lowlatency",
        "-quality",
        "speed",
        "-rc",
        "cqp",
        "-qp_i",
        "22",
        "-qp_p",
        "22",
    ];
    let amf_tc_args: &[&str] = &[
        "-c:v",
        "h264_amf",
        "-usage",
        "transcoding",
        "-quality",
        "speed",
        "-rc",
        "cqp",
        "-qp_i",
        "22",
        "-qp_p",
        "22",
    ];

    // 1) Nejprve zkusíme 100% GPU D3D11 Zero-Copy cestu přímo na adaptéru, který vykresluje monitor.
    // Na AMD (0x1002) testujeme AMF jako první (šetří spouštění neúspěšných procesů NVENC/QSV
    // a na hybridních AMD iGPU + NVIDIA dGPU noteboocích udrží celý záznam v GPU paměti AMD adaptéru).
    let try_amf_d3d11 = || -> Option<ProbedEncoderConfig> {
        if !has_amf {
            return None;
        }
        if test_ffmpeg_d3d11_encoder(ffmpeg_path, adapter_idx, "scale_d3d11=format=nv12", amf_ll_args)
        {
            return Some(ProbedEncoderConfig {
                encoder: DesktopVideoEncoder::AmfD3d11Nv12,
                amf_low_latency: true,
                supports_scale_d3d11: true,
                supports_mux_thread_queue_size,
            });
        }
        if test_ffmpeg_d3d11_encoder(ffmpeg_path, adapter_idx, "scale_d3d11=format=nv12", amf_tc_args)
        {
            return Some(ProbedEncoderConfig {
                encoder: DesktopVideoEncoder::AmfD3d11Nv12,
                amf_low_latency: false,
                supports_scale_d3d11: true,
                supports_mux_thread_queue_size,
            });
        }
        if test_ffmpeg_d3d11_encoder(ffmpeg_path, adapter_idx, "", amf_ll_args) {
            return Some(ProbedEncoderConfig {
                encoder: DesktopVideoEncoder::AmfD3d11Direct,
                amf_low_latency: true,
                supports_scale_d3d11: false,
                supports_mux_thread_queue_size,
            });
        }
        if test_ffmpeg_d3d11_encoder(ffmpeg_path, adapter_idx, "", amf_tc_args) {
            return Some(ProbedEncoderConfig {
                encoder: DesktopVideoEncoder::AmfD3d11Direct,
                amf_low_latency: false,
                supports_scale_d3d11: false,
                supports_mux_thread_queue_size,
            });
        }
        None
    };

    let try_nvenc_d3d11 = || -> Option<ProbedEncoderConfig> {
        if has_nvenc && test_ffmpeg_d3d11_encoder(ffmpeg_path, adapter_idx, "", nvenc_args) {
            return Some(ProbedEncoderConfig {
                encoder: DesktopVideoEncoder::NvencD3d11,
                amf_low_latency: false,
                supports_scale_d3d11: true,
                supports_mux_thread_queue_size,
            });
        }
        None
    };

    if vendor_id == 0x1002 {
        if let Some(cfg) = try_amf_d3d11() {
            return cfg;
        }
        if let Some(cfg) = try_nvenc_d3d11() {
            return cfg;
        }
    } else if vendor_id == 0x10DE {
        if let Some(cfg) = try_nvenc_d3d11() {
            return cfg;
        }
        if let Some(cfg) = try_amf_d3d11() {
            return cfg;
        }
    } else {
        if let Some(cfg) = try_nvenc_d3d11() {
            return cfg;
        }
        if let Some(cfg) = try_amf_d3d11() {
            return cfg;
        }
    }

    // 2) Pokud není dostupné přímé D3D11 zero-copy (např. Intel iGPU nebo hybridní Optimus displej),
    // ověříme, zda adaptér umí převést BGRA -> NV12 na GPU přes scale_d3d11 před hwdownload.
    let supports_scale_d3d11 = test_ffmpeg_d3d11_filter(
        ffmpeg_path,
        adapter_idx,
        "format=bgra,hwupload,scale_d3d11=format=nv12,hwdownload,format=nv12",
    );

    // Na AMD preferujeme AMF, na Intelu QSV/NVENC dGPU, jinak NVENC -> QSV -> AMF -> MF -> Libx264
    let try_amf_sw = || -> Option<ProbedEncoderConfig> {
        if !has_amf {
            return None;
        }
        if test_ffmpeg_encoder(ffmpeg_path, amf_ll_args) {
            return Some(ProbedEncoderConfig {
                encoder: DesktopVideoEncoder::Amf,
                amf_low_latency: true,
                supports_scale_d3d11,
                supports_mux_thread_queue_size,
            });
        }
        if test_ffmpeg_encoder(ffmpeg_path, amf_tc_args) {
            return Some(ProbedEncoderConfig {
                encoder: DesktopVideoEncoder::Amf,
                amf_low_latency: false,
                supports_scale_d3d11,
                supports_mux_thread_queue_size,
            });
        }
        None
    };

    if vendor_id == 0x1002 {
        if let Some(cfg) = try_amf_sw() {
            return cfg;
        }
    }

    if has_nvenc && test_ffmpeg_encoder(ffmpeg_path, nvenc_args) {
        return ProbedEncoderConfig {
            encoder: DesktopVideoEncoder::Nvenc,
            amf_low_latency: false,
            supports_scale_d3d11,
            supports_mux_thread_queue_size,
        };
    }

    if has_qsv
        && test_ffmpeg_encoder(
            ffmpeg_path,
            &["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "23"],
        )
    {
        return ProbedEncoderConfig {
            encoder: DesktopVideoEncoder::Qsv,
            amf_low_latency: false,
            supports_scale_d3d11,
            supports_mux_thread_queue_size,
        };
    }

    if vendor_id != 0x1002 {
        if let Some(cfg) = try_amf_sw() {
            return cfg;
        }
    }

    if has_mf
        && test_ffmpeg_encoder(
            ffmpeg_path,
            &[
                "-c:v",
                "h264_mf",
                "-hw_encoding",
                "true",
                "-rate_control",
                "quality",
                "-quality",
                "75",
            ],
        )
    {
        return ProbedEncoderConfig {
            encoder: DesktopVideoEncoder::MediaFoundation,
            amf_low_latency: false,
            supports_scale_d3d11,
            supports_mux_thread_queue_size,
        };
    }

    ProbedEncoderConfig {
        encoder: DesktopVideoEncoder::Libx264,
        amf_low_latency: false,
        supports_scale_d3d11,
        supports_mux_thread_queue_size,
    }
}

#[cfg(not(target_os = "windows"))]
fn probe_encoder_for_adapter(
    _ffmpeg_path: &Path,
    _adapter_idx: u32,
    _vendor_id: u32,
) -> ProbedEncoderConfig {
    ProbedEncoderConfig::default()
}

pub fn check_desktop_ffmpeg_info(app: &AppHandle) -> DesktopFfmpegCheck {
    // Pokud už máme prostředí nacachované, vrátíme ho okamžitě bez spouštění dalšího ffmpeg procesu
    if let Some(state) = app.try_state::<AppVideoState>() {
        let cached = state.cached_ffmpeg.lock().ok().and_then(|g| g.clone());
        if let Some(env) = cached {
            if env.ffmpeg_path.is_file() || env.ffmpeg_path.as_os_str() == "ffmpeg" || env.ffmpeg_path.as_os_str() == "ffmpeg.exe" {
                return DesktopFfmpegCheck {
                    available: true,
                    path: Some(env.ffmpeg_path.to_string_lossy().to_string()),
                    audio_devices: env.audio_devices,
                    has_system_loopback: env.system_loopback.is_some(),
                    system_loopback_device: env.system_loopback,
                    default_mic_device: env.default_mic,
                };
            }
        }
    }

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

    // Předehřejeme detekci GPU H.264 kodéru pro primární adaptér 0 na pozadí, aby nahrávání odstartovalo bez čekání
    if get_cached_encoder_config(app, 0).is_none() {
        let app_for_enc = app.clone();
        let ff_for_enc = ffmpeg_path.clone();
        thread::spawn(move || {
            let vendor = detect_dxgi_adapter_vendor(0);
            let best = probe_encoder_for_adapter(&ff_for_enc, 0, vendor);
            cache_encoder_config(&app_for_enc, 0, best);
        });
    }

    let audio_devices = detect_dshow_audio_devices(&ffmpeg_path);
    let (default_mic_device, system_loopback_device) = classify_audio_devices(&audio_devices);

    if let Some(state) = app.try_state::<AppVideoState>() {
        if let Ok(mut guard) = state.cached_ffmpeg.lock() {
            *guard = Some(CachedFfmpegEnv {
                ffmpeg_path: ffmpeg_path.clone(),
                audio_devices: audio_devices.clone(),
                default_mic: default_mic_device.clone(),
                system_loopback: system_loopback_device.clone(),
            });
        };
    }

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
        if let Some((name, val)) = line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("range") {
                range_header = Some(val.trim().to_string());
                break;
            }
        }
    }

    let (start, end, is_partial) = if file_len == 0 {
        (0, 0, false)
    } else if let Some(rh) = range_header {
        let spec_opt = rh
            .split(',')
            .next()
            .map(str::trim)
            .and_then(|first| first.strip_prefix("bytes=").or_else(|| first.strip_prefix("BYTES=")));
        if let Some(spec) = spec_opt {
            if let Some((s_str, e_str)) = spec.split_once('-') {
                let s_trim = s_str.trim();
                let e_trim = e_str.trim();
                if s_trim.is_empty() {
                    // Suffix range: bytes=-N (posledních N bajtů souboru)
                    if let Ok(suffix_len) = e_trim.parse::<u64>() {
                        if suffix_len > 0 {
                            let s = file_len.saturating_sub(suffix_len);
                            (s, file_len.saturating_sub(1), true)
                        } else {
                            (0, file_len.saturating_sub(1), false)
                        }
                    } else {
                        (0, file_len.saturating_sub(1), false)
                    }
                } else if let Ok(s) = s_trim.parse::<u64>() {
                    let e = if e_trim.is_empty() {
                        file_len.saturating_sub(1)
                    } else {
                        e_trim
                            .parse::<u64>()
                            .unwrap_or(file_len.saturating_sub(1))
                            .min(file_len.saturating_sub(1))
                    };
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
// Nativní 1px Win32 rámeček snímané oblasti složený ze 4 nezávislých 1px lišt
// VNE snímané oblasti (0 % překryv s obrazem -> žádné brzdění DWM/gdigrab na 3 FPS,
// bez WebView2, bez titulkové lišty, 100 % průchozí pro myš a vyloučený ze záznamu)
// =========================================================================

#[cfg(target_os = "windows")]
static NATIVE_BORDER_HWNDS: [AtomicIsize; 4] = [
    AtomicIsize::new(0),
    AtomicIsize::new(0),
    AtomicIsize::new(0),
    AtomicIsize::new(0),
];
#[cfg(target_os = "windows")]
static NATIVE_BORDER_GEN: AtomicU64 = AtomicU64::new(0);
#[cfg(target_os = "windows")]
static NATIVE_BORDER_PAUSED: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "windows")]
static NATIVE_BORDER_CLASS_REGISTERED: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "windows")]
const BORDER_COLOR_KEY: u32 = 0x00FF_00FF;
#[cfg(target_os = "windows")]
const BORDER_COLOR_RECORDING: u32 = 0x0044_44EF; // #ef4444 (Win32 0x00BBGGRR)
#[cfg(target_os = "windows")]
const BORDER_COLOR_PAUSED: u32 = 0x000B_9EF5; // #f59e0b (Win32 0x00BBGGRR)
#[cfg(target_os = "windows")]
const WDA_EXCLUDEFROMCAPTURE_FLAG: u32 = 0x0000_0011;

#[cfg(target_os = "windows")]
const WM_APP_UPDATE_BORDER: u32 = 0x8001; // WM_APP + 1
#[cfg(target_os = "windows")]
const WM_APP_CLOSE_LAST: u32 = 0x8003; // WM_APP + 3

#[cfg(target_os = "windows")]
unsafe extern "system" fn native_border_wnd_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    wparam: windows_sys::Win32::Foundation::WPARAM,
    lparam: windows_sys::Win32::Foundation::LPARAM,
) -> windows_sys::Win32::Foundation::LRESULT {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::{
        BeginPaint, CreateSolidBrush, DeleteObject, EndPaint, FillRect, InvalidateRect, PAINTSTRUCT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DefWindowProcW, DestroyWindow, GetClientRect, PostQuitMessage, SetLayeredWindowAttributes,
        LWA_ALPHA, LWA_COLORKEY, WM_CLOSE, WM_ERASEBKGND, WM_PAINT,
    };

    match msg {
        WM_ERASEBKGND => 1,
        WM_PAINT => {
            let mut ps: PAINTSTRUCT = std::mem::zeroed();
            let hdc = BeginPaint(hwnd, &mut ps);
            if !hdc.is_null() {
                let mut rc = RECT {
                    left: 0,
                    top: 0,
                    right: 0,
                    bottom: 0,
                };
                GetClientRect(hwnd, &mut rc);
                let w = rc.right - rc.left;
                let h = rc.bottom - rc.top;

                let key_brush = CreateSolidBrush(BORDER_COLOR_KEY);
                if !key_brush.is_null() {
                    FillRect(hdc, &rc, key_brush);
                    DeleteObject(key_brush);
                }

                let paused = NATIVE_BORDER_PAUSED.load(Ordering::Relaxed);
                let dash_color = if paused {
                    BORDER_COLOR_PAUSED
                } else {
                    BORDER_COLOR_RECORDING
                };
                let dash_brush = CreateSolidBrush(dash_color);
                if !dash_brush.is_null() && w >= 1 && h >= 1 {
                    let dash = 6i32;
                    let step = 11i32;

                    if w >= h {
                        // Vodorovná 1px přerušovaná linka (horní / spodní hrana)
                        let mut x = 0i32;
                        while x < w {
                            let x2 = (x + dash).min(w);
                            let seg = RECT {
                                left: x,
                                top: 0,
                                right: x2,
                                bottom: h,
                            };
                            FillRect(hdc, &seg, dash_brush);
                            x += step;
                        }
                    } else {
                        // Svislá 1px přerušovaná linka (levá / pravá hrana)
                        let mut y = 0i32;
                        while y < h {
                            let y2 = (y + dash).min(h);
                            let seg = RECT {
                                left: 0,
                                top: y,
                                right: w,
                                bottom: y2,
                            };
                            FillRect(hdc, &seg, dash_brush);
                            y += step;
                        }
                    }

                    DeleteObject(dash_brush);
                }
            }
            EndPaint(hwnd, &ps);
            0
        }
        WM_APP_UPDATE_BORDER => {
            let paused = NATIVE_BORDER_PAUSED.load(Ordering::Relaxed);
            let alpha: u8 = if paused { 140 } else { 242 };
            SetLayeredWindowAttributes(hwnd, BORDER_COLOR_KEY, alpha, LWA_COLORKEY | LWA_ALPHA);
            InvalidateRect(hwnd, std::ptr::null(), 0);
            0
        }
        WM_CLOSE => {
            DestroyWindow(hwnd);
            0
        }
        WM_APP_CLOSE_LAST => {
            DestroyWindow(hwnd);
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wparam, lparam),
    }
}

#[cfg(target_os = "windows")]
fn is_fullscreen_capture(cap_x: i32, cap_y: i32, cap_w: u32, cap_h: u32, monitor: &MonitorInfo) -> bool {
    cap_x <= monitor.x + 1
        && cap_y <= monitor.y + 1
        && cap_w >= monitor.width.saturating_sub(2)
        && cap_h >= monitor.height.saturating_sub(2)
}

#[cfg(target_os = "windows")]
fn open_native_video_border(cap_x: i32, cap_y: i32, cap_w: u32, cap_h: u32, monitor: &MonitorInfo) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, DispatchMessageW, GetMessageW, RegisterClassW,
        SetLayeredWindowAttributes, SetWindowDisplayAffinity, SetWindowPos, ShowWindow,
        TranslateMessage, HWND_TOPMOST, LWA_ALPHA, LWA_COLORKEY, MSG, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOSIZE, SW_SHOWNOACTIVATE, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    close_native_video_border();

    // Při snímání celé obrazovky neexistuje místo vně monitoru — nevytváříme 4 vrstvená WS_EX_LAYERED okna
    // uvnitř snímaného obdélníku, která by brzdila DWM kompozitor.
    if is_fullscreen_capture(cap_x, cap_y, cap_w, cap_h, monitor) {
        return;
    }

    NATIVE_BORDER_PAUSED.store(false, Ordering::SeqCst);
    let my_gen = NATIVE_BORDER_GEN.fetch_add(1, Ordering::SeqCst) + 1;

    // 4 samostatné 1px tenké proužky 1 px VNĚ snímané oblasti (nepřekrývají ani 1 px nahrávaného obsahu)
    let mon_right = monitor.x + (monitor.width as i32);
    let mon_bottom = monitor.y + (monitor.height as i32);
    let cap_right = (cap_x + (cap_w as i32)).min(mon_right);
    let cap_bottom = (cap_y + (cap_h as i32)).min(mon_bottom);

    let left = (cap_x - 1).max(monitor.x);
    let top = (cap_y - 1).max(monitor.y);
    let right = (cap_right + 1).min(mon_right);
    let bottom = (cap_bottom + 1).min(mon_bottom);
    let total_w = (right - left).max(4);
    let total_h = (bottom - top).max(4);
    let side_h = (total_h - 2).max(1);

    let strips: [(i32, i32, i32, i32); 4] = [
        (left, top, total_w, 1),          // Horní hrana
        (left, bottom - 1, total_w, 1),   // Spodní hrana
        (left, top + 1, 1, side_h),       // Levá hrana
        (right - 1, top + 1, 1, side_h),  // Pravá hrana
    ];

    thread::spawn(move || unsafe {
        let class_name: Vec<u16> = "SnipMarkVideoBorderStrip\0".encode_utf16().collect();
        if !NATIVE_BORDER_CLASS_REGISTERED.swap(true, Ordering::SeqCst) {
            let mut wc: WNDCLASSW = std::mem::zeroed();
            wc.lpfnWndProc = Some(native_border_wnd_proc);
            wc.lpszClassName = class_name.as_ptr();
            RegisterClassW(&wc);
        }

        let ex_style = WS_EX_TOPMOST
            | WS_EX_TOOLWINDOW
            | WS_EX_TRANSPARENT
            | WS_EX_NOACTIVATE
            | WS_EX_LAYERED;

        let mut created: [HWND; 4] = [std::ptr::null_mut(); 4];
        let mut any_created = false;

        for (idx, &(sx, sy, sw, sh)) in strips.iter().enumerate() {
            let hwnd = CreateWindowExW(
                ex_style,
                class_name.as_ptr(),
                std::ptr::null(),
                WS_POPUP,
                sx,
                sy,
                sw,
                sh,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            );
            if !hwnd.is_null() {
                let _ = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE_FLAG);
                SetLayeredWindowAttributes(hwnd, BORDER_COLOR_KEY, 242, LWA_COLORKEY | LWA_ALPHA);
                created[idx] = hwnd;
                any_created = true;
            }
        }

        if !any_created {
            return;
        }

        if NATIVE_BORDER_GEN.load(Ordering::SeqCst) != my_gen {
            for hwnd in created {
                if !hwnd.is_null() {
                    DestroyWindow(hwnd);
                }
            }
            return;
        }

        for (idx, &hwnd) in created.iter().enumerate() {
            if !hwnd.is_null() {
                NATIVE_BORDER_HWNDS[idx].store(hwnd as isize, Ordering::SeqCst);
                ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                SetWindowPos(
                    hwnd,
                    HWND_TOPMOST,
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
            }
        }

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        for (idx, &hwnd) in created.iter().enumerate() {
            if !hwnd.is_null() {
                let _ = NATIVE_BORDER_HWNDS[idx].compare_exchange(
                    hwnd as isize,
                    0,
                    Ordering::SeqCst,
                    Ordering::SeqCst,
                );
            }
        }
    });
}

#[cfg(target_os = "windows")]
fn update_native_video_border_paused(paused: bool) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW;

    NATIVE_BORDER_PAUSED.store(paused, Ordering::SeqCst);
    for slot in &NATIVE_BORDER_HWNDS {
        let raw = slot.load(Ordering::SeqCst);
        if raw != 0 {
            unsafe {
                PostMessageW(raw as HWND, WM_APP_UPDATE_BORDER, 0, 0);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn close_native_video_border() {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};

    NATIVE_BORDER_GEN.fetch_add(1, Ordering::SeqCst);
    let mut raws = [0isize; 4];
    let mut last_idx: Option<usize> = None;
    for (idx, slot) in NATIVE_BORDER_HWNDS.iter().enumerate() {
        let raw = slot.swap(0, Ordering::SeqCst);
        raws[idx] = raw;
        if raw != 0 {
            last_idx = Some(idx);
        }
    }

    if let Some(last) = last_idx {
        for (idx, &raw) in raws.iter().enumerate() {
            if raw != 0 && idx != last {
                unsafe {
                    PostMessageW(raw as HWND, WM_CLOSE, 0, 0);
                }
            }
        }
        unsafe {
            PostMessageW(raws[last] as HWND, WM_APP_CLOSE_LAST, 0, 0);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn open_native_video_border(_cap_x: i32, _cap_y: i32, _cap_w: u32, _cap_h: u32, _monitor: &MonitorInfo) {}
#[cfg(not(target_os = "windows"))]
fn update_native_video_border_paused(_paused: bool) {}
#[cfg(not(target_os = "windows"))]
fn close_native_video_border() {}

// =========================================================================
// Správa plovoucího HUD a transparentní FX vrstvy
// =========================================================================

pub fn close_video_windows(app: &AppHandle) {
    disable_windows_high_res_timer();
    close_native_video_border();
    for label in ["capture-video-hud", "capture-video-fx"] {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.hide();
            let _ = win.close();
        }
    }
}

fn open_video_hud_window(
    app: &AppHandle,
    target: &VideoCaptureTarget,
    even_w: u32,
    even_h: u32,
    use_gdigrab: bool,
) -> Result<bool, String> {
    if let Some(existing) = app.get_webview_window("capture-video-hud") {
        let _ = existing.close();
    }

    let monitor = &target.monitor;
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

    let scale = win.scale_factor().unwrap_or(1.0);
    let phys_w = ((hud_w as f64) * scale).round() as i32;
    let phys_h = ((hud_h as f64) * scale).round() as i32;
    let margin = (20.0 * scale).round() as i32;
    let taskbar_pad = (52.0 * scale).round() as i32;

    let mon_left = monitor.x;
    let mon_top = monitor.y;
    let mon_right = monitor.x + (monitor.width as i32);
    let mon_bottom = monitor.y + (monitor.height as i32);

    let cap_left = target.x;
    let cap_top = target.y;
    let cap_right = target.x + (even_w as i32);
    let cap_bottom = target.y + (even_h as i32);

    let rects_overlap = |ax: i32, ay: i32, aw: i32, ah: i32| -> bool {
        ax < cap_right && (ax + aw) > cap_left && ay < cap_bottom && (ay + ah) > cap_top
    };

    let mut px = (mon_right - phys_w - margin).max(mon_left + 8);
    let mut py = (mon_bottom - phys_h - margin - taskbar_pad).max(mon_top + 8);

    // Při nahrávání výřezu nebo okna umístíme HUD přednostně MIMO nahrávaný obdélník
    if rects_overlap(px, py, phys_w, phys_h) {
        let gap = (12.0 * scale).round() as i32;
        let max_x = (mon_right - phys_w - 8).max(mon_left + 8);
        let max_y = (mon_bottom - taskbar_pad - phys_h).max(mon_top + 8);
        let aligned_x = (cap_right - phys_w).clamp(mon_left + 8, max_x);
        let aligned_y = (cap_bottom - phys_h).clamp(mon_top + 8, max_y);

        let candidates = [
            (aligned_x, cap_bottom + gap),
            (aligned_x, cap_top - phys_h - gap),
            (cap_right + gap, aligned_y),
            (cap_left - phys_w - gap, aligned_y),
        ];

        for (cx, cy) in candidates {
            if cx >= mon_left + 8
                && cx + phys_w <= mon_right - 8
                && cy >= mon_top + 8
                && cy + phys_h <= mon_bottom - taskbar_pad
                && !rects_overlap(cx, cy, phys_w, phys_h)
            {
                px = cx;
                py = cy;
                break;
            }
        }
    }

    let overlaps = rects_overlap(px, py, phys_w, phys_h);
    // U ddagrab vyloučíme HUD hardwarově v DWM (0 ms režie); u gdigrab zapneme WDA_EXCLUDEFROMCAPTURE
    // jen tehdy, když HUD leží přímo uvnitř snímané oblasti, aby nebrzdil GDI BitBlt.
    let _ = win.set_content_protected(!use_gdigrab || overlaps);

    let _ = win.set_position(PhysicalPosition::new(px, py));
    let _ = win.show();
    Ok(overlaps)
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
    crate::position_fullscreen_overlay_window(&win, monitor);
    Ok(())
}

// =========================================================================
// Globální Windows monitor kliknutí myší a kláves pro FX vrstvu
// =========================================================================

#[cfg(target_os = "windows")]
fn spawn_windows_input_fx_watcher(
    app: AppHandle,
    stop_flag: Arc<AtomicBool>,
    fx_stop_flag: Arc<AtomicBool>,
    watch_clicks: bool,
    watch_keys: bool,
) {
    use windows_sys::Win32::Foundation::POINT;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    use windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos;

    if !watch_clicks && !watch_keys {
        return;
    }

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

        while !stop_flag.load(Ordering::Relaxed) && !fx_stop_flag.load(Ordering::Relaxed) {
            unsafe {
                // 1. Kliknutí myší
                if watch_clicks {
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
                }

                // 2. Klávesové zkratky a speciální klávesy
                if watch_keys {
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

                    // Písmena A–Z a číslice 0–9 zobrazujeme při zkratce (Ctrl/Alt)
                    for vk in 0x30i32..=0x39i32 {
                        let down = (GetAsyncKeyState(vk) as u16 & 0x8000) != 0;
                        if down && !prev_keys[vk as usize] && (ctrl || alt) {
                            let s = ((vk as u8) as char).to_string();
                            emit_key(&s);
                        }
                        prev_keys[vk as usize] = down;
                    }
                    for vk in 0x41i32..=0x5Ai32 {
                        let down = (GetAsyncKeyState(vk) as u16 & 0x8000) != 0;
                        if down && !prev_keys[vk as usize] && (ctrl || alt) {
                            let s = ((vk as u8) as char).to_string();
                            emit_key(&s);
                        }
                        prev_keys[vk as usize] = down;
                    }
                }
            }
            thread::sleep(Duration::from_millis(24));
        }
    });
}

#[cfg(not(target_os = "windows"))]
fn spawn_windows_input_fx_watcher(
    _app: AppHandle,
    _stop_flag: Arc<AtomicBool>,
    _fx_stop_flag: Arc<AtomicBool>,
    _watch_clicks: bool,
    _watch_keys: bool,
) {
}

// =========================================================================
// Rychlý výběr backendu a spuštění FFmpeg segmentu (ddagrab + GPU HW kodéry + fallback gdigrab)
// =========================================================================

fn select_initial_capture_backend(
    app: &AppHandle,
    target: &VideoCaptureTarget,
) -> (DesktopCaptureBackend, u32, u32) {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, target);
        return (DesktopCaptureBackend::GdiGrab, 0, 0);
    }

    #[cfg(target_os = "windows")]
    {
        let rel_x = target.x - target.monitor.x;
        let rel_y = target.y - target.monitor.y;
        let even_w = (target.width & !1).max(16);
        let even_h = (target.height & !1).max(16);

        let dxgi_match = find_dxgi_output_for_monitor(&target.monitor);
        let matched_adapter = dxgi_match.map(|m| m.adapter_idx).unwrap_or(0);
        let matched_vendor = dxgi_match
            .map(|m| m.vendor_id)
            .unwrap_or_else(|| detect_dxgi_adapter_vendor(0));

        // Pokud oblast přesahuje hranice jediného monitoru, použijeme kompatibilní gdigrab
        if rel_x < 0
            || rel_y < 0
            || (rel_x as u32).saturating_add(even_w) > target.monitor.width
            || (rel_y as u32).saturating_add(even_h) > target.monitor.height
        {
            return (
                DesktopCaptureBackend::GdiGrab,
                matched_adapter,
                matched_vendor,
            );
        }

        // Pokud už známe ověřený backend z cache, vrátíme ho za 0 ms
        if let Some(state) = app.try_state::<AppVideoState>() {
            let cached = state
                .cached_backends
                .lock()
                .ok()
                .and_then(|map| map.get(&target.monitor.id).copied());
            if let Some(backend) = cached {
                let eff_adapter = match backend {
                    DesktopCaptureBackend::DdaGrab {
                        adapter_idx: Some(a),
                        ..
                    } => a,
                    _ => matched_adapter,
                };
                return (backend, eff_adapter, matched_vendor);
            }
        }

        // Přesné spárování vybraného monitoru s DXGI (adapter_idx, output_idx) podle fyzických souřadnic
        if let Some(m) = dxgi_match {
            if m.is_rotated_portrait {
                // FFmpeg ddagrab vrací neotočené souřadnice na 90°/270° portrait displeji -> bezpečný gdigrab
                return (
                    DesktopCaptureBackend::GdiGrab,
                    m.adapter_idx,
                    m.vendor_id,
                );
            }
            return (
                DesktopCaptureBackend::DdaGrab {
                    adapter_idx: if m.adapter_idx == 0 {
                        None
                    } else {
                        Some(m.adapter_idx)
                    },
                    output_idx: m.output_idx,
                },
                m.adapter_idx,
                m.vendor_id,
            );
        }

        // Nouzový odhad pokud by DXGI enumerace nebyla k dispozici
        let fallback_output = if target.monitor.is_primary {
            0
        } else if target.monitor.index >= 2 {
            (target.monitor.index - 1) as u32
        } else {
            1
        };
        (
            DesktopCaptureBackend::DdaGrab {
                adapter_idx: None,
                output_idx: fallback_output,
            },
            0,
            matched_vendor,
        )
    }
}

fn cache_capture_backend(app: &AppHandle, monitor_id: u32, backend: DesktopCaptureBackend) {
    if let Some(state) = app.try_state::<AppVideoState>() {
        if let Ok(mut map) = state.cached_backends.lock() {
            map.insert(monitor_id, backend);
        };
    }
}

fn read_ffmpeg_stderr_summary(stderr_arc: &Arc<Mutex<String>>) -> String {
    stderr_arc
        .lock()
        .ok()
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

fn spawn_ffmpeg_segment(rec: &mut ActiveVideoRecording) -> Result<(), String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = rec;
        return Err("Nativní desktopové nahrávání videa je určeno pro Windows.".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let seg_index = rec.segments.len();
        let seg_path = rec.temp_dir.join(format!("seg_{seg_index}.mp4"));
        let even_w = (rec.target.width & !1).max(16);
        let even_h = (rec.target.height & !1).max(16);
        let fps = rec.settings.fps.clamp(6, 60);
        let fps_str = fps.to_string();
        let gop_str = fps.max(12).to_string();
        let enc_cfg = rec.encoder_config;

        if let Ok(mut err_buf) = rec.last_ffmpeg_stderr.lock() {
            err_buf.clear();
        };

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

        let mut cmd = new_silent_command(&rec.ffmpeg_path);
        cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);

        // Video + audio vstupy:
        // 1) Každý dshow audio vstup má -audio_buffer_size 25 (25 ms = 40 paketů/s místo výchozích
        //    500 ms = 2 pakety/s), takže plánovač FFmpeg 8 (SCHEDULE_TOLERANCE = 100 ms) NIKDY nepřiškrtí video.
        // 2) ddagrab běží vždy ve VLASTNÍM samostatném -filter_complex bez audio vstupů (vlastní filter_thread),
        //    takže čtení obrazovky nikdy nečeká v blokujícím tq_receive() na paket ze zvukové karty.
        // 3) Na AMD (h264_amf) i NVIDIA (h264_nvenc) zůstávají snímky přímo v D3D11 GPU paměti bez hwdownload.
        let use_d3d11_zero_copy: bool;
        match rec.capture_backend {
            DesktopCaptureBackend::DdaGrab {
                adapter_idx,
                output_idx,
            } => {
                let rel_x = (rec.target.x - rec.target.monitor.x).max(0);
                let rel_y = (rec.target.y - rec.target.monitor.y).max(0);
                let max_w = rec
                    .target
                    .monitor
                    .width
                    .saturating_sub(rel_x as u32)
                    & !1;
                let max_h = rec
                    .target
                    .monitor
                    .height
                    .saturating_sub(rel_y as u32)
                    & !1;
                let dda_w = even_w.min(max_w.max(16)).max(16);
                let dda_h = even_h.min(max_h.max(16)).max(16);

                if let Some(adapter) = adapter_idx {
                    cmd.args([
                        "-init_hw_device",
                        &format!("d3d11va=dda:{adapter}"),
                        "-filter_hw_device",
                        "dda",
                    ]);
                } else {
                    cmd.args(["-init_hw_device", "d3d11va=dda", "-filter_hw_device", "dda"]);
                }

                for dev in &audio_inputs {
                    cmd.args([
                        "-f",
                        "dshow",
                        "-audio_buffer_size",
                        "25",
                        "-rtbufsize",
                        "64M",
                        "-i",
                        &format!("audio={dev}"),
                    ]);
                }

                let dda_src = format!(
                    "ddagrab=output_idx={output_idx}:framerate={fps}:draw_mouse=1:output_fmt=bgra:allow_fallback=1:offset_x={rel_x}:offset_y={rel_y}:video_size={dda_w}x{dda_h}"
                );

                let video_chain = match enc_cfg.encoder {
                    DesktopVideoEncoder::NvencD3d11 | DesktopVideoEncoder::AmfD3d11Direct => {
                        use_d3d11_zero_copy = true;
                        format!("{dda_src}[vout]")
                    }
                    DesktopVideoEncoder::AmfD3d11Nv12 => {
                        use_d3d11_zero_copy = true;
                        format!("{dda_src},scale_d3d11=format=nv12[vout]")
                    }
                    _ => {
                        use_d3d11_zero_copy = false;
                        if enc_cfg.supports_scale_d3d11 {
                            format!("{dda_src},scale_d3d11=format=nv12,hwdownload,format=nv12[vout]")
                        } else {
                            format!("{dda_src},hwdownload,format=bgra[vout]")
                        }
                    }
                };

                // Samostatný filtergraph výhradně pro video (0 vstupů -> nikdy neblokuje na zvuku)
                cmd.args(["-filter_complex", &video_chain]);

                if audio_inputs.len() == 2 {
                    // Druhý zcela nezávislý filtergraph (vlastní vlákno) pro mix mikrofonu a systému
                    cmd.args([
                        "-filter_complex",
                        "[0:a]aresample=async=1:first_pts=0[a1];[1:a]aresample=async=1:first_pts=0[a2];[a1][a2]amix=inputs=2:duration=longest:dropout_transition=0[aout]",
                        "-map",
                        "[vout]",
                        "-map",
                        "[aout]",
                    ]);
                } else if audio_inputs.len() == 1 {
                    cmd.args([
                        "-map",
                        "[vout]",
                        "-map",
                        "0:a:0",
                        "-af",
                        "aresample=async=1:first_pts=0",
                    ]);
                } else {
                    cmd.args(["-map", "[vout]", "-an"]);
                }
            }
            DesktopCaptureBackend::GdiGrab => {
                use_d3d11_zero_copy = false;
                cmd.args([
                    "-f",
                    "gdigrab",
                    "-framerate",
                    &fps_str,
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

                for dev in &audio_inputs {
                    cmd.args([
                        "-f",
                        "dshow",
                        "-audio_buffer_size",
                        "25",
                        "-rtbufsize",
                        "64M",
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
            }
        }
        if !use_d3d11_zero_copy {
            cmd.args(["-filter_threads", "0", "-sws_flags", "fast_bilinear"]);
        }

        // Výběr kodéru: GPU HW kodér (NVENC / AMD AMF / Intel QSV / MediaFoundation) nebo vícevláknový libx264
        match enc_cfg.encoder {
            DesktopVideoEncoder::NvencD3d11 | DesktopVideoEncoder::Nvenc => {
                cmd.args([
                    "-c:v",
                    "h264_nvenc",
                    "-preset",
                    "p1",
                    "-tune",
                    "ll",
                    "-rc",
                    "vbr",
                    "-cq",
                    "23",
                    "-b:v",
                    "0",
                    "-profile:v",
                    "high",
                ]);
                if !use_d3d11_zero_copy {
                    cmd.args(["-pix_fmt", "nv12"]);
                }
            }
            DesktopVideoEncoder::AmfD3d11Nv12
            | DesktopVideoEncoder::AmfD3d11Direct
            | DesktopVideoEncoder::Amf => {
                let amf_usage = if enc_cfg.amf_low_latency {
                    "lowlatency"
                } else {
                    "transcoding"
                };
                cmd.args([
                    "-c:v",
                    "h264_amf",
                    "-usage",
                    amf_usage,
                    "-quality",
                    "speed",
                    "-rc",
                    "cqp",
                    "-qp_i",
                    "22",
                    "-qp_p",
                    "22",
                ]);
                if !use_d3d11_zero_copy {
                    cmd.args(["-pix_fmt", "nv12"]);
                }
            }
            DesktopVideoEncoder::Qsv => {
                cmd.args([
                    "-c:v",
                    "h264_qsv",
                    "-preset",
                    "veryfast",
                    "-global_quality",
                    "23",
                    "-pix_fmt",
                    "nv12",
                ]);
            }
            DesktopVideoEncoder::MediaFoundation => {
                cmd.args([
                    "-c:v",
                    "h264_mf",
                    "-hw_encoding",
                    "true",
                    "-rate_control",
                    "quality",
                    "-quality",
                    "75",
                    "-pix_fmt",
                    "nv12",
                ]);
            }
            DesktopVideoEncoder::Libx264 => {
                cmd.args([
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-threads",
                    "0",
                    "-crf",
                    "22",
                    "-pix_fmt",
                    "yuv420p",
                ]);
            }
        }

        // VFR režim s mikrosekundovými PTS z ddagrab/gdigrab (timescale 90000) zachová každý snímek 1:1
        // bez zbytečného zahazování/zdvojování snímků při drobném jitteru DWM kompozitoru.
        cmd.args([
            "-fps_mode",
            "vfr",
            "-g",
            &gop_str,
            "-video_track_timescale",
            "90000",
            "-movflags",
            "+frag_keyframe+empty_moov+default_base_moof",
        ]);

        let seg_has_audio = !audio_inputs.is_empty();
        if seg_has_audio {
            rec.has_audio = true;
            cmd.args(["-c:a", "aac", "-b:a", "128k"]);
        }

        if enc_cfg.supports_mux_thread_queue_size {
            cmd.args(["-thread_queue_size", "1024"]);
        }

        cmd.arg(&seg_path);
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Nepodařilo se spustit záznam FFmpeg: {e}"))?;

        // Sbíráme stderr FFmpeg na pozadí, aby nikdy neblokoval rouru a abychom znali přesnou příčinu chyby
        if let Some(stderr) = child.stderr.take() {
            let stderr_store = rec.last_ffmpeg_stderr.clone();
            thread::spawn(move || {
                let reader = BufReader::new(stderr);
                for line_res in reader.lines() {
                    let Ok(line) = line_res else { break };
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Ok(mut buf) = stderr_store.lock() {
                        if !buf.is_empty() {
                            buf.push('\n');
                        }
                        buf.push_str(trimmed);
                        if buf.len() > 1400 {
                            let start = buf.len() - 1400;
                            let safe_start = buf
                                .char_indices()
                                .find(|(idx, _)| *idx >= start)
                                .map(|(idx, _)| idx)
                                .unwrap_or(0);
                            buf.drain(..safe_start);
                        }
                    };
                }
            });
        }

        rec.segments.push(RecordedSegmentMeta {
            path: seg_path,
            has_audio: seg_has_audio,
            encoder: enc_cfg.encoder,
        });
        rec.current_child = Some(child);
        rec.started_segment_at = Some(Instant::now());
        Ok(())
    }
}

fn stop_ffmpeg_child(mut child: Child) {
    // Korektní ukončení FFmpeg zapsáním 'q' na stdin (volat MIMO MutexGuard!)
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(b"q\n");
        let _ = stdin.flush();
    }

    let wait_start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) => {
                if wait_start.elapsed() > Duration::from_secs(6) {
                    let _ = child.kill();
                    let _ = child.wait();
                    break;
                }
                thread::sleep(Duration::from_millis(35));
            }
            Err(_) => break,
        }
    }
}

fn take_active_ffmpeg_child(rec: &mut ActiveVideoRecording) -> Option<Child> {
    if let Some(started) = rec.started_segment_at.take() {
        rec.accumulated_ms = rec
            .accumulated_ms
            .saturating_add(started.elapsed().as_millis() as u64);
    }
    rec.current_child.take()
}

fn compute_segments_size(segments: &[RecordedSegmentMeta]) -> u64 {
    segments
        .iter()
        .filter_map(|seg| fs::metadata(&seg.path).ok().map(|m| m.len()))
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

fn emit_video_error(app: &AppHandle, message: String) {
    let _ = app.emit("snipmark://video-error", message);
}

pub fn take_pending_video_ready(app: &AppHandle) -> Option<DesktopVideoReadyPayload> {
    let state = app.try_state::<AppVideoState>()?;
    let payload = state.pending_ready_video.lock().ok().and_then(|mut g| g.take());
    payload
}

fn merge_recorded_segments(
    ffmpeg_path: &Path,
    temp_dir: &Path,
    valid_segments: &[RecordedSegmentMeta],
    fps: u32,
) -> PathBuf {
    if valid_segments.len() == 1 {
        let remuxed_path = temp_dir.join("final.mp4");
        let remux_ok = new_silent_command(ffmpeg_path)
            .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
            .arg(&valid_segments[0].path)
            .args(["-c", "copy", "-movflags", "+faststart"])
            .arg(&remuxed_path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        if remux_ok
            && fs::metadata(&remuxed_path)
                .map(|m| m.len() > 256)
                .unwrap_or(false)
        {
            return remuxed_path;
        }
        return valid_segments[0].path.clone();
    }

    let any_audio = valid_segments.iter().any(|s| s.has_audio);
    let all_audio = valid_segments.iter().all(|s| s.has_audio);
    let first_encoder = valid_segments[0].encoder;
    let uniform_encoder = valid_segments.iter().all(|s| s.encoder == first_encoder);

    // Pokud některé segmenty mají zvuk a jiné ne (např. uživatel přepnul mikrofon během záznamu),
    // doplníme němým segmentům tichou AAC stopu bez překódování videa, aby šly všechny beze ztrát spojit.
    let mut normalized_paths: Vec<PathBuf> = Vec::with_capacity(valid_segments.len());
    for (idx, seg) in valid_segments.iter().enumerate() {
        if any_audio && !seg.has_audio {
            let padded_path = temp_dir.join(format!("seg_{idx}_sil.mp4"));
            let pad_ok = new_silent_command(ffmpeg_path)
                .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
                .arg(&seg.path)
                .args([
                    "-f",
                    "lavfi",
                    "-i",
                    "anullsrc=r=48000:cl=stereo",
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    "-c:v",
                    "copy",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "128k",
                    "-shortest",
                    "-movflags",
                    "+faststart",
                ])
                .arg(&padded_path)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .map(|s| s.success())
                .unwrap_or(false);

            if pad_ok
                && fs::metadata(&padded_path)
                    .map(|m| m.len() > 256)
                    .unwrap_or(false)
            {
                normalized_paths.push(padded_path);
                continue;
            }
        }
        normalized_paths.push(seg.path.clone());
    }

    let list_path = temp_dir.join("concat.txt");
    let merged_path = temp_dir.join("merged.mp4");
    let list_content: String = normalized_paths
        .iter()
        .map(|p| {
            let escaped = p.to_string_lossy().replace('\'', "'\\''");
            format!("file '{escaped}'\n")
        })
        .collect();
    let _ = fs::write(&list_path, list_content);

    // 1. Rychlé bez-rekódovací spojení (-c copy), pokud jsou toky kompatibilní
    if uniform_encoder && (all_audio || !any_audio || normalized_paths.len() == valid_segments.len())
    {
        let concat_ok = new_silent_command(ffmpeg_path)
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

        if concat_ok
            && fs::metadata(&merged_path)
                .map(|m| m.len() > 256)
                .unwrap_or(false)
        {
            return merged_path;
        }
    }

    // 2. Bezpečný fallback přes filter_complex concat + rychlé překódování, aby se NIKDY nezahodily segmenty 1..N
    let reencoded_path = temp_dir.join("merged_reenc.mp4");
    let fps_str = fps.clamp(6, 60).to_string();
    let mut cmd = new_silent_command(ffmpeg_path);
    cmd.args(["-y", "-hide_banner", "-loglevel", "error"]);
    for p in &normalized_paths {
        cmd.arg("-i").arg(p);
    }

    let n = normalized_paths.len();
    let mut fc = String::new();
    for i in 0..n {
        if any_audio {
            fc.push_str(&format!(
                "[{i}:v:0]fps={fps_str},format=yuv420p,setpts=PTS-STARTPTS[v{i}];[{i}:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a{i}];"
            ));
        } else {
            fc.push_str(&format!(
                "[{i}:v:0]fps={fps_str},format=yuv420p,setpts=PTS-STARTPTS[v{i}];"
            ));
        }
    }
    for i in 0..n {
        if any_audio {
            fc.push_str(&format!("[v{i}][a{i}]"));
        } else {
            fc.push_str(&format!("[v{i}]"));
        }
    }
    if any_audio {
        fc.push_str(&format!("concat=n={n}:v=1:a=1[vout][aout]"));
        cmd.args([
            "-filter_complex",
            &fc,
            "-map",
            "[vout]",
            "-map",
            "[aout]",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "21",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "128k",
            "-movflags",
            "+faststart",
        ]);
    } else {
        fc.push_str(&format!("concat=n={n}:v=1:a=0[vout]"));
        cmd.args([
            "-filter_complex",
            &fc,
            "-map",
            "[vout]",
            "-an",
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "21",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
        ]);
    }

    let reenc_ok = cmd
        .arg(&reencoded_path)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .map(|s| s.success())
        .unwrap_or(false);

    if reenc_ok
        && fs::metadata(&reencoded_path)
            .map(|m| m.len() > 256)
            .unwrap_or(false)
    {
        return reencoded_path;
    }

    valid_segments[0].path.clone()
}

pub fn start_video_recording_workflow(
    app: AppHandle,
    target: VideoCaptureTarget,
    settings: VideoRecordingSettings,
    main_was_visible: bool,
) -> Result<(), String> {
    // Nejprve vyčteme cachovanou cestu k FFmpeg a audio zařízením (0 ms bez spouštění podprocesu)
    let cached_env = if let Some(state) = app.try_state::<AppVideoState>() {
        let env = state.cached_ffmpeg.lock().ok().and_then(|g| g.clone());
        env
    } else {
        None
    };

    let ffmpeg_path = match cached_env.as_ref() {
        Some(env)
            if env.ffmpeg_path.is_file()
                || env.ffmpeg_path.as_os_str() == "ffmpeg"
                || env.ffmpeg_path.as_os_str() == "ffmpeg.exe" =>
        {
            env.ffmpeg_path.clone()
        }
        _ => resolve_ffmpeg_path(&app).ok_or_else(|| {
            "Nativní kodér FFmpeg nebyl nalezen. Nainstalujte produkční verzi SnipMark nebo přidejte ffmpeg.exe do PATH.".to_string()
        })?,
    };

    // Pokud již probíhá předchozí záznam, korektně ho zrušíme
    let _ = handle_video_control_command(&app, VideoControlCommand::Cancel);

    close_all_capture_overlays(&app);

    let want_mic = settings.audio_mode == "mic" || settings.audio_mode == "both";
    let want_sys = settings.audio_mode == "system" || settings.audio_mode == "both";
    let needs_audio_probe = (want_mic || want_sys) && cached_env.is_none();

    let (mic_device, loopback_device) = match cached_env {
        Some(env) => (env.default_mic, env.system_loopback),
        None => (None, None),
    };

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let temp_dir = std::env::temp_dir().join(format!("snipmark_video_{ts}"));
    fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("Nepodařilo se vytvořit dočasnou složku pro záznam: {e}"))?;

    let even_w = (target.width & !1).max(16);
    let even_h = (target.height & !1).max(16);
    let (initial_backend, target_adapter_idx, target_vendor_id) =
        select_initial_capture_backend(&app, &target);

    let cached_encoder_cfg = get_cached_encoder_config(&app, target_adapter_idx);
    let initial_encoder_cfg = cached_encoder_cfg.unwrap_or_default();
    let needs_encoder_probe = cached_encoder_cfg.is_none() && cfg!(target_os = "windows");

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
        mic_enabled: want_mic && (mic_device.is_some() || needs_audio_probe),
        system_audio_enabled: want_sys && (loopback_device.is_some() || needs_audio_probe),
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
    let fx_watcher_stop = Arc::new(AtomicBool::new(false));
    let ffmpeg_for_probes = ffmpeg_path.clone();
    let active_arc = Arc::new(Mutex::new(ActiveVideoRecording {
        ffmpeg_path,
        temp_dir,
        target: target.clone(),
        settings: settings.clone(),
        capture_backend: initial_backend,
        encoder_config: initial_encoder_cfg,
        hud_overlaps_capture: true,
        keep_fx_overlay_open: false,
        fx_watcher_stop: fx_watcher_stop.clone(),
        mic_device,
        loopback_device,
        segments: Vec::new(),
        current_child: None,
        last_ffmpeg_stderr: Arc::new(Mutex::new(String::new())),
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
        if let Ok(mut pending) = state.pending_ready_video.lock() {
            *pending = None;
        };
    }

    // Přepneme Windows plánovač po dobu nahrávání z 15,625 ms na přesný 1 ms takt,
    // aby ddagrab/gdigrab i dshow časovaly 30/60 FPS snímky bez mikro-zadrhávání.
    enable_windows_high_res_timer();

    emit_video_status(&app, &initial_status);

    // Otevřeme ovládací HUD; nativní 1px Win32 rámeček otevíráme jen pro ddagrab (a mimo fullscreen),
    // aby při fallbacku na gdigrab nikdy nebrzdil BitBlt přes WS_EX_LAYERED / WDA_EXCLUDEFROMCAPTURE.
    let use_gdigrab = matches!(initial_backend, DesktopCaptureBackend::GdiGrab);
    let hud_overlaps = match open_video_hud_window(&app, &target, even_w, even_h, use_gdigrab) {
        Ok(overlaps) => overlaps,
        Err(err) => {
            {
                let state = app.state::<AppVideoState>();
                if let Ok(mut guard) = state.active.lock() {
                    *guard = None;
                };
            }
            disable_windows_high_res_timer();
            return Err(err);
        }
    };
    if let Ok(mut rec) = active_arc.lock() {
        rec.hud_overlaps_capture = hud_overlaps;
    };

    if matches!(initial_backend, DesktopCaptureBackend::DdaGrab { .. }) {
        open_native_video_border(target.x, target.y, even_w, even_h, &target.monitor);
    }

    // FX vrstvu (kliknutí / klávesy / webkamera) otevřeme pouze tehdy, když ji uživatel zapnul
    let passive_fx_requested = settings.highlight_clicks || settings.show_keystrokes;
    let open_fx_now = match initial_backend {
        DesktopCaptureBackend::DdaGrab { .. } => {
            passive_fx_requested || settings.enable_webcam_pip
        }
        DesktopCaptureBackend::GdiGrab => settings.enable_webcam_pip,
    };
    if open_fx_now {
        if let Ok(mut rec) = active_arc.lock() {
            rec.keep_fx_overlay_open = true;
        };
        let _ = open_video_fx_overlay_window(&app, &target.monitor);
        if passive_fx_requested {
            spawn_windows_input_fx_watcher(
                app.clone(),
                stop_flag.clone(),
                fx_watcher_stop.clone(),
                settings.highlight_clicks,
                settings.show_keystrokes,
            );
        }
    }

    let app_clone = app.clone();
    thread::spawn(move || {
        // Sonda audio zařízení na pozadí během odpočtu (pokud ještě nejsou v cache)
        let audio_probe_handle = if needs_audio_probe {
            let ff = ffmpeg_for_probes.clone();
            Some(thread::spawn(move || {
                let devices = detect_dshow_audio_devices(&ff);
                let (mic, lb) = classify_audio_devices(&devices);
                (devices, mic, lb)
            }))
        } else {
            None
        };

        // Sonda nejrychlejšího D3D11 zero-copy GPU kodéru přímo pro adaptér monitoru během odpočtu
        let encoder_probe_handle = if needs_encoder_probe {
            let ff = ffmpeg_for_probes.clone();
            Some(thread::spawn(move || {
                probe_encoder_for_adapter(&ff, target_adapter_idx, target_vendor_id)
            }))
        } else {
            None
        };

        // 1. Odpočet před začátkem (přesné 1s takty bez zamrzání na jedničce)
        let countdown = settings.countdown_seconds;
        if countdown > 0 {
            for rem in (1..=countdown).rev() {
                if stop_flag.load(Ordering::Relaxed) {
                    return;
                }
                let st_opt = {
                    if let Ok(mut rec) = active_arc.lock() {
                        if rec.cancelled {
                            return;
                        }
                        rec.status.phase = "countdown".to_string();
                        rec.status.countdown_remaining = rem;
                        Some(rec.status.clone())
                    } else {
                        None
                    }
                };
                if let Some(st) = st_opt {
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

        // Doplnění detekovaných audio zařízení, pokud běžela sonda na pozadí
        if let Some(handle) = audio_probe_handle {
            if let Ok((devices, mic, lb)) = handle.join() {
                if let Some(state) = app_clone.try_state::<AppVideoState>() {
                    if let Ok(mut guard) = state.cached_ffmpeg.lock() {
                        *guard = Some(CachedFfmpegEnv {
                            ffmpeg_path: ffmpeg_for_probes.clone(),
                            audio_devices: devices,
                            default_mic: mic.clone(),
                            system_loopback: lb.clone(),
                        });
                    };
                }
                if let Ok(mut rec) = active_arc.lock() {
                    rec.mic_device = mic.clone();
                    rec.loopback_device = lb.clone();
                    rec.status.mic_enabled = want_mic && mic.is_some();
                    rec.status.system_audio_enabled = want_sys && lb.is_some();
                };
            }
        }

        // Aplikace výsledku sondy GPU kodéru pro daný DXGI adaptér
        if let Some(handle) = encoder_probe_handle {
            if let Ok(best_cfg) = handle.join() {
                cache_encoder_config(&app_clone, target_adapter_idx, best_cfg);
                if let Ok(mut rec) = active_arc.lock() {
                    rec.encoder_config = best_cfg;
                };
            }
        } else if let Some(cached_cfg) = get_cached_encoder_config(&app_clone, target_adapter_idx) {
            if let Ok(mut rec) = active_arc.lock() {
                rec.encoder_config = cached_cfg;
            };
        }

        if stop_flag.load(Ordering::Relaxed) {
            return;
        }

        // 2. Spuštění FFmpeg nahrávání
        let spawn_result = {
            let Ok(mut rec) = active_arc.lock() else {
                return;
            };
            if rec.cancelled {
                return;
            }
            match spawn_ffmpeg_segment(&mut rec) {
                Ok(()) => {
                    rec.status.phase = "recording".to_string();
                    rec.status.countdown_remaining = 0;
                    Ok(rec.status.clone())
                }
                Err(err) => {
                    rec.status.phase = "error".to_string();
                    rec.status.message = Some(err.clone());
                    Err((rec.status.clone(), err))
                }
            }
        };

        match spawn_result {
            Ok(st) => emit_video_status(&app_clone, &st),
            Err((st, err)) => {
                disable_windows_high_res_timer();
                close_native_video_border();
                emit_video_status(&app_clone, &st);
                emit_video_error(&app_clone, err);
                return;
            }
        }

        // Vícekroková kontrola zdraví startu (zero-copy GPU -> HW kodér přes RAM -> libx264 -> ddagrab adaptér 1 -> gdigrab).
        // Jakmile segment začne zapisovat data (> 512 B) a proces žije, okamžitě pokračujeme.
        for _attempt in 0..5 {
            if stop_flag.load(Ordering::Relaxed) {
                return;
            }

            let mut exited_with_error = false;

            for _step in 0..8 {
                thread::sleep(Duration::from_millis(120));
                if stop_flag.load(Ordering::Relaxed) {
                    return;
                }
                let check = {
                    let Ok(mut rec) = active_arc.lock() else {
                        return;
                    };
                    if rec.status.phase != "recording" || rec.cancelled {
                        return;
                    }
                    let exited = rec
                        .current_child
                        .as_mut()
                        .and_then(|c| c.try_wait().ok().flatten());
                    let seg_bytes = rec
                        .segments
                        .last()
                        .and_then(|s| fs::metadata(&s.path).ok().map(|m| m.len()))
                        .unwrap_or(0);
                    (exited, seg_bytes)
                };

                if let Some(exit_status) = check.0 {
                    if !exit_status.success() {
                        exited_with_error = true;
                        break;
                    }
                } else if check.1 > 512 {
                    break;
                }
            }

            if !exited_with_error {
                // Start proběhl v pořádku — uložíme ověřený backend a kodér pro adaptér do cache
                if let Ok(rec) = active_arc.lock() {
                    if rec.status.phase == "recording" {
                        let mon_id = rec.target.monitor.id;
                        let backend = rec.capture_backend;
                        let enc_cfg = rec.encoder_config;
                        let adapter_for_cache = match backend {
                            DesktopCaptureBackend::DdaGrab {
                                adapter_idx: Some(a),
                                ..
                            } => a,
                            _ => target_adapter_idx,
                        };
                        drop(rec);
                        cache_capture_backend(&app_clone, mon_id, backend);
                        cache_encoder_config(&app_clone, adapter_for_cache, enc_cfg);
                    }
                }
                break;
            }

            // Proces FFmpeg selhal při startu — přepneme o stupeň níže bez přerušení relace
            let mut close_border_now = false;
            let mut close_fx_window = false;
            let mut relax_hud_protection_now = false;
            let mut fatal_fallback_error: Option<(DesktopVideoStatus, String)> = None;

            if let Ok(mut rec) = active_arc.lock() {
                rec.current_child = None;
                rec.started_segment_at = None;
                if let Some(failed_seg) = rec.segments.pop() {
                    let _ = fs::remove_file(failed_seg.path);
                }

                let stderr_msg_now = read_ffmpeg_stderr_summary(&rec.last_ffmpeg_stderr);
                let stderr_lower = stderr_msg_now.to_lowercase();
                let is_audio_input_error = (rec.status.mic_enabled || rec.status.system_audio_enabled)
                    && (stderr_lower.contains("audio=")
                        || stderr_lower.contains("dshow")
                        || stderr_lower.contains("could not run graph"));

                let next_plan = if is_audio_input_error {
                    // Chyba zvukového vstupu nesouvisí s GPU kodérem ani ddagrab — neotravujeme cache video backendu
                    false
                } else if matches!(
                    rec.encoder_config.encoder,
                    DesktopVideoEncoder::NvencD3d11
                        | DesktopVideoEncoder::AmfD3d11Nv12
                        | DesktopVideoEncoder::AmfD3d11Direct
                ) {
                    // 1) Pokud selhal přímý D3D11 zero-copy vstup do HW kodéru, ponecháme HW kodér se stažením NV12
                    rec.encoder_config.encoder = match rec.encoder_config.encoder {
                        DesktopVideoEncoder::NvencD3d11 => DesktopVideoEncoder::Nvenc,
                        _ => DesktopVideoEncoder::Amf,
                    };
                    rec.encoder_config.supports_scale_d3d11 = false;
                    cache_encoder_config(&app_clone, target_adapter_idx, rec.encoder_config);
                    true
                } else if rec.encoder_config.encoder != DesktopVideoEncoder::Libx264 {
                    // 2) Pokud selhal i samotný HW kodér, přepneme na vícevláknový CPU libx264
                    rec.encoder_config.encoder = DesktopVideoEncoder::Libx264;
                    rec.encoder_config.supports_scale_d3d11 = false;
                    cache_encoder_config(&app_clone, target_adapter_idx, rec.encoder_config);
                    true
                } else if let DesktopCaptureBackend::DdaGrab {
                    adapter_idx: None,
                    output_idx,
                } = rec.capture_backend
                {
                    // 3) Hybridní notebooky (iGPU + dGPU): zkusíme druhý DXGI adaptér (adapter 1)
                    rec.capture_backend = DesktopCaptureBackend::DdaGrab {
                        adapter_idx: Some(1),
                        output_idx: if rec.target.monitor.is_primary {
                            0
                        } else {
                            output_idx
                        },
                    };
                    true
                } else if matches!(rec.capture_backend, DesktopCaptureBackend::DdaGrab { .. }) {
                    // 4) Univerzální fallback na gdigrab (bez WS_EX_LAYERED rámečku a pasivní FX vrstvy)
                    rec.capture_backend = DesktopCaptureBackend::GdiGrab;
                    let mon_id = rec.target.monitor.id;
                    cache_capture_backend(&app_clone, mon_id, DesktopCaptureBackend::GdiGrab);
                    close_border_now = true;
                    if !rec.hud_overlaps_capture {
                        relax_hud_protection_now = true;
                    }
                    if !rec.settings.enable_webcam_pip {
                        rec.keep_fx_overlay_open = false;
                        rec.fx_watcher_stop.store(true, Ordering::Relaxed);
                        close_fx_window = true;
                    }
                    true
                } else {
                    false
                };

                if next_plan {
                    if let Err(err) = spawn_ffmpeg_segment(&mut rec) {
                        rec.status.phase = "error".to_string();
                        rec.status.message = Some(err.clone());
                        fatal_fallback_error = Some((rec.status.clone(), err));
                    }
                } else {
                    let stderr_msg = if stderr_msg_now.is_empty() {
                        read_ffmpeg_stderr_summary(&rec.last_ffmpeg_stderr)
                    } else {
                        stderr_msg_now
                    };
                    let err = if stderr_msg.is_empty() {
                        "Záznam videa se nepodařilo spustit (FFmpeg skončil s chybou).".to_string()
                    } else {
                        format!("Záznam videa selhal: {stderr_msg}")
                    };
                    rec.status.phase = "error".to_string();
                    rec.status.message = Some(err.clone());
                    fatal_fallback_error = Some((rec.status.clone(), err));
                }
            };

            if close_border_now {
                close_native_video_border();
            }
            if relax_hud_protection_now {
                if let Some(hud_win) = app_clone.get_webview_window("capture-video-hud") {
                    let _ = hud_win.set_content_protected(false);
                }
            }
            if close_fx_window {
                if let Some(fx_win) = app_clone.get_webview_window("capture-video-fx") {
                    let _ = fx_win.hide();
                    let _ = fx_win.close();
                }
            }
            if let Some((st, err)) = fatal_fallback_error {
                disable_windows_high_res_timer();
                close_native_video_border();
                emit_video_status(&app_clone, &st);
                emit_video_error(&app_clone, err);
                return;
            }
        }

        // 3. Periodický update času, velikosti souboru a hlídání živosti FFmpeg
        while !stop_flag.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(300));
            if stop_flag.load(Ordering::Relaxed) {
                break;
            }

            let mut fatal_error: Option<String> = None;
            let mut close_fx_on_recovery = false;
            let mut close_border_on_recovery = false;
            let mut relax_hud_on_recovery = false;
            let status_snapshot = {
                let Ok(mut rec) = active_arc.lock() else {
                    break;
                };
                if rec.status.phase == "recording" {
                    // Kontrola, zda proces FFmpeg neočekávaně neskončil (např. DXGI_ERROR_ACCESS_LOST při přepnutí oken / UAC)
                    let exited_unexpectedly = rec
                        .current_child
                        .as_mut()
                        .and_then(|c| c.try_wait().ok().flatten());

                    if let Some(exit_status) = exited_unexpectedly {
                        if let Some(started) = rec.started_segment_at.take() {
                            rec.accumulated_ms = rec
                                .accumulated_ms
                                .saturating_add(started.elapsed().as_millis() as u64);
                        }
                        rec.current_child = None;

                        if matches!(rec.capture_backend, DesktopCaptureBackend::DdaGrab { .. })
                            && !rec.cancelled
                        {
                            // Automatické zotavení na gdigrab bez ztráty dosavadního záznamu
                            rec.capture_backend = DesktopCaptureBackend::GdiGrab;
                            let mon_id = rec.target.monitor.id;
                            cache_capture_backend(&app_clone, mon_id, DesktopCaptureBackend::GdiGrab);
                            close_border_on_recovery = true;
                            if !rec.hud_overlaps_capture {
                                relax_hud_on_recovery = true;
                            }
                            if !rec.settings.enable_webcam_pip {
                                rec.keep_fx_overlay_open = false;
                                rec.fx_watcher_stop.store(true, Ordering::Relaxed);
                                close_fx_on_recovery = true;
                            }
                            if let Err(err) = spawn_ffmpeg_segment(&mut rec) {
                                rec.status.phase = "error".to_string();
                                rec.status.message = Some(err.clone());
                                fatal_error = Some(err);
                            }
                        } else if !rec.cancelled {
                            let stderr_msg = read_ffmpeg_stderr_summary(&rec.last_ffmpeg_stderr);
                            let msg = if stderr_msg.is_empty() {
                                format!(
                                    "Záznam videa byl nečekaně přerušen (FFmpeg kód {}).",
                                    exit_status.code().unwrap_or(-1)
                                )
                            } else {
                                format!("Záznam videa selhal: {stderr_msg}")
                            };
                            rec.status.phase = "error".to_string();
                            rec.status.message = Some(msg.clone());
                            fatal_error = Some(msg);
                        }
                    }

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
            if close_border_on_recovery {
                close_native_video_border();
            }
            if relax_hud_on_recovery {
                if let Some(hud_win) = app_clone.get_webview_window("capture-video-hud") {
                    let _ = hud_win.set_content_protected(false);
                }
            }
            if close_fx_on_recovery {
                if let Some(fx_win) = app_clone.get_webview_window("capture-video-fx") {
                    let _ = fx_win.hide();
                    let _ = fx_win.close();
                }
            }
            if let Some(st) = status_snapshot {
                emit_video_status(&app_clone, &st);
            }
            if let Some(err_msg) = fatal_error {
                disable_windows_high_res_timer();
                close_native_video_border();
                emit_video_error(&app_clone, err_msg);
                break;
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

fn ensure_audio_devices_loaded(app: &AppHandle, active_arc: &Arc<Mutex<ActiveVideoRecording>>) {
    let (needs_probe, ffmpeg_path) = {
        let Ok(rec) = active_arc.lock() else {
            return;
        };
        (
            rec.mic_device.is_none() && rec.loopback_device.is_none(),
            rec.ffmpeg_path.clone(),
        )
    };
    if !needs_probe {
        return;
    }

    let devices = detect_dshow_audio_devices(&ffmpeg_path);
    let (mic, lb) = classify_audio_devices(&devices);

    if let Some(state) = app.try_state::<AppVideoState>() {
        if let Ok(mut guard) = state.cached_ffmpeg.lock() {
            *guard = Some(CachedFfmpegEnv {
                ffmpeg_path,
                audio_devices: devices,
                default_mic: mic.clone(),
                system_loopback: lb.clone(),
            });
        };
    }

    if let Ok(mut rec) = active_arc.lock() {
        if rec.mic_device.is_none() {
            rec.mic_device = mic;
        }
        if rec.loopback_device.is_none() {
            rec.loopback_device = lb;
        }
    };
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
            let (st, monitor, keep_fx, session_stop_flag) = {
                let mut rec = active_arc
                    .lock()
                    .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                rec.status.live_draw_mode = !rec.status.live_draw_mode;
                (
                    rec.status.clone(),
                    rec.target.monitor.clone(),
                    rec.keep_fx_overlay_open,
                    rec.stop_flag.clone(),
                )
            };
            emit_video_status(app, &st);

            if st.live_draw_mode {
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
            ensure_audio_devices_loaded(app, &active_arc);
            let (child_to_stop, was_recording, toggled) = {
                let mut rec = active_arc
                    .lock()
                    .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                if rec.mic_device.is_some() {
                    rec.status.mic_enabled = !rec.status.mic_enabled;
                    let is_rec = rec.status.phase == "recording";
                    let child = if is_rec {
                        take_active_ffmpeg_child(&mut rec)
                    } else {
                        None
                    };
                    (child, is_rec, true)
                } else {
                    (None, false, false)
                }
            };
            if toggled {
                if let Some(child) = child_to_stop {
                    stop_ffmpeg_child(child);
                }
                let st_opt = {
                    let mut rec = active_arc
                        .lock()
                        .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                    if was_recording && rec.status.phase == "recording" && !rec.cancelled {
                        let _ = spawn_ffmpeg_segment(&mut rec);
                    }
                    Some(rec.status.clone())
                };
                if let Some(st) = st_opt {
                    emit_video_status(app, &st);
                }
            }
        }
        VideoControlCommand::ToggleSystemAudio => {
            ensure_audio_devices_loaded(app, &active_arc);
            let (child_to_stop, was_recording, toggled) = {
                let mut rec = active_arc
                    .lock()
                    .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                if rec.loopback_device.is_some() {
                    rec.status.system_audio_enabled = !rec.status.system_audio_enabled;
                    let is_rec = rec.status.phase == "recording";
                    let child = if is_rec {
                        take_active_ffmpeg_child(&mut rec)
                    } else {
                        None
                    };
                    (child, is_rec, true)
                } else {
                    (None, false, false)
                }
            };
            if toggled {
                if let Some(child) = child_to_stop {
                    stop_ffmpeg_child(child);
                }
                let st_opt = {
                    let mut rec = active_arc
                        .lock()
                        .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                    if was_recording && rec.status.phase == "recording" && !rec.cancelled {
                        let _ = spawn_ffmpeg_segment(&mut rec);
                    }
                    Some(rec.status.clone())
                };
                if let Some(st) = st_opt {
                    emit_video_status(app, &st);
                }
            }
        }
        VideoControlCommand::Pause => {
            let child_to_stop = {
                let mut rec = active_arc
                    .lock()
                    .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                if rec.status.phase == "recording" {
                    rec.status.phase = "paused".to_string();
                    take_active_ffmpeg_child(&mut rec)
                } else {
                    return Ok(());
                }
            };
            if let Some(child) = child_to_stop {
                stop_ffmpeg_child(child);
            }
            let st = {
                let mut rec = active_arc
                    .lock()
                    .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                rec.status.elapsed_ms = rec.accumulated_ms;
                rec.status.file_size_bytes = compute_segments_size(&rec.segments);
                rec.status.clone()
            };
            update_native_video_border_paused(true);
            emit_video_status(app, &st);
        }
        VideoControlCommand::Resume => {
            let st_opt = {
                let mut rec = active_arc
                    .lock()
                    .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                if rec.status.phase == "paused" {
                    spawn_ffmpeg_segment(&mut rec)?;
                    rec.status.phase = "recording".to_string();
                    Some(rec.status.clone())
                } else {
                    None
                }
            };
            if let Some(st) = st_opt {
                update_native_video_border_paused(false);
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
            let (child_to_stop, temp_dir, main_was_visible) = {
                let mut rec = active_arc
                    .lock()
                    .map_err(|_| "Nelze uzamknout relaci videa.".to_string())?;
                rec.cancelled = true;
                rec.stop_flag.store(true, Ordering::Relaxed);
                rec.fx_watcher_stop.store(true, Ordering::Relaxed);
                let child = take_active_ffmpeg_child(&mut rec);
                (child, rec.temp_dir.clone(), rec.main_was_visible)
            };
            if let Some(child) = child_to_stop {
                stop_ffmpeg_child(child);
            }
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
                    finalizing_status,
                    child_to_stop,
                    ffmpeg_path,
                    temp_dir,
                    segments,
                    title,
                    width,
                    height,
                    fps,
                    elapsed_ms,
                    has_audio,
                    stderr_arc,
                ) = {
                    let Ok(mut rec) = active_arc.lock() else {
                        return;
                    };
                    rec.stop_flag.store(true, Ordering::Relaxed);
                    rec.fx_watcher_stop.store(true, Ordering::Relaxed);
                    rec.status.phase = "finalizing".to_string();
                    let st = rec.status.clone();
                    let child = take_active_ffmpeg_child(&mut rec);
                    (
                        st,
                        child,
                        rec.ffmpeg_path.clone(),
                        rec.temp_dir.clone(),
                        rec.segments.clone(),
                        rec.target.title.clone(),
                        rec.status.width,
                        rec.status.height,
                        rec.status.fps,
                        rec.accumulated_ms.max(200),
                        rec.has_audio,
                        rec.last_ffmpeg_stderr.clone(),
                    )
                };

                emit_video_status(&app_clone, &finalizing_status);
                if let Some(child) = child_to_stop {
                    stop_ffmpeg_child(child);
                }

                close_video_windows(&app_clone);

                let valid_segments: Vec<RecordedSegmentMeta> = segments
                    .into_iter()
                    .filter(|seg| fs::metadata(&seg.path).map(|m| m.len() > 256).unwrap_or(false))
                    .collect();

                if valid_segments.is_empty() {
                    let stderr_summary = read_ffmpeg_stderr_summary(&stderr_arc);
                    let _ = fs::remove_dir_all(&temp_dir);
                    emit_video_status(&app_clone, &DesktopVideoStatus::default());
                    restore_main_window(&app_clone);
                    let err_msg = if stderr_summary.is_empty() {
                        "Záznam neobsahuje žádná video data (FFmpeg nezapsal žádný snímek). Zkuste nahrávání spustit znovu.".to_string()
                    } else {
                        format!("Nahrávání videa selhalo: {stderr_summary}")
                    };
                    emit_video_error(&app_clone, err_msg);
                    return;
                }

                let final_path = merge_recorded_segments(&ffmpeg_path, &temp_dir, &valid_segments, fps);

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
                        // Uložíme hotové video i jako pending zálohu pro případ, že by se hlavní okno teprve probouzelo
                        if let Some(video_state) = app_clone.try_state::<AppVideoState>() {
                            if let Ok(mut slot) = video_state.pending_ready_video.lock() {
                                *slot = Some(payload.clone());
                            };
                        }
                        emit_video_status(&app_clone, &DesktopVideoStatus::default());
                        restore_main_window(&app_clone);
                        let _ = app_clone.emit("snipmark://video-ready", payload);
                    }
                    Err(err) => {
                        emit_video_status(&app_clone, &DesktopVideoStatus::default());
                        restore_main_window(&app_clone);
                        emit_video_error(
                            &app_clone,
                            format!("Nepodařilo se otevřít nahrané video v editoru: {err}"),
                        );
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

    let fallback_dims = if let Some(s) = app.try_state::<AppVideoState>() {
        let dims = s.last_video_dims.lock().ok().map(|d| *d);
        dims.unwrap_or((1920, 1080))
    } else {
        (1920, 1080)
    };
    let vid_w = req.width.filter(|&w| w >= 16).unwrap_or(fallback_dims.0);
    let vid_h = req.height.filter(|&h| h >= 16).unwrap_or(fallback_dims.1);

    let safe_start = req.trim_start.max(0.0);
    let safe_end = req.trim_end.max(safe_start + 0.1);
    let clip_duration = safe_end - safe_start;

    // Bleskový bezztrátový MP4 stream-copy (-c:v copy) za ~0,05 s bez překódování,
    // pokud uživatel nepřidal rozmazání citlivých oblastí a neořezával začátek videa.
    if ext == "mp4" && req.blur_regions.is_empty() && safe_start <= 0.05 {
        let _ = app.emit(
            "snipmark://video-export-progress",
            DesktopVideoExportProgress {
                percent: 45,
                stage: "Ukládám MP4 beze ztrát (přímá kopie H.264)…".to_string(),
            },
        );

        let mut copy_cmd = new_silent_command(&ffmpeg_path);
        copy_cmd
            .args(["-y", "-hide_banner", "-loglevel", "error", "-i"])
            .arg(&input_path)
            .args([
                "-t",
                &format!("{clip_duration:.3}"),
                "-map",
                "0:v:0",
            ]);
        if req.mute_audio {
            copy_cmd.arg("-an");
        } else {
            copy_cmd.args(["-map", "0:a?", "-c:a", "copy"]);
        }
        let copy_ok = copy_cmd
            .args(["-c:v", "copy", "-movflags", "+faststart"])
            .arg(&target_path)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);

        if copy_ok {
            let size_bytes = fs::metadata(&target_path).map(|m| m.len()).unwrap_or(0);
            if size_bytes > 256 {
                let _ = app.emit(
                    "snipmark://video-export-progress",
                    DesktopVideoExportProgress {
                        percent: 100,
                        stage: "Hotovo".to_string(),
                    },
                );
                return Ok(DesktopVideoExportResult {
                    saved_path: Some(target_path.to_string_lossy().to_string()),
                    cancelled: false,
                    size_bytes,
                });
            }
        }
    }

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
    if !req.blur_regions.is_empty() && safe_start > 0.0 {
        // Přesný frame-accurate seek pro časové rozmezí rozmazaných oblastí
        cmd.arg("-i").arg(&input_path);
        cmd.args([
            "-ss",
            &format!("{safe_start:.3}"),
            "-t",
            &format!("{clip_duration:.3}"),
        ]);
    } else {
        cmd.args(["-ss", &format!("{safe_start:.3}"), "-i"]);
        cmd.arg(&input_path);
        cmd.args(["-t", &format!("{clip_duration:.3}")]);
    }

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
        let export_fps = req.fps.clamp(6, 60);
        if !filter_parts.is_empty() {
            filter_parts.push(format!("{current_v}fps={export_fps}[vout]"));
            cmd.args([
                "-filter_complex",
                &filter_parts.join(";"),
                "-map",
                "[vout]",
            ]);
        } else {
            let fps_filter = format!("fps={export_fps}");
            cmd.args(["-map", "0:v:0", "-vf", fps_filter.as_str()]);
        }

        if req.mute_audio {
            cmd.arg("-an");
        } else {
            cmd.args(["-map", "0:a?"]);
        }

        if ext == "webm" {
            let (webm_crf, webm_audio_bitrate) = if export_fps <= 6 {
                ("40", "48k")
            } else if export_fps <= 15 {
                ("36", "64k")
            } else {
                ("32", "96k")
            };
            cmd.args([
                "-c:v",
                "libvpx-vp9",
                "-crf",
                webm_crf,
                "-b:v",
                "0",
                "-deadline",
                "good",
                "-cpu-used",
                "4",
            ]);
            if !req.mute_audio {
                cmd.args(["-c:a", "libopus", "-b:a", webm_audio_bitrate]);
            }
        } else {
            let (mp4_crf, mp4_audio_bitrate, gop_frames) = if export_fps <= 6 {
                ("29", "64k", (export_fps * 4).to_string())
            } else if export_fps <= 15 {
                ("25", "96k", (export_fps * 2).to_string())
            } else {
                ("21", "128k", export_fps.to_string())
            };
            cmd.args([
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-threads",
                "0",
                "-crf",
                mp4_crf,
                "-pix_fmt",
                "yuv420p",
                "-fps_mode",
                "cfr",
                "-g",
                gop_frames.as_str(),
                "-video_track_timescale",
                "90000",
                "-movflags",
                "+faststart",
            ]);
            if !req.mute_audio {
                cmd.args(["-c:a", "aac", "-b:a", mp4_audio_bitrate]);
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
