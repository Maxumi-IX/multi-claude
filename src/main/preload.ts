import { contextBridge, ipcRenderer } from "electron";
import type { ElectronAPI } from "../shared/types";

// bridge between renderer and main process - keep this minimal, only expose what we actually use
const electronAPI: ElectronAPI = {
  getAppVersion: () => ipcRenderer.invoke("get-app-version"),
  checkForUpdate: () => ipcRenderer.invoke("check-for-update"),
  openUpdatePage: () => ipcRenderer.send("open-update-page"),
  installUpdate: () => ipcRenderer.invoke("install-update"),
  onUpdateProgress: (callback) =>
    ipcRenderer.on("update-progress", (_event, percent: number) =>
      callback(percent),
    ),
  getProfiles: () => ipcRenderer.invoke("get-profiles"),
  createProfile: (name, avatar) =>
    ipcRenderer.invoke("create-profile", name, avatar),
  editProfile: (id, newName, avatar) =>
    ipcRenderer.invoke("edit-profile", id, newName, avatar),
  reorderProfiles: (orderedIds) =>
    ipcRenderer.invoke("reorder-profiles", orderedIds),
  deleteProfile: (id) => ipcRenderer.invoke("delete-profile", id),
  exportProfiles: (password) => ipcRenderer.invoke("export-profiles", password),
  pickImportFile: () => ipcRenderer.invoke("pick-import-file"),
  importProfiles: (password) => ipcRenderer.invoke("import-profiles", password),
  minimize: () => ipcRenderer.send("window-min"),
  maximize: () => ipcRenderer.send("window-max"),
  close: () => ipcRenderer.send("window-close"),
};

contextBridge.exposeInMainWorld("electronAPI", electronAPI);
