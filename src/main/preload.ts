import { contextBridge, ipcRenderer } from "electron";
import type { ElectronAPI } from "../shared/types";

// bridge between renderer and main process - keep this minimal, only expose what we actually use
const electronAPI: ElectronAPI = {
  getAppVersion: () => ipcRenderer.invoke("get-app-version"),
  getChannel: () => ipcRenderer.invoke("get-channel"),
  checkForUpdate: () => ipcRenderer.invoke("check-for-update"),
  openUpdatePage: () => ipcRenderer.send("open-update-page"),
  installUpdate: () => ipcRenderer.invoke("install-update"),
  onUpdateProgress: (callback) =>
    ipcRenderer.on("update-progress", (_event, percent: number) =>
      callback(percent),
    ),
  setTheme: (theme) => ipcRenderer.send("set-theme", theme),
  getProfiles: () => ipcRenderer.invoke("get-profiles"),
  createProfile: (name, avatar, email) =>
    ipcRenderer.invoke("create-profile", name, avatar, email),
  editProfile: (id, newName, avatar, email) =>
    ipcRenderer.invoke("edit-profile", id, newName, avatar, email),
  reorderProfiles: (orderedIds) =>
    ipcRenderer.invoke("reorder-profiles", orderedIds),
  deleteProfile: (id) => ipcRenderer.invoke("delete-profile", id),
  exportProfiles: (password) => ipcRenderer.invoke("export-profiles", password),
  pickImportFile: () => ipcRenderer.invoke("pick-import-file"),
  importProfiles: (password) => ipcRenderer.invoke("import-profiles", password),
<<<<<<< Updated upstream
  minimize: () => ipcRenderer.send("window-min"),
  maximize: () => ipcRenderer.send("window-max"),
  close: () => ipcRenderer.send("window-close"),
=======
  getSettings: () => ipcRenderer.invoke("get-settings"),
  setSetting: (key, value) => ipcRenderer.invoke("set-setting", key, value),
  getSystemInfo: () => ipcRenderer.invoke("get-system-info"),
  getPlatform: () => ipcRenderer.invoke("get-platform"),
  getGpuSupport: () => ipcRenderer.invoke("get-gpu-support"),
  restartApp: () => ipcRenderer.send("restart-app"),
  openDataFolder: () => ipcRenderer.invoke("open-data-folder"),
  openExternal: (url) => ipcRenderer.send("open-external", url),
>>>>>>> Stashed changes
};

contextBridge.exposeInMainWorld("electronAPI", electronAPI);
