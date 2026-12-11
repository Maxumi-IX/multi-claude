// The claude.ai views are native child webviews of the main window, one per
// pane, each with its own data directory (that's what isolates the logins).
// The UI (renderer.ts) owns the layout and tells us where each one goes.

use std::{
    collections::HashMap,
    ffi::OsStr,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Mutex,
    },
};

use tauri::{
    webview::{DownloadEvent, WebviewBuilder}, AppHandle, LogicalPosition, LogicalSize, Manager, State, Url,
    Webview, WebviewUrl, Window,
};

use crate::profiles::{self, Store};

const START_URL: &str = "https://claude.ai/chat";

struct Entry {
    label: String,
    profile_id: String,
}

#[derive(Default)]
pub struct Panes {
    map: Mutex<HashMap<String, Entry>>, // pane id (from the UI) -> its webview
    counter: AtomicU64,
    hidden: AtomicBool,
}

fn main_window(app: &AppHandle) -> Result<Window, String> {
    app.get_window("main").ok_or_else(|| "main window missing".to_string())
}

// first free name in `dir`: "file.pdf", then "file (1).pdf", "file (2).pdf", ...
fn unique_path(dir: &Path, name: &OsStr) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let p = Path::new(name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("download");
    let ext = p.extension().and_then(|e| e.to_str());
    for i in 1..1000 {
        let candidate = match ext {
            Some(e) => format!("{stem} ({i}).{e}"),
            None => format!("{stem} ({i})"),
        };
        let path = dir.join(candidate);
        if !path.exists() {
            return path;
        }
    }
    first
}

fn build_webview(
    app: &AppHandle,
    label: &str,
    profile_id: &str,
    url: &str,
    pos: (f64, f64),
    size: (f64, f64),
) -> Result<Webview, String> {
    let window = main_window(app)?;
    let parsed: Url = url.parse().map_err(|e| format!("bad url: {e}"))?;
    let mut builder = WebviewBuilder::new(label, WebviewUrl::External(parsed));

    // Webviews don't save downloads on their own, so send them to the
    // Downloads folder (never overwriting an existing file).
    let download_dir = app.path().download_dir().ok();
    builder = builder.on_download(move |_webview, event| {
        match event {
            DownloadEvent::Requested { destination, .. } => {
                if let Some(dir) = &download_dir {
                    let name = destination
                        .file_name()
                        .map(|n| n.to_os_string())
                        .unwrap_or_else(|| "download".into());
                    *destination = unique_path(dir, &name);
                }
            }
            // once saved, show the file in its folder so it's clear where it went
            DownloadEvent::Finished { path: Some(path), success: true, .. } => {
                std::thread::spawn(move || {
                    let _ = tauri_plugin_opener::reveal_item_in_dir(path);
                });
            }
            _ => {}
        }
        true
    });

    // separate storage per profile: a data folder on Windows/Linux, a data
    // store identifier on macOS
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.data_directory(profiles::profile_dir(app, profile_id));
    }
    #[cfg(target_os = "macos")]
    {
        let mut id = [0u8; 16];
        id.copy_from_slice(&profiles::data_key(profile_id)[..16]);
        builder = builder.data_store_identifier(id);
    }

    window
        .add_child(
            builder,
            LogicalPosition::new(pos.0, pos.1),
            LogicalSize::new(size.0.max(1.0), size.1.max(1.0)),
        )
        .map_err(|e| e.to_string())
}

fn valid_pane_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric())
}

#[tauri::command]
pub async fn mount_pane(
    app: AppHandle,
    panes: State<'_, Panes>,
    store: State<'_, Store>,
    pane_id: String,
    profile_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    if !valid_pane_id(&pane_id) {
        return Err("bad pane id".into());
    }
    if !store.snapshot().iter().any(|p| p.id == profile_id) {
        return Err("unknown profile".into());
    }

    let old = panes.map.lock().unwrap().remove(&pane_id);
    if let Some(old) = old {
        if let Some(wv) = app.get_webview(&old.label) {
            let _ = wv.close();
        }
    }

    // fresh label every time so a closing webview can never clash with its replacement
    let n = panes.counter.fetch_add(1, Ordering::SeqCst);
    let label = format!("pane-{pane_id}-{n}");
    let wv = build_webview(&app, &label, &profile_id, START_URL, (x, y), (width, height))?;
    if panes.hidden.load(Ordering::SeqCst) {
        let _ = wv.hide();
    }
    panes
        .map
        .lock()
        .unwrap()
        .insert(pane_id, Entry { label, profile_id });
    Ok(())
}

#[tauri::command]
pub async fn unmount_pane(
    app: AppHandle,
    panes: State<'_, Panes>,
    pane_id: String,
) -> Result<(), String> {
    let old = panes.map.lock().unwrap().remove(&pane_id);
    if let Some(old) = old {
        if let Some(wv) = app.get_webview(&old.label) {
            let _ = wv.close();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn set_pane_bounds(
    app: AppHandle,
    panes: State<'_, Panes>,
    pane_id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let label = panes
        .map
        .lock()
        .unwrap()
        .get(&pane_id)
        .map(|e| e.label.clone());
    if let Some(wv) = label.and_then(|l| app.get_webview(&l)) {
        let _ = wv.set_position(LogicalPosition::new(x, y));
        let _ = wv.set_size(LogicalSize::new(width.max(1.0), height.max(1.0)));
    }
    Ok(())
}

// Native webviews always draw above the UI, so the UI hides them while one of
// its own popups/modals is open.
#[tauri::command]
pub async fn set_panes_visible(
    app: AppHandle,
    panes: State<'_, Panes>,
    visible: bool,
) -> Result<(), String> {
    panes.hidden.store(!visible, Ordering::SeqCst);
    let labels: Vec<String> = panes
        .map
        .lock()
        .unwrap()
        .values()
        .map(|e| e.label.clone())
        .collect();
    for label in labels {
        if let Some(wv) = app.get_webview(&label) {
            let _ = if visible { wv.show() } else { wv.hide() };
        }
    }
    Ok(())
}

// child webviews survive a reload of the UI page, so the UI starts clean
#[tauri::command]
pub async fn reset_panes(app: AppHandle, panes: State<'_, Panes>) -> Result<(), String> {
    let all: Vec<Entry> = panes.map.lock().unwrap().drain().map(|(_, e)| e).collect();
    for e in all {
        if let Some(wv) = app.get_webview(&e.label) {
            let _ = wv.close();
        }
    }
    Ok(())
}

/// Clears and closes every pane showing this profile.
pub fn wipe_profile(app: &AppHandle, panes: &Panes, profile_id: &str) {
    let ids: Vec<String> = panes
        .map
        .lock()
        .unwrap()
        .iter()
        .filter(|(_, e)| e.profile_id == profile_id)
        .map(|(k, _)| k.clone())
        .collect();
    for id in ids {
        let entry = panes.map.lock().unwrap().remove(&id);
        if let Some(wv) = entry.and_then(|e| app.get_webview(&e.label)) {
            let _ = wv.clear_all_browsing_data();
            let _ = wv.close();
        }
    }
}

/// A webview on this profile's storage, for reading/writing its cookies.
/// Reuses an open pane if there is one, otherwise makes a hidden temporary
/// one; the bool says "temporary, close it when done".
pub async fn profile_webview(
    app: &AppHandle,
    panes: &Panes,
    profile_id: &str,
) -> Result<(Webview, bool), String> {
    let live = panes
        .map
        .lock()
        .unwrap()
        .values()
        .find(|e| e.profile_id == profile_id)
        .map(|e| e.label.clone());
    if let Some(wv) = live.and_then(|l| app.get_webview(&l)) {
        return Ok((wv, false));
    }
    let n = panes.counter.fetch_add(1, Ordering::SeqCst);
    let wv = build_webview(
        app,
        &format!("tmp-{n}"),
        profile_id,
        "about:blank",
        (0.0, 0.0),
        (1.0, 1.0),
    )?;
    let _ = wv.hide();
    Ok((wv, true))
}
