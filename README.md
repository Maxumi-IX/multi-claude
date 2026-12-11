<div align="center">

<img src="./public/app-icon.png" width="80" height="80" alt="Multi-Claude icon">

# Multi-Claude (Tauri Alpha)

A desktop wrapper for [Claude.ai](https://claude.ai) with multiple separate profiles, rewritten in Rust.

[![License](https://img.shields.io/github/license/Maxumi-IX/multi-claude?color=f0f0f0&labelColor=555555)](LICENSE)
[![Stars](https://img.shields.io/github/stars/Maxumi-IX/multi-claude?style=flat&color=f0f0f0&labelColor=555555)](https://github.com/Maxumi-IX/multi-claude)

</div>

---

> [!WARNING]
> This is an alpha. Expect bugs and missing features.

> [!NOTE]
> Multi-Claude is an unofficial, open-source project. It is not affiliated with or endorsed by Anthropic.

## Features

- **Separate profiles:** each has its own login, cookies and data
- **Split view:** run two profiles side by side
- **Quick switcher:** change profile from the title bar
- **Auto-resume:** reopens your last profile or split view
- **Profile management:** create, edit, reorder, wipe and delete profiles
- **Backups:** encrypted `.mcbackup` export and import, compatible with the Electron version
- **Update check:** looks for new releases on GitHub

## Using Split View

1. Click the profile name in the title bar.
2. Click the split button (◫) next to a profile to open it on the right.
3. Drag the divider to resize.
4. Click the lit split button, or ✕ on a view, to close it.

## Tech Stack

| Layer    | Technology                           |
| -------- | ------------------------------------ |
| Backend  | [Tauri v2](https://tauri.app/), Rust |
| Frontend | HTML, CSS, TypeScript                |

## License

[MIT](LICENSE) &copy; [Maxumi-IX](https://github.com/Maxumi-IX)
