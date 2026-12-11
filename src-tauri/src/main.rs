#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod backup;
mod panes;
mod profiles;
mod update;

use tauri::{
    webview::WebviewBuilder, window::WindowBuilder, LogicalPosition, Manager, Window, WebviewUrl,
};

#[tauri::command]
fn get_app_version(app: tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
fn window_min(window: Window) {
    let _ = window.minimize();
}

#[tauri::command]
fn window_max(window: Window) {
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
    } else {
        let _ = window.maximize();
    }
}

#[tauri::command]
fn window_close(window: Window) {
    let _ = window.close();
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            app.manage(profiles::Store::load(&data_dir));
            app.manage(panes::Panes::default());
            app.manage(backup::PendingImport::default());

            // The window and the UI webview are created by hand (instead of via
            // tauri.conf.json) so the claude.ai panes can be added to the same
            // window as extra child webviews.
            let mut wb = WindowBuilder::new(app, "main")
                .title("Multi Claude Desktop")
                .inner_size(1200.0, 800.0)
                .min_inner_size(640.0, 400.0)
                .decorations(false); // custom titlebar, drawn by the UI
            if let Some(icon) = app.default_window_icon().cloned() {
                wb = wb.icon(icon)?;
            }
            let window = wb.build()?;

            let size = window.inner_size()?.to_logical::<f64>(window.scale_factor()?);
            window.add_child(
                WebviewBuilder::new("main", WebviewUrl::App("index.html".into()))
                    .auto_resize()
                    // Windows otherwise swallows HTML5 drag and drop, which the
                    // profile reordering in Settings relies on
                    .disable_drag_drop_handler(),
                LogicalPosition::new(0.0, 0.0),
                size,
            )?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_app_version,
            window_min,
            window_max,
            window_close,
            update::check_for_update,
            update::open_update_page,
            profiles::get_profiles,
            profiles::create_profile,
            profiles::edit_profile,
            profiles::reorder_profiles,
            profiles::delete_profile,
            backup::export_profiles,
            backup::pick_import_file,
            backup::import_profiles,
            panes::mount_pane,
            panes::unmount_pane,
            panes::set_pane_bounds,
            panes::set_panes_visible,
            panes::reset_panes,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Multi Claude Desktop");
}
