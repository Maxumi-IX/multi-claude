<div align="center">

<img src="./public/app-icon.png" width="80" height="80" alt="Conclave Logo">

# Conclave

A clean, native-feeling desktop wrapper for [Claude.ai](https://claude.ai), [ChatGPT](https://chatgpt.com) and [Gemini](https://gemini.google.com) that lets you run multiple isolated profiles side by side.

[![License](https://img.shields.io/github/license/Maxumi-IX/Conclave?color=f0f0f0&labelColor=555555)](LICENSE)
[![Stars](https://img.shields.io/github/stars/Maxumi-IX/Conclave?style=flat&color=f0f0f0&labelColor=555555)](https://github.com/Maxumi-IX/Conclave)

</div>

---

> [!NOTE]
> Conclave is an unofficial, open-source project. It is not affiliated with, endorsed by, or associated with Anthropic, OpenAI or Google. It is simply a community-built web wrapper designed to make account management easier.

## Why Conclave?

While the official apps are great, none of them support multiple profiles. If you juggle different accounts (like one for work and one for personal projects), you usually have to constantly log in and out or use entirely different browsers.

**Conclave** wraps the web apps in a custom interface — keeping your workspaces separate without the browser clutter.

- **Zero login headaches** — put your work and personal accounts in a pane in two clicks
- **Fully sandboxed** — uses isolated session partitions so your cookies and data never mix
- **Native feel** — a clean sidebar layout with light and dark themes

## Features

### Workspace

- **Up to three panes:** Run up to three views side by side, each with its own profile. Drag the dividers to resize them. The same profile can be open in more than one pane. See [Using Panes](#using-panes).
- **Claude, ChatGPT and Gemini:** Switch the active pane between providers from the sidebar. Each profile keeps its own login for each.
- **Collapsible sidebar:** Shrink it to icons only with the toggle button or `Ctrl+B`.
- **Auto-Resume:** Your panes, and the provider each one was showing, are restored on the next launch.

### Profiles

- **Isolated sessions:** Every profile operates independently. Logging out of one doesn't affect the others.
- **Profile management:** Create, edit, reorder (drag the grip) and delete profiles. Any profile can be deleted, including Default, as long as one is left.
- **Avatars and display emails:** Give each profile a picture and an optional reference email, which is never synced with Claude.
- **Encrypted sync:** Export all profiles and their logins to a password-encrypted file (AES-256-GCM), then import it on another device.

### Customisation

- **Themes:** Light, dark, or follow the system.
- **Preferences:** Show or hide display emails, launch on startup (not available on Linux), and toggle hardware acceleration.

### Updates and diagnostics

- **Update checks:** The app checks GitHub on launch, or on demand from **Settings > About**. Windows installs and AppImages can update in-app; `.deb` / pacman installs are sent to the releases page.
- **Stable and Beta channels:** Opt in to pre-release builds, and swap back when a newer stable release ships. Dismissed updates stay quiet for that version only, and every channel shares the same data folder, so switching never costs you a profile.
- **Diagnostics:** Copy system info for bug reports, or open the app's data folder.

## Using Panes

1. Click one of the three slots under **Panes** in the sidebar and pick a profile.
2. Click inside a pane to make it active, then pick a provider (**Claude**, **ChatGPT** or **Gemini**) under **Providers**.
3. Drag the dividers to resize.
4. Close a pane with the ✕ on its corner tab or sidebar slot, or choose **None** in the slot picker. The panes to its right move left.

## Screenshots

|                  Panes                  |                       Profiles                        |
| :-------------------------------------: | :---------------------------------------------------: |
|      ![Panes](screenshot/Main.webp)     |         ![Profiles](screenshot/Profiles.webp)         |
|                **Sync**                 |                   **Customisation**                   |
|      ![Sync](screenshot/Sync.webp)      |    ![Customisation](screenshot/Customisation.webp)    |

## Getting Started

### Download

Grab the latest release for your platform from [**Releases**](https://github.com/Maxumi-IX/Conclave/releases):

| Platform | File              |
| -------- | ----------------- |
| Windows  | `.exe` installer  |
| Debian   | `.deb` package    |
| Arch     | `.pacman` package |
| AppImage | `.AppImage`       |

### First Launch

1. Open the app (it will load a "Default" profile).
2. Log into your primary account.
3. Click **Profiles** at the bottom of the sidebar, choose **Add New**, and create a second profile (e.g., "Work").
4. Log into your secondary account.

Coming from **Multi Claude**? Your old profiles, logins and settings are picked up automatically on first launch — nothing to import, and the old folder is left untouched.

## Tech Stack

| Layer     | Technology                                                                    |
| --------- | ----------------------------------------------------------------------------- |
| Backend   | [Electron](https://www.electronjs.org/) (Node.js, TypeScript)                 |
| Frontend  | HTML, CSS, TypeScript                                                         |
| Packaging | [electron-builder](https://www.electron.build/) (NSIS, deb, pacman, AppImage) |

## License

[MIT](LICENSE) &copy; [Maxumi-IX](https://github.com/Maxumi-IX)
