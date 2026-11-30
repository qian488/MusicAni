use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State};

const PALETTES: &[&str] = &["aurora", "ocean", "sunset", "nebula", "forest", "mono"];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub sensitivity: f64,
    pub particle_count: u32,
    pub palette: String,
    pub volume: f64,
    pub show_core: bool,
    pub show_trails: bool,
    pub click_through: bool,
    pub always_on_top: bool,
    pub opacity: f64,
    pub input_mode: String,
    pub visual_mode: String,
    pub preset: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub snap_edge: String,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            sensitivity: 1.0,
            particle_count: 640,
            palette: "aurora".into(),
            volume: 0.8,
            show_core: true,
            show_trails: true,
            click_through: false,
            always_on_top: true,
            opacity: 1.0,
            input_mode: "idle".into(),
            visual_mode: "particles".into(),
            preset: "custom".into(),
            x: -1,
            y: -1,
            width: 420,
            height: 420,
            snap_edge: String::new(),
        }
    }
}

pub struct AppState {
    pub config: Mutex<Config>,
    pub collapsed: Mutex<bool>,
}

fn config_path(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("config.json")
}

fn load_config(app: &AppHandle) -> Config {
    fs::read_to_string(config_path(app))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_config(app: &AppHandle, cfg: &Config) {
    let p = config_path(app);
    if let Some(dir) = p.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let _ = fs::write(p, serde_json::to_string_pretty(cfg).unwrap_or_default());
}

fn emit_config(app: &AppHandle, cfg: &Config) {
    let _ = app.emit("config:init", cfg);
}

#[tauri::command]
fn get_config(state: State<'_, AppState>) -> Config {
    state.config.lock().unwrap().clone()
}

#[tauri::command]
fn set_config(patch: Config, app: AppHandle, state: State<'_, AppState>) -> Config {
    let mut cfg = state.config.lock().unwrap();
    *cfg = patch;
    save_config(&app, &cfg);
    emit_config(&app, &cfg);
    cfg.clone()
}

#[tauri::command]
fn hide_window(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
}

#[tauri::command]
fn show_window(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    save_current_bounds(&app);
    app.exit(0);
}

fn save_current_bounds(app: &AppHandle) {
    let Some(w) = app.get_webview_window("main") else { return };
    let Ok(pos) = w.outer_position() else { return };
    let Ok(size) = w.inner_size() else { return };
    let binding = app.state::<AppState>();
    if *binding.collapsed.lock().unwrap() {
        return;
    }
    let mut cfg = binding.config.lock().unwrap();
    cfg.x = pos.x;
    cfg.y = pos.y;
    cfg.width = size.width;
    cfg.height = size.height;
    save_config(app, &cfg);
}

#[tauri::command]
fn center_window(app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.center();
    }
}

#[tauri::command]
fn move_by(dx: f64, dy: f64, app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if let Ok(p) = w.outer_position() {
            let _ = w.set_position(PhysicalPosition {
                x: p.x + dx.round() as i32,
                y: p.y + dy.round() as i32,
            });
        }
    }
}

#[tauri::command]
fn resize_by(dw: f64, dh: f64, app: AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if let Ok(s) = w.inner_size() {
            let nw = (s.width as f64 + dw).round().max(240.0) as u32;
            let nh = (s.height as f64 + dh).round().max(240.0) as u32;
            let _ = w.set_size(PhysicalSize { width: nw, height: nh });
        }
    }
}

#[tauri::command]
fn toggle_click_through(app: AppHandle, state: State<'_, AppState>) -> bool {
    let mut cfg = state.config.lock().unwrap();
    cfg.click_through = !cfg.click_through;
    let v = cfg.click_through;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_ignore_cursor_events(v);
    }
    save_config(&app, &cfg);
    v
}

#[tauri::command]
fn toggle_always_on_top(app: AppHandle, state: State<'_, AppState>) -> bool {
    let mut cfg = state.config.lock().unwrap();
    cfg.always_on_top = !cfg.always_on_top;
    let v = cfg.always_on_top;
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_always_on_top(v);
    }
    save_config(&app, &cfg);
    v
}

#[tauri::command]
fn snap_edge(app: AppHandle, state: State<'_, AppState>) -> Option<String> {
    let mut cfg = state.config.lock().unwrap();
    if !cfg.snap_edge.is_empty() {
        cfg.snap_edge.clear();
        save_config(&app, &cfg);
        return None;
    }
    let Some(w) = app.get_webview_window("main") else { return None };
    let Ok(p) = w.outer_position() else { return None };
    let Ok(s) = w.inner_size() else { return None };
    let Some(mon) = w.current_monitor().ok().flatten() else { return None };
    let area = mon.work_area();
    let ap = area.position;
    let asz = area.size;
    let edge = if (p.x - ap.x).abs() < 40 {
        "left"
    } else if ((ap.x + asz.width as i32) - (p.x + s.width as i32)).abs() < 40 {
        "right"
    } else if (p.y - ap.y).abs() < 40 {
        "top"
    } else if ((ap.y + asz.height as i32) - (p.y + s.height as i32)).abs() < 40 {
        "bottom"
    } else {
        return None;
    };
    cfg.snap_edge = edge.into();
    save_config(&app, &cfg);
    Some(edge.into())
}

#[tauri::command]
fn collapse(edge: String, app: AppHandle, state: State<'_, AppState>) -> bool {
    let Some(w) = app.get_webview_window("main") else { return false };
    let mut collapsed = state.collapsed.lock().unwrap();
    if *collapsed {
        let cfg = state.config.lock().unwrap();
        let _ = w.set_size(PhysicalSize {
            width: cfg.width,
            height: cfg.height,
        });
        *collapsed = false;
        return false;
    }
    let Some(mon) = w.current_monitor().ok().flatten() else { return false };
    let area = mon.work_area();
    let (x, y, cw, ch) = match edge.as_str() {
        "left" => (area.position.x, area.position.y + 120, 6, 160),
        "right" => (area.position.x + area.size.width as i32 - 6, area.position.y + 120, 6, 160),
        "top" => (area.position.x + 120, area.position.y, 160, 6),
        _ => (area.position.x + 120, area.position.y + area.size.height as i32 - 6, 160, 6),
    };
    let _ = w.set_position(PhysicalPosition { x, y });
    let _ = w.set_size(PhysicalSize { width: cw, height: ch });
    *collapsed = true;
    true
}

#[tauri::command]
fn is_collapsed(state: State<'_, AppState>) -> bool {
    *state.collapsed.lock().unwrap()
}

#[tauri::command]
fn show_context_menu(app: AppHandle) {
    let _ = app.emit("menu:context-request", ());
}

#[tauri::command]
fn open_audio_dialog() -> Option<String> {
    // Tauri 版用前端 <input type=file> 选择；此接口保留以兼容 petAPI
    None
}

#[tauri::command]
fn read_audio(path: String) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| e.to_string())
}

#[tauri::command]
fn file_to_url(path: String) -> String {
    format!("file:///{}", path.replace('\\', "/"))
}

#[tauri::command]
fn has_native_loopback() -> bool {
    true
}

#[tauri::command]
fn enable_loopback_audio(app: AppHandle) -> bool {
    crate::audio::start_capture(app)
}

#[tauri::command]
fn disable_loopback_audio() -> bool {
    crate::audio::stop_capture();
    true
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "显示 / 隐藏", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let src_system = MenuItem::with_id(app, "src:system", "系统音频", true, None::<&str>)?;
    let src_mic = MenuItem::with_id(app, "src:mic", "麦克风", true, None::<&str>)?;
    let src_file = MenuItem::with_id(app, "src:file", "本地文件…", true, None::<&str>)?;
    let src_menu = Submenu::with_items(app, "输入源", true, &[&src_system, &src_mic, &src_file])?;
    let mut pal_items = Vec::new();
    for k in PALETTES {
        pal_items.push(MenuItem::with_id(app, format!("pal:{}", k), k.to_string(), true, None::<&str>)?);
    }
    let pal_refs: Vec<&dyn tauri::menu::IsMenuItem<tauri::Wry>> =
        pal_items.iter().map(|i| i as &dyn tauri::menu::IsMenuItem<tauri::Wry>).collect();
    let pal_menu = Submenu::with_items(app, "配色", true, &pal_refs)?;
    let clickthrough = MenuItem::with_id(app, "clickthrough", "鼠标穿透", true, None::<&str>)?;
    let ontop = MenuItem::with_id(app, "ontop", "置顶", true, None::<&str>)?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &show, &settings, &sep1, &src_menu, &pal_menu, &clickthrough, &ontop, &sep2, &quit,
        ],
    )?;

    let _tray = TrayIconBuilder::new()
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            let id = event.id.as_ref();
            match id {
                "show" => {
                    if let Some(w) = app.get_webview_window("main") {
                        if w.is_visible().unwrap_or(false) { let _ = w.hide(); }
                        else { let _ = w.show(); let _ = w.set_focus(); }
                    }
                }
                "settings" => {
                    let _ = app.emit("ui:toggle-settings", ());
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.show(); let _ = w.set_focus();
                    }
                }
                "clickthrough" => {
                    let st = app.state::<AppState>();
                    let mut cfg = st.config.lock().unwrap();
                    cfg.click_through = !cfg.click_through;
                    let v = cfg.click_through;
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.set_ignore_cursor_events(v);
                    }
                    save_config(app, &cfg);
                    let _ = app.emit("action:toggle-clickthrough", ());
                }
                "ontop" => {
                    let st = app.state::<AppState>();
                    let mut cfg = st.config.lock().unwrap();
                    cfg.always_on_top = !cfg.always_on_top;
                    let v = cfg.always_on_top;
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.set_always_on_top(v);
                    }
                    save_config(app, &cfg);
                    let _ = app.emit("action:toggle-ontop", ());
                }
                "quit" => {
                    save_current_bounds(app);
                    app.exit(0);
                }
                _ if id.starts_with("src:") => { let _ = app.emit("action:source", &id[4..]); }
                _ if id.starts_with("pal:") => { let _ = app.emit("action:palette", &id[4..]); }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle();
                if let Some(w) = app.get_webview_window("main") {
                    if w.is_visible().unwrap_or(false) { let _ = w.hide(); }
                    else { let _ = w.show(); let _ = w.set_focus(); }
                }
            }
        })
        .build(app)?;
    Ok(())
}

pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let cfg = load_config(app.handle());
            let w = app.get_webview_window("main").unwrap();
            if cfg.width >= 240 && cfg.height >= 240 {
                let _ = w.set_size(PhysicalSize { width: cfg.width, height: cfg.height });
            }
            if cfg.x >= 0 && cfg.y >= 0 {
                let _ = w.set_position(PhysicalPosition { x: cfg.x, y: cfg.y });
            } else if let Some(mon) = w.current_monitor().ok().flatten() {
                let area = mon.work_area();
                let _ = w.set_position(PhysicalPosition {
                    x: area.position.x + area.size.width as i32 - cfg.width as i32 - 20,
                    y: area.position.y + area.size.height as i32 - cfg.height as i32 - 20,
                });
            }
            let _ = w.set_always_on_top(cfg.always_on_top);
            let _ = w.set_ignore_cursor_events(cfg.click_through);
            let _ = w.show();
            app.manage(AppState {
                config: Mutex::new(cfg),
                collapsed: Mutex::new(false),
            });
            build_tray(app.handle())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
                save_current_bounds(window.app_handle());
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_config, set_config, hide_window, show_window, quit_app, center_window,
            move_by, resize_by, toggle_click_through, toggle_always_on_top,
            snap_edge, collapse, is_collapsed, show_context_menu,
            open_audio_dialog, read_audio, file_to_url,
            has_native_loopback, enable_loopback_audio, disable_loopback_audio,
        ])
        .run(tauri::generate_context!())
        .expect("MusicAni 启动失败");
}

pub mod audio;
