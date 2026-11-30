//! The macOS menu bar. Tauri's default menu closes the window on ⌘W; here ⌘W goes to the page,
//! which closes the tmux window. The Edit menu must stay: without it ⌘C and ⌘V do nothing in the page.

use tauri::menu::{AboutMetadata, Menu, MenuEvent, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_opener::OpenerExt;

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, text: &str, key: &str| MenuItemBuilder::new(text).id(id).accelerator(key).build(app);
    let jugglr = SubmenuBuilder::new(app, "jugglr")
        .about(Some(AboutMetadata::default()))
        .separator()
        .item(&item("keys", "Keyboard Shortcuts…", "Cmd+Alt+K")?)
        .item(&item("hosts", "Hosts…", "Cmd+Shift+H")?)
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
    let view = SubmenuBuilder::new(app, "View").item(&item("reload", "Reload Page", "Cmd+Shift+R")?).separator().fullscreen().build()?;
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
        "reload" => {
            if let Some(w) = focused().filter(|w| w.label().starts_with("host-")) {
                let _ = w.eval("location.reload()");
            }
        }
        "close" => {
            if let Some(w) = focused() {
                let _ = w.close();
            }
        }
        _ => {}
    }
}
