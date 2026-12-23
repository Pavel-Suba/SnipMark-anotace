use serde::Serialize;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};
use xcap::{Monitor, Window};

use crate::{
    close_all_capture_overlays, crop_rgba_buffer, finalize_and_show_action_popup,
    restore_main_window, AppCaptureState, MonitorInfo, WindowInfo,
};

/// Bezpečnostní kontrolní bod výšky rolujícího snímku (cca 12–15 obrazovek).
pub const CHECKPOINT_HEIGHT_PX: u32 = 15_000;

/// Absolutní horní strop výšky (ochrana RAM a WebView2 při opakovaném pokračování).
pub const HARD_MAX_HEIGHT_PX: u32 = 45_000;

/// Maximální počet kroků kolečka v jednom 15 000px úseku (dostatečná rezerva i pro jemné scrollování v PDF/Wordu).
const MAX_STEPS_PER_SEGMENT: u32 = 300;

/// Maximální délka trvání jednoho úseku v sekundách.
const MAX_SEGMENT_SECONDS: u64 = 120;

/// Počet po sobě jdoucích bezezměnných kroků pro rozpoznání konce stránky.
const STALL_FRAMES_TO_FINISH: u32 = 2;

/// Výchozí a hraniční počet zářezů kolečka myši za jeden krok (adaptivně se přizpůsobuje podle aplikace).
const INITIAL_WHEEL_NOTCHES: i32 = 4;
const MIN_WHEEL_NOTCHES: i32 = 2;
const MAX_WHEEL_NOTCHES: i32 = 18;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ScrollCommand {
    None,
    Continue,
    Finish,
    Cancel,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrollCaptureStatusPayload {
    pub phase: String, // "running" | "paused_limit" | "finishing" | "error"
    pub window_title: String,
    pub app_name: String,
    pub captured_width: u32,
    pub captured_height: u32,
    pub current_limit_px: u32,
    pub hard_max_px: u32,
    pub can_continue: bool,
    pub steps: u32,
    pub message: Option<String>,
}

pub struct ScrollControl {
    state: Mutex<(ScrollCommand, ScrollCaptureStatusPayload)>,
    cv: Condvar,
}

impl ScrollControl {
    pub fn new(initial: ScrollCaptureStatusPayload) -> Self {
        Self {
            state: Mutex::new((ScrollCommand::None, initial)),
            cv: Condvar::new(),
        }
    }

    pub fn update_status(&self, next: ScrollCaptureStatusPayload) {
        if let Ok(mut guard) = self.state.lock() {
            guard.1 = next;
        }
    }

    pub fn current_status(&self) -> ScrollCaptureStatusPayload {
        match self.state.lock() {
            Ok(guard) => guard.1.clone(),
            Err(_) => ScrollCaptureStatusPayload {
                phase: "error".to_string(),
                window_title: String::new(),
                app_name: String::new(),
                captured_width: 0,
                captured_height: 0,
                current_limit_px: CHECKPOINT_HEIGHT_PX,
                hard_max_px: HARD_MAX_HEIGHT_PX,
                can_continue: false,
                steps: 0,
                message: Some("Nepodařilo se načíst stav rolování.".to_string()),
            },
        }
    }

    pub fn send_command(&self, cmd: ScrollCommand) {
        if let Ok(mut guard) = self.state.lock() {
            guard.0 = cmd;
            self.cv.notify_all();
        }
    }

    pub fn take_command(&self) -> ScrollCommand {
        if let Ok(mut guard) = self.state.lock() {
            let cmd = guard.0;
            if cmd != ScrollCommand::None {
                guard.0 = ScrollCommand::None;
            }
            cmd
        } else {
            ScrollCommand::Cancel
        }
    }

    pub fn wait_for_decision(&self) -> ScrollCommand {
        let Ok(mut guard) = self.state.lock() else {
            return ScrollCommand::Cancel;
        };
        loop {
            if guard.0 != ScrollCommand::None {
                let cmd = guard.0;
                guard.0 = ScrollCommand::None;
                return cmd;
            }
            let (next_guard, _) = match self.cv.wait_timeout(guard, Duration::from_millis(120)) {
                Ok(res) => res,
                Err(_) => return ScrollCommand::Cancel,
            };
            guard = next_guard;
            if is_escape_pressed() {
                wait_for_escape_release();
                return ScrollCommand::Finish;
            }
        }
    }
}

#[cfg(target_os = "windows")]
mod win_input {
    use windows_sys::Win32::Foundation::{HWND, POINT};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        GetAsyncKeyState, SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_WHEEL, MOUSEINPUT,
        VK_ESCAPE,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        BringWindowToTop, GetCursorPos, IsIconic, IsWindow, SetCursorPos, SetForegroundWindow,
        ShowWindow, SW_RESTORE,
    };

    pub fn focus_window_and_center_cursor(window_id: u32, cx: i32, cy: i32) {
        unsafe {
            let hwnd = window_id as usize as HWND;
            if !hwnd.is_null() && IsWindow(hwnd) != 0 {
                if IsIconic(hwnd) != 0 {
                    ShowWindow(hwnd, SW_RESTORE);
                }
                let _ = BringWindowToTop(hwnd);
                let _ = SetForegroundWindow(hwnd);
            }
            let _ = SetCursorPos(cx, cy);
        }
    }

    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        unsafe {
            let mut pt = POINT { x: 0, y: 0 };
            if GetCursorPos(&mut pt) != 0 {
                Some((pt.x, pt.y))
            } else {
                None
            }
        }
    }

    pub fn send_wheel_down(notches: i32) {
        unsafe {
            let delta: i32 = -notches * 120;
            let input = INPUT {
                r#type: INPUT_MOUSE,
                Anonymous: INPUT_0 {
                    mi: MOUSEINPUT {
                        dx: 0,
                        dy: 0,
                        mouseData: delta as u32,
                        dwFlags: MOUSEEVENTF_WHEEL,
                        time: 0,
                        dwExtraInfo: 0,
                    },
                },
            };
            SendInput(1, &input, std::mem::size_of::<INPUT>() as i32);
        }
    }

    pub fn is_escape_pressed() -> bool {
        unsafe { (GetAsyncKeyState(VK_ESCAPE as i32) as u16 & 0x8000) != 0 }
    }
}

#[cfg(not(target_os = "windows"))]
mod win_input {
    pub fn focus_window_and_center_cursor(_window_id: u32, _cx: i32, _cy: i32) {}
    pub fn get_cursor_pos() -> Option<(i32, i32)> {
        None
    }
    pub fn send_wheel_down(_notches: i32) {}
    pub fn is_escape_pressed() -> bool {
        false
    }
}

fn is_escape_pressed() -> bool {
    win_input::is_escape_pressed()
}

fn wait_for_escape_release() {
    let start = Instant::now();
    while is_escape_pressed() && start.elapsed() < Duration::from_millis(450) {
        thread::sleep(Duration::from_millis(20));
    }
}

pub fn close_scroll_hud_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("capture-scroll") {
        let _ = win.hide();
        let _ = win.close();
    }
}

fn position_hud_bottom_right(win: &tauri::WebviewWindow, m: &MonitorInfo, hud_w: u32, hud_h: u32) {
    let scale = win.scale_factor().unwrap_or(1.0);
    let (phys_w, phys_h) = win
        .outer_size()
        .map(|s| (s.width as i32, s.height as i32))
        .unwrap_or_else(|_| {
            (
                ((hud_w as f64) * scale).round() as i32,
                ((hud_h as f64) * scale).round() as i32,
            )
        });
    let margin = (20.0 * scale).round() as i32;
    let taskbar_pad = (48.0 * scale).round() as i32;
    let min_x = m.x + 8;
    let max_x = (m.x + (m.width as i32) - phys_w - 8).max(min_x);
    let min_y = m.y + 8;
    let max_y = (m.y + (m.height as i32) - phys_h - 8).max(min_y);
    let px = (m.x + (m.width as i32) - phys_w - margin).clamp(min_x, max_x);
    let py = (m.y + (m.height as i32) - phys_h - margin - taskbar_pad).clamp(min_y, max_y);
    let _ = win.set_position(PhysicalPosition::new(px, py));
}

fn open_scroll_hud_window(
    app: &AppHandle,
    target_monitor: Option<&MonitorInfo>,
) -> Result<(), String> {
    close_scroll_hud_window(app);

    let hud_w: u32 = 432;
    let hud_h: u32 = 220;

    let win = WebviewWindowBuilder::new(
        app,
        "capture-scroll",
        WebviewUrl::App("index.html?mode=capture-scroll".into()),
    )
    .title("SnipMark — Rolující snímek")
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .visible(false)
    .inner_size(hud_w as f64, hud_h as f64)
    .build()
    .map_err(|e| format!("Nepodařilo se otevřít stavové okno rolování: {e}"))?;

    if let Some(m) = target_monitor {
        // 1. Nejprve přesuneme okno na cílový monitor, aby mu Windows přiřadil jeho skutečné DPI
        let _ = win.set_position(PhysicalPosition::new(m.x + 24, m.y + 24));
        // 2. Zarovnání do pravého dolního rohu podle reálné fyzické velikosti
        position_hud_bottom_right(&win, m, hud_w, hud_h);
        let _ = win.show();
        // 3. Druhé doladění po zobrazení pro případ, že Windows upravil rozměr okna po show()
        position_hud_bottom_right(&win, m, hud_w, hud_h);
    } else {
        let _ = win.center();
        let _ = win.show();
    }

    Ok(())
}

fn get_hud_screen_rect(app: &AppHandle) -> Option<(i32, i32, i32, i32)> {
    let win = app.get_webview_window("capture-scroll")?;
    let pos = win.outer_position().ok()?;
    let size = win.outer_size().ok()?;
    Some((
        pos.x,
        pos.y,
        pos.x + (size.width as i32),
        pos.y + (size.height as i32),
    ))
}

fn is_cursor_ready_for_scroll(app: &AppHandle, win_meta: &WindowInfo) -> bool {
    let Some((cx, cy)) = win_input::get_cursor_pos() else {
        return true;
    };

    // Pokud uživatel najede myší na stavové okno HUD (nebo do 20px nájezdové zóny), necháme myš volnou
    if let Some((hx0, hy0, hx1, hy1)) = get_hud_screen_rect(app) {
        let pad = 20;
        if cx >= hx0 - pad && cx <= hx1 + pad && cy >= hy0 - pad && cy <= hy1 + pad {
            return false;
        }
    }

    // Rolujeme pouze pokud kurzor zůstává uvnitř snímaného okna
    let wx0 = win_meta.x;
    let wy0 = win_meta.y;
    let wx1 = win_meta.x + (win_meta.width as i32);
    let wy1 = win_meta.y + (win_meta.height as i32);
    cx >= wx0 && cx <= wx1 && cy >= wy0 && cy <= wy1
}

fn focus_scroll_hud(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("capture-scroll") {
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn emit_scroll_status(
    app: &AppHandle,
    control: &Arc<ScrollControl>,
    payload: ScrollCaptureStatusPayload,
) {
    control.update_status(payload.clone());
    let _ = app.emit("snipmark://scroll-progress", payload);
}

fn capture_window_frame(
    win_meta: &WindowInfo,
    target_monitor: Option<&MonitorInfo>,
) -> Option<(Vec<u8>, u32, u32)> {
    // Primárně nativní zachycení konkrétního okna (ignoruje vždy-nahoře HUD SnipMarku)
    if let Ok(list) = Window::all() {
        if let Some(win) = list.into_iter().find(|w| w.id().ok() == Some(win_meta.id)) {
            if let Ok(img) = win.capture_image() {
                if img.width() >= 32 && img.height() >= 32 {
                    let w = img.width();
                    let h = img.height();
                    return Some((img.into_raw(), w, h));
                }
            }
        }
    }

    // Fallback přes ořez příslušného monitoru
    let mon_info = target_monitor?;
    let monitors = Monitor::all().ok()?;
    let target_mon = monitors
        .into_iter()
        .find(|m| m.id().ok() == Some(mon_info.id))?;
    let mon_img = target_mon.capture_image().ok()?;
    let mon_w = mon_img.width();
    let mon_h = mon_img.height();
    let rel_x = (win_meta.x - mon_info.x).max(0) as u32;
    let rel_y = (win_meta.y - mon_info.y).max(0) as u32;
    let raw = mon_img.into_raw();
    Some(crop_rgba_buffer(
        &raw,
        mon_w,
        mon_h,
        rel_x,
        rel_y,
        win_meta.width,
        win_meta.height,
    ))
}

fn horizontal_compare_bounds(width: u32) -> (usize, usize) {
    let left_margin = ((width as usize) / 14).clamp(16, 48);
    // Pravý okraj o něco širší kvůli posuvníku Windows/prohlížečů (~24–40 px + okraj okna)
    let right_margin = ((width as usize) / 10).clamp(36, 88);
    let x_start = left_margin.min((width as usize).saturating_sub(2));
    let x_end = (width as usize).saturating_sub(right_margin);
    if x_end <= x_start + 16 {
        (0, width as usize)
    } else {
        (x_start, x_end)
    }
}

fn row_mean_diff(
    a: &[u8],
    b: &[u8],
    width: usize,
    y_a: usize,
    y_b: usize,
    x_start: usize,
    x_end: usize,
    step_x: usize,
) -> f32 {
    let row_a = y_a * width * 4;
    let row_b = y_b * width * 4;
    let mut sum: u64 = 0;
    let mut count: u64 = 0;
    let mut x = x_start;
    while x < x_end {
        let ia = row_a + x * 4;
        let ib = row_b + x * 4;
        if ia + 2 < a.len() && ib + 2 < b.len() {
            sum += a[ia].abs_diff(b[ib]) as u64
                + a[ia + 1].abs_diff(b[ib + 1]) as u64
                + a[ia + 2].abs_diff(b[ib + 2]) as u64;
            count += 3;
        }
        x += step_x;
    }
    if count == 0 {
        0.0
    } else {
        (sum as f32) / (count as f32)
    }
}

/// Detekuje neměnnou horní lištu (záhlaví okna, adresní řádek, sticky menu) a dolní lištu.
fn detect_static_bands(frame0: &[u8], frame1: &[u8], width: u32, height: u32) -> (u32, u32) {
    let w = width as usize;
    let h = height as usize;
    let (x_start, x_end) = horizontal_compare_bounds(width);
    let step_x = ((x_end - x_start) / 96).max(1);

    let max_top = (h * 40) / 100;
    let mut static_top = 0usize;
    while static_top < max_top {
        if row_mean_diff(frame0, frame1, w, static_top, static_top, x_start, x_end, step_x) <= 2.2 {
            static_top += 1;
        } else {
            break;
        }
    }

    let max_bottom = (h * 22) / 100;
    let mut static_bottom = 0usize;
    while static_bottom < max_bottom && static_top + static_bottom + 80 < h {
        let y = h - 1 - static_bottom;
        if row_mean_diff(frame0, frame1, w, y, y, x_start, x_end, step_x) <= 2.2 {
            static_bottom += 1;
        } else {
            break;
        }
    }

    // Pojistka pro téměř prázdnou/jednobarevnou stránku, kde by statické okraje sežraly většinu výšky
    if static_top + static_bottom > (h * 58) / 100 {
        static_top = (h * 12) / 100;
        static_bottom = (h * 4) / 100;
    }

    (static_top as u32, static_bottom as u32)
}

enum ShiftMatch {
    NoChange,
    Matched(u32),
    NoOverlap,
}

fn region_mean_diff(
    a: &[u8],
    b: &[u8],
    width: usize,
    y_min: usize,
    y_max: usize,
    x_start: usize,
    x_end: usize,
) -> f32 {
    let content_h = y_max.saturating_sub(y_min);
    if content_h == 0 {
        return 0.0;
    }
    let step_y = (content_h / 32).max(1);
    let step_x = ((x_end - x_start) / 64).max(1);
    let mut acc = 0.0f32;
    let mut rows = 0u32;
    let mut y = y_min;
    while y < y_max {
        acc += row_mean_diff(a, b, width, y, y, x_start, x_end, step_x);
        rows += 1;
        y += step_y;
    }
    if rows == 0 {
        0.0
    } else {
        acc / (rows as f32)
    }
}

/// Najde přesný svislý posun `dy` v pixelech mezi předchozím a novým snímkem uvnitř rolující zóny.
fn find_vertical_shift(
    prev: &[u8],
    next: &[u8],
    width: u32,
    height: u32,
    static_top: u32,
    static_bottom: u32,
    preferred_dy: Option<u32>,
) -> ShiftMatch {
    let w = width as usize;
    let y_min = static_top as usize;
    let y_max = (height.saturating_sub(static_bottom)) as usize;
    let content_h = y_max.saturating_sub(y_min);
    if content_h < 64 {
        return ShiftMatch::NoOverlap;
    }

    let (x_start, x_end) = horizontal_compare_bounds(width);

    // 1. Zkontrolujeme, zda se rolující oblast vůbec pohnula
    let zero_diff = region_mean_diff(prev, next, w, y_min, y_max, x_start, x_end);
    if zero_diff < 1.6 {
        return ShiftMatch::NoChange;
    }

    let min_dy = 8usize;
    let min_overlap = (content_h / 5).clamp(48, 220);
    if content_h <= min_overlap + min_dy {
        return ShiftMatch::NoOverlap;
    }
    let max_dy = content_h - min_overlap;

    let evaluate_dy = |dy: usize, sample_rows: usize, sample_cols: usize| -> f32 {
        let ov = content_h - dy;
        let step_y = (ov / sample_rows).max(1);
        let step_x = ((x_end - x_start) / sample_cols).max(1);
        let mut total = 0.0f32;
        let mut count = 0u32;
        let mut k = 0usize;
        while k < ov {
            total += row_mean_diff(
                prev,
                next,
                w,
                y_min + dy + k,
                y_min + k,
                x_start,
                x_end,
                step_x,
            );
            count += 1;
            k += step_y;
        }
        if count == 0 {
            255.0
        } else {
            total / (count as f32)
        }
    };

    // 2. Hrubý průchod (krok 4 px)
    let mut candidates: Vec<(usize, f32)> = Vec::with_capacity((max_dy - min_dy) / 4 + 2);
    let mut dy = min_dy;
    while dy <= max_dy {
        let err = evaluate_dy(dy, 24, 56);
        candidates.push((dy, err));
        dy += 4;
    }
    candidates.sort_by(|a, b| a.1.total_cmp(&b.1));

    // 3. Jemné dohledání (krok 1 px) kolem 4 nejlepších kandidátů
    let mut best_dy = min_dy;
    let mut best_err = f32::MAX;
    let target_hint = preferred_dy.unwrap_or((content_h / 3) as u32) as isize;

    for &(coarse_dy, _) in candidates.iter().take(4) {
        let start = coarse_dy.saturating_sub(5).max(min_dy);
        let end = (coarse_dy + 5).min(max_dy);
        for test_dy in start..=end {
            let err = evaluate_dy(test_dy, 48, 96);
            let better = if (err - best_err).abs() < 0.35 && err < 2.0 {
                // Při shodné téměř nulové chybě (jednobarevná plocha) preferujeme posun bližší předchozímu kroku
                (test_dy as isize - target_hint).abs() < (best_dy as isize - target_hint).abs()
            } else {
                err < best_err
            };
            if better {
                best_err = err;
                best_dy = test_dy;
            }
        }
    }

    if best_err <= 22.0 {
        ShiftMatch::Matched(best_dy as u32)
    } else {
        ShiftMatch::NoOverlap
    }
}

struct StitchAccumulator {
    width: u32,
    frame_height: u32,
    static_top: u32,
    static_bottom: u32,
    /// Obsahuje horní lištu (z 1. snímku) + dosud nasbírané řádky rolujícího obsahu.
    body_rgba: Vec<u8>,
    body_height: u32,
    last_frame_rgba: Vec<u8>,
}

impl StitchAccumulator {
    fn from_first_frame(frame0: Vec<u8>, width: u32, height: u32) -> Self {
        Self {
            width,
            frame_height: height,
            static_top: 0,
            static_bottom: 0,
            body_rgba: frame0.clone(),
            body_height: height,
            last_frame_rgba: frame0,
        }
    }

    fn apply_detected_bands(&mut self, static_top: u32, static_bottom: u32) {
        self.static_top = static_top;
        self.static_bottom = static_bottom;
        let keep_rows = self.frame_height.saturating_sub(static_bottom);
        let keep_bytes = (keep_rows as usize) * (self.width as usize) * 4;
        if keep_bytes <= self.body_rgba.len() {
            self.body_rgba.truncate(keep_bytes);
            self.body_height = keep_rows;
        }
    }

    fn append_new_rows(&mut self, next_frame: Vec<u8>, dy: u32) {
        let y_max = self.frame_height.saturating_sub(self.static_bottom);
        let src_start_row = y_max.saturating_sub(dy);
        let row_bytes = (self.width as usize) * 4;
        let start_byte = (src_start_row as usize) * row_bytes;
        let end_byte = (y_max as usize) * row_bytes;
        if start_byte < end_byte && end_byte <= next_frame.len() {
            self.body_rgba
                .extend_from_slice(&next_frame[start_byte..end_byte]);
            self.body_height = self.body_height.saturating_add(dy);
        }
        self.last_frame_rgba = next_frame;
    }

    fn total_height(&self) -> u32 {
        self.body_height.saturating_add(self.static_bottom)
    }

    fn finalize(mut self) -> (Vec<u8>, u32, u32) {
        if self.static_bottom > 0 {
            let row_bytes = (self.width as usize) * 4;
            let start_row = self.frame_height.saturating_sub(self.static_bottom) as usize;
            let start_byte = start_row * row_bytes;
            let end_byte = (self.frame_height as usize) * row_bytes;
            if start_byte < end_byte && end_byte <= self.last_frame_rgba.len() {
                self.body_rgba
                    .extend_from_slice(&self.last_frame_rgba[start_byte..end_byte]);
                self.body_height = self.body_height.saturating_add(self.static_bottom);
            }
        }
        (self.body_rgba, self.width, self.body_height)
    }
}

fn format_window_capture_title(win_meta: &WindowInfo, steps: u32) -> String {
    let short_title = if win_meta.title.chars().count() > 30 {
        let trimmed: String = win_meta.title.chars().take(30).collect();
        format!("{trimmed}…")
    } else {
        win_meta.title.clone()
    };
    if steps > 0 {
        format!("Rolující snímek · {} · {}", win_meta.app_name, short_title)
    } else {
        format!("{} · {}", win_meta.app_name, short_title)
    }
}

pub fn run_scrolling_capture_workflow(
    app: AppHandle,
    win_meta: WindowInfo,
    target_monitor: Option<MonitorInfo>,
    main_was_visible: bool,
) -> Result<(), String> {
    let initial_status = ScrollCaptureStatusPayload {
        phase: "running".to_string(),
        window_title: win_meta.title.clone(),
        app_name: win_meta.app_name.clone(),
        captured_width: win_meta.width,
        captured_height: win_meta.height,
        current_limit_px: CHECKPOINT_HEIGHT_PX,
        hard_max_px: HARD_MAX_HEIGHT_PX,
        can_continue: true,
        steps: 0,
        message: Some("Zaměřuji vybrané okno a spouštím rolování…".to_string()),
    };

    let control = Arc::new(ScrollControl::new(initial_status.clone()));
    {
        let state = app.state::<AppCaptureState>();
        if let Ok(mut slot) = state.scroll_control.lock() {
            *slot = Some(Arc::clone(&control));
        };
        if let Ok(mut session) = state.session.lock() {
            *session = None;
        };
    }

    close_all_capture_overlays(&app);
    let _ = open_scroll_hud_window(&app, target_monitor.as_ref());

    thread::spawn(move || {
        let clear_scroll_state = |app_ref: &AppHandle| {
            close_scroll_hud_window(app_ref);
            let state = app_ref.state::<AppCaptureState>();
            if let Ok(mut slot) = state.scroll_control.lock() {
                *slot = None;
            };
        };

        // Krátká prodleva, aby overlay zmizel a cílové okno se čistě překreslilo
        thread::sleep(Duration::from_millis(220));

        // Výpočet středu vnitřní oblasti cílového okna pro fokus a kolečko myši
        let cursor_x = win_meta.x + (win_meta.width as i32) / 2;
        let cursor_y = win_meta.y + ((win_meta.height as i32) * 55) / 100;
        win_input::focus_window_and_center_cursor(win_meta.id, cursor_x, cursor_y);
        thread::sleep(Duration::from_millis(260));

        let Some((first_rgba, width, height)) =
            capture_window_frame(&win_meta, target_monitor.as_ref())
        else {
            clear_scroll_state(&app);
            if main_was_visible {
                restore_main_window(&app);
            }
            return;
        };

        let mut stitcher = StitchAccumulator::from_first_frame(first_rgba, width, height);
        let mut bands_detected = false;
        let mut current_limit_px = CHECKPOINT_HEIGHT_PX;
        let mut wheel_notches: i32 = INITIAL_WHEEL_NOTCHES;
        let mut total_steps: u32 = 0;
        let mut segment_steps: u32 = 0;
        let mut stall_count: u32 = 0;
        let mut last_dy: Option<u32> = None;
        let mut segment_started = Instant::now();
        let mut stop_notice: Option<String> = None;

        emit_scroll_status(
            &app,
            &control,
            ScrollCaptureStatusPayload {
                phase: "running".to_string(),
                window_title: win_meta.title.clone(),
                app_name: win_meta.app_name.clone(),
                captured_width: width,
                captured_height: stitcher.total_height(),
                current_limit_px,
                hard_max_px: HARD_MAX_HEIGHT_PX,
                can_continue: current_limit_px < HARD_MAX_HEIGHT_PX,
                steps: total_steps,
                message: Some(
                    "Rolování probíhá… Klávesa Esc nebo Dokončit teď ukončí a otevře nabídku."
                        .to_string(),
                ),
            },
        );

        let mut cancelled = false;
        let mut mouse_paused = false;

        loop {
            // Kontrola přerušení nebo ukončení (Esc vždy dokončí a otevře akční okno)
            if is_escape_pressed() {
                wait_for_escape_release();
                stop_notice = Some(format!(
                    "Rolování ukončeno klávesou Esc ({} kroků).",
                    total_steps
                ));
                break;
            }
            match control.take_command() {
                ScrollCommand::Cancel => {
                    cancelled = true;
                    break;
                }
                ScrollCommand::Finish => {
                    stop_notice = Some(format!(
                        "Rolující snímek dokončen ručně ({} kroků).",
                        total_steps
                    ));
                    break;
                }
                ScrollCommand::Continue | ScrollCommand::None => {}
            }

            // Pokud uživatel pohne myší na HUD nebo mimo okno, necháme myš zcela volnou
            if !is_cursor_ready_for_scroll(&app, &win_meta) {
                if !mouse_paused {
                    mouse_paused = true;
                    emit_scroll_status(
                        &app,
                        &control,
                        ScrollCaptureStatusPayload {
                            phase: "paused_mouse".to_string(),
                            window_title: win_meta.title.clone(),
                            app_name: win_meta.app_name.clone(),
                            captured_width: width,
                            captured_height: stitcher.total_height(),
                            current_limit_px,
                            hard_max_px: HARD_MAX_HEIGHT_PX,
                            can_continue: current_limit_px < HARD_MAX_HEIGHT_PX,
                            steps: total_steps,
                            message: Some(
                                "Rolování pozastaveno — klikněte na Dokončit teď nebo vraťte myš do okna."
                                    .to_string(),
                            ),
                        },
                    );
                }
                thread::sleep(Duration::from_millis(60));
                continue;
            } else if mouse_paused {
                mouse_paused = false;
                emit_scroll_status(
                    &app,
                    &control,
                    ScrollCaptureStatusPayload {
                        phase: "running".to_string(),
                        window_title: win_meta.title.clone(),
                        app_name: win_meta.app_name.clone(),
                        captured_width: width,
                        captured_height: stitcher.total_height(),
                        current_limit_px,
                        hard_max_px: HARD_MAX_HEIGHT_PX,
                        can_continue: current_limit_px < HARD_MAX_HEIGHT_PX,
                        steps: total_steps,
                        message: Some(
                            "Rolování probíhá… Klávesa Esc nebo Dokončit teď ukončí a otevře nabídku."
                                .to_string(),
                        ),
                    },
                );
            }

            // Odeslání kroku kolečka myši na aktuální pozici kurzoru + pauza s rychlým snímáním Esc/příkazů
            win_input::send_wheel_down(wheel_notches);
            let mut finished_during_wait = false;
            for _ in 0..4 {
                thread::sleep(Duration::from_millis(50));
                if is_escape_pressed() {
                    wait_for_escape_release();
                    stop_notice = Some(format!(
                        "Rolování ukončeno klávesou Esc ({} kroků).",
                        total_steps
                    ));
                    finished_during_wait = true;
                    break;
                }
                match control.take_command() {
                    ScrollCommand::Cancel => {
                        cancelled = true;
                        finished_during_wait = true;
                        break;
                    }
                    ScrollCommand::Finish => {
                        stop_notice = Some(format!(
                            "Rolující snímek dokončen ručně ({} kroků).",
                            total_steps
                        ));
                        finished_during_wait = true;
                        break;
                    }
                    ScrollCommand::Continue | ScrollCommand::None => {}
                }
            }
            if finished_during_wait {
                break;
            }

            let Some((next_rgba, next_w, next_h)) =
                capture_window_frame(&win_meta, target_monitor.as_ref())
            else {
                stop_notice = Some("Cílové okno se zavřelo — zachována dosavadní část.".to_string());
                break;
            };

            if next_w != width || next_h != height {
                stop_notice = Some("Změnila se velikost okna — snímání bylo bezpečně ukončeno.".to_string());
                break;
            }

            if !bands_detected {
                let (top_band, bottom_band) =
                    detect_static_bands(&stitcher.last_frame_rgba, &next_rgba, width, height);
                stitcher.apply_detected_bands(top_band, bottom_band);
                bands_detected = true;
            }

            match find_vertical_shift(
                &stitcher.last_frame_rgba,
                &next_rgba,
                width,
                height,
                stitcher.static_top,
                stitcher.static_bottom,
                last_dy,
            ) {
                ShiftMatch::NoChange => {
                    stall_count += 1;
                    if stall_count >= STALL_FRAMES_TO_FINISH {
                        if total_steps == 0 {
                            stop_notice = Some(
                                "Okno nelze rolovat nebo je již na konci — pořízen běžný snímek."
                                    .to_string(),
                            );
                        } else {
                            stop_notice = Some(format!(
                                "Dosažen konec stránky ({} kroků).",
                                total_steps
                            ));
                        }
                        break;
                    }
                }
                ShiftMatch::NoOverlap => {
                    stall_count += 1;
                    if wheel_notches > MIN_WHEEL_NOTCHES {
                        wheel_notches = (wheel_notches / 2).max(MIN_WHEEL_NOTCHES);
                    }
                    if stall_count >= STALL_FRAMES_TO_FINISH {
                        stop_notice = Some(
                            "Obsah se skokově změnil — snímání bylo bezpečně ukončeno.".to_string(),
                        );
                        break;
                    }
                }
                ShiftMatch::Matched(dy) => {
                    stall_count = 0;
                    last_dy = Some(dy);
                    total_steps += 1;
                    segment_steps += 1;
                    stitcher.append_new_rows(next_rgba, dy);

                    // Adaptivní úprava kroku kolečka (např. Adobe Reader / Word posouvají po méně px než prohlížeč)
                    let content_h = height
                        .saturating_sub(stitcher.static_top.saturating_add(stitcher.static_bottom))
                        .max(120);
                    let target_dy = ((content_h as f32) * 0.40).clamp(160.0, 420.0);
                    if dy > 0 && (dy as f32) < target_dy * 0.55 && wheel_notches < MAX_WHEEL_NOTCHES {
                        let scaled = ((wheel_notches as f32) * (target_dy / (dy as f32))).round() as i32;
                        let upper = (wheel_notches.saturating_mul(3)).min(MAX_WHEEL_NOTCHES);
                        wheel_notches = scaled.clamp(wheel_notches + 1, upper.max(wheel_notches + 1));
                    } else if (dy as f32) > (content_h as f32) * 0.65 && wheel_notches > MIN_WHEEL_NOTCHES {
                        wheel_notches = (wheel_notches / 2).max(MIN_WHEEL_NOTCHES);
                    }
                }
            }

            let current_h = stitcher.total_height();
            let hit_height_limit = current_h >= current_limit_px;
            let hit_hard_cap = current_h >= HARD_MAX_HEIGHT_PX;
            let hit_step_guard = segment_steps >= MAX_STEPS_PER_SEGMENT;
            let hit_time_guard = segment_started.elapsed() >= Duration::from_secs(MAX_SEGMENT_SECONDS);

            if hit_height_limit || hit_hard_cap || hit_step_guard || hit_time_guard {
                let can_continue = !hit_hard_cap && current_limit_px < HARD_MAX_HEIGHT_PX;
                let pause_msg = if hit_hard_cap {
                    format!(
                        "Dosažen maximální bezpečnostní strop {} px. Dále nelze pokračovat kvůli ochraně paměti.",
                        HARD_MAX_HEIGHT_PX
                    )
                } else if hit_height_limit {
                    format!(
                        "Dosažena bezpečnostní pojistka {} px. Chcete snímek ukončit, nebo pokračovat o dalších {} px?",
                        current_limit_px, CHECKPOINT_HEIGHT_PX
                    )
                } else {
                    "Dosažen limit kroků pro jeden úsek. Chcete snímek ukončit, nebo pokračovat?"
                        .to_string()
                };

                emit_scroll_status(
                    &app,
                    &control,
                    ScrollCaptureStatusPayload {
                        phase: "paused_limit".to_string(),
                        window_title: win_meta.title.clone(),
                        app_name: win_meta.app_name.clone(),
                        captured_width: width,
                        captured_height: current_h,
                        current_limit_px,
                        hard_max_px: HARD_MAX_HEIGHT_PX,
                        can_continue,
                        steps: total_steps,
                        message: Some(pause_msg),
                    },
                );

                // Přenést kontrolní HUD do popředí, aby uživatel mohl ihned zvolit akci
                focus_scroll_hud(&app);

                match control.wait_for_decision() {
                    ScrollCommand::Continue if can_continue => {
                        if hit_height_limit {
                            current_limit_px = current_limit_px
                                .saturating_add(CHECKPOINT_HEIGHT_PX)
                                .min(HARD_MAX_HEIGHT_PX);
                        }
                        segment_steps = 0;
                        segment_started = Instant::now();
                        emit_scroll_status(
                            &app,
                            &control,
                            ScrollCaptureStatusPayload {
                                phase: "running".to_string(),
                                window_title: win_meta.title.clone(),
                                app_name: win_meta.app_name.clone(),
                                captured_width: width,
                                captured_height: current_h,
                                current_limit_px,
                                hard_max_px: HARD_MAX_HEIGHT_PX,
                                can_continue: current_limit_px < HARD_MAX_HEIGHT_PX,
                                steps: total_steps,
                                message: Some(format!(
                                    "Pokračuji v rolování (další pojistka {} px)…",
                                    current_limit_px
                                )),
                            },
                        );
                        win_input::focus_window_and_center_cursor(win_meta.id, cursor_x, cursor_y);
                        thread::sleep(Duration::from_millis(240));
                        continue;
                    }
                    ScrollCommand::Cancel => {
                        cancelled = true;
                        break;
                    }
                    _ => {
                        stop_notice = Some(format!(
                            "Zastaveno na bezpečnostním limitu ({} px).",
                            current_h
                        ));
                        break;
                    }
                }
            }

            emit_scroll_status(
                &app,
                &control,
                ScrollCaptureStatusPayload {
                    phase: "running".to_string(),
                    window_title: win_meta.title.clone(),
                    app_name: win_meta.app_name.clone(),
                    captured_width: width,
                    captured_height: current_h,
                    current_limit_px,
                    hard_max_px: HARD_MAX_HEIGHT_PX,
                    can_continue: current_limit_px < HARD_MAX_HEIGHT_PX,
                    steps: total_steps,
                    message: Some(
                        "Rolování probíhá… Klávesa Esc nebo Dokončit teď ukončí a otevře nabídku."
                            .to_string(),
                    ),
                },
            );
        }

        if cancelled {
            clear_scroll_state(&app);
            if main_was_visible {
                restore_main_window(&app);
            }
            return;
        }

        emit_scroll_status(
            &app,
            &control,
            ScrollCaptureStatusPayload {
                phase: "finishing".to_string(),
                window_title: win_meta.title.clone(),
                app_name: win_meta.app_name.clone(),
                captured_width: width,
                captured_height: stitcher.total_height(),
                current_limit_px,
                hard_max_px: HARD_MAX_HEIGHT_PX,
                can_continue: false,
                steps: total_steps,
                message: Some("Skládám výsledný snímek…".to_string()),
            },
        );

        let (final_rgba, final_w, final_h) = stitcher.finalize();
        let title = format_window_capture_title(&win_meta, total_steps);

        clear_scroll_state(&app);

        if let Err(err) = finalize_and_show_action_popup(
            &app,
            final_rgba,
            final_w,
            final_h,
            title,
            win_meta.app_name,
            target_monitor,
            main_was_visible,
            stop_notice,
        ) {
            eprintln!("Dokončení rolujícího snímku selhalo: {err}");
            if main_was_visible {
                restore_main_window(&app);
            }
        }
    });

    Ok(())
}
