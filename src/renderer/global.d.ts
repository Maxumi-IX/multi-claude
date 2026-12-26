// Ambient type declarations for the renderer, which is loaded via a plain
// `<script src="renderer.js">` tag (not a Node/CommonJS context - see
// src/shared/types.ts for the full explanation).
//
// This deliberately does NOT `import` from "../shared/types", and does NOT
// wrap the Window augmentation in `declare global { ... }`. Either one would
// give this file a top-level import/export statement, which flips
// TypeScript's module detection for the whole file even under
// `module: "none"`, turning `renderer.ts` back into a "module" and
// reintroducing the `exports` boilerplate that crashes at startup. Because
// this file has neither, it's plain global script scope, so a bare
// `interface X {}` here just merges into the global scope - no import
// needed, and none is possible.
//
// Keep this in sync with the Profile/ElectronAPI shapes in
// ../shared/types.ts (the source of truth for main/preload, which run in
// real Node.js and don't have this restriction).
interface Profile {
  id: string;
  name: string;
  avatar: string | null;
  // local reference only - never fetched or synced from claude.ai
  email?: string;
}

interface UpdateInfo {
  version: string;
  currentVersion: string;
  canAutoUpdate: boolean;
  channel: "stable" | "beta";
}

interface TransferResult {
  ok: boolean;
  message: string;
  wrongPassword?: boolean;
}

interface AppSettings {
  showDisplayEmails: boolean;
  launchOnStartup: boolean;
  hardwareAcceleration: boolean;
  updateChannel: "stable" | "beta";
}

interface SystemInfo {
  appVersion: string;
  electron: string;
  chromium: string;
  os: string;
}

interface TransferResult {
  ok: boolean;
  message: string;
  wrongPassword?: boolean;
}

interface Window {
  electronAPI: {
    getAppVersion: () => Promise<string>;
    getChannel: () => Promise<string>;
    checkForUpdate: () => Promise<UpdateInfo | null>;
    openUpdatePage: () => void;
    installUpdate: () => Promise<boolean>;
    onUpdateProgress: (callback: (percent: number) => void) => void;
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
    pickImportFile: () => Promise<boolean>;
    importProfiles: (password: string) => Promise<TransferResult>;
<<<<<<< Updated upstream
    minimize: () => void;
    maximize: () => void;
    close: () => void;
=======
    getSettings: () => Promise<AppSettings>;
    setSetting: <K extends keyof AppSettings>(
      key: K,
      value: AppSettings[K],
    ) => Promise<AppSettings>;
    getSystemInfo: () => Promise<SystemInfo>;
    openDataFolder: () => void;
    openExternal: (url: string) => void;
    restartApp: () => void;
    getPlatform: () => Promise<string>;
    getGpuSupport: () => Promise<boolean>;
>>>>>>> Stashed changes
  };
}
