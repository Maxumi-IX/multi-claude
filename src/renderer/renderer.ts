// Profile and window.electronAPI come from src/renderer/global.d.ts, which
// is included in this compilation (see tsconfig.renderer.json) as an
// ambient global script - no import needed, and none is possible here
// without reintroducing the CommonJS "exports" boilerplate that breaks this
// file as a <script> tag.

// Small helper so we fail loudly (at startup) instead of with a vague
// "possibly null" error somewhere deep in a click handler.
function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id} element in index.html`);
  return el as T;
}

const settingsModal = requireEl<HTMLDivElement>("settings-modal");
const closeModalBtn = requireEl<HTMLButtonElement>("close-modal-btn");
const settingsProfileList = requireEl<HTMLDivElement>("settings-profile-list");

const profileFormHeading = requireEl<HTMLElement>("profile-form-heading");
const profileFormName = requireEl<HTMLInputElement>("profile-form-name");
const profileFormEmail = requireEl<HTMLInputElement>("profile-form-email");
const profileFormSave = requireEl<HTMLButtonElement>("profile-form-save");
const profileFormCancel = requireEl<HTMLButtonElement>("profile-form-cancel");
const profileFormBack = requireEl<HTMLButtonElement>("profile-form-back");
const subtabEditBtn = requireEl<HTMLButtonElement>("subtab-edit-btn");
const avatarPickerCircle = requireEl<HTMLDivElement>("avatar-picker-circle");
const avatarPickerInitial = requireEl<HTMLElement>("avatar-picker-initial");
const avatarFileInput = requireEl<HTMLInputElement>("avatar-file-input");

// settings modal chrome: pane title, profile count pill
const settingsPaneTitle = requireEl<HTMLElement>("settings-pane-title");
const profileCountPill = requireEl<HTMLElement>("profile-count-pill");

// subtle in-modal toast (bottom-right of the settings pane)
const settingsToast = requireEl<HTMLElement>("settings-toast");
const settingsToastText = requireEl<HTMLElement>("settings-toast-text");
let toastTimer: number | undefined;

function showToast(message: string): void {
  settingsToastText.textContent = message;
  settingsToast.classList.remove("hidden");
  // restart the slide-in animation (toggling a class alone doesn't retrigger it)
  settingsToast.style.animation = "none";
  void settingsToast.offsetWidth;
  settingsToast.style.animation = "";
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(
    () => settingsToast.classList.add("hidden"),
    2400,
  );
}

// small inline SVGs used by the settings profile list (drag grip, edit, trash)
const ICON_DRAG_DOTS =
  '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.5"/><circle cx="15" cy="6" r="1.5"/><circle cx="9" cy="12" r="1.5"/><circle cx="15" cy="12" r="1.5"/><circle cx="9" cy="18" r="1.5"/><circle cx="15" cy="18" r="1.5"/></svg>';
const ICON_PENCIL =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>';
const ICON_TRASH =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/></svg>';

const webviewContainer = requireEl<HTMLDivElement>("webview-container");

// left rail: burger toggle, layout slots, profiles + sync + settings
const rail = requireEl<HTMLElement>("rail");
const railToggle = requireEl<HTMLButtonElement>("rail-toggle");
const railLayout = requireEl<HTMLElement>("rail-layout");
const railProfilesBtn = requireEl<HTMLButtonElement>("rail-profiles");
const railSyncBtn = requireEl<HTMLButtonElement>("rail-sync");
const railSettingsBtn = requireEl<HTMLButtonElement>("rail-settings");
const slotPopup = requireEl<HTMLDivElement>("slot-popup");

// ---------------------------------------------------------------------------
// Quick apps under the profile selector: fixed destinations the rail buttons
// load into the active pane. The pane keeps its profile's partition, so each
// profile's Claude/ChatGPT session stays isolated per profile - the profile
// just gets pointed at a different site.
// ---------------------------------------------------------------------------
interface RailApp {
  id: string;
  name: string;
  url: string;
}
const RAIL_APPS: RailApp[] = [
  { id: "claude", name: "Claude", url: "https://claude.ai/new" },
  { id: "chatgpt", name: "ChatGPT", url: "https://chatgpt.com/" },
  { id: "gemini", name: "Gemini", url: "https://gemini.google.com/app" },
];
function railApp(id: string): RailApp | undefined {
  return RAIL_APPS.find((a) => a.id === id);
}

// The provider shortcut of the pane the user is working in gets the "elevated
// pill" highlight in the rail. It's derived from the ACTIVE pane's provider
// (see getActivePane below) rather than stored as a separate global, so the
// highlight always matches what that pane is actually showing - including
// across launches, since each pane's provider is persisted with the layout.
//
// LEGACY_PROVIDER_KEY: older builds stored a single global "last clicked"
// provider under this key. It's only read once, as a hint when migrating a
// layout saved before per-pane providers existed, so a workspace left on
// ChatGPT reopens on ChatGPT instead of resetting to Claude.
const LEGACY_PROVIDER_KEY = "active-provider";

function renderProviderActive(): void {
  const provider = getActivePane()?.provider ?? null;
  for (const app of RAIL_APPS) {
    document
      .getElementById(`rail-app-${app.id}`)
      ?.classList.toggle("active", provider === app.id);
  }
}

// null = we're creating a new profile, otherwise holds the id being edited
let editingProfileId: string | null = null;
let pendingAvatarDataUrl: string | null = null;
// profile id currently showing the inline "Delete? / Cancel" confirmation
// in the Settings > All Profiles list (null = no confirmation pending)
let confirmDeleteId: string | null = null;

// ---------------------------------------------------------------------------
// Sidebar toggle: the icon-only button collapses/expands the rail. The rail
// holds the button itself, so "hidden" here means collapsed to icons-only
// rather than display:none. Ctrl/Cmd+B does the same thing; the state is
// remembered between launches.
// ---------------------------------------------------------------------------
const SIDEBAR_KEY = "sidebar-open";

// Sidebar toggle icon: the official sidebar spec - a 20x20 stroked svg
// (fill none, stroke currentColor, stroke-width 1.25, round caps/joins)
// drawing a rounded panel with a divider near the left edge. Geometry is
// measured off the official icon at 1:1 (20px icon units): panel outer
// 16x14, ~3px outer corner radius, 6px divider centred 4px from the panel
// left edge. The MCDicons font glyph (U+E0DD) is 1px shorter/flatter, so the
// svg is the closer match. The same glyph is used in both states -
// aria-expanded and the rail width carry the state, not the icon. currentColor
// keeps it in step with the theme.
const ICON_SIDEBAR =
  '<svg class="rail-toggle-icon" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.625" y="3.625" width="14.75" height="12.75" rx="2.4"/><line x1="6" y1="7.625" x2="6" y2="12.375"/></svg>';

function isMacPlatform(): boolean {
  return navigator.platform.startsWith("Mac");
}

function readSidebarOpen(): boolean {
  try {
    const saved = localStorage.getItem(SIDEBAR_KEY);
    if (saved !== null) return saved !== "false";
    // first launch after switching to "sidebar-open": carry over the old flag
    return localStorage.getItem("railCollapsed") !== "1";
  } catch {
    return true;
  }
}

function saveSidebarOpen(open: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_KEY, String(open));
  } catch {
    /* storage unavailable - the toggle just won't persist */
  }
}

let sidebarOpen = readSidebarOpen();

function renderSidebarToggle(): void {
  const label = sidebarOpen ? "Hide sidebar" : "Show sidebar";
  rail.classList.toggle("collapsed", !sidebarOpen);
  railToggle.setAttribute("aria-expanded", String(sidebarOpen));
  railToggle.setAttribute("aria-label", label);
  railToggle.setAttribute(
    "aria-keyshortcuts",
    isMacPlatform() ? "Meta+B" : "Control+B",
  );
  // shared tooltip (tooltip.ts) instead of a native title; data-tip matches
  // the aria-label, so the tooltip system skips aria-describedby for it.
  // No data-keys hint here: Ctrl/Cmd+B only fires while focus is outside a
  // pane's webview, so advertising it on the button would be misleading.
  railToggle.setAttribute("data-tip", label);
  railToggle.innerHTML = ICON_SIDEBAR;
}

function toggleSidebar(): void {
  sidebarOpen = !sidebarOpen;
  saveSidebarOpen(sidebarOpen);
  renderSidebarToggle();
}

railToggle.addEventListener("click", toggleSidebar);

window.addEventListener("keydown", (e: KeyboardEvent) => {
  const mod = isMacPlatform() ? e.metaKey : e.ctrlKey;
  if (!mod || e.key.toLowerCase() !== "b") return;

  // skip while typing in a field where Ctrl/Cmd+B may mean "bold"
  const t = e.target as HTMLElement | null;
  if (
    t &&
    (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
  )
    return;

  e.preventDefault();
  toggleSidebar();
});

renderSidebarToggle();

// the slot picker closes when you click anywhere outside it
document.addEventListener("click", (event) => {
  if (!slotPopup.contains(event.target as Node)) closeSlotPopup();
});

// the pane title shown in the unified header, per top-level tab. The count
// pill only makes sense on the Profiles tab.
const PANE_TITLES: Record<string, string> = {
  profiles: "Profiles",
  transfer: "Sync",
  customisation: "Customisation",
  about: "About",
};

function updateSettingsHeader(tabName: string): void {
  settingsPaneTitle.textContent = PANE_TITLES[tabName] ?? "Settings";
  profileCountPill.classList.toggle("off", tabName !== "profiles");
  profileCountPill.textContent = String(profilesCache.length);
}

// open the settings modal on a given tab (profiles / transfer / customisation / about)
function openSettings(tabName: string): void {
  settingsModal.classList.remove("hidden");
  closeSlotPopup();
  resetProfileForm();
  confirmDeleteId = null;
  switchProfileSubtab("list");
  document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.tab === tabName),
  );
  document.querySelectorAll(".tab-panel").forEach((p) =>
    p.classList.toggle("active", p.id === `tab-${tabName}`),
  );
  updateSettingsHeader(tabName);
}

railProfilesBtn.onclick = () => openSettings("profiles");
railSettingsBtn.onclick = () => openSettings("profiles");
railSyncBtn.onclick = () => openSettings("transfer");
requireEl<HTMLButtonElement>("rail-app-claude").onclick = () =>
  openQuickApp("claude");
requireEl<HTMLButtonElement>("rail-app-chatgpt").onclick = () =>
  openQuickApp("chatgpt");
requireEl<HTMLButtonElement>("rail-app-gemini").onclick = () =>
  openQuickApp("gemini");
closeModalBtn.onclick = () => settingsModal.classList.add("hidden");

// the modal element is the full-screen backdrop, so a click that lands on it
// directly (target === the modal, not the dialog box inside) means the user
// clicked outside the settings dialog - close it, same as the × button.
// Sub-dialogs (password / confirm) sit on top as siblings, so clicks on their
// backdrops never reach this handler.
settingsModal.addEventListener("click", (e) => {
  if (e.target === settingsModal) settingsModal.classList.add("hidden");
});

// top-level settings tabs (profiles / transfer / customisation / about)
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
    updateSettingsHeader(btn.dataset.tab!);
  };
});

// ---------------------------------------------------------------------------
// Theme: dark / light / system, picked in Settings > Customisation. The choice
// is stored raw in localStorage ("theme", default "system") and resolved to a
// data-theme attribute on <html>, which styles.css keys its light palette off.
// The raw choice also goes to the main process so nativeTheme (window chrome,
// native dialogs, and the embedded claude.ai pages) follows along.
// ---------------------------------------------------------------------------
type ThemeSetting = "dark" | "light" | "system";

function getThemeSetting(): ThemeSetting {
  const saved = localStorage.getItem("theme");
  return saved === "dark" || saved === "light" ? saved : "system";
}

const systemLightQuery = window.matchMedia("(prefers-color-scheme: light)");

function applyTheme(): void {
  const setting = getThemeSetting();
  // "system" resolves through the OS preference; dark/light are literal
  const resolved =
    setting === "system" ? (systemLightQuery.matches ? "light" : "dark") : setting;
  document.documentElement.setAttribute("data-theme", resolved);
  window.electronAPI.setTheme(setting);
  document
    .querySelectorAll<HTMLButtonElement>(".theme-option")
    .forEach((b) =>
      b.classList.toggle("active", b.dataset.themeOption === setting),
    );
}

document.querySelectorAll<HTMLButtonElement>(".theme-option").forEach((btn) => {
  btn.onclick = () => {
    localStorage.setItem("theme", btn.dataset.themeOption!);
    applyTheme();
  };
});

// while "system" is selected, follow the OS as it flips between light and dark
systemLightQuery.addEventListener("change", () => {
  if (getThemeSetting() === "system") applyTheme();
});

applyTheme();

// ---------------------------------------------------------------------------
// App preferences (Settings > Customisation): stored in settings.json by the
// main process. Loaded once at startup; every toggle writes straight through
// and re-renders whatever the change affects (the profile list, for emails).
// ---------------------------------------------------------------------------
let appSettings: AppSettings = {
  showDisplayEmails: true,
  launchOnStartup: false,
  hardwareAcceleration: true,
  updateChannel: "stable",
  dismissedUpdateVersion: null,
};

const toggleDisplayEmailsBtn = requireEl<HTMLButtonElement>(
  "toggle-display-emails",
);
const toggleLaunchStartupBtn = requireEl<HTMLButtonElement>(
  "toggle-launch-startup",
);
const toggleHardwareAccelBtn = requireEl<HTMLButtonElement>(
  "toggle-hardware-accel",
);

function renderPreferenceToggles(): void {
  const pairs: [HTMLButtonElement, boolean][] = [
    [toggleDisplayEmailsBtn, appSettings.showDisplayEmails],
    [toggleLaunchStartupBtn, appSettings.launchOnStartup],
    [toggleHardwareAccelBtn, appSettings.hardwareAcceleration],
  ];
  pairs.forEach(([btn, on]) => {
    // a disabled toggle always shows the off position, like other apps
    const shown = btn.disabled ? false : on;
    btn.classList.toggle("active", shown);
    btn.setAttribute("aria-checked", String(shown));
  });
}

async function setPreference(
  key: keyof AppSettings,
  value: AppSettings[keyof AppSettings],
): Promise<void> {
  appSettings = await window.electronAPI.setSetting(key, value);
  renderPreferenceToggles();
  renderChannelControl();
  if (key === "showDisplayEmails") renderSettingsProfileList();
}

toggleDisplayEmailsBtn.onclick = () =>
  void setPreference("showDisplayEmails", !appSettings.showDisplayEmails);
toggleLaunchStartupBtn.onclick = () =>
  void setPreference("launchOnStartup", !appSettings.launchOnStartup);
toggleHardwareAccelBtn.onclick = async () => {
  await setPreference(
    "hardwareAcceleration",
    !appSettings.hardwareAcceleration,
  );
  // the change only takes effect in a fresh process - disableHardwareAcceleration
  // has to run before ready - so offer to restart right away
  const restart = await showDialog({
    title: "Restart required",
    message: "Hardware acceleration changes take effect after a restart.",
    confirmText: "Restart now",
    cancelText: "Later",
    danger: false,
  });
  if (restart) window.electronAPI.restartApp();
};

async function loadAppSettings(): Promise<void> {
  try {
    appSettings = await window.electronAPI.getSettings();
  } catch {
    /* keep the defaults if the store is unreadable */
  }
  renderPreferenceToggles();
  renderChannelControl();
  renderSettingsProfileList();
}

// gray out toggles this machine can't honour: launch-on-startup needs
// setLoginItemSettings (macOS/Windows only), and hardware acceleration needs
// a usable GPU. Disabled toggles render in the off position (see
// renderPreferenceToggles) with a note explaining why.
async function applyUnsupportedToggles(): Promise<void> {
  try {
    const [platform, gpuSupported] = await Promise.all([
      window.electronAPI.getPlatform(),
      window.electronAPI.getGpuSupport(),
    ]);
    if (platform === "linux") {
      toggleLaunchStartupBtn.disabled = true;
      requireEl<HTMLElement>("launch-startup-desc").textContent +=
        " Not available on Linux.";
    }
    if (!gpuSupported) {
      toggleHardwareAccelBtn.disabled = true;
      requireEl<HTMLElement>("hardware-accel-desc").textContent +=
        " No GPU detected - using software rendering.";
    }
  } catch {
    /* keep both toggles usable if the check fails */
  }
  renderPreferenceToggles();
}

// ---------------------------------------------------------------------------
// Release channel picker (Settings > About): which release stream update
// checks follow. Stable = regular releases only; Beta = also pre-release
// builds, with an offer to swap back when a newer stable ships. The main
// process reads the preference on every check, so a change here takes effect
// immediately - we re-check right away for instant feedback.
// ---------------------------------------------------------------------------
const channelSegment = requireEl<HTMLElement>("channel-segment");

function renderChannelControl(): void {
  channelSegment
    .querySelectorAll<HTMLButtonElement>("[data-channel]")
    .forEach((btn) => {
      btn.classList.toggle(
        "active",
        btn.dataset.channel === appSettings.updateChannel,
      );
    });
}

channelSegment.addEventListener("click", (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(
    "[data-channel]",
  );
  if (!btn || btn.dataset.channel === appSettings.updateChannel) return;
  const channel = btn.dataset.channel as "stable" | "beta";
  void (async () => {
    await setPreference("updateChannel", channel);
    await runUpdateCheck(false);
  })();
});

// export / import (Settings > Transfer)
const transferStatus = requireEl<HTMLElement>("transfer-status");
const passwordModal = requireEl<HTMLDivElement>("password-modal");
const passwordInput = requireEl<HTMLInputElement>("password-input");
const passwordConfirm = requireEl<HTMLInputElement>("password-confirm");
const passwordConfirmField = requireEl<HTMLElement>("password-confirm-field");
const passwordError = requireEl<HTMLElement>("password-error");
const passwordOk = requireEl<HTMLButtonElement>("password-ok-btn");
const passwordCancel = requireEl<HTMLButtonElement>("password-cancel-btn");
const passwordClose = requireEl<HTMLButtonElement>("password-close-btn");
const passwordStrength = requireEl<HTMLElement>("password-strength");
const passwordStrengthLabel = requireEl<HTMLElement>(
  "password-strength-label",
);
const passwordStrengthSegs = Array.from(
  document.querySelectorAll<HTMLElement>("#password-strength .pw-seg"),
);

[passwordInput, passwordConfirm].forEach((input) =>
  input.addEventListener("keypress", (e) => {
    if (e.key === "Enter") passwordOk.click();
  }),
);

// strength meter: 0-4 segments -> empty / Weak / Fair / Good / Strong.
// only meaningful for export (where the user is choosing a new password).
const STRENGTH_LABELS = ["", "Weak", "Fair", "Good", "Strong"];
const STRENGTH_COLORS = ["#2d2d2b", "#ef4444", "#f59e0b", "#eab308", "#22c55e"];

function passwordStrengthLevel(pw: string): number {
  if (!pw) return 0;
  let score = 0;
  if (pw.length >= 6) score++;
  if (pw.length >= 10) score++;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score++;
  if (/\d/.test(pw) || /[^A-Za-z0-9]/.test(pw)) score++;
  return Math.min(score, 4);
}

function renderPasswordStrength(pw: string): void {
  const level = passwordStrengthLevel(pw);
  passwordStrengthSegs.forEach((seg, i) => {
    seg.style.background = i < level ? STRENGTH_COLORS[level] : "#2d2d2b";
  });
  passwordStrengthLabel.textContent = STRENGTH_LABELS[level];
  passwordStrengthLabel.style.color = level ? STRENGTH_COLORS[level] : "";
}

passwordInput.addEventListener("input", () =>
  renderPasswordStrength(passwordInput.value),
);

// inline error box: shown only while there is a message
function setPasswordError(message: string): void {
  passwordError.textContent = message;
  passwordError.classList.toggle("hidden", !message);
}

// eye toggles inside each input: flip the field type and swap the icon
document
  .querySelectorAll<HTMLButtonElement>(".pw-eye-btn")
  .forEach((btn) => {
    const input = document.getElementById(
      btn.dataset.target ?? "",
    ) as HTMLInputElement | null;
    if (!input) return;
    btn.onclick = () => {
      const reveal = input.type === "password";
      input.type = reveal ? "text" : "password";
      btn.classList.toggle("revealed", reveal);
      btn.setAttribute(
        "aria-label",
        reveal ? "Hide password" : "Show password",
      );
      input.focus();
    };
  });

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
    passwordOk.textContent = confirm ? "Export backup" : "Unlock & import";
    passwordConfirmField.classList.toggle("hidden", !confirm);
    passwordStrength.classList.toggle("hidden", !confirm);
    renderPasswordStrength("");
    // reset the show/hide toggles to their masked state
    [passwordInput, passwordConfirm].forEach((input) => {
      input.type = "password";
    });
    document
      .querySelectorAll(".pw-eye-btn")
      .forEach((b) => b.classList.remove("revealed"));
    setPasswordError(error);
    passwordModal.classList.remove("hidden");
    passwordInput.focus();

    const finish = (value: string | null) => {
      passwordOk.onclick = null;
      passwordCancel.onclick = null;
      passwordClose.onclick = null;
      passwordModal.classList.add("hidden");
      passwordInput.value = "";
      passwordConfirm.value = "";
      resolve(value);
    };

    passwordOk.onclick = () => {
      if (confirm && passwordInput.value.length < 6) {
        setPasswordError("Use at least 6 characters.");
      } else if (confirm && passwordInput.value !== passwordConfirm.value) {
        setPasswordError("Passwords don't match.");
      } else if (!passwordInput.value) {
        setPasswordError("Enter the password.");
      } else {
        finish(passwordInput.value);
      }
    };
    passwordCancel.onclick = () => finish(null);
    passwordClose.onclick = () => finish(null);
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
  const result = await window.electronAPI.exportProfiles(pw);
  transferStatus.textContent = result.message;
};

requireEl<HTMLButtonElement>("import-btn").onclick = async () => {
  // pick the file first, then ask for the password
  if (!(await window.electronAPI.pickImportFile())) return;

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
    const result = await window.electronAPI.importProfiles(pw);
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
    // clicking the form segment always starts a fresh "Add New" form, so it's
    // one click away even while an edit is open. openProfileForm() switches
    // to the segment directly and keeps the profile's data loaded.
    if (btn.dataset.subtab === "edit") {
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
  profileFormEmail.value = "";
  profileFormHeading.textContent = "New Profile";
  profileFormSave.textContent = "Create profile";
  subtabEditBtn.textContent = "Add New";
  profileFormBack.classList.add("hidden");
  renderAvatarPicker();
}

function openProfileForm(profile: Profile): void {
  editingProfileId = profile.id;
  pendingAvatarDataUrl = profile.avatar || null;
  profileFormName.value = profile.name;
  profileFormEmail.value = profile.email ?? "";
  profileFormHeading.textContent = `Edit "${profile.name}"`;
  profileFormSave.textContent = "Save changes";
  subtabEditBtn.textContent = "Edit Profile";
  profileFormBack.classList.remove("hidden");
  renderAvatarPicker();
  switchProfileSubtab("edit");
}

profileFormCancel.onclick = () => {
  resetProfileForm();
  switchProfileSubtab("list");
};
profileFormBack.onclick = profileFormCancel.onclick;

profileFormSave.onclick = async () => {
  const name = profileFormName.value.trim();
  if (!name) return;
  const email = profileFormEmail.value.trim();

  if (editingProfileId === null) {
    // creating a new profile - jump straight into it once it's made
    const updatedProfiles = await window.electronAPI.createProfile(
      name,
      pendingAvatarDataUrl,
      email,
    );
    resetProfileForm();
    switchProfileSubtab("list");
    await loadProfiles();

    const newProfile = updatedProfiles[updatedProfiles.length - 1];
    assignProfile(newProfile.id);
    settingsModal.classList.add("hidden");
  } else {
    await window.electronAPI.editProfile(
      editingProfileId,
      name,
      pendingAvatarDataUrl,
      email,
    );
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
// Panes: the layout is an ordered list of 1-3 panes, each bound to a profile.
// The same profile can be open in more than one pane. The rail's layout selector
// shows one slot per pane; picking a profile fills that slot. Panes are packed
// left-to-right, so closing one bumps everything after it leftward - the
// rightmost pane is the first to go.
//
// A pane's webview is never moved or recreated when the layout changes around
// it, because detaching a <webview> reloads the page inside it.
// ---------------------------------------------------------------------------
const MIN_PANE_WIDTH = 260;
const MAX_PANES = 3;

let profilesCache: Profile[] = [];
// one entry per pane on screen (1..MAX_PANES). Each pane carries a unique key so
// the same profile can sit in more than one pane without the two sharing a
// webview. Panes are packed left-to-right; closing one bumps the rest leftward.
interface PaneInstance {
  key: string;
  profileId: string;
  // which app (Claude / ChatGPT / Gemini) this pane is showing; persisted
  // with the layout so the pane reopens on the same site
  provider: PaneProvider;
}
let panes: PaneInstance[] = [];
// pane key -> the live pane (element + webview), reused across layout changes
const paneViews = new Map<string, PaneView>();
// true once the saved layout has been restored on first load
let restoredPaneState = false;
// unique key for a new pane instance. Stable for the session, so a pane keeps
// its webview (and never reloads) for as long as it stays in the layout.
let paneKeySeq = 0;
function newPaneKey(): string {
  return `pane-${++paneKeySeq}`;
}

// A view = the pane element, the host the webview lives in, and a little
// Chrome-style tab tucked into the page's bottom corner (only shown while more
// than one pane is open) with the profile name and a close button.
interface PaneView {
  root: HTMLDivElement;
  host: HTMLDivElement;
  label: HTMLSpanElement;
  closeBtn: HTMLButtonElement;
}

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
  // icon-only button: aria-label is the accessible name, data-tip is the
  // visual tooltip (tooltip.ts)
  closeBtn.setAttribute("aria-label", "Close this view");
  closeBtn.setAttribute("data-tip", "Close this view");
  // drawn as an svg (not a text glyph) so it centers exactly, whatever font is in use
  closeBtn.innerHTML =
    '<svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">' +
    '<path d="M1 1 L7 7 M7 1 L1 7" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" fill="none"/>' +
    "</svg>";
  tab.append(label, closeBtn);

  root.append(host, tab);
  return { root, host, label, closeBtn };
}

// Minimal guest preload (compiled from src/main/guest-preload.ts): pings the
// host with "pane-clicked" on any mousedown inside the guest, so clicking
// anywhere in a pane - not just its corner tab - selects it. Resolved against
// this page's URL, i.e. dist/renderer/index.html -> dist/main/guest-preload.js.
const GUEST_PRELOAD_URL = new URL(
  "../main/guest-preload.js",
  location.href,
).href;

// (re)creates the webview inside a pane for the given profile, opening on the
// app that pane was last showing (its provider is persisted with the layout)
function mountIn(pane: PaneView, instance: PaneInstance): void {
  pane.host.innerHTML = "";
  const wv = document.createElement("webview");
  wv.setAttribute("partition", `persist:${instance.profileId}`); // this is what actually isolates login/cookies per profile
  wv.setAttribute("preload", GUEST_PRELOAD_URL);
  // claude.ai's Google/Apple sign-in opens its OAuth window with window.open,
  // and a webview blocks popups unless this attribute is set - without it the
  // popup never appears and the login page answers "Couldn't sign you in."
  // The popup is a plain BrowserWindow that shares the guest's session, so the
  // OAuth cookies still land in this profile's partition.
  wv.setAttribute("allowpopups", "");
  // /new is the new-chat screen; bare /chat has no conversation id and lands on a blank page
  wv.setAttribute("src", railApp(instance.provider)?.url ?? "https://claude.ai/new");
  // manual navigation / redirects keep the pane's provider in step, so it
  // survives a relaunch (quick-app buttons set it directly before navigating)
  wv.addEventListener("did-navigate", (e) => {
    const url = (e as CustomEvent).detail?.url as string | undefined;
    const provider = detectProviderFromUrl(url ?? wv.getAttribute("src") ?? "");
    if (provider && provider !== instance.provider) {
      instance.provider = provider;
      savePaneState();
      renderRailAppTint();
      renderProviderActive();
    }
  });
  // the guest preload (src/main/guest-preload.ts) reports every mousedown
  // inside the pane - make this pane the active one (provider pill follows)
  wv.addEventListener("ipc-message", (event) => {
    const channel = (event as CustomEvent & { channel?: string }).channel;
    if (channel === "pane-clicked") {
      setActivePane(instance.key);
    }
  });
  pane.host.appendChild(wv);
}

function profileName(id: string | null): string {
  return profilesCache.find((p) => p.id === id)?.name ?? id ?? "";
}

// ---------------------------------------------------------------------------
// Per-pane app tracking: each PaneInstance carries the provider (Claude /
// ChatGPT) its webview is showing. The rail's base tint is locked to the
// LEFTMOST pane (panes[0]) - it never follows pane switching - while the
// provider pill highlight still follows the ACTIVE pane (the one the user
// last clicked in), falling back to the leftmost pane before any pane has
// been focused.
// ---------------------------------------------------------------------------
type PaneProvider = "claude" | "chatgpt" | "gemini";

// normalises anything that should become a pane provider (persisted layout
// entries, legacy storage values, rail app ids) - unknown falls back to Claude
function toPaneProvider(value: unknown): PaneProvider {
  return value === "chatgpt" || value === "gemini" ? value : "claude";
}

// the pane the provider buttons act on and the rail highlight follows; null
// until the user clicks into a pane (the leftmost pane is the default then)
let activePaneKey: string | null = null;

function getActivePane(): PaneInstance | undefined {
  return panes.find((p) => p.key === activePaneKey) ?? panes[0];
}

function setActivePane(key: string): void {
  if (activePaneKey === key) return;
  activePaneKey = key;
  renderRailAppTint();
  renderProviderActive();
}

function detectProviderFromUrl(url: string): PaneProvider | null {
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host.endsWith("claude.ai")) return "claude";
    // chatgpt.com is the app; openai.com covers its auth/redirect hops
    if (host.endsWith("chatgpt.com") || host.endsWith("openai.com")) {
      return "chatgpt";
    }
    if (host.endsWith("gemini.google.com")) return "gemini";
    return null;
  } catch {
    return null;
  }
}

// The sidebar's base background/theme is locked to the leftmost pane
// (panes[0]) and never follows pane switching; only the rail's provider
// pill keeps following the active pane. Gemini panes keep the default
// charcoal palette - only ChatGPT swaps the rail tint (.rail-gpt).
function renderRailAppTint(): void {
  const provider = panes[0]?.provider ?? "claude";
  rail.classList.toggle("rail-gpt", provider === "chatgpt");
}

// ---------------------------------------------------------------------------
// Layout reconciliation. Rebuilds the container's children to match `panes`,
// reusing existing PaneViews (keyed by pane key) so surviving panes are never
// re-mounted (and never reload). Dividers are cheap to recreate, so they get
// rebuilt each pass; a pane only moves in the DOM when it genuinely changes
// slot, which is the one case that does reload it.
// ---------------------------------------------------------------------------
function renderPanes(): void {
  // 1. drop panes that are no longer wanted
  const wantedKeys = new Set(panes.map((p) => p.key));
  for (const [key, view] of [...paneViews]) {
    if (!wantedKeys.has(key)) {
      view.root.remove();
      paneViews.delete(key);
    }
  }
  // the active pane may have been closed - fall back to the leftmost one
  if (activePaneKey !== null && !wantedKeys.has(activePaneKey)) {
    activePaneKey = null;
  }

  // 2. build the desired child order: pane, divider, pane, divider, pane...
  const desired: HTMLElement[] = [];
  panes.forEach((pane, i) => {
    let view = paneViews.get(pane.key);
    if (!view) {
      view = createPaneView();
      view.closeBtn.onclick = () => removePane(pane.key);
      // clicking the pane's own tab strip (host-side chrome) makes it the
      // active pane too; clicks inside the guest arrive via the guest
      // preload's "pane-clicked" ping (see mountIn)
      view.root.addEventListener("mousedown", () => setActivePane(pane.key));
      mountIn(view, pane);
      paneViews.set(pane.key, view);
    }
    view.label.textContent = profileName(pane.profileId);
    desired.push(view.root);
    if (i < panes.length - 1) desired.push(makeDivider(i));
  });

  // 3. remove children that aren't wanted any more (stale dividers)
  Array.from(webviewContainer.children).forEach((child) => {
    if (!desired.includes(child as HTMLElement)) child.remove();
  });

  // 4. place each desired element at its index; only an element that is out of
  //    place gets moved, so append/close/insert never disturb the survivors
  desired.forEach((el, i) => {
    const current = webviewContainer.children[i];
    if (current !== el) webviewContainer.insertBefore(el, current ?? null);
  });

  // tabs only make sense once there's more than one pane to tell apart
  webviewContainer.classList.toggle("split-active", panes.length > 1);

  // the sidebar tint is locked to the leftmost pane's provider and the
  // provider pill follows the active pane
  renderRailAppTint();
  renderProviderActive();

  renderRail();
}

function makeDivider(index: number): HTMLDivElement {
  const divider = document.createElement("div");
  divider.className = "pane-divider";
  divider.addEventListener("mousedown", (e) => startResize(e, index));
  return divider;
}

// drag the divider between pane `index` and `index + 1` to resize that pair
function startResize(event: MouseEvent, index: number): void {
  const left = paneViews.get(panes[index]?.key ?? "")?.root;
  const right = paneViews.get(panes[index + 1]?.key ?? "")?.root;
  const divider = event.currentTarget as HTMLDivElement;
  if (!left || !right) return;
  event.preventDefault();

  // Panes size by flexGrow ratio, so before touching anything, normalize every
  // pane's flexGrow to its current pixel width. The sum then equals the
  // available space and no pane's width changes; from here on, resizing the
  // pair only moves value between the two panes being dragged (their sum stays
  // constant), so untouched panes keep their exact share.
  // Measure ALL widths first, then write: reading geometry after a style write
  // forces a synchronous relayout, which would corrupt the later measurements.
  const paneRoots = panes
    .map((p) => paneViews.get(p.key)?.root)
    .filter((el): el is HTMLDivElement => el !== undefined);
  const widths = paneRoots.map((el) => el.getBoundingClientRect().width);
  paneRoots.forEach((el, i) => {
    el.style.flexGrow = String(widths[i]);
  });

  const startX = event.clientX;
  const leftStart = widths[index];
  const rightStart = widths[index + 1];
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

function savePaneState(): void {
  // persist the ordered panes with the app each one is showing (duplicates
  // allowed); pane keys are session-local and regenerated when restored
  const state = panes.map((p) => ({ id: p.profileId, provider: p.provider }));
  localStorage.setItem("paneProfiles", JSON.stringify(state));
  if (state[0]) {
    localStorage.setItem("lastActiveProfileId", state[0].id);
  }
}

// quick-add (used when a profile is created in Settings): first free slot, or
// replace the rightmost when all three are full. A profile already on screen is
// a no-op here - deliberate duplicates are made through the slot picker instead.
function assignProfile(profileId: string): void {
  if (panes.some((p) => p.profileId === profileId)) return;
  if (panes.length < MAX_PANES) {
    panes.push({ key: newPaneKey(), profileId, provider: "claude" });
  } else {
    panes[MAX_PANES - 1] = { key: newPaneKey(), profileId, provider: "claude" };
  }
  savePaneState();
  renderPanes();
}

// quick-app launch (rail buttons under the profile selector): redirect the
// ACTIVE pane's webview - the one the user last clicked in - to the app's URL.
// The pane keeps its profile's partition, so the profile's Claude/ChatGPT
// logins stay isolated per profile.
function openQuickApp(appId: string): void {
  const app = railApp(appId);
  const pane = getActivePane();
  if (!app || !pane) return;
  const view = paneViews.get(pane.key);
  const wv = view?.host.querySelector("webview");
  if (wv) wv.setAttribute("src", app.url);
  // remember which app this pane is showing (persisted with the layout) and
  // update the sidebar right away instead of waiting for did-navigate
  pane.provider = toPaneProvider(app.id);
  savePaneState();
  renderRailAppTint();
  renderProviderActive();
}

// explicit assignment to a specific slot, from the slot picker. The same profile
// can now be chosen for more than one slot: it is no longer moved out of its
// other pane, so picking an already-open profile just adds a second copy.
function assignProfileToSlot(slotIndex: number, profileId: string): void {
  if (slotIndex < panes.length) {
    if (panes[slotIndex].profileId === profileId) return; // already in this slot
    panes[slotIndex] = { key: newPaneKey(), profileId, provider: "claude" }; // replace in place
  } else if (panes.length < MAX_PANES) {
    panes.push({ key: newPaneKey(), profileId, provider: "claude" }); // into the next free slot
  } else {
    return; // full
  }
  savePaneState();
  renderPanes();
}

// clear a slot back to "none"; the rest bump up. Never leaves zero panes.
function setSlotNone(slotIndex: number): void {
  if (slotIndex >= panes.length) return;
  panes.splice(slotIndex, 1);
  if (panes.length === 0 && profilesCache.length > 0) {
    panes.push({
      key: newPaneKey(),
      profileId: profilesCache[0].id,
      provider: "claude",
    });
  }
  savePaneState();
  renderPanes();
}

// the × on a pane's corner tab. Removes that one pane instance by key, so
// closing one of two panes showing the same profile leaves the other untouched.
function removePane(key: string): void {
  const idx = panes.findIndex((p) => p.key === key);
  if (idx === -1) return;
  panes.splice(idx, 1);
  if (panes.length === 0 && profilesCache.length > 0) {
    panes.push({
      key: newPaneKey(),
      profileId: profilesCache[0].id,
      provider: "claude",
    });
  }
  savePaneState();
  renderPanes();
}

// ---------------------------------------------------------------------------
// The rail: layout slots on top. Rebuilt whenever the profiles or the layout
// change.
// ---------------------------------------------------------------------------
let slotPopupFor = -1; // which slot index the picker is open for (-1 = closed)

function closeSlotPopup(): void {
  slotPopup.classList.add("hidden");
  slotPopupFor = -1;
}

function openSlotPopup(slotIndex: number): void {
  slotPopupFor = slotIndex;
  slotPopup.innerHTML = "";

  const currentId = panes[slotIndex]?.profileId;
  // a filled slot also offers "None" to close just that pane - but not when it's
  // the only pane, since clearing that would just force the first profile to reload
  if (currentId && panes.length > 1) {
    const noneItem = document.createElement("div");
    noneItem.className = "popup-item";
    noneItem.innerHTML =
      '<span class="slot-none-x">&#10005;</span><span class="slot-popup-name">None</span>';
    noneItem.onclick = () => {
      setSlotNone(slotIndex);
      closeSlotPopup();
    };
    slotPopup.appendChild(noneItem);
  }

  profilesCache.forEach((p) => {
    const item = document.createElement("div");
    item.className = "popup-item";
    item.dataset.id = p.id;
    // highlight only the profile selected in this slot - per-slot, since the
    // same profile can now be open in more than one pane
    if (panes[slotIndex]?.profileId === p.id) item.classList.add("active-item");
    item.innerHTML = `${avatarHtml(p, "profile-avatar")}<span class="slot-popup-name">${p.name}</span>`;
    item.onclick = () => {
      assignProfileToSlot(slotIndex, p.id);
      closeSlotPopup();
    };
    slotPopup.appendChild(item);
  });

  // sit the popup right next to the slot that was clicked
  const slotEl = railLayout.children[slotIndex] as HTMLElement | undefined;
  if (slotEl) {
    const rect = slotEl.getBoundingClientRect();
    slotPopup.style.left = `${rect.right + 6}px`;
    slotPopup.style.top = `${rect.top}px`;
  }
  slotPopup.classList.remove("hidden");
}

function renderRail(): void {
  // --- layout slots ---
  railLayout.innerHTML = "";
  for (let i = 0; i < MAX_PANES; i++) {
    const id = panes[i]?.profileId;
    const profile = id ? profilesCache.find((p) => p.id === id) : undefined;
    const slot = document.createElement("button");
    slot.className = "rail-slot";
    slot.type = "button";
    slot.dataset.tip = profile
      ? `Pane ${i + 1}: ${profile.name}`
      : `Pane ${i + 1}: empty`;
    if (profile) {
      slot.classList.add("filled");
      // no "active" highlight: every pane is live at the same time, so
      // singling out the leftmost one would be misleading
      slot.innerHTML =
        avatarHtml(profile, "profile-avatar rail-slot-avatar") +
        '<span class="sidebar-label"><span class="sidebar-label-text">' +
        profile.name +
        "</span></span>";
      // hover-revealed × on the right: clears just this pane (the rest bump left).
      // Only offered when there's more than one pane - clearing the last would
      // just force the first profile to reopen and reload.
      if (panes.length > 1) {
        const removeBtn = document.createElement("span");
        removeBtn.className = "rail-slot-remove";
        removeBtn.innerHTML = "&#10005;";
        removeBtn.dataset.tip = "Remove from this pane";
        removeBtn.onclick = (e) => {
          e.stopPropagation();
          setSlotNone(i);
        };
        slot.appendChild(removeBtn);
      }
    } else {
      slot.innerHTML =
        '<span class="rail-slot-empty">+</span><span class="sidebar-label">Pane ' +
        (i + 1) +
        "</span>";
    }
    slot.onclick = (e) => {
      e.stopPropagation();
      if (slotPopupFor === i) closeSlotPopup();
      else openSlotPopup(i);
    };
    railLayout.appendChild(slot);
  }
}

// promise-based confirm/alert dialog since we can't use the native confirm()
// with a frameless window. Pass cancelText = null to get an alert (one button).
interface DialogOptions {
  title: string;
  message: string;
  confirmText: string;
  cancelText: string | null;
  danger: boolean;
  // when set, shows a checkbox under the message; read dialogCheckboxChecked
  // right after the dialog closes to see what the user ticked
  checkboxLabel?: string;
}

// checkbox state of the shared confirm dialog, valid right after showDialog
// resolves (dialogs are modal, so nothing overlaps)
let dialogCheckboxChecked = false;

function showDialog(opts: DialogOptions): Promise<boolean> {
  return new Promise((resolve) => {
    requireEl<HTMLElement>("confirm-title").textContent = opts.title;
    requireEl<HTMLElement>("confirm-message").textContent = opts.message;
    requireEl<HTMLElement>("confirm-modal").classList.remove("hidden");

    const checkboxRow = requireEl<HTMLElement>("confirm-checkbox-row");
    const checkbox = requireEl<HTMLInputElement>("confirm-checkbox");
    dialogCheckboxChecked = false;
    if (opts.checkboxLabel) {
      checkboxRow.style.display = "flex";
      requireEl<HTMLElement>("confirm-checkbox-label").textContent =
        opts.checkboxLabel;
      checkbox.checked = false;
    } else {
      checkboxRow.style.display = "none";
    }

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
      dialogCheckboxChecked = checkbox.checked;
      cleanup();
      resolve(true);
    };
    cancelBtn.onclick = () => {
      dialogCheckboxChecked = checkbox.checked;
      cleanup();
      resolve(false);
    };
  });
}

// same modal, but with no buttons - for "please wait" states. Close it with hideBusy().
function showBusy(title: string, message: string): void {
  requireEl<HTMLElement>("confirm-title").textContent = title;
  requireEl<HTMLElement>("confirm-message").textContent = message;
  requireEl<HTMLElement>("confirm-checkbox-row").style.display = "none";
  requireEl<HTMLButtonElement>("confirm-yes-btn").style.display = "none";
  requireEl<HTMLButtonElement>("confirm-cancel-btn").style.display = "none";
  requireEl<HTMLElement>("confirm-modal").classList.remove("hidden");
}

function hideBusy(): void {
  requireEl<HTMLElement>("confirm-modal").classList.add("hidden");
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

  await window.electronAPI.reorderProfiles(ids);
  await loadProfiles();
}

async function loadProfiles(): Promise<void> {
  const profiles = await window.electronAPI.getProfiles();
  profilesCache = profiles;
  profileCountPill.textContent = String(profiles.length);

  // work out which profiles are on screen: restore the saved layout on first
  // load, otherwise prune deleted/duplicate/overflow entries from the current one
  if (!restoredPaneState) {
    restoredPaneState = true;
    restorePaneLayout(profiles);
  } else {
    panes = panes.filter((pane) =>
      profiles.some((p) => p.id === pane.profileId),
    );
    if (panes.length > MAX_PANES) {
      panes = panes.slice(0, MAX_PANES);
    }
    if (panes.length === 0 && profiles.length > 0) {
      panes.push({ key: newPaneKey(), profileId: profiles[0].id, provider: "claude" });
    }
  }

  renderSettingsProfileList();

  // rebuild the panes and the rail to match the resolved layout
  renderPanes();
}

// (re)builds the Settings > All Profiles list from the cached profiles.
// Called by loadProfiles after the layout is resolved, and directly when the
// inline delete confirmation or the "Show display emails" preference flips -
// neither of those needs a fresh IPC round-trip.
function renderSettingsProfileList(): void {
  settingsProfileList.innerHTML = "";
  profilesCache.forEach((p) => {
    // settings tab card for this profile
    const settingsItem = document.createElement("div");
    settingsItem.className = "settings-profile-card";
    settingsItem.dataset.id = p.id;

    // grip + drag handlers for reordering. The card is only draggable while
    // the grip is held, so the buttons and text on it behave normally.
    const grip = document.createElement("span");
    grip.className = "drag-handle";
    grip.dataset.tip = "Drag to reorder";
    grip.innerHTML = ICON_DRAG_DOTS;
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
    identity.innerHTML = avatarHtml(p, "profile-avatar profile-avatar-lg");
    identity.prepend(grip);

    // name row (with optional Active pill) + optional display email subtitle
    const text = document.createElement("div");
    text.className = "settings-profile-text";
    const nameRow = document.createElement("div");
    nameRow.className = "settings-profile-name-row";
    const nameEl = document.createElement("span");
    nameEl.className = "settings-profile-name";
    nameEl.textContent = p.name;
    nameRow.appendChild(nameEl);
    // the profile sitting in the first pane is the "active" one
    if (panes[0]?.profileId === p.id) {
      const pill = document.createElement("span");
      pill.className = "profile-active-pill";
      pill.textContent = "Active";
      nameRow.appendChild(pill);
    }
    text.appendChild(nameRow);
    if (appSettings.showDisplayEmails && p.email) {
      const emailEl = document.createElement("span");
      emailEl.className = "settings-profile-email";
      emailEl.textContent = p.email;
      text.appendChild(emailEl);
    }
    identity.appendChild(text);
    settingsItem.appendChild(identity);

    const actionContainer = document.createElement("div");
    actionContainer.className = "profile-actions";

    if (confirmDeleteId === p.id) {
      // inline confirmation replaces the icon buttons for this row
      const confirmBtn = document.createElement("button");
      confirmBtn.className = "inline-confirm-btn confirm";
      confirmBtn.textContent = "Delete?";
      confirmBtn.onclick = async () => {
        confirmDeleteId = null;
        await window.electronAPI.deleteProfile(p.id);
        // loadProfiles re-reads the list and prunes the deleted profile out of
        // the layout, bumping the remaining panes up
        await loadProfiles();
      };
      const cancelBtn = document.createElement("button");
      cancelBtn.className = "inline-confirm-btn cancel";
      cancelBtn.textContent = "Cancel";
      cancelBtn.onclick = () => {
        confirmDeleteId = null;
        renderSettingsProfileList();
      };
      actionContainer.appendChild(confirmBtn);
      actionContainer.appendChild(cancelBtn);
    } else {
      const editBtn = document.createElement("button");
      editBtn.className = "ghost-icon-btn";
      editBtn.innerHTML = ICON_PENCIL;
      editBtn.setAttribute("aria-label", `Edit ${p.name}`);
      editBtn.dataset.tip = "Edit profile";
      editBtn.onclick = () => openProfileForm(p);
      actionContainer.appendChild(editBtn);

      // any profile can be deleted (Default included), but never the last one
      const deleteBtn = document.createElement("button");
      deleteBtn.className = "ghost-icon-btn danger";
      deleteBtn.innerHTML = ICON_TRASH;
      deleteBtn.setAttribute("aria-label", `Delete ${p.name}`);
      deleteBtn.dataset.tip = "Delete profile";
      deleteBtn.onclick = () => {
        if (profilesCache.length <= 1) {
          void showCustomAlert(
            "Can't delete this profile",
            "You can't delete your last profile. Create another one first if you want to replace it.",
          );
          return;
        }
        confirmDeleteId = p.id;
        renderSettingsProfileList();
      };
      actionContainer.appendChild(deleteBtn);
    }

    settingsItem.appendChild(actionContainer);
    settingsProfileList.appendChild(settingsItem);
  });
}

// first-load layout: the saved paneProfiles, else migrate from the old
// two-pane keys (lastActiveProfileId + splitProfileId), else the first profile
function restorePaneLayout(profiles: Profile[]): void {
  const saved = localStorage.getItem("paneProfiles");
  if (saved) {
    try {
      const parsed = JSON.parse(saved) as unknown;
      if (Array.isArray(parsed) && parsed.length > 0) {
        // current format: [{ id, provider }]; older builds stored plain ids.
        // For the legacy shape, seed the first pane from the old global
        // "active-provider" highlight so a workspace left on ChatGPT reopens
        // on ChatGPT instead of resetting to Claude.
        let legacyHint: PaneProvider | null = null;
        try {
          const legacy = localStorage.getItem(LEGACY_PROVIDER_KEY);
          if (
            legacy === "claude" ||
            legacy === "chatgpt" ||
            legacy === "gemini"
          ) {
            legacyHint = legacy;
          }
        } catch {
          /* storage unavailable */
        }
        const entries = parsed
          .map((entry, i): { id: string; provider: PaneProvider } | null => {
            if (typeof entry === "string") {
              return { id: entry, provider: i === 0 && legacyHint ? legacyHint : "claude" };
            }
            if (entry && typeof entry === "object") {
              const e = entry as { id?: unknown; provider?: unknown };
              if (typeof e.id === "string") {
                return {
                  id: e.id,
                  provider: toPaneProvider(e.provider),
                };
              }
            }
            return null;
          })
          .filter((e): e is { id: string; provider: PaneProvider } => e !== null);
        const valid = entries.filter((e) => profiles.some((p) => p.id === e.id));
        if (valid.length > 0) {
          panes = valid.slice(0, MAX_PANES).map((e) => ({
            key: newPaneKey(),
            profileId: e.id,
            provider: e.provider,
          }));
          return;
        }
      }
    } catch {
      // corrupt saved state - fall through to migration
    }
  }

  const layout: string[] = [];
  const savedMain = localStorage.getItem("lastActiveProfileId");
  const savedSplit = localStorage.getItem("splitProfileId");
  if (savedMain && profiles.some((p) => p.id === savedMain)) {
    layout.push(savedMain);
  }
  if (
    savedSplit &&
    profiles.some((p) => p.id === savedSplit) &&
    !layout.includes(savedSplit)
  ) {
    layout.push(savedSplit);
  }

  if (layout.length > 0) {
    panes = layout.map((profileId) => ({
      key: newPaneKey(),
      profileId,
      provider: "claude",
    }));
  } else if (profiles.length > 0) {
    panes.push({ key: newPaneKey(), profileId: profiles[0].id, provider: "claude" });
  }
}

// ---------------------------------------------------------------------------
// Version display + update check. The main process compares our version to the
// latest GitHub release; we only show a popup when it's actually newer.
// ---------------------------------------------------------------------------
function renderVersionPills(version: string): void {
  // About tab shows the version; the channel badge (Beta/Internal) is set
  // separately from getChannel() - see renderChannelBadge below
  requireEl<HTMLElement>("about-version").textContent = `v${version}`;
}

// channel badge next to the version pill: "Beta" for staging, "Internal" for
// a dev run, nothing for production (the :empty rule hides it)
function renderChannelBadge(channel: string): void {
  const badge = requireEl<HTMLElement>("about-channel-badge");
  badge.textContent =
    channel === "staging" ? "Beta" : channel === "internal" ? "Internal" : "";
}

// checkForUpdate + the follow-up dialogs. `manual` = triggered from the About
// tab's "Check for Updates" button, so an up-to-date result gets a toast too.
async function runUpdateCheck(manual: boolean): Promise<void> {
  const update = await window.electronAPI.checkForUpdate();
  if (!update) {
    if (manual) showToast("You're on the latest version");
    return;
  }

  // "don't remind me" only silences the automatic popup; a manual check
  // always shows, so the user can bring it back on purpose
  if (!manual && appSettings.dismissedUpdateVersion === update.version) {
    return;
  }

  // on the beta channel, a stable update means leaving beta behind - word it
  // as a branch swap, and flip the preference so the next check doesn't
  // immediately offer to go back to beta
  const isSwap =
    update.channel === "stable" && appSettings.updateChannel === "beta";
  const wantsUpdate = await showDialog({
    title: isSwap ? "Swap to stable?" : "Update available",
    message: isSwap
      ? `Version ${update.version} is available on the stable branch. You're on ${update.currentVersion}.`
      : `Version ${update.version} is available. You're on ${update.currentVersion}.`,
    confirmText: isSwap
      ? "Swap to stable"
      : update.canAutoUpdate
        ? "Update now"
        : "Download",
    cancelText: "Later",
    danger: false,
    checkboxLabel: `Don't remind me about ${update.version} again`,
  });

  // remembered whichever way the user answers - ticking the box means "not
  // this one, thanks", even when they hit Later
  if (dialogCheckboxChecked) {
    await setPreference("dismissedUpdateVersion", update.version);
  }
  if (!wantsUpdate) return;

  if (isSwap) await setPreference("updateChannel", "stable");

  // installs that can't update themselves (deb / pacman) get sent to the releases page
  if (!update.canAutoUpdate) {
    window.electronAPI.openUpdatePage();
    return;
  }

  showBusy("Updating", "Downloading update... 0%");
  window.electronAPI.onUpdateProgress((percent) => {
    requireEl<HTMLElement>("confirm-message").textContent =
      percent >= 100
        ? "Installing - the app will restart in a moment..."
        : `Downloading update... ${percent}%`;
  });

  // on success the app quits and restarts, so we only get past this if it failed
  const ok = await window.electronAPI.installUpdate();
  if (ok) return;

  hideBusy();
  const openPage = await showDialog({
    title: "Update failed",
    message: "Couldn't download the update. You can grab it manually instead.",
    confirmText: "Open download page",
    cancelText: "Close",
    danger: false,
  });
  if (openPage) window.electronAPI.openUpdatePage();
}

async function initVersionAndUpdates(): Promise<void> {
  const version = await window.electronAPI.getAppVersion();
  renderVersionPills(version);
  const channel = await window.electronAPI.getChannel();
  renderChannelBadge(channel);
  await runUpdateCheck(false);
}

// --- About tab: diagnostics + links ---
requireEl<HTMLButtonElement>("copy-sysinfo-btn").onclick = async () => {
  const btn = requireEl<HTMLButtonElement>("copy-sysinfo-btn");
  const label = btn.querySelector("span");
  const originalLabel = label?.textContent ?? "";
  const info = await window.electronAPI.getSystemInfo();
  const text = [
    `Multi Claude Desktop: v${info.appVersion}`,
    `Electron: ${info.electron}`,
    `Chromium: ${info.chromium}`,
    `OS: ${info.os}`,
  ].join("\n");

  const onCopied = () => {
    if (label) label.textContent = "Copied!";
    showToast("System info copied to clipboard");
    window.setTimeout(() => {
      if (label) label.textContent = originalLabel;
    }, 2000);
  };

  try {
    await navigator.clipboard.writeText(text);
    onCopied();
  } catch {
    // clipboard API can be unavailable - fall back to a temporary textarea
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } catch {
      /* restricted sandbox - nothing more we can do */
    }
    document.body.removeChild(ta);
    onCopied();
  }
};

requireEl<HTMLButtonElement>("open-data-folder-btn").onclick = () =>
  window.electronAPI.openDataFolder();

requireEl<HTMLButtonElement>("github-btn").onclick = () =>
  window.electronAPI.openExternal("https://github.com/Maxumi-IX/multi-claude");

requireEl<HTMLButtonElement>("report-issue-btn").onclick = () =>
  window.electronAPI.openExternal(
    "https://github.com/Maxumi-IX/multi-claude/issues/new",
  );

requireEl<HTMLButtonElement>("check-updates-btn").onclick = () =>
  void runUpdateCheck(true);

// one shared tooltip element + delegated listeners for every [data-tip]
// anchor (defined in tooltip.ts, loaded just before this script)
initTooltips();

resetProfileForm();
const settingsReady = loadAppSettings();
void applyUnsupportedToggles();
loadProfiles();
// the update check reads appSettings (dismissed version, channel), so make
// sure the preferences are loaded before it runs
void settingsReady.then(() => initVersionAndUpdates());
