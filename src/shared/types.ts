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
}

// Returned by checkForUpdate when GitHub has a newer release than the one running
export interface UpdateInfo {
  version: string; // the newer version, e.g. "1.0.4"
  currentVersion: string; // what's installed right now
  // true when the app can download + install the update itself (Windows
  // installer / AppImage). false = just send the user to the releases page.
  canAutoUpdate: boolean;
}

export interface TransferResult {
  ok: boolean;
  message: string;
  // true when decryption failed, so the UI can ask for the password again
  wrongPassword?: boolean;
}

export interface ElectronAPI {
  getAppVersion: () => Promise<string>;
  // resolves to null when up to date, offline, or the check failed for any reason
  checkForUpdate: () => Promise<UpdateInfo | null>;
  openUpdatePage: () => void;
  // downloads the update and restarts into it. Resolves false if it failed
  // (if it worked the app quits, so nothing resolves).
  installUpdate: () => Promise<boolean>;
  onUpdateProgress: (callback: (percent: number) => void) => void;
  getProfiles: () => Promise<Profile[]>;
  createProfile: (name: string, avatar: string | null) => Promise<Profile[]>;
  editProfile: (
    id: string,
    newName: string,
    avatar: string | null,
  ) => Promise<Profile[]>;
  reorderProfiles: (orderedIds: string[]) => Promise<Profile[]>;
  deleteProfile: (id: string) => Promise<Profile[]>;
  exportProfiles: (password: string) => Promise<TransferResult>;
  // opens the file picker; resolves false if the user cancelled
  pickImportFile: () => Promise<boolean>;
  // decrypts + imports the file chosen by pickImportFile
  importProfiles: (password: string) => Promise<TransferResult>;
  minimize: () => void;
  maximize: () => void;
  close: () => void;
}

// Makes `window.electronAPI` (set up by preload.ts via contextBridge) known
// to TypeScript wherever this file is part of the compilation.
declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
