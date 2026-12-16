//! Gregtory（格雷工厂）的 Windows 桌面外壳：用系统自带的 WebView2 在独立窗口里运行嵌入 exe 的 dist/。
//!
//! 页面经自定义协议 `game` 提供，在 WebView2 里的地址是 `http://game.localhost/`。源固定不变，
//! 所以本地存档（localStorage）跨启动保留；数据目录在 `%LOCALAPPDATA%\Gregtory`。
#![windows_subsystem = "windows"]

use std::{borrow::Cow, fs, path::PathBuf};
use tao::{
    dpi::{PhysicalPosition, PhysicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoop, EventLoopBuilder},
    window::{Fullscreen, Icon, Window, WindowBuilder},
};
use wry::{
    http::{header, Request, Response},
    WebContext, WebViewBuilder, WebViewBuilderExtWindows,
};

static FILES: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/files.rs"));
static ICON: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/icon.rgba"));
const TITLE: &str = "格雷工厂 · Gregtory";
/// 数据目录的名字。改名前叫 OLD，存档在里面。
const DATA: &str = "Gregtory";
const OLD: &str = "分层工厂";
/// 与 src/style.css 的 --ink 一致，避免载入时闪白。
const INK: (u8, u8, u8, u8) = (0x0b, 0x0e, 0x17, 0xff);
/// F11 由页面捕获后转给外壳切换全屏：WebView2 获得焦点后按键不会到达窗口。
const SCRIPT: &str = "addEventListener('keydown',e=>{if(e.key==='F11'){e.preventDefault();window.ipc.postMessage('fullscreen')}},true)";

enum Message {
    Fullscreen,
    Title(String),
}

fn main() {
    std::panic::set_hook(Box::new(|info| fail(&info.to_string())));
    let dir = data_dir();
    let _ = fs::create_dir_all(&dir);
    let event_loop = EventLoopBuilder::<Message>::with_user_event().build();
    let window = window(&event_loop, &dir);
    let proxy = event_loop.create_proxy();
    let titles = event_loop.create_proxy();
    let mut context = WebContext::new(Some(dir.join("webview")));
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_custom_protocol("game".into(), |_, request| serve(&request))
        .with_url("game://localhost/")
        .with_background_color(INK)
        .with_initialization_script(SCRIPT)
        .with_ipc_handler(move |request: Request<String>| {
            if request.body() == "fullscreen" {
                let _ = proxy.send_event(Message::Fullscreen);
            }
        })
        .with_document_title_changed_handler(move |title| {
            let _ = titles.send_event(Message::Title(title));
        })
        .with_hotkeys_zoom(false)
        .with_devtools(cfg!(debug_assertions))
        .with_browser_accelerator_keys(cfg!(debug_assertions))
        .with_default_context_menus(cfg!(debug_assertions))
        .build(&window);
    let webview = match webview {
        Ok(webview) => webview,
        Err(error) => fail(&format!(
            "无法创建 WebView2 页面：{error}\n\n请安装 Microsoft Edge WebView2 运行时后重试。"
        )),
    };

    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(Message::Fullscreen) => {
                window.set_fullscreen(match window.fullscreen() {
                    Some(_) => None,
                    None => Some(Fullscreen::Borderless(None)),
                })
            }
            Event::UserEvent(Message::Title(title)) => {
                window.set_title(if title.is_empty() { TITLE } else { &title })
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                save_window(&window, &dir);
                let _ = &webview;
                *flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
}

/// 按路径返回嵌入的 dist 文件。
fn serve(request: &Request<Vec<u8>>) -> Response<Cow<'static, [u8]>> {
    let path = request.uri().path().trim_start_matches('/');
    let path = if path.is_empty() { "index.html" } else { path };
    match FILES.binary_search_by_key(&path, |file| file.0) {
        Ok(at) => Response::builder()
            .header(header::CONTENT_TYPE, mime(path))
            .body(Cow::Borrowed(FILES[at].1)),
        Err(_) => Response::builder()
            .status(404)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .body(Cow::Borrowed(&b"not found"[..])),
    }
    .unwrap()
}

fn mime(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "webmanifest" => "application/manifest+json",
        "wasm" => "application/wasm",
        "png" => "image/png",
        "mp3" => "audio/mpeg",
        "svg" => "image/svg+xml",
        "woff2" => "font/woff2",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// 新目录还没有、旧名字的目录在，就把旧的改成新名字，存档跟着走。
/// 改不动（旧版还开着）时这次先用旧的，下次启动再试。
fn data_dir() -> PathBuf {
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| std::env::current_exe().ok()?.parent().map(PathBuf::from))
        .unwrap_or_default();
    let (dir, old) = (base.join(DATA), base.join(OLD));
    if !dir.exists() && old.exists() && fs::rename(&old, &dir).is_err() {
        return old;
    }
    dir
}

/// 建窗口，恢复上次的位置、大小和最大化状态。位置不在任何显示器内时交给系统摆放。
fn window(event_loop: &EventLoop<Message>, dir: &PathBuf) -> Window {
    let mut builder = WindowBuilder::new()
        .with_title(TITLE)
        .with_window_icon(Icon::from_rgba(ICON.to_vec(), 32, 32).ok())
        .with_background_color(INK)
        .with_min_inner_size(PhysicalSize::new(640, 360))
        .with_inner_size(PhysicalSize::new(1280, 800));
    let saved = fs::read_to_string(dir.join("window.txt")).unwrap_or_default();
    let numbers: Vec<i32> = saved
        .split_whitespace()
        .filter_map(|n| n.parse().ok())
        .collect();
    if let [x, y, w, h, maximized] = numbers[..] {
        if w >= 640 && h >= 360 {
            builder = builder.with_inner_size(PhysicalSize::new(w as u32, h as u32));
        }
        let visible = event_loop.available_monitors().any(|m| {
            let (p, s) = (m.position(), m.size());
            x >= p.x && y >= p.y && x < p.x + s.width as i32 - 64 && y < p.y + s.height as i32 - 64
        });
        if visible {
            builder = builder.with_position(PhysicalPosition::new(x, y));
        }
        builder = builder.with_maximized(maximized == 1);
    }
    builder
        .build(event_loop)
        .unwrap_or_else(|error| fail(&format!("无法创建窗口：{error}")))
}

/// 记下窗口位置和大小。最大化或全屏时不覆盖原来的大小，只记状态。
fn save_window(window: &Window, dir: &PathBuf) {
    let path = dir.join("window.txt");
    let maximized = window.is_maximized() || window.fullscreen().is_some();
    let line = if maximized {
        let old = fs::read_to_string(&path).unwrap_or_default();
        let old: Vec<&str> = old.split_whitespace().take(4).collect();
        if old.len() < 4 {
            return;
        }
        format!("{} 1", old.join(" "))
    } else {
        let (Ok(p), s) = (window.outer_position(), window.inner_size()) else {
            return;
        };
        format!("{} {} {} {} 0", p.x, p.y, s.width, s.height)
    };
    let _ = fs::write(path, line);
}

/// 弹出错误框并退出。发布构建 panic=abort，没有控制台，错误只能这样告诉玩家。
fn fail(message: &str) -> ! {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
    let wide = |s: &str| s.encode_utf16().chain([0]).collect::<Vec<u16>>();
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            wide(message).as_ptr(),
            wide(TITLE).as_ptr(),
            MB_OK | MB_ICONERROR,
        )
    };
    std::process::exit(1)
}
