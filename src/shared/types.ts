// Shared types between the main process and the preload bridge - both are
// genuine CommonJS modules that run in real Node.js, so plain `import type`
// works fine here.
//
// The renderer does NOT import this file. It's loaded via a plain
// `<script src="renderer.js">` tag in a browser context with no `exports`
// object, so renderer.ts (and anything it depends on) must have zero
// top-level `import`/`export` statements, or TypeScript's `module: node16`
// emit (needed here so main/preload compile to real CommonJS) adds an
// `Object.defineProperty(exports, ...)` header that crashes at startup.
// Renderer-side equivalents of Profile/ElectronAPI are declared separately,
// as plain globals with no import, in src/renderer/global.d.ts.
export interface Profile {
  id: string;
  name: string;
  avatar: string | null;
  // local reference only - never fetched or synced from claude.ai
  email?: string;
}

// user preferences (Settings > Customisation / About), persisted in settings.json
export interface AppSettings {
  showDisplayEmails: boolean;
  launchOnStartup: boolean;
  hardwareAcceleration: boolean;
  // which release stream update checks follow (Settings > About):
  // "stable" = regular releases only, "beta" = also pre-releases
  updateChannel: "stable" | "beta";
}

// versions shown by the About tab's "Copy System Info" button
export interface SystemInfo {
  appVersion: string;
  electron: string;
  chromium: string;
  os: string;
}

// Returned by checkForUpdate when GitHub has a newer release than the one running
export interface UpdateInfo {
  version: string; // the newer version, e.g. "1.0.4"
  currentVersion: string; // what's installed right now
  // true when the app can download + install the update itself (Windows
  // installer / AppImage). false = just send the user to the releases page.
  canAutoUpdate: boolean;
  // which stream the found update belongs to. A "stable" update while the
  // user is on the beta channel is worded as a "swap to stable" offer.
  channel: "stable" | "beta";
}

export interface TransferResult {
  ok: boolean;
  message: string;
  // true when decryption failed, so the UI can ask for the password again
  wrongPassword?: boolean;
}

export interface TransferResult {
  ok: boolean;
  message: string;
  // true when decryption failed, so the UI can ask for the password again
  wrongPassword?: boolean;
}

export interface ElectronAPI {
  getAppVersion: () => Promise<string>;
  getChannel: () => Promise<string>;
  // resolves to null when up to date, offline, or the check failed for any reason
  checkForUpdate: () => Promise<UpdateInfo | null>;
  openUpdatePage: () => void;
  // downloads the update and restarts into it. Resolves false if it failed
  // (if it worked the app quits, so nothing resolves).
  installUpdate: () => Promise<boolean>;
  onUpdateProgress: (callback: (percent: number) => void) => void;
  // pushes the theme choice (Settings > Customisation) to nativeTheme so the
  // native window/dialogs - and the claude.ai pages in the webviews - follow it
  setTheme: (theme: "dark" | "light" | "system") => void;
  getProfiles: () => Promise<Profile[]>;
  createProfile: (
    name: string,
    avatar: string | null,
    email?: string,
  ) => Promise<Profile[]>;
  editProfile: (
    id: string,
    newName: string,
    avatar: string | null,
    email?: string,
  ) => Promise<Profile[]>;
  reorderProfiles: (orderedIds: string[]) => Promise<Profile[]>;
  deleteProfile: (id: string) => Promise<Profile[]>;
  exportProfiles: (password: string) => Promise<TransferResult>;
  // opens the file picker; resolves false if the user cancelled
  pickImportFile: () => Promise<boolean>;
  // decrypts + imports the file chosen by pickImportFile
  importProfiles: (password: string) => Promise<TransferResult>;
<<<<<<< Updated upstream
  minimize: () => void;
  maximize: () => void;
  close: () => void;
=======
  // user preferences (Settings > Customisation)
  getSettings: () => Promise<AppSettings>;
  setSetting: <K extends keyof AppSettings>(
    key: K,
    value: AppSettings[K],
  ) => Promise<AppSettings>;
  // About tab diagnostics
  getSystemInfo: () => Promise<SystemInfo>;
  openDataFolder: () => void;
  // only URLs on our GitHub repo are allowed through (validated in main)
  openExternal: (url: string) => void;
  // relaunches the app - hardware acceleration changes need a restart
  restartApp: () => void;
  // main-process platform ("linux", "win32", "darwin")
  getPlatform: () => Promise<string>;
  // false when there's no usable GPU (software rendering only)
  getGpuSupport: () => Promise<boolean>;
>>>>>>> Stashed changes
}

// Makes `window.electronAPI` (set up by preload.ts via contextBridge) known
// to TypeScript wherever this file is part of the compilation.
declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
