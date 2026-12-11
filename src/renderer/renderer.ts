// Profile, UpdateInfo, TransferResult and window.__TAURI__ come from
// src/renderer/global.d.ts (ambient globals). This file is a plain <script>,
// so it must have no top-level import/export.

// Small helper so we fail loudly (at startup) instead of with a vague
// "possibly null" error somewhere deep in a click handler.
function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id} element in index.html`);
  return el as T;
}

const invoke = window.__TAURI__.core.invoke;

// thin wrapper over the Rust commands (see src-tauri/src)
const api = {
  getAppVersion: () => invoke<string>("get_app_version"),
  checkForUpdate: () => invoke<UpdateInfo | null>("check_for_update"),
  openUpdatePage: () => void invoke("open_update_page"),
  getProfiles: () => invoke<Profile[]>("get_profiles"),
  createProfile: (name: string, avatar: string | null) =>
    invoke<Profile[]>("create_profile", { name, avatar }),
  editProfile: (id: string, newName: string, avatar: string | null) =>
    invoke<Profile[]>("edit_profile", { id, newName, avatar }),
  reorderProfiles: (orderedIds: string[]) =>
    invoke<Profile[]>("reorder_profiles", { orderedIds }),
  deleteProfile: (id: string) => invoke<Profile[]>("delete_profile", { id }),
  exportProfiles: (password: string) =>
    invoke<TransferResult>("export_profiles", { password }),
  importProfiles: (password: string) =>
    invoke<TransferResult>("import_profiles", { password }),
  pickImportFile: () => invoke<boolean>("pick_import_file"),
  minimize: () => void invoke("window_min"),
  maximize: () => void invoke("window_max"),
  close: () => void invoke("window_close"),
  mountPane: (
    paneId: string,
    profileId: string,
    x: number,
    y: number,
    width: number,
    height: number,
  ) => invoke("mount_pane", { paneId, profileId, x, y, width, height }),
  unmountPane: (paneId: string) => invoke("unmount_pane", { paneId }),
  setPaneBounds: (
    paneId: string,
    x: number,
    y: number,
    width: number,
    height: number,
  ) => invoke("set_pane_bounds", { paneId, x, y, width, height }),
  setPanesVisible: (visible: boolean) =>
    invoke("set_panes_visible", { visible }),
};

document.getElementById("min-btn")!.onclick = () =>
  api.minimize();
document.getElementById("max-btn")!.onclick = () =>
  api.maximize();
document.getElementById("close-btn")!.onclick = () =>
  api.close();

const profileBtn = requireEl<HTMLButtonElement>("profile-btn");
const profilePopup = requireEl<HTMLDivElement>("profile-popup");
const profileList = requireEl<HTMLDivElement>("profile-list");
const currentProfileLabel = requireEl<HTMLSpanElement>("current-profile");

const settingsBtn = requireEl<HTMLButtonElement>("settings-btn");
const settingsModal = requireEl<HTMLDivElement>("settings-modal");
const closeModalBtn = requireEl<HTMLButtonElement>("close-modal-btn");
const settingsProfileList = requireEl<HTMLDivElement>("settings-profile-list");

const profileFormHeading = requireEl<HTMLElement>("profile-form-heading");
const profileFormName = requireEl<HTMLInputElement>("profile-form-name");
const profileFormSave = requireEl<HTMLButtonElement>("profile-form-save");
const profileFormCancel = requireEl<HTMLButtonElement>("profile-form-cancel");
const avatarPickerCircle = requireEl<HTMLDivElement>("avatar-picker-circle");
const avatarPickerInitial = requireEl<HTMLElement>("avatar-picker-initial");
const avatarFileInput = requireEl<HTMLInputElement>("avatar-file-input");

const webviewContainer = requireEl<HTMLDivElement>("webview-container");

// null = we're creating a new profile, otherwise holds the id being edited
let editingProfileId: string | null = null;
let pendingAvatarDataUrl: string | null = null;

profileBtn.onclick = () => {
  profilePopup.classList.toggle("hidden");
  profileBtn.classList.toggle("open");
};

// close the profile popup if you click anywhere outside it
document.addEventListener("click", (event) => {
  if (
    !profileBtn.contains(event.target as Node) &&
    !profilePopup.contains(event.target as Node)
  ) {
    closeProfilePopup();
  }
});

settingsBtn.onclick = () => {
  settingsModal.classList.toggle("hidden");
  closeProfilePopup();
  if (!settingsModal.classList.contains("hidden")) {
    // always open fresh on the list view, not whatever was last showing
    resetProfileForm();
    switchProfileSubtab("list");
  }
};
closeModalBtn.onclick = () => settingsModal.classList.add("hidden");

// top-level settings tabs (profiles / about)
document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((btn) => {
  btn.onclick = () => {
    document
      .querySelectorAll(".tab-btn")
      .forEach((b) => b.classList.remove("active"));
    document
      .querySelectorAll(".tab-panel")
      .forEach((p) => p.classList.remove("active"));

    btn.classList.add("active");
    document.getElementById(`tab-${btn.dataset.tab}`)!.classList.add("active");
  };
});

// export / import (Settings > Transfer)
const transferStatus = requireEl<HTMLElement>("transfer-status");
const passwordModal = requireEl<HTMLDivElement>("password-modal");
const passwordInput = requireEl<HTMLInputElement>("password-input");
const passwordConfirm = requireEl<HTMLInputElement>("password-confirm");
const passwordError = requireEl<HTMLElement>("password-error");
const passwordOk = requireEl<HTMLButtonElement>("password-ok-btn");
const passwordCancel = requireEl<HTMLButtonElement>("password-cancel-btn");

[passwordInput, passwordConfirm].forEach((input) =>
  input.addEventListener("keypress", (e) => {
    if (e.key === "Enter") passwordOk.click();
  }),
);

// popup that resolves with the typed password, or null if cancelled.
// confirm = true shows a second field that has to match (used for export).
function askPassword(
  title: string,
  message: string,
  confirm: boolean,
  error = "",
): Promise<string | null> {
  return new Promise((resolve) => {
    requireEl<HTMLElement>("password-title").textContent = title;
    requireEl<HTMLElement>("password-message").textContent = message;
    passwordInput.value = "";
    passwordConfirm.value = "";
    passwordConfirm.style.display = confirm ? "" : "none";
    passwordError.textContent = error;
    passwordModal.classList.remove("hidden");
    passwordInput.focus();

    const finish = (value: string | null) => {
      passwordOk.onclick = null;
      passwordCancel.onclick = null;
      passwordModal.classList.add("hidden");
      passwordInput.value = "";
      passwordConfirm.value = "";
      resolve(value);
    };

    passwordOk.onclick = () => {
      if (confirm && passwordInput.value.length < 6) {
        passwordError.textContent = "Use at least 6 characters.";
      } else if (confirm && passwordInput.value !== passwordConfirm.value) {
        passwordError.textContent = "Passwords don't match.";
      } else if (!passwordInput.value) {
        passwordError.textContent = "Enter the password.";
      } else {
        finish(passwordInput.value);
      }
    };
    passwordCancel.onclick = () => finish(null);
  });
}

requireEl<HTMLButtonElement>("export-btn").onclick = async () => {
  const pw = await askPassword(
    "Export profiles",
    "Choose a password to encrypt the backup. You'll need it to import.",
    true,
  );
  if (pw === null) return;
  transferStatus.textContent = "Working...";
  const result = await api.exportProfiles(pw);
  transferStatus.textContent = result.message;
};

requireEl<HTMLButtonElement>("import-btn").onclick = async () => {
  // pick the file first, then ask for the password
  if (!(await api.pickImportFile())) return;

  let error = "";
  for (;;) {
    const pw = await askPassword(
      "Import profiles",
      "Enter the password for this backup.",
      false,
      error,
    );
    if (pw === null) {
      transferStatus.textContent = "Import cancelled.";
      return;
    }
    transferStatus.textContent = "Working...";
    const result = await api.importProfiles(pw);
    if (result.wrongPassword) {
      error = "Wrong password, try again.";
      continue;
    }
    transferStatus.textContent = result.message;
    if (result.ok) setTimeout(() => location.reload(), 1500);
    return;
  }
};

function switchProfileSubtab(name: string): void {
  document
    .querySelectorAll<HTMLButtonElement>(".subtab-btn")
    .forEach((b) => b.classList.toggle("active", b.dataset.subtab === name));
  document
    .querySelectorAll(".subtab-panel")
    .forEach((p) => p.classList.toggle("active", p.id === `subtab-${name}`));
}

document.querySelectorAll<HTMLButtonElement>(".subtab-btn").forEach((btn) => {
  btn.onclick = () => {
    // clicking "Add New" while not already editing something should reset the form
    if (btn.dataset.subtab === "edit" && editingProfileId === null) {
      resetProfileForm();
    }
    switchProfileSubtab(btn.dataset.subtab!);
  };
});

// fallback avatar look for profiles without a picture - colored circle + first letter
function getAvatarProps(name: string): { color: string; initial: string } {
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  return { color: "#da7756", initial };
}

function avatarHtml(profile: Profile, sizeClass = "profile-avatar"): string {
  if (profile.avatar) {
    return `<img class="${sizeClass}" src="${profile.avatar}" alt="" />`;
  }
  const { color, initial } = getAvatarProps(profile.name);
  return `<span class="${sizeClass}" style="background: ${color}">${initial}</span>`;
}

// resize/crop whatever image the user picked down to a small square jpeg
// so we're not stuffing huge base64 blobs into profiles.json
function fileToAvatarDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Could not read image"));
      img.onload = () => {
        const size = 128;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d")!;

        // scale to cover then center-crop, like object-fit: cover
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale;
        const h = img.height * scale;
        ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);

        resolve(canvas.toDataURL("image/jpeg", 0.85));
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

// updates the little avatar circle in the add/edit form based on current state
function renderAvatarPicker(): void {
  const rawName = profileFormName.value.trim();

  if (pendingAvatarDataUrl) {
    avatarPickerCircle.style.backgroundImage = `url(${pendingAvatarDataUrl})`;
    avatarPickerCircle.style.backgroundColor = "transparent";
    avatarPickerInitial.style.display = "none";
  } else if (rawName) {
    const { color, initial } = getAvatarProps(rawName);
    avatarPickerCircle.style.backgroundImage = "none";
    avatarPickerCircle.style.backgroundColor = color;
    avatarPickerInitial.textContent = initial;
    avatarPickerInitial.style.color = "rgba(0, 0, 0, 0.7)";
    avatarPickerInitial.style.display = "flex";
  } else {
    // nothing typed yet and no image - show the placeholder plus icon
    avatarPickerCircle.style.backgroundImage = "none";
    avatarPickerCircle.style.backgroundColor = "var(--surface-2)";
    avatarPickerCircle.classList.add("is-placeholder");
    return;
  }

  avatarPickerCircle.classList.remove("is-placeholder");
}

avatarPickerCircle.onclick = () => avatarFileInput.click();
avatarFileInput.onchange = async () => {
  const file = avatarFileInput.files?.[0];
  if (!file) return;
  pendingAvatarDataUrl = await fileToAvatarDataUrl(file);
  renderAvatarPicker();
  avatarFileInput.value = ""; // so picking the same file twice still fires onchange
};
profileFormName.addEventListener("input", renderAvatarPicker);

function resetProfileForm(): void {
  editingProfileId = null;
  pendingAvatarDataUrl = null;
  profileFormName.value = "";
  profileFormHeading.textContent = "New profile";
  profileFormSave.textContent = "Create profile";
  renderAvatarPicker();
}

function openProfileForm(profile: Profile): void {
  editingProfileId = profile.id;
  pendingAvatarDataUrl = profile.avatar || null;
  profileFormName.value = profile.name;
  profileFormHeading.textContent = `Edit "${profile.name}"`;
  profileFormSave.textContent = "Save changes";
  renderAvatarPicker();
  switchProfileSubtab("edit");
}

profileFormCancel.onclick = () => {
  resetProfileForm();
  switchProfileSubtab("list");
};

profileFormSave.onclick = async () => {
  const name = profileFormName.value.trim();
  if (!name) return;

  if (editingProfileId === null) {
    // creating a new profile - jump straight into it once it's made
    const updatedProfiles = await api.createProfile(
      name,
      pendingAvatarDataUrl,
    );
    resetProfileForm();
    switchProfileSubtab("list");
    await loadProfiles();

    const newProfile = updatedProfiles[updatedProfiles.length - 1];
    setMainProfile(newProfile.id);
    settingsModal.classList.add("hidden");
  } else {
    await api.editProfile(
      editingProfileId,
      name,
      pendingAvatarDataUrl,
    );
    if (primaryProfileId === editingProfileId) {
      currentProfileLabel.textContent = name;
    }
    resetProfileForm();
    switchProfileSubtab("list");
    await loadProfiles();
  }
};

// enter key in the name field = save, same as clicking the button
profileFormName.addEventListener("keypress", (e) => {
  if (e.key === "Enter") profileFormSave.click();
});

// ---------------------------------------------------------------------------
// Split view: the main view (picked from the title bar dropdown, same as
// always) plus an optional second view on its right. The second view is chosen
// with the split button next to each profile in the dropdown.
//
// The main pane is never moved or recreated when the split opens/closes -
// detaching a <webview> reloads the page inside it, which would throw away
// whatever you were in the middle of.
// ---------------------------------------------------------------------------
const MIN_PANE_WIDTH = 260;

let profilesCache: Profile[] = [];
let primaryProfileId: string | null = null;
let splitProfileId: string | null = null;

// A view = the pane element, the host the webview lives in, and a little
// Chrome-style tab tucked into the page's bottom corner (only shown while
// split) with the profile name and a close button.
interface PaneView {
  id: string; // matches the native webview on the Rust side
  mounted: boolean;
  root: HTMLDivElement;
  host: HTMLDivElement;
  label: HTMLSpanElement;
  closeBtn: HTMLButtonElement;
}

// The claude.ai views are native webviews that the Rust side places over each
// pane's host element. Commands are sent one at a time, in order, so a resize
// can never overtake the mount it belongs to.
let paneOps: Promise<unknown> = Promise.resolve();
function queuePaneOp(op: () => Promise<unknown>): void {
  paneOps = paneOps.then(op).catch((e) => console.error(e));
}

const lastBounds = new Map<string, string>();
let syncQueued = false;

function boundsKey(r: DOMRect): string {
  return `${r.left}|${r.top}|${r.width}|${r.height}`;
}

// push the host elements' current position/size to the native webviews
function scheduleSync(): void {
  if (syncQueued) return;
  syncQueued = true;
  requestAnimationFrame(() => {
    syncQueued = false;
    for (const pane of [mainPane, splitPane]) {
      if (!pane || !pane.mounted) continue;
      const r = pane.host.getBoundingClientRect();
      const key = boundsKey(r);
      if (lastBounds.get(pane.id) === key) continue;
      lastBounds.set(pane.id, key);
      queuePaneOp(() =>
        api.setPaneBounds(pane.id, r.left, r.top, r.width, r.height),
      );
    }
  });
}

const paneObserver = new ResizeObserver(() => scheduleSync());
window.addEventListener("resize", scheduleSync);

let paneCounter = 0;

function createPaneView(): PaneView {
  const root = document.createElement("div");
  root.className = "pane";

  const host = document.createElement("div");
  host.className = "pane-host";

  const tab = document.createElement("div");
  tab.className = "pane-tab";
  const label = document.createElement("span");
  label.className = "pane-tab-label";
  const closeBtn = document.createElement("button");
  closeBtn.className = "pane-tab-close";
  closeBtn.type = "button";
  closeBtn.title = "Close this view";
  // drawn as an svg (not a text glyph) so it centers exactly, whatever font is in use
  closeBtn.innerHTML =
    '<svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">' +
    '<path d="M1 1 L7 7 M7 1 L1 7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none"/>' +
    "</svg>";
  tab.append(label, closeBtn);

  root.append(host, tab);
  paneObserver.observe(host);
  return { id: String(++paneCounter), mounted: false, root, host, label, closeBtn };
}

let mainPane = createPaneView();
webviewContainer.appendChild(mainPane.root);
let splitPane: PaneView | null = null;
let splitDivider: HTMLDivElement | null = null;

mainPane.closeBtn.onclick = () => closeMainPane();

function closeProfilePopup(): void {
  profilePopup.classList.add("hidden");
  profileBtn.classList.remove("open");
}

// (re)creates the webview inside a pane for the given profile
function mountIn(pane: PaneView, profileId: string): void {
  const r = pane.host.getBoundingClientRect();
  pane.mounted = true;
  lastBounds.set(pane.id, boundsKey(r));
  // the profile id picks the storage folder, which is what isolates logins
  queuePaneOp(() =>
    api.mountPane(pane.id, profileId, r.left, r.top, r.width, r.height),
  );
}

function unmountPane(pane: PaneView): void {
  pane.mounted = false;
  lastBounds.delete(pane.id);
  queuePaneOp(() => api.unmountPane(pane.id));
}

function profileName(id: string | null): string {
  return profilesCache.find((p) => p.id === id)?.name ?? id ?? "";
}

function updateTabLabels(): void {
  mainPane.label.textContent = profileName(primaryProfileId);
  if (splitPane) splitPane.label.textContent = profileName(splitProfileId);
}

// main/split highlights in the dropdown: checkmark + soft highlight = main, lit button = split
function updateMenuHighlights(): void {
  document.querySelectorAll<HTMLElement>(".popup-item").forEach((item) => {
    const id = item.dataset.id;
    item.classList.toggle("active-item", id === primaryProfileId);
    item.classList.toggle("split-item", id === splitProfileId);
    item
      .querySelector(".split-item-btn")
      ?.classList.toggle("on", id === splitProfileId);
  });
  webviewContainer.classList.toggle("split-active", splitPane !== null);
  updateTabLabels();
  scheduleSync();
}

function setMainProfile(profileId: string): void {
  if (primaryProfileId === profileId) return; // already on this one, nothing to do
  const profile = profilesCache.find((p) => p.id === profileId);

  mountIn(mainPane, profileId);
  primaryProfileId = profileId;
  currentProfileLabel.textContent = profile ? profile.name : profileId;
  localStorage.setItem("lastActiveProfileId", profileId);
  updateMenuHighlights();
}

// drag the divider to resize the two views
function startResize(event: MouseEvent): void {
  if (!splitPane || !splitDivider) return;
  event.preventDefault();

  const right = splitPane.root;
  const left = mainPane.root;
  const divider = splitDivider;
  const startX = event.clientX;
  const leftStart = left.getBoundingClientRect().width;
  const rightStart = right.getBoundingClientRect().width;
  const total = leftStart + rightStart;

  webviewContainer.classList.add("resizing"); // stops the webviews swallowing mouse events
  divider.classList.add("active");

  const onMove = (e: MouseEvent) => {
    let newLeft = leftStart + (e.clientX - startX);
    newLeft = Math.max(
      MIN_PANE_WIDTH,
      Math.min(total - MIN_PANE_WIDTH, newLeft),
    );
    left.style.flexGrow = String(newLeft);
    right.style.flexGrow = String(total - newLeft);
    scheduleSync();
  };
  const onUp = () => {
    document.removeEventListener("mousemove", onMove);
    document.removeEventListener("mouseup", onUp);
    webviewContainer.classList.remove("resizing");
    divider.classList.remove("active");
  };
  document.addEventListener("mousemove", onMove);
  document.addEventListener("mouseup", onUp);
}

// null closes the split view and leaves just the main view
function setSplitProfile(profileId: string | null): void {
  if (profileId === null) {
    if (splitPane) unmountPane(splitPane);
    splitDivider?.remove();
    splitPane?.root.remove();
    splitDivider = null;
    splitPane = null;
    splitProfileId = null;
    mainPane.root.style.flexGrow = "1";
    localStorage.removeItem("splitProfileId");
    updateMenuHighlights();
    return;
  }

  if (!splitPane) {
    splitDivider = document.createElement("div");
    splitDivider.className = "pane-divider";
    splitDivider.addEventListener("mousedown", startResize);
    splitPane = createPaneView();
    splitPane.closeBtn.onclick = () => setSplitProfile(null);
    webviewContainer.append(splitDivider, splitPane.root);
    mainPane.root.style.flexGrow = "1";
  } else if (splitProfileId === profileId) {
    return;
  }

  mountIn(splitPane, profileId);
  splitProfileId = profileId;
  localStorage.setItem("splitProfileId", profileId);
  updateMenuHighlights();
}

// closing the left tab: the split view takes over as the main view. Its pane
// is kept as-is (not re-mounted), so whatever you had open in it isn't reloaded.
function closeMainPane(): void {
  if (!splitPane || splitProfileId === null) return;

  unmountPane(mainPane);
  splitDivider?.remove();
  mainPane.root.remove();

  mainPane = splitPane;
  splitPane = null;
  splitDivider = null;
  mainPane.closeBtn.onclick = () => closeMainPane();
  mainPane.root.style.flexGrow = "1";

  primaryProfileId = splitProfileId;
  splitProfileId = null;
  currentProfileLabel.textContent = profileName(primaryProfileId);
  localStorage.setItem("lastActiveProfileId", primaryProfileId);
  localStorage.removeItem("splitProfileId");
  updateMenuHighlights();
}

// promise-based confirm/alert dialog since we can't use the native confirm()
// with a frameless window. Pass cancelText = null to get an alert (one button).
interface DialogOptions {
  title: string;
  message: string;
  confirmText: string;
  cancelText: string | null;
  danger: boolean;
}

function showDialog(opts: DialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    requireEl<HTMLElement>("confirm-title").textContent = opts.title;
    requireEl<HTMLElement>("confirm-message").textContent = opts.message;
    requireEl<HTMLElement>("confirm-modal").classList.remove("hidden");

    const yesBtn = requireEl<HTMLButtonElement>("confirm-yes-btn");
    const cancelBtn = requireEl<HTMLButtonElement>("confirm-cancel-btn");

    yesBtn.style.display = "";
    yesBtn.textContent = opts.confirmText;
    yesBtn.className = opts.danger ? "danger-btn" : "primary-btn";
    cancelBtn.style.display = opts.cancelText === null ? "none" : "";
    if (opts.cancelText !== null) cancelBtn.textContent = opts.cancelText;

    const cleanup = () => {
      yesBtn.onclick = null;
      cancelBtn.onclick = null;
      requireEl<HTMLElement>("confirm-modal").classList.add("hidden");
    };

    yesBtn.onclick = () => {
      cleanup();
      resolve(true);
    };
    cancelBtn.onclick = () => {
      cleanup();
      resolve(false);
    };
  });
}

// same modal, but with no buttons - for "please wait" states. Close it with hideBusy().
function showBusy(title: string, message: string): void {
  requireEl<HTMLElement>("confirm-title").textContent = title;
  requireEl<HTMLElement>("confirm-message").textContent = message;
  requireEl<HTMLButtonElement>("confirm-yes-btn").style.display = "none";
  requireEl<HTMLButtonElement>("confirm-cancel-btn").style.display = "none";
  requireEl<HTMLElement>("confirm-modal").classList.remove("hidden");
}

function hideBusy(): void {
  requireEl<HTMLElement>("confirm-modal").classList.add("hidden");
}

function showCustomConfirm(message: string): Promise<boolean> {
  return showDialog({
    title: "Are you sure?",
    message,
    confirmText: "Delete Profile",
    cancelText: "Cancel",
    danger: true,
  });
}

function showCustomAlert(title: string, message: string): Promise<boolean> {
  return showDialog({
    title,
    message,
    confirmText: "OK",
    cancelText: null,
    danger: false,
  });
}

// ---------------------------------------------------------------------------
// Reordering: drag a card by its grip in Settings > All Profiles. The title
// bar dropdown just follows the saved order. Only the order changes - the
// webviews are left alone, so nothing reloads.
// ---------------------------------------------------------------------------
let draggedProfileId: string | null = null;

// a press on the grip that never turned into a drag shouldn't leave the card draggable
document.addEventListener("mouseup", () => {
  settingsProfileList
    .querySelectorAll<HTMLElement>(".settings-profile-card")
    .forEach((c) => (c.draggable = false));
});

function clearDropIndicators(): void {
  settingsProfileList
    .querySelectorAll(".drop-before, .drop-after")
    .forEach((el) => el.classList.remove("drop-before", "drop-after"));
}

async function moveProfile(
  movedId: string,
  targetId: string,
  placeAfter: boolean,
): Promise<void> {
  if (movedId === targetId) return;
  const ids = profilesCache.map((p) => p.id).filter((id) => id !== movedId);
  const targetIndex = ids.indexOf(targetId);
  if (targetIndex === -1) return;
  ids.splice(placeAfter ? targetIndex + 1 : targetIndex, 0, movedId);

  // nothing actually moved
  if (ids.every((id, i) => id === profilesCache[i].id)) return;

  await api.reorderProfiles(ids);
  await loadProfiles();
}

async function loadProfiles(): Promise<void> {
  const profiles = await api.getProfiles();

  profileList.innerHTML = "";
  settingsProfileList.innerHTML = "";
  profilesCache = profiles;

  profiles.forEach((p) => {
    // dropdown entry: click the row for the main view, the split button for the second view
    const div = document.createElement("div");
    div.dataset.id = p.id;
    div.className = "popup-item";

    // left part: the profile itself (main view)
    const mainPart = document.createElement("div");
    mainPart.className = "popup-item-main";
    mainPart.innerHTML = avatarHtml(p, "profile-avatar");

    const nameEl = document.createElement("span");
    nameEl.style.cssText = "flex-grow: 1; margin-left: 8px;";
    nameEl.textContent = p.name;
    mainPart.appendChild(nameEl);

    const check = document.createElement("span");
    check.className = "check-icon";
    check.textContent = "\u2713";
    mainPart.appendChild(check);

    mainPart.onclick = () => {
      setMainProfile(p.id);
      closeProfilePopup();
    };

    // right part: a separate button for the split view, lights up when this profile is split
    const splitItemBtn = document.createElement("button");
    splitItemBtn.className = "split-item-btn";
    splitItemBtn.type = "button";
    splitItemBtn.title = "Open in split view";
    splitItemBtn.textContent = "\u25EB";
    splitItemBtn.onclick = (e) => {
      e.stopPropagation();
      // clicking the one that's already split closes the split view
      setSplitProfile(splitProfileId === p.id ? null : p.id);
      closeProfilePopup();
    };

    div.append(mainPart, splitItemBtn);
    profileList.appendChild(div);
    // settings tab card for the same profile
    const settingsItem = document.createElement("div");
    settingsItem.className = "settings-profile-card";
    settingsItem.dataset.id = p.id;

    // grip + drag handlers for reordering. The card is only draggable while
    // the grip is held, so the buttons and text on it behave normally.
    const grip = document.createElement("span");
    grip.className = "drag-handle";
    grip.title = "Drag to reorder";
    grip.textContent = "\u2807";
    grip.addEventListener("mousedown", () => (settingsItem.draggable = true));

    settingsItem.addEventListener("dragstart", (e) => {
      draggedProfileId = p.id;
      e.dataTransfer!.effectAllowed = "move";
      e.dataTransfer!.setData("text/plain", p.id);
      settingsItem.classList.add("dragging");
    });
    settingsItem.addEventListener("dragend", () => {
      draggedProfileId = null;
      settingsItem.draggable = false;
      settingsItem.classList.remove("dragging");
      clearDropIndicators();
    });
    settingsItem.addEventListener("dragover", (e) => {
      if (draggedProfileId === null || draggedProfileId === p.id) return;
      e.preventDefault(); // allows the drop
      const rect = settingsItem.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      clearDropIndicators();
      settingsItem.classList.add(after ? "drop-after" : "drop-before");
    });
    settingsItem.addEventListener("drop", (e) => {
      e.preventDefault();
      if (draggedProfileId === null) return;
      const rect = settingsItem.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      const movedId = draggedProfileId;
      draggedProfileId = null;
      clearDropIndicators();
      void moveProfile(movedId, p.id, after);
    });

    const identity = document.createElement("div");
    identity.className = "settings-profile-identity";
    identity.innerHTML = `
      ${avatarHtml(p, "profile-avatar profile-avatar-lg")}
      <span class="settings-profile-name">${p.name}</span>
    `;
    identity.prepend(grip);
    settingsItem.appendChild(identity);

    const actionContainer = document.createElement("div");
    actionContainer.className = "profile-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "edit-btn";
    editBtn.textContent = "Edit";
    editBtn.onclick = () => openProfileForm(p);
    actionContainer.appendChild(editBtn);

    // any profile can be deleted (Default included), but never the last one
    const deleteBtn = document.createElement("button");
    deleteBtn.className = "delete-btn";
    deleteBtn.textContent = "Delete";
    deleteBtn.onclick = async () => {
      if (profilesCache.length <= 1) {
        await showCustomAlert(
          "Can't delete this profile",
          "You can't delete your last profile. Create another one first if you want to replace it.",
        );
        return;
      }

      const confirmDelete = await showCustomConfirm(
        `Wipe all data for "${p.name}"?`,
      );
      if (!confirmDelete) return;

      const remaining = await api.deleteProfile(p.id);
      profilesCache = remaining;

      if (splitProfileId === p.id) setSplitProfile(null);
      if (primaryProfileId === p.id) {
        if (splitPane) {
          // the split view takes over as main without reloading
          closeMainPane();
        } else if (remaining.length > 0) {
          // deleted the profile you're on, so move to the first one left
          setMainProfile(remaining[0].id);
        }
      }
      await loadProfiles();
    };
    actionContainer.appendChild(deleteBtn);

    settingsItem.appendChild(actionContainer);
    settingsProfileList.appendChild(settingsItem);
  });

  if (primaryProfileId === null) {
    // first load - restore whatever was active last time, or fall back to the first profile
    const savedId = localStorage.getItem("lastActiveProfileId");
    const profileToLoad = profiles.find((p) => p.id === savedId) || profiles[0];
    if (profileToLoad) setMainProfile(profileToLoad.id);

    const savedSplit = localStorage.getItem("splitProfileId");
    if (savedSplit && profiles.some((p) => p.id === savedSplit)) {
      setSplitProfile(savedSplit);
    }
  } else {
    // names/avatars may have changed
    const main = profiles.find((p) => p.id === primaryProfileId);
    if (main) currentProfileLabel.textContent = main.name;
  }
  updateMenuHighlights();
}

// ---------------------------------------------------------------------------
// Native views always draw above the page, so while one of our own popups or
// modals is open (or the divider is being dragged) the views are hidden.
// ---------------------------------------------------------------------------
let panesVisible = true;

function refreshOverlay(): void {
  const blocked =
    !profilePopup.classList.contains("hidden") ||
    !settingsModal.classList.contains("hidden") ||
    !requireEl<HTMLElement>("confirm-modal").classList.contains("hidden") ||
    !passwordModal.classList.contains("hidden") ||
    webviewContainer.classList.contains("resizing");
  if (!blocked === panesVisible) return; // nothing changed
  panesVisible = !blocked;
  const visible = panesVisible;
  queuePaneOp(() => api.setPanesVisible(visible));
}

const overlayObserver = new MutationObserver(refreshOverlay);
for (const el of [
  profilePopup,
  settingsModal,
  requireEl<HTMLElement>("confirm-modal"),
  passwordModal,
  webviewContainer,
]) {
  overlayObserver.observe(el, { attributes: true, attributeFilter: ["class"] });
}

// ---------------------------------------------------------------------------
// Version display + update check. The backend compares our version to the
// latest GitHub release; we only show a popup when it's actually newer.
// ---------------------------------------------------------------------------
async function initVersionAndUpdates(): Promise<void> {
  const version = await api.getAppVersion();
  requireEl<HTMLElement>("about-version").textContent = `Version ${version}`;

  const update = await api.checkForUpdate();
  if (!update) return;

  const wantsUpdate = await showDialog({
    title: "Update available",
    message: `Version ${update.version} is available. You're on ${update.currentVersion}.`,
    confirmText: "Download",
    cancelText: "Later",
    danger: false,
  });
  if (wantsUpdate) api.openUpdatePage();
}

async function init(): Promise<void> {
  // native views outlive a reload of this page, so start from a clean slate
  await invoke("reset_panes");
  resetProfileForm();
  await loadProfiles();
  void initVersionAndUpdates();
}

void init();
