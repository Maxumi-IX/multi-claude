// Ambient types for the renderer (a plain <script>, so no imports/exports here).
interface Profile {
  id: string;
  name: string;
  avatar: string | null;
}

interface UpdateInfo {
  version: string;
  currentVersion: string;
  canAutoUpdate: boolean;
}

interface TransferResult {
  ok: boolean;
  message: string;
  // true when decryption failed, so the UI can ask for the password again
  wrongPassword?: boolean;
}

// injected by Tauri because app.withGlobalTauri is on
interface Window {
  __TAURI__: {
    core: {
      invoke: <T = unknown>(
        cmd: string,
        args?: Record<string, unknown>,
      ) => Promise<T>;
    };
  };
}
