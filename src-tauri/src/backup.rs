// Profile export / import. A backup holds every profile (name, avatar) plus its
// session cookies, always encrypted with a password (scrypt -> AES-256-GCM).
// The file format is identical to the Electron version's, so old .mcbackup
// files import fine.

use std::{fs, path::PathBuf, sync::Mutex, time::Duration};

use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use tauri::{
    webview::cookie::{time::OffsetDateTime, Cookie, Expiration, SameSite},
    AppHandle, Manager, State, Webview,
};
use tauri_plugin_dialog::DialogExt;

use crate::panes::{self, Panes};
use crate::profiles::{Profile, Store};

const BACKUP_FORMAT: &str = "multi-claude-backup";
const BACKUP_VERSION: u32 = 1;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferResult {
    ok: bool,
    message: String,
    // true when decryption failed, so the UI can ask for the password again
    #[serde(skip_serializing_if = "is_false")]
    wrong_password: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

fn fail(message: impl Into<String>) -> TransferResult {
    TransferResult { ok: false, message: message.into(), wrong_password: false }
}

fn done(message: impl Into<String>) -> TransferResult {
    TransferResult { ok: true, message: message.into(), wrong_password: false }
}

// the file picked in the first import step; the password comes after
#[derive(Default)]
pub struct PendingImport(Mutex<Option<PathBuf>>);

async fn pause(ms: u64) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        std::thread::sleep(Duration::from_millis(ms))
    })
    .await;
}

// A profile that has never been opened has an unloaded cookie store, so the
// first read can come back empty. Touch it, give it a moment, then read for real.
async fn read_cookies(wv: &Webview, warm_up: bool) -> Vec<Cookie<'static>> {
    if warm_up {
        let _ = wv.cookies();
        pause(300).await;
    }
    wv.cookies().unwrap_or_default()
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupCookie {
    name: String,
    value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    domain: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    secure: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    http_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expiration_date: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    same_site: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct BackupProfile {
    id: String,
    name: String,
    #[serde(default)]
    avatar: Option<String>,
    #[serde(default)]
    cookies: Vec<BackupCookie>,
}

#[derive(Serialize, Deserialize)]
struct BackupPayload {
    #[serde(default)]
    profiles: Vec<BackupProfile>,
}

#[derive(Serialize, Deserialize)]
struct BackupFile {
    format: String,
    version: u32,
    salt: String,
    iv: String,
    tag: String,
    data: String,
}

fn derive_key(password: &str, salt: &[u8]) -> Result<[u8; 32], String> {
    // same parameters as Node's scryptSync defaults (N=16384, r=8, p=1)
    let params = scrypt::Params::new(14, 8, 1, 32).map_err(|e| e.to_string())?;
    let mut key = [0u8; 32];
    scrypt::scrypt(password.as_bytes(), salt, &params, &mut key).map_err(|e| e.to_string())?;
    Ok(key)
}

fn encrypt_backup(payload: &BackupPayload, password: &str) -> Result<String, String> {
    let mut salt = [0u8; 16];
    let mut iv = [0u8; 12];
    OsRng.fill_bytes(&mut salt);
    OsRng.fill_bytes(&mut iv);
    let key = derive_key(password, &salt)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|e| e.to_string())?;
    let plain = serde_json::to_vec(payload).map_err(|e| e.to_string())?;
    // output is ciphertext followed by the 16-byte tag; the file keeps them apart
    let mut sealed = cipher
        .encrypt(Nonce::from_slice(&iv), plain.as_slice())
        .map_err(|e| e.to_string())?;
    let tag = sealed.split_off(sealed.len() - 16);
    serde_json::to_string(&BackupFile {
        format: BACKUP_FORMAT.into(),
        version: BACKUP_VERSION,
        salt: B64.encode(salt),
        iv: B64.encode(iv),
        tag: B64.encode(tag),
        data: B64.encode(sealed),
    })
    .map_err(|e| e.to_string())
}

enum DecryptError {
    NotBackup,
    Other,
}

fn decrypt_backup(raw: &str, password: &str) -> Result<BackupPayload, DecryptError> {
    let file: BackupFile = serde_json::from_str(raw).map_err(|_| DecryptError::NotBackup)?;
    if file.format != BACKUP_FORMAT || file.version != BACKUP_VERSION {
        return Err(DecryptError::NotBackup);
    }
    let salt = B64.decode(&file.salt).map_err(|_| DecryptError::Other)?;
    let iv = B64.decode(&file.iv).map_err(|_| DecryptError::Other)?;
    let mut sealed = B64.decode(&file.data).map_err(|_| DecryptError::Other)?;
    sealed.extend(B64.decode(&file.tag).map_err(|_| DecryptError::Other)?);
    if iv.len() != 12 {
        return Err(DecryptError::Other);
    }
    let key = derive_key(password, &salt).map_err(|_| DecryptError::Other)?;
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| DecryptError::Other)?;
    let plain = cipher
        .decrypt(Nonce::from_slice(&iv), sealed.as_slice())
        .map_err(|_| DecryptError::Other)?; // wrong password or damaged file
    serde_json::from_slice(&plain).map_err(|_| DecryptError::Other)
}

fn to_backup_cookie(c: &Cookie<'_>) -> BackupCookie {
    let expiration_date = match c.expires() {
        Some(Expiration::DateTime(dt)) => Some(dt.unix_timestamp() as f64),
        _ => None,
    };
    let same_site = Some(
        match c.same_site() {
            Some(SameSite::None) => "no_restriction",
            Some(SameSite::Lax) => "lax",
            Some(SameSite::Strict) => "strict",
            None => "unspecified",
        }
        .to_string(),
    );
    BackupCookie {
        name: c.name().to_string(),
        value: c.value().to_string(),
        domain: c.domain().map(String::from),
        path: c.path().map(String::from),
        secure: c.secure(),
        http_only: c.http_only(),
        expiration_date,
        same_site,
    }
}

fn from_backup_cookie(c: &BackupCookie) -> Option<Cookie<'static>> {
    let domain = c.domain.as_deref().filter(|d| !d.is_empty())?;
    // __Host- cookies must be host-only, so they get no leading dot
    let domain = if c.name.starts_with("__Host-") {
        domain.trim_start_matches('.')
    } else {
        domain
    };
    let mut b = Cookie::build((c.name.clone(), c.value.clone()))
        .domain(domain.to_string())
        .path(c.path.clone().unwrap_or_else(|| "/".into()))
        .secure(c.secure.unwrap_or(false))
        .http_only(c.http_only.unwrap_or(false));
    match c.same_site.as_deref() {
        Some("no_restriction") => b = b.same_site(SameSite::None),
        Some("lax") => b = b.same_site(SameSite::Lax),
        Some("strict") => b = b.same_site(SameSite::Strict),
        _ => {}
    }
    if let Some(exp) = c.expiration_date {
        if let Ok(dt) = OffsetDateTime::from_unix_timestamp(exp as i64) {
            b = b.expires(dt);
        }
    }
    Some(b.build())
}

#[tauri::command]
pub async fn export_profiles(
    app: AppHandle,
    store: State<'_, Store>,
    panes: State<'_, Panes>,
    password: String,
) -> Result<TransferResult, String> {
    if password.chars().count() < 6 {
        return Ok(fail("Use a password of at least 6 characters."));
    }

    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut d = dialog_app
            .dialog()
            .file()
            .set_title("Export profiles")
            .set_file_name("multi-claude-backup.mcbackup")
            .add_filter("Multi-Claude backup", &["mcbackup"]);
        if let Some(w) = dialog_app.get_window("main") {
            d = d.set_parent(&w);
        }
        d.blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(fail("Export cancelled."));
    };

    let mut payload = BackupPayload { profiles: vec![] };
    let mut counts: Vec<String> = vec![];
    for p in store.snapshot() {
        let mut cookies = vec![];
        if let Ok((wv, temp)) = panes::profile_webview(&app, &panes, &p.id).await {
            let list = read_cookies(&wv, temp).await;
            cookies = list.iter().map(to_backup_cookie).collect();
            if temp {
                let _ = wv.close();
            }
        }
        counts.push(format!("{}: {} cookies", p.name, cookies.len()));
        payload.profiles.push(BackupProfile {
            id: p.id,
            name: p.name,
            avatar: p.avatar,
            cookies,
        });
    }

    let encrypted = match encrypt_backup(&payload, &password) {
        Ok(s) => s,
        Err(e) => return Ok(fail(format!("Encryption failed: {e}"))),
    };
    if let Err(e) = fs::write(&path, encrypted) {
        return Ok(fail(format!("Couldn't write the file: {e}")));
    }
    Ok(done(format!(
        "Exported {} profile(s) - {}.",
        payload.profiles.len(),
        counts.join(", ")
    )))
}

// step 1 of import: choose the file (the password is asked for afterwards)
#[tauri::command]
pub async fn pick_import_file(
    app: AppHandle,
    pending: State<'_, PendingImport>,
) -> Result<bool, String> {
    let dialog_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let mut d = dialog_app
            .dialog()
            .file()
            .set_title("Import profiles")
            .add_filter("Multi-Claude backup", &["mcbackup"]);
        if let Some(w) = dialog_app.get_window("main") {
            d = d.set_parent(&w);
        }
        d.blocking_pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(path) = picked.and_then(|p| p.into_path().ok()) else {
        return Ok(false);
    };
    *pending.0.lock().unwrap() = Some(path);
    Ok(true)
}

// step 2: decrypt the picked file with the password and import it
#[tauri::command]
pub async fn import_profiles(
    app: AppHandle,
    store: State<'_, Store>,
    panes: State<'_, Panes>,
    pending: State<'_, PendingImport>,
    password: String,
) -> Result<TransferResult, String> {
    let path = pending.0.lock().unwrap().clone();
    let Some(path) = path else {
        return Ok(fail("No backup file selected."));
    };

    let raw = match fs::read_to_string(&path) {
        Ok(r) => r,
        Err(_) => return Ok(fail("Couldn't read that file.")),
    };
    let payload = match decrypt_backup(&raw, &password) {
        Ok(p) => p,
        Err(DecryptError::NotBackup) => return Ok(fail("Not a Multi-Claude backup file.")),
        Err(DecryptError::Other) => {
            return Ok(TransferResult {
                ok: false,
                message: "Wrong password, or the file is damaged.".into(),
                wrong_password: true,
            })
        }
    };
    *pending.0.lock().unwrap() = None;

    let (mut added, mut updated) = (0, 0);
    let mut report: Vec<String> = vec![];
    for p in &payload.profiles {
        if p.id.is_empty() || p.name.is_empty() {
            continue;
        }
        let avatar = p.avatar.clone().filter(|a| !a.is_empty());
        let was_added = store.update(|list| {
            if let Some(existing) = list.iter_mut().find(|x| x.id == p.id) {
                existing.name = p.name.clone();
                existing.avatar = avatar.clone();
                false
            } else {
                list.push(Profile {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    avatar: avatar.clone(),
                });
                true
            }
        });
        if was_added {
            added += 1;
        } else {
            updated += 1;
        }

        let (mut ok, mut failed) = (0usize, 0usize);
        if let Ok((wv, temp)) = panes::profile_webview(&app, &panes, &p.id).await {
            // a brand new profile's cookie store has never been opened: load it
            // first, otherwise the first write into it can be lost
            let _ = read_cookies(&wv, true).await;
            let expected = p.cookies.iter().filter(|c| c.domain.is_some()).count();
            for _attempt in 0..2 {
                ok = 0;
                failed = 0;
                for c in &p.cookies {
                    // skip a cookie the browser refuses rather than failing the whole import
                    match from_backup_cookie(c) {
                        Some(cookie) => {
                            if wv.set_cookie(cookie).is_ok() {
                                ok += 1;
                            } else {
                                failed += 1;
                            }
                        }
                        None => {}
                    }
                }
                // read back: if fewer cookies are in the jar than we set, go round once more
                pause(300).await;
                let stored = read_cookies(&wv, false).await.len();
                if stored >= ok || ok == 0 || expected == 0 {
                    break;
                }
            }
            if temp {
                // give the browser a moment to write the cookies to disk before it shuts down
                pause(800).await;
                let _ = wv.close();
            }
        }
        report.push(format!(
            "{}: {} set{}",
            p.name,
            ok,
            if failed > 0 { format!(", {failed} failed") } else { String::new() }
        ));
    }
    Ok(done(format!(
        "Imported {added} new, updated {updated} existing. {}.",
        report.join("; ")
    )))
}
