import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  session,
  shell,
} from "electron";
import crypto from "node:crypto";
import { autoUpdater } from "electron-updater";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import type {
  AppSettings,
  Profile,
  SystemInfo,
  TransferResult,
  UpdateInfo,
} from "../shared/types";

// where we look for new versions. Needs a published GitHub *Release* (not just
// a tag) named like v1.0.4 - see checkForUpdate below.
const REPO = "Maxumi-IX/Conclave";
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

// does this version carry a prerelease tag (e.g. "-Beta")?
function hasPrerelease(v: string): boolean {
  return v.trim().replace(/^v/i, "").includes("-");
}

function isNewer(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  // numeric parts are equal: a version with no prerelease tag beats one with
  // it, so "1.1.0" is newer than "1.1.0-Beta". That way a beta install still
  // hears about the full release of the same number instead of seeing "equal".
  if (hasPrerelease(latest) !== hasPrerelease(current)) {
    return !hasPrerelease(latest);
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
  // the channel preference (Settings > About) decides what we look for:
  // stable -> GitHub's "latest" endpoint (skips prereleases); beta -> allow
  // prereleases and scan both streams, so a newer stable build surfaces as a
  // "swap to stable" offer. Setting channel also enables allowDowngrade,
  // which is what makes the beta -> older stable swap possible.
  const betaChannel = settings.updateChannel === "beta";
  if (canAutoUpdate) {
    try {
      autoUpdater.allowPrerelease = betaChannel;
      autoUpdater.channel = betaChannel ? "beta" : "latest";
      const result = await autoUpdater.checkForUpdates();
      if (!result) return null;
      // setting autoUpdater.channel turns on allowDowngrade, so a genuinely
      // older release (e.g. the last stable while on a newer beta) would
      // otherwise be reported as an "update" - only surface real upgrades
      if (
        !result.isUpdateAvailable ||
        !isNewer(result.updateInfo.version, app.getVersion())
      ) {
        return null;
      }
      return {
        version: result.updateInfo.version,
        currentVersion: app.getVersion(),
        canAutoUpdate: true,
        channel: result.updateInfo.version.includes("-")
          ? "beta"
          : "stable",
      };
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
// Channel-aware: on the beta channel it pulls the release list and takes the
// newer of the two streams (stable / prerelease), so a newer stable build
// still surfaces as a "swap to stable" offer.
async function checkGithubForUpdate(): Promise<UpdateInfo | null> {
  try {
    const betaChannel = settings.updateChannel === "beta";
    const url = betaChannel
      ? `https://api.github.com/repos/${REPO}/releases?per_page=30`
      : `https://api.github.com/repos/${REPO}/releases/latest`;
    const res = await fetch(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "conclave-desktop",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;

    const data = await res.json();
    // stable channel: /releases/latest returns one release object (and
    // already skips prereleases). beta channel: an array, newest first.
    const release: { tag_name?: string } | null = betaChannel
      ? pickNewestOfStreams(data)
      : (data as { tag_name?: string });
    if (!release?.tag_name) return null;

    const latest = release.tag_name.replace(/^v/i, "");
    const current = app.getVersion();
    return isNewer(latest, current)
      ? {
          version: latest,
          currentVersion: current,
          canAutoUpdate: false,
          channel: latest.includes("-") ? "beta" : "stable",
        }
      : null;
  } catch {
    return null;
  }
}

// the releases list comes back newest-first; take the first entry of each
// stream (prerelease = a "-" in the version) and keep whichever is newer
function pickNewestOfStreams(
  releases: { tag_name?: string; draft?: boolean }[],
): { tag_name: string } | null {
  let stable: { tag_name: string } | null = null;
  let beta: { tag_name: string } | null = null;
  for (const r of releases) {
    if (r.draft || !r.tag_name) continue;
    if (r.tag_name.replace(/^v/i, "").includes("-")) {
      if (!beta) beta = { tag_name: r.tag_name };
    } else if (!stable) {
      stable = { tag_name: r.tag_name };
    }
    if (stable && beta) break;
  }
  if (stable && beta) {
    return isNewer(stable.tag_name, beta.tag_name) ? stable : beta;
  }
  return stable ?? beta;
}

// ---------------------------------------------------------------------------
// Showcase mode: `npm run showcase` (electron . --showcase) boots a
// screenshot-ready state - the production look (icon + name) with three
// pre-seeded profiles. It's a fully ephemeral sandbox: a temp userData dir
// wiped at startup, and profiles/settings are held in memory only (nothing is
// written to disk). Open it, take photos, close it - every launch is fresh.
// ---------------------------------------------------------------------------
const SHOWCASE = process.argv.includes("--showcase");
const SHOWCASE_DIR = path.join(os.tmpdir(), "conclave-showcase");
if (SHOWCASE) {
  // wipe any leftover from a previous run, then claim a fresh temp userData
  // dir. The setPath has to happen before profilesPath/settingsPath below.
  fs.rmSync(SHOWCASE_DIR, { recursive: true, force: true });
  app.setPath("userData", SHOWCASE_DIR);
  fs.mkdirSync(SHOWCASE_DIR, { recursive: true });
  // best-effort cleanup on close; the startup wipe above is the safety net
  app.on("before-quit", () => {
    try {
      fs.rmSync(SHOWCASE_DIR, { recursive: true, force: true });
    } catch {
      /* files still open - next startup's wipe handles it */
    }
  });
}

// the one folder every channel's data lives in (see the userData pin below)
const USER_DATA_NAME = "Conclave";

// One data folder for every channel: profiles, settings and the provider
// logins all live in appData/Conclave regardless of which build runs, so
// moving between stable/beta/dev never strands data. The per-channel
// display name set in whenReady() is cosmetic only - setPath overrides take
// precedence over the name-derived path. This has to run before the paths
// below (showcase already claimed its own temp dir above).
const USER_DATA_DIR = path.join(app.getPath("appData"), USER_DATA_NAME);
if (!SHOWCASE) {
  app.setPath("userData", USER_DATA_DIR);
}

// ---------------------------------------------------------------------------
// Channels: the same codebase launches as three different apps depending on
// how it's started. `npm start` (dev, unpackaged) is "internal"; packaged
// builds carry their channel in package.json via electron-builder's
// extraMetadata (overridable per script - see build:beta -> staging). Each
// channel gets its own icon and display name (titlebar/taskbar), but all of
// them share one userData folder, so profiles, settings and logins carry
// over whenever a build switches channels.
// ---------------------------------------------------------------------------
type Channel = "internal" | "staging" | "production";

const CHANNELS: Record<Channel, { name: string; icon: string }> = {
  internal: {
    name: "Conclave (Internal)",
    icon: "public/favicon-internal.ico",
  },
  staging: {
    name: "Conclave (Beta)",
    icon: "public/favicon-staging.ico",
  },
  production: {
    name: "Conclave",
    icon: "public/favicon-production.ico",
  },
};

function detectChannel(): Channel {
  if (SHOWCASE) return "production";
  if (!app.isPackaged) return "internal";
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(app.getAppPath(), "package.json"), "utf8"),
    ) as { channel?: string };
    if (pkg.channel === "staging" || pkg.channel === "production") {
      return pkg.channel;
    }
  } catch {
    /* unreadable package.json - fall through to production */
  }
  return "production";
}

const CHANNEL = detectChannel();
const CHANNEL_INFO = CHANNELS[CHANNEL];

// The app was renamed from "Multi Claude Desktop", and every channel now
// shares one userData folder - so the first launch has to carry the old
// per-channel folders over, or settings, profiles and provider logins would
// vanish. Old folders are never deleted; they just stop being used.
// the shipped Multi Claude builds had no top-level productName, so Electron
// named their data folder after the package name
const OLD_PACKAGE_NAME = "multi-claude-desktop";

const OLD_CHANNEL_NAMES: Record<Channel, string> = {
  internal: "Multi Claude Desktop (Internal)",
  staging: "Multi Claude Desktop (Beta)",
  production: "Multi Claude Desktop",
};

// copy-if-missing, recursively - merges a folder into an existing one
// without ever clobbering files the target already has
function mergeMissingInto(dest: string, src: string): void {
  for (const entry of fs.readdirSync(src)) {
    const d = path.join(dest, entry);
    const s = path.join(src, entry);
    if (!fs.existsSync(d)) fs.cpSync(s, d, { recursive: true });
    else if (fs.statSync(d).isDirectory()) mergeMissingInto(d, s);
  }
}

function migrateUserData(): void {
  const appData = app.getPath("appData");
  const newDir = path.join(appData, USER_DATA_NAME);
  // every pre-share folder this install might have come from: the current
  // channel's multi-claude dir first (it wins the wholesale rename when the
  // target is still empty), then the other channels', then the per-channel
  // Conclave dirs left by builds that ran before the data folders merged
  const channels = Object.keys(OLD_CHANNEL_NAMES) as Channel[];
  const sources = [
    path.join(appData, OLD_PACKAGE_NAME),
    ...[CHANNEL, ...channels.filter((c) => c !== CHANNEL)].map((c) =>
      path.join(appData, OLD_CHANNEL_NAMES[c]),
    ),
    path.join(appData, "Conclave (Beta)"),
    path.join(appData, "Conclave (Internal)"),
  ].filter(
    (d, i, all) => all.indexOf(d) === i && d !== newDir && fs.existsSync(d),
  );
  if (!sources.length) return;
  try {
    const targetHasData =
      fs.existsSync(newDir) && fs.readdirSync(newDir).length > 0;
    if (!targetHasData) {
      fs.renameSync(sources[0], newDir);
      console.log(`[userData] migrated "${sources[0]}" -> "${newDir}"`);
      sources.shift();
    }
    // anything left only fills gaps - what's already in the target wins,
    // including inside shared subfolders like the webview partitions
    for (const src of sources) {
      for (const entry of fs.readdirSync(src)) {
        const dest = path.join(newDir, entry);
        if (!fs.existsSync(dest)) {
          fs.cpSync(path.join(src, entry), dest, { recursive: true });
          console.log(`[userData] merged "${entry}" from "${src}"`);
        } else if (fs.statSync(dest).isDirectory()) {
          mergeMissingInto(dest, path.join(src, entry));
        }
      }
    }
  } catch (e) {
    console.warn(`[userData] migration failed: ${(e as Error).message}`);
  }
}

// must run before profiles.json / settings.json are read or written below
if (!SHOWCASE) {
  migrateUserData();
  fs.mkdirSync(USER_DATA_DIR, { recursive: true });
}

// profiles get saved here between launches, just a flat json file in userData
const profilesPath = path.join(app.getPath("userData"), "profiles.json");
let profiles: Profile[] = [{ id: "Default", name: "Default", avatar: null }];

if (!SHOWCASE && fs.existsSync(profilesPath)) {
  const rawData = JSON.parse(fs.readFileSync(profilesPath, "utf-8"));
  // old versions just stored an array of name strings, so handle both shapes
  const loaded: Profile[] = rawData.map((p: string | Profile) =>
    typeof p === "string"
      ? { id: p, name: p, avatar: null }
      : {
          id: p.id,
          name: p.name,
          avatar: p.avatar || null,
          email: p.email || undefined,
        },
  );
  // the default profile can be deleted now, so a saved list no longer always
  // contains it - only fall back to the built-in one if the file is empty
  if (loaded.length > 0) profiles = loaded;
}

function saveProfiles(): void {
  if (SHOWCASE) return; // showcase holds profiles in memory only
  fs.writeFileSync(profilesPath, JSON.stringify(profiles));
}

// showcase mode seeds the three demo profiles in memory on every launch so
// the screenshot state is deterministic and nothing touches disk. Each stands
// in for a separate claude account: a themed svg avatar (personal/work/dev)
// plus a reference email. Avatars are svg data urls - the same shape the
// renderer stores for picked images, just svg instead of jpeg.
if (SHOWCASE) {
  const svgAvatar = (file: string): string | null => {
    const p = path.join(app.getAppPath(), "public/avatars", file);
    return fs.existsSync(p)
      ? `data:image/svg+xml;base64,${fs.readFileSync(p).toString("base64")}`
      : null;
  };
  profiles = [
    {
      id: "Personal",
      name: "Personal",
      avatar: svgAvatar("personal.svg"),
      email: "personal@email.com",
    },
    {
      id: "Work",
      name: "Work",
      avatar: svgAvatar("work.svg"),
      email: "work@business.com",
    },
    {
      id: "Dev",
      name: "Dev",
      avatar: svgAvatar("dev.svg"),
      email: "dev@mail.com",
    },
  ];
}

// ---------------------------------------------------------------------------
// App preferences (Settings > Customisation), saved next to profiles.json.
// Hardware acceleration has to be decided before app ready, so the file is
// read synchronously here at module load, like profiles above.
// ---------------------------------------------------------------------------
const DEFAULT_SETTINGS: AppSettings = {
  showDisplayEmails: true,
  launchOnStartup: false,
  hardwareAcceleration: true,
  updateChannel: "stable",
  dismissedUpdateVersion: null,
};

const settingsPath = path.join(app.getPath("userData"), "settings.json");
let settings: AppSettings = { ...DEFAULT_SETTINGS };
// whether the channel preference was saved by an explicit user choice; a
// settings.json without the key (or a missing file) counts as "no"
let channelExplicitlySet = false;

if (!SHOWCASE && fs.existsSync(settingsPath)) {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, "utf-8"));
    settings = { ...DEFAULT_SETTINGS, ...parsed };
    channelExplicitlySet = "updateChannel" in parsed;
  } catch {
    // corrupt file - fall back to defaults rather than refusing to start
  }
}

// Default the channel exactly once, from what's actually installed: a beta
// build follows the beta stream, a stable build the stable stream. It's
// written to settings.json right away, so from then on the saved value is
// what every check uses - the Settings > About picker can always override
// it, and that choice sticks. (Without this, a beta install would default
// to "stable" and its first launch would hear about the older stable
// release as an "update" - the channel setter enables allowDowngrade.)
if (!channelExplicitlySet) {
  settings.updateChannel = hasPrerelease(app.getVersion()) ? "beta" : "stable";
  if (!SHOWCASE) saveSettings();
}

// must happen before ready; a later toggle only takes effect next launch
if (!settings.hardwareAcceleration) {
  app.disableHardwareAcceleration();
}

function saveSettings(): void {
  if (SHOWCASE) return; // showcase holds settings in memory only
  fs.writeFileSync(settingsPath, JSON.stringify(settings));
}

// openAtLogin is supported on Windows/macOS; Linux throws, so failures just
// leave the stored preference as the source of truth for the UI toggle.
function applyLoginItem(): void {
  try {
    app.setLoginItemSettings({ openAtLogin: settings.launchOnStartup });
  } catch {
    /* not supported on this platform */
  }
}

// ---------------------------------------------------------------------------
// Profile export / import. A backup holds every profile (name, avatar) plus its
// claude.ai session cookies, so signing in on another device is one import.
// Cookies are live logins, so the file is always encrypted with a password
// (scrypt -> AES-256-GCM) - there is no plain-text export.
// ---------------------------------------------------------------------------
const BACKUP_FORMAT = "conclave-backup";
// backups written before the rename still import
const LEGACY_BACKUP_FORMATS = ["multi-claude-backup"];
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
  if (
    (file.format !== BACKUP_FORMAT &&
      !LEGACY_BACKUP_FORMATS.includes(file.format)) ||
    file.version !== BACKUP_VERSION
  ) {
    throw new Error("Not a Conclave backup file.");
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
    defaultPath: "conclave-backup.conclave",
    filters: [{ name: "Conclave backup", extensions: ["conclave"] }],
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
    // .mcbackup keeps old (pre-rename) exports openable
    filters: [
      { name: "Conclave backup", extensions: ["conclave", "mcbackup"] },
    ],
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
      existing.email = p.email || undefined;
      updated++;
    } else {
      profiles.push({
        id: p.id,
        name: p.name,
        avatar: p.avatar || null,
        email: p.email || undefined,
      });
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

// resolves the per-channel icon, falling back to the committed generic icon
// when the channel's own icon is absent - the internal channel's icon is
// gitignored as local tooling, so a fresh clone won't have it and would
// otherwise drop to Electron's default icon.
function channelIconPath(): string {
  const ext = process.platform === "win32" ? ".ico" : ".png";
  const p = path.join(
    app.getAppPath(),
    CHANNEL_INFO.icon.replace(/\.ico$/, ext),
  );
  return fs.existsSync(p)
    ? p
    : path.join(app.getAppPath(), "public/app-icon.png");
}

let mainWindow: BrowserWindow;

app.whenReady().then(() => {
  // channel name before the first window: drives the userData dir and the
  // taskbar/app name for this channel
  app.setName(CHANNEL_INFO.name);

  // no application menu at all - the left rail is the only profile/layout
  // selector, and we don't want a menu bar under the native titlebar
  Menu.setApplicationMenu(null);

  // re-assert the saved auto-launch preference (no-op where unsupported)
  applyLoginItem();

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    // per-channel icon: .ico on Windows (native multi-size format), .png
    // elsewhere - Electron's nativeImage can't decode .ico or .webp on Linux.
    // Falls back to the committed generic icon when the channel's own icon is
    // absent (see channelIconPath).
    icon: channelIconPath(),
    // matches the renderer palette so the brief moment before the page paints
    // isn't a flash of the wrong color (nativeTheme starts on "system")
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#1a1a1c" : "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      webviewTag: true, // needed so we can embed claude.ai per-profile
    },
  });

  // the page's <title> is the generic one; keep the channel name in the
  // titlebar instead
  mainWindow.webContents.on("page-title-updated", (e) => {
    e.preventDefault();
    mainWindow.setTitle(CHANNEL_INFO.name);
  });

  mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));

  // (pane selection no longer needs a main-process bridge: each <webview>
  // runs src/main/guest-preload.ts, which pings the host with "pane-clicked"
  // on any mousedown inside the guest - see mountIn() in the renderer)

  // the theme choice lives in the renderer (Settings > Customisation), but
  // nativeTheme has to follow it so native dialogs, the window chrome, and the
  // prefers-color-scheme media query the claude.ai webviews see all match
  ipcMain.on("set-theme", (_event, theme: string) => {
    nativeTheme.themeSource =
      theme === "dark" || theme === "light" ? theme : "system";
  });

  // keep the window background in sync with the resolved theme (fires when the
  // OS flips while themeSource is "system", and right after set-theme)
  nativeTheme.on("updated", () => {
    mainWindow?.setBackgroundColor(
      nativeTheme.shouldUseDarkColors ? "#1a1a1c" : "#ffffff",
    );
  });

  ipcMain.handle("get-app-version", () => app.getVersion());
  ipcMain.handle("get-channel", () => CHANNEL);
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

  // --- app preferences (Settings > Customisation) ---
  ipcMain.handle("get-settings", () => settings);
  ipcMain.handle(
    "set-setting",
    (_event, key: keyof AppSettings, value: boolean | string | null) => {
      if (!(key in DEFAULT_SETTINGS)) return settings;
      if (key === "updateChannel") {
        // the one non-boolean setting: "stable" | "beta"
        if (value === "stable" || value === "beta") {
          settings.updateChannel = value;
          saveSettings();
        }
      } else if (key === "dismissedUpdateVersion") {
        // version string of an update the user doesn't want reminded about
        settings.dismissedUpdateVersion =
          value === null || value === "" ? null : String(value);
        saveSettings();
      } else if (typeof value === "boolean") {
        settings[key] = value;
        saveSettings();
        if (key === "launchOnStartup") applyLoginItem();
        // hardwareAcceleration can't change mid-session; it's applied on the
        // next launch (app.disableHardwareAcceleration must run before ready)
      }
      return settings;
    },
  );

  // relaunch after a hardware acceleration change - the setting is already
  // saved, so the fresh process picks it up before ready
  ipcMain.on("restart-app", () => {
    app.relaunch();
    app.exit(0);
  });

  // platform + GPU capability, used by the renderer to gray out toggles this
  // machine can't honour (Linux launch-on-startup, GPU-less hardware accel)
  ipcMain.handle("get-platform", () => process.platform);

  let gpuSupport: boolean | null = null;
  ipcMain.handle("get-gpu-support", async () => {
    if (gpuSupport !== null) return gpuSupport;
    // feature status is only readable after gpu-info-update; don't hang
    // forever if it never arrives
    await Promise.race([
      new Promise<void>((resolve) =>
        app.once("gpu-info-update", () => resolve()),
      ),
      new Promise<void>((resolve) => setTimeout(resolve, 3000)),
    ]);
    try {
      const compositing = app.getGPUFeatureStatus().gpu_compositing;
      // "Software only*" = no usable GPU (SwiftShader fallback). Everything
      // else - including "Disabled", which is this app's own setting switched
      // off - keeps the toggle usable.
      gpuSupport = !compositing.startsWith("Software only");
    } catch {
      gpuSupport = true; // unknown - keep the toggle usable
    }
    return gpuSupport;
  });

  // --- About tab diagnostics ---
  ipcMain.handle("get-system-info", (): SystemInfo => ({
    appVersion: app.getVersion(),
    electron: process.versions.electron ?? "unknown",
    chromium: process.versions.chrome ?? "unknown",
    os: `${os.type()} ${os.release()} (${os.arch()})`,
  }));

  // opens the userData directory - where profiles.json, settings.json and the
  // per-profile session partitions live
  ipcMain.handle("open-data-folder", () => {
    void shell.openPath(app.getPath("userData"));
  });

  // only links pointing at our own GitHub repo are allowed through
  ipcMain.on("open-external", (_event, url: string) => {
    if (
      typeof url === "string" &&
      url.startsWith(`https://github.com/${REPO}/`)
    ) {
      void shell.openExternal(url);
    }
  });

  ipcMain.handle(
    "create-profile",
    (_event, name: string, avatar: string | null, email?: string) => {
      // skip dupes (case insensitive) and empty names
      if (
        name &&
        !profiles.find(
          (p) => p.name.toLowerCase() === name.trim().toLowerCase(),
        )
      ) {
        const id = "profile_" + Date.now();
        profiles.push({
          id,
          name: name.trim(),
          avatar: avatar || null,
          email: email?.trim() || undefined,
        });
        saveProfiles();
      }
      return profiles;
    },
  );

  ipcMain.handle(
    "edit-profile",
    (
      _event,
      id: string,
      newName: string,
      avatar: string | null,
      email?: string,
    ) => {
      const profile = profiles.find((p) => p.id === id);
      if (profile) {
        if (newName) profile.name = newName.trim();
        if (avatar !== undefined && avatar !== null) profile.avatar = avatar;
        // email is always sent by the form; empty string clears it
        if (email !== undefined) profile.email = email.trim() || undefined;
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
