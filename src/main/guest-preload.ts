// Guest preload attached to every <webview> pane (see mountIn() in
// src/renderer/renderer.ts). Clicks inside a guest page never bubble to the
// host page, so the host can't tell which pane the user clicked in. This
// listens for mousedown in the CAPTURE phase - it runs before the embedded
// site's own handlers and is unaffected by their stopPropagation() - and
// pings the host's <webview> element, which surfaces it as an "ipc-message"
// event the renderer turns into a pane selection. Passive because we never
// preventDefault: the click must still reach the page normally.
import { ipcRenderer } from "electron";

window.addEventListener(
  "mousedown",
  () => {
    ipcRenderer.sendToHost("pane-clicked");
  },
  { capture: true, passive: true },
);