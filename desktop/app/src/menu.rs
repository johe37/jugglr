//! The macOS menu bar. Tauri's default menu closes the window on ⌘W; here ⌘W goes to the page,
//! which closes the tmux window. The Edit menu must stay: without it ⌘C and ⌘V do nothing in the page.

use tauri::menu::{AboutMetadata, Menu, MenuEvent, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};
use tauri_plugin_opener::OpenerExt;

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, text: &str, key: &str| MenuItemBuilder::new(text).id(id).accelerator(key).build(app);
    let jugglr = SubmenuBuilder::new(app, "jugglr")
        .about(Some(AboutMetadata::default()))
        .separator()
        .item(&item("keys", "Keyboard Shortcuts…", "Cmd+Alt+K")?)
        .item(&item("hosts", "Hosts…", "Cmd+Shift+H")?)
        .separator()
        .item(&MenuItemBuilder::new("Restart Server").id("restart-server").build(app)?)
        .item(&MenuItemBuilder::new("Stop Server").id("stop-server").build(app)?)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit").undo().redo().separator().cut().copy().paste().select_all().build()?;
    // The page binds the zoom keys: it reads them by the character typed, which a menu cannot.
    let plain = |id: &str, text: &str| MenuItemBuilder::new(text).id(id).build(app);
    let view = SubmenuBuilder::new(app, "View")
        .item(&item("reload", "Reload Page", "Cmd+Shift+R")?)
        .separator()
        .item(&plain("zoom-in", "Zoom In")?)
        .item(&plain("zoom-out", "Zoom Out")?)
        .item(&plain("zoom-reset", "Actual Size")?)
        .separator()
        .fullscreen()
        .build()?;
    let window = SubmenuBuilder::new(app, "Window")
        .minimize()
        .maximize()
        .separator()
        .item(&item("close", "Close Window", "Cmd+Shift+W")?)
        .build()?;
    Menu::with_items(app, &[&jugglr, &edit, &view, &window])
}

pub fn on_event(app: &AppHandle, event: MenuEvent) {
    let focused = || app.webview_windows().into_values().find(|w| w.is_focused().unwrap_or(false));
    match event.id().as_ref() {
        "keys" => {
            let path = app.state::<crate::AppState>().keys.path().display().to_string();
            let _ = app.opener().open_path(path, None::<&str>);
        }
        "hosts" => crate::show_launcher(app),
        id @ ("zoom-in" | "zoom-out" | "zoom-reset") => crate::zoom::step(app, &id["zoom-".len()..]),
        "reload" => {
            if let Some(w) = focused().filter(|w| w.label().starts_with("host-")) {
                let _ = w.eval("location.reload()");
            }
        }
        id @ ("restart-server" | "stop-server") => {
            let Some(host) = focused().and_then(|w| crate::host_of_window(app, w.label())) else {
                crate::show_launcher(app);
                return;
            };
            let app = app.clone();
            let restart = id == "restart-server";
            tauri::async_runtime::spawn(async move {
                let result = if restart { crate::restart_server(app.clone(), host).await } else { crate::stop_server(app.clone(), host).await };
                if let Err(e) = result {
                    let _ = app.emit_to("main", "error", e);
                    crate::show_launcher(&app);
                }
            });
        }
        "close" => {
            if let Some(w) = focused() {
                let _ = w.close();
            }
        }
        _ => {}
    }
}
