import { app, BrowserWindow, dialog, ipcMain, session, shell } from "electron";
import crypto from "node:crypto";
import { autoUpdater } from "electron-updater";
import path from "node:path";
import fs from "node:fs";
import type { Profile, TransferResult, UpdateInfo } from "../shared/types";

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

// ---------------------------------------------------------------------------
// Profile export / import. A backup holds every profile (name, avatar) plus its
// claude.ai session cookies, so signing in on another device is one import.
// Cookies are live logins, so the file is always encrypted with a password
// (scrypt -> AES-256-GCM) - there is no plain-text export.
// ---------------------------------------------------------------------------
const BACKUP_FORMAT = "multi-claude-backup";
const BACKUP_VERSION = 1;

interface BackupCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  sameSite?: "unspecified" | "no_restriction" | "lax" | "strict";
}

interface BackupPayload {
  profiles: (Profile & { cookies: BackupCookie[] })[];
}

function encryptBackup(payload: BackupPayload, password: string): string {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([
    cipher.update(JSON.stringify(payload), "utf-8"),
    cipher.final(),
  ]);
  return JSON.stringify({
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  });
}

// throws if the file isn't a backup or the password is wrong
function decryptBackup(raw: string, password: string): BackupPayload {
  const file = JSON.parse(raw);
  if (file.format !== BACKUP_FORMAT || file.version !== BACKUP_VERSION) {
    throw new Error("Not a Multi-Claude backup file.");
  }
  const key = crypto.scryptSync(
    password,
    Buffer.from(file.salt, "base64"),
    32,
  );
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(file.iv, "base64"),
  );
  decipher.setAuthTag(Buffer.from(file.tag, "base64"));
  const json = Buffer.concat([
    decipher.update(Buffer.from(file.data, "base64")),
    decipher.final(),
  ]).toString("utf-8");
  return JSON.parse(json) as BackupPayload;
}

async function exportProfiles(password: string): Promise<TransferResult> {
  if (password.length < 6) {
    return { ok: false, message: "Use a password of at least 6 characters." };
  }
  const result = await dialog.showSaveDialog(mainWindow, {
    title: "Export profiles",
    defaultPath: "multi-claude-backup.mcbackup",
    filters: [{ name: "Multi-Claude backup", extensions: ["mcbackup"] }],
  });
  if (result.canceled || !result.filePath) {
    return { ok: false, message: "Export cancelled." };
  }

  const payload: BackupPayload = { profiles: [] };
  const counts: string[] = [];
  for (const p of profiles) {
    const cookies = await session.fromPartition(`persist:${p.id}`).cookies.get({});
    counts.push(`${p.name}: ${cookies.length} cookies`);
    payload.profiles.push({
      ...p,
      cookies: cookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        expirationDate: c.expirationDate,
        sameSite: c.sameSite,
      })),
    });
  }

  fs.writeFileSync(result.filePath, encryptBackup(payload, password));
  return {
    ok: true,
    message: `Exported ${payload.profiles.length} profile(s) - ${counts.join(", ")}.`,
  };
}

// the file picked in the first import step; the password comes after
let pendingImportPath: string | null = null;

async function pickImportFile(): Promise<boolean> {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Import profiles",
    properties: ["openFile"],
    filters: [{ name: "Multi-Claude backup", extensions: ["mcbackup"] }],
  });
  if (result.canceled || result.filePaths.length === 0) return false;
  pendingImportPath = result.filePaths[0];
  return true;
}

async function importProfiles(password: string): Promise<TransferResult> {
  if (!pendingImportPath) {
    return { ok: false, message: "No backup file selected." };
  }

  let payload: BackupPayload;
  try {
    payload = decryptBackup(fs.readFileSync(pendingImportPath, "utf-8"), password);
  } catch (e) {
    const notBackup = e instanceof Error && e.message.startsWith("Not a");
    return {
      ok: false,
      wrongPassword: !notBackup,
      message: notBackup
        ? (e as Error).message
        : "Wrong password, or the file is damaged.",
    };
  }
  pendingImportPath = null;

  let added = 0;
  let updated = 0;
  const report: string[] = [];
  for (const p of payload.profiles ?? []) {
    if (!p.id || !p.name) continue;
    const existing = profiles.find((x) => x.id === p.id);
    if (existing) {
      existing.name = p.name;
      existing.avatar = p.avatar || null;
      updated++;
    } else {
      profiles.push({ id: p.id, name: p.name, avatar: p.avatar || null });
      added++;
    }

    const ses = session.fromPartition(`persist:${p.id}`);
    let ok = 0;
    let failed = 0;
    let lastError = "";
    // A brand new partition has never been opened by a webview. Touch its
    // cookie store first so it's loaded, otherwise the first write into it
    // can be lost (importing twice used to be needed for new profiles).
    await ses.cookies.get({});
    const expected = (p.cookies ?? []).filter((c) => c.domain).length;
    for (let attempt = 0; attempt < 2; attempt++) {
      ok = 0;
      failed = 0;
      for (const c of p.cookies ?? []) {
        if (!c.domain) continue;
        const host = c.domain.replace(/^\./, "");
        const isHostPrefixed = c.name.startsWith("__Host-");
        try {
          await ses.cookies.set({
            url: `https://${host}${c.path || "/"}`,
            name: c.name,
            value: c.value,
            // __Host- cookies must not carry a domain attribute
            domain: isHostPrefixed ? undefined : c.domain,
            path: c.path || "/",
            secure: c.secure,
            httpOnly: c.httpOnly,
            expirationDate: c.expirationDate,
            sameSite: c.sameSite,
          });
          ok++;
        } catch (e) {
          // keep going, but remember it so the result message can say what failed
          failed++;
          lastError = e instanceof Error ? e.message : String(e);
        }
      }
      await ses.cookies.flushStore();
      // read back: if fewer cookies are in the jar than we set, go round once more
      const stored = (await ses.cookies.get({})).length;
      if (stored >= ok || ok === 0 || expected === 0) break;
    }
    report.push(
      `${p.name}: ${ok} set` + (failed ? `, ${failed} failed (${lastError})` : ""),
    );
  }
  saveProfiles();
  return {
    ok: true,
    message: `Imported ${added} new, updated ${updated} existing. ${report.join("; ")}.`,
  };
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

  ipcMain.handle("export-profiles", (_event, password: string) =>
    exportProfiles(String(password ?? "")),
  );
  ipcMain.handle("pick-import-file", () => pickImportFile());
  ipcMain.handle("import-profiles", (_event, password: string) =>
    importProfiles(String(password ?? "")),
  );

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
