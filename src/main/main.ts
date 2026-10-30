import { app, BrowserWindow, ipcMain, session, shell } from "electron";
import { autoUpdater } from "electron-updater";
import path from "node:path";
import fs from "node:fs";
import type { Profile, UpdateInfo } from "../shared/types";

// where we look for new versions. Needs a published GitHub *Release* (not just
// a tag) named like v1.0.4 - see checkForUpdate below.
const REPO = "Maxumi-IX/multi-claude";
const RELEASES_URL = `https://github.com/${REPO}/releases/latest`;

// "v1.2.3" / "1.2.3-beta" -> [1, 2, 3]
function parseVersion(v: string): number[] {
  return v
    .trim()
    .replace(/^v/i, "")
    .split("-")[0]
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
}

function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

// The app can only replace itself when it was installed with the Windows
// installer or run as an AppImage. .deb / pacman installs belong to the system
// package manager, and a dev run (npm start) isn't an installed app at all.
const canAutoUpdate =
  app.isPackaged && (process.platform === "win32" || !!process.env.APPIMAGE);

// we ask before downloading, and never install behind the user's back
autoUpdater.autoDownload = false;
autoUpdater.autoInstallOnAppQuit = false;

async function checkForUpdate(): Promise<UpdateInfo | null> {
  if (canAutoUpdate) {
    try {
      const result = await autoUpdater.checkForUpdates();
      if (!result) return null;
      return result.isUpdateAvailable
        ? {
            version: result.updateInfo.version,
            currentVersion: app.getVersion(),
            canAutoUpdate: true,
          }
        : null;
    } catch {
      // e.g. the release has no latest.yml attached - fall through to the
      // plain GitHub check below so the user still hears about the update
    }
  }
  return checkGithubForUpdate();
}

// Asks GitHub for the latest published release. Any failure (offline, rate
// limited, no releases yet) just means "no update" - this should never get in
// the way of using the app. Only tells the user, can't install anything.
async function checkGithubForUpdate(): Promise<UpdateInfo | null> {
  try {
    const res = await fetch(
      `https://api.github.com/repos/${REPO}/releases/latest`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          "User-Agent": "multi-claude-desktop",
        },
        signal: AbortSignal.timeout(8000),
      },
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { tag_name?: string };
    if (!data.tag_name) return null;

    const latest = data.tag_name.replace(/^v/i, "");
    const current = app.getVersion();
    return isNewer(latest, current)
      ? { version: latest, currentVersion: current, canAutoUpdate: false }
      : null;
  } catch {
    return null;
  }
}

// profiles get saved here between launches, just a flat json file in userData
const profilesPath = path.join(app.getPath("userData"), "profiles.json");
let profiles: Profile[] = [{ id: "Default", name: "Default", avatar: null }];

if (fs.existsSync(profilesPath)) {
  const rawData = JSON.parse(fs.readFileSync(profilesPath, "utf-8"));
  // old versions just stored an array of name strings, so handle both shapes
  const loaded: Profile[] = rawData.map((p: string | Profile) =>
    typeof p === "string"
      ? { id: p, name: p, avatar: null }
      : { id: p.id, name: p.name, avatar: p.avatar || null },
  );
  // the default profile can be deleted now, so a saved list no longer always
  // contains it - only fall back to the built-in one if the file is empty
  if (loaded.length > 0) profiles = loaded;
}

function saveProfiles(): void {
  fs.writeFileSync(profilesPath, JSON.stringify(profiles));
}

let mainWindow: BrowserWindow;

app.whenReady().then(() => {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    frame: false, // custom titlebar, see renderer.ts for the min/max/close buttons
    icon: path.join(__dirname, "../../public/app-icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      webviewTag: true, // needed so we can embed claude.ai per-profile
    },
  });

  mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));

  // titlebar button events
  ipcMain.on("window-min", () => mainWindow.minimize());
  ipcMain.on("window-max", () =>
    mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize(),
  );
  ipcMain.on("window-close", () => mainWindow.close());

  ipcMain.handle("get-app-version", () => app.getVersion());
  ipcMain.handle("check-for-update", () => checkForUpdate());
  // always opens our own releases page - the renderer can't pick the URL
  ipcMain.on("open-update-page", () => shell.openExternal(RELEASES_URL));

  autoUpdater.on("download-progress", (progress) => {
    mainWindow.webContents.send("update-progress", Math.round(progress.percent));
  });
  ipcMain.handle("install-update", async () => {
    if (!canAutoUpdate) return false;
    try {
      await autoUpdater.downloadUpdate();
      // (silent install, relaunch afterwards)
      autoUpdater.quitAndInstall(true, true);
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle("get-profiles", () => profiles);

  ipcMain.handle(
    "create-profile",
    (_event, name: string, avatar: string | null) => {
      // skip dupes (case insensitive) and empty names
      if (
        name &&
        !profiles.find(
          (p) => p.name.toLowerCase() === name.trim().toLowerCase(),
        )
      ) {
        const id = "profile_" + Date.now();
        profiles.push({ id, name: name.trim(), avatar: avatar || null });
        saveProfiles();
      }
      return profiles;
    },
  );

  ipcMain.handle(
    "edit-profile",
    (_event, id: string, newName: string, avatar: string | null) => {
      const profile = profiles.find((p) => p.id === id);
      if (profile) {
        if (newName) profile.name = newName.trim();
        if (avatar !== undefined && avatar !== null) profile.avatar = avatar;
        saveProfiles();
      }
      return profiles;
    },
  );

  // takes the full list of profile ids in the new order. Anything that isn't
  // exactly the current set of ids (missing, extra, duplicated) is ignored.
  ipcMain.handle("reorder-profiles", (_event, orderedIds: string[]) => {
    if (
      Array.isArray(orderedIds) &&
      orderedIds.length === profiles.length &&
      new Set(orderedIds).size === orderedIds.length
    ) {
      const byId = new Map(profiles.map((p) => [p.id, p]));
      if (orderedIds.every((id) => byId.has(id))) {
        profiles = orderedIds.map((id) => byId.get(id)!);
        saveProfiles();
      }
    }
    return profiles;
  });

  ipcMain.handle("delete-profile", async (_event, id: string) => {
    // any profile can go (including Default), but there always has to be one left
    if (profiles.length <= 1) return profiles;
    if (!profiles.some((p) => p.id === id)) return profiles;

    profiles = profiles.filter((p) => p.id !== id);
    saveProfiles();

    // wipe the webview's cookies/localstorage/session data for this profile too,
    // otherwise a new profile made later could reuse the partition and inherit old login
    const ses = session.fromPartition(`persist:${id}`);
    await ses.clearStorageData();
    return profiles;
  });
});
