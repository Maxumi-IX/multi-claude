use std::time::Duration;

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

const REPO: &str = "Maxumi-IX/multi-claude";
const RELEASES_URL: &str = "https://github.com/Maxumi-IX/multi-claude/releases/latest";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    version: String,
    current_version: String,
    can_auto_update: bool,
}

// "v1.2.3" / "1.2.3-beta" -> [1, 2, 3]
fn parse_version(v: &str) -> Vec<u64> {
    v.trim()
        .trim_start_matches(['v', 'V'])
        .split('-')
        .next()
        .unwrap_or("")
        .split('.')
        .map(|n| n.parse().unwrap_or(0))
        .collect()
}

fn is_newer(latest: &str, current: &str) -> bool {
    let a = parse_version(latest);
    let b = parse_version(current);
    for i in 0..a.len().max(b.len()) {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        if x != y {
            return x > y;
        }
    }
    false
}

// Asks GitHub for the latest published release. Any failure (offline, rate
// limited, no releases yet) just means "no update".
#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> Option<UpdateInfo> {
    let current = app.package_info().version.to_string();
    let res = reqwest::Client::new()
        .get(format!("https://api.github.com/repos/{REPO}/releases/latest"))
        .header("Accept", "application/vnd.github+json")
        .header("User-Agent", "multi-claude-desktop")
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()?;
    if !res.status().is_success() {
        return None;
    }
    let data: serde_json::Value = res.json().await.ok()?;
    let tag = data.get("tag_name")?.as_str()?;
    let latest = tag.trim_start_matches(['v', 'V']).to_string();
    is_newer(&latest, &current).then(|| UpdateInfo {
        version: latest,
        current_version: current,
        can_auto_update: false,
    })
}

// always opens our own releases page - the UI can't pick the URL
#[tauri::command]
pub fn open_update_page(app: AppHandle) {
    let _ = app.opener().open_url(RELEASES_URL, None::<&str>);
}
