use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};

use crate::panes::{self, Panes};

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Profile {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub avatar: Option<String>,
}

pub struct Store {
    path: PathBuf,
    inner: Mutex<Vec<Profile>>,
}

fn default_profiles() -> Vec<Profile> {
    vec![Profile {
        id: "Default".into(),
        name: "Default".into(),
        avatar: None,
    }]
}

// old versions stored an array of plain name strings, so accept both shapes
fn parse_entry(v: &Value) -> Option<Profile> {
    match v {
        Value::String(s) => Some(Profile {
            id: s.clone(),
            name: s.clone(),
            avatar: None,
        }),
        Value::Object(o) => Some(Profile {
            id: o.get("id")?.as_str()?.to_string(),
            name: o.get("name")?.as_str()?.to_string(),
            avatar: o
                .get("avatar")
                .and_then(|a| a.as_str())
                .filter(|a| !a.is_empty())
                .map(String::from),
        }),
        _ => None,
    }
}

impl Store {
    pub fn load(dir: &Path) -> Self {
        let path = dir.join("profiles.json");
        let mut profiles = default_profiles();
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(Value::Array(items)) = serde_json::from_str::<Value>(&raw) {
                let loaded: Vec<Profile> = items.iter().filter_map(parse_entry).collect();
                if !loaded.is_empty() {
                    profiles = loaded;
                }
            }
        }
        Store {
            path,
            inner: Mutex::new(profiles),
        }
    }

    pub fn snapshot(&self) -> Vec<Profile> {
        self.inner.lock().unwrap().clone()
    }

    /// Run `f` on the profile list, then save it to disk.
    pub fn update<R>(&self, f: impl FnOnce(&mut Vec<Profile>) -> R) -> R {
        let mut guard = self.inner.lock().unwrap();
        let result = f(&mut guard);
        if let Ok(json) = serde_json::to_string(&*guard) {
            let _ = fs::write(&self.path, json);
        }
        result
    }
}

/// Stable 32-byte key for a profile id. Used for the on-disk folder name and
/// the macOS data store identifier, so any id is safe to use as a path.
pub fn data_key(id: &str) -> [u8; 32] {
    Sha256::digest(id.as_bytes()).into()
}

pub fn profile_dir(app: &AppHandle, id: &str) -> PathBuf {
    let hex: String = data_key(id)[..16].iter().map(|b| format!("{b:02x}")).collect();
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .join("profiles")
        .join(hex)
}

#[tauri::command]
pub fn get_profiles(store: State<'_, Store>) -> Vec<Profile> {
    store.snapshot()
}

#[tauri::command]
pub fn create_profile(
    store: State<'_, Store>,
    name: String,
    avatar: Option<String>,
) -> Vec<Profile> {
    let name = name.trim().to_string();
    store.update(|profiles| {
        // skip dupes (case insensitive) and empty names
        let dupe = profiles
            .iter()
            .any(|p| p.name.to_lowercase() == name.to_lowercase());
        if !name.is_empty() && !dupe {
            let ms = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0);
            profiles.push(Profile {
                id: format!("profile_{ms}"),
                name,
                avatar: avatar.filter(|a| !a.is_empty()),
            });
        }
        profiles.clone()
    })
}

#[tauri::command]
pub fn edit_profile(
    store: State<'_, Store>,
    id: String,
    new_name: String,
    avatar: Option<String>,
) -> Vec<Profile> {
    store.update(|profiles| {
        if let Some(p) = profiles.iter_mut().find(|p| p.id == id) {
            let trimmed = new_name.trim();
            if !trimmed.is_empty() {
                p.name = trimmed.to_string();
            }
            if let Some(a) = avatar {
                p.avatar = Some(a);
            }
        }
        profiles.clone()
    })
}

// takes the full list of ids in the new order; anything that isn't exactly the
// current set of ids (missing, extra, duplicated) is ignored
#[tauri::command]
pub fn reorder_profiles(store: State<'_, Store>, ordered_ids: Vec<String>) -> Vec<Profile> {
    store.update(|profiles| {
        let mut sorted_new = ordered_ids.clone();
        sorted_new.sort();
        let mut sorted_cur: Vec<String> = profiles.iter().map(|p| p.id.clone()).collect();
        sorted_cur.sort();
        let unique = sorted_new.windows(2).all(|w| w[0] != w[1]);
        if unique && sorted_new == sorted_cur {
            let reordered: Vec<Profile> = ordered_ids
                .iter()
                .filter_map(|id| profiles.iter().find(|p| &p.id == id).cloned())
                .collect();
            *profiles = reordered;
        }
        profiles.clone()
    })
}

#[tauri::command]
pub async fn delete_profile(
    app: AppHandle,
    store: State<'_, Store>,
    panes: State<'_, Panes>,
    id: String,
) -> Result<Vec<Profile>, String> {
    // any profile can go (including Default), but there always has to be one left
    let removed = store.update(|profiles| {
        if profiles.len() <= 1 || !profiles.iter().any(|p| p.id == id) {
            return false;
        }
        profiles.retain(|p| p.id != id);
        true
    });
    if removed {
        // wipe its cookies/storage so a later profile can never inherit the login
        panes::wipe_profile(&app, &panes, &id);
        let dir = profile_dir(&app, &id);
        std::thread::spawn(move || {
            // the webview may still hold files for a moment after closing
            std::thread::sleep(std::time::Duration::from_millis(1500));
            let _ = fs::remove_dir_all(dir);
        });
    }
    Ok(store.snapshot())
}
