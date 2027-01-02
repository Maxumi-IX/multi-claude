// App-wide tooltip system: one shared element (#app-tooltip, a manual
// popover so it always sits in the top layer above modals) plus one set of
// delegated listeners. Any element opts in with data-tip="text" and,
// optionally, data-keys="mod+b" (shortcut hint) and data-tip-side="top|bottom|left|right".
// Never combine with a native title attribute (double tooltip), and icon-only
// buttons still need an aria-label - the tooltip is a visual aid, not the
// accessible name.
//
// NOTE: the renderer compiles with tsconfig "module": "none" (plain <script>,
// no CommonJS), so this file has no import/export - like renderer.ts and
// global.d.ts it shares the global scope, and index.html loads tooltip.js
// before renderer.js, which calls initTooltips() once at startup.

type Side = "top" | "bottom" | "left" | "right";

const GAP = 6;
const MARGIN = 8;
const DELAY = 400;
const WARM_WINDOW = 300;
const OPPOSITE: Record<Side, Side> = { top: "bottom", bottom: "top", left: "right", right: "left" };

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

let tip: HTMLElement;
let current: HTMLElement | null = null;
let timer: number | undefined;
let lastHidden = 0;

function formatKeys(spec: string): string {
  const parts = spec.toLowerCase().split("+").map((k) => {
    switch (k) {
      case "mod": return isMac ? "⌘" : "Ctrl";
      case "shift": return isMac ? "⇧" : "Shift";
      case "alt": return isMac ? "⌥" : "Alt";
      case "ctrl": return isMac ? "⌃" : "Ctrl";
      default: return k.length === 1 ? k.toUpperCase() : k[0].toUpperCase() + k.slice(1);
    }
  });
  return isMac ? parts.join("") : parts.join("+");
}

function position(anchor: HTMLElement, preferred: Side): void {
  const a = anchor.getBoundingClientRect();
  const t = tip.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const fits: Record<Side, boolean> = {
    bottom: a.bottom + GAP + t.height + MARGIN <= vh,
    top: a.top - GAP - t.height - MARGIN >= 0,
    right: a.right + GAP + t.width + MARGIN <= vw,
    left: a.left - GAP - t.width - MARGIN >= 0,
  };
  const side: Side = fits[preferred] || !fits[OPPOSITE[preferred]] ? preferred : OPPOSITE[preferred];

  let x: number;
  let y: number;
  if (side === "bottom" || side === "top") {
    x = a.left + a.width / 2 - t.width / 2;
    y = side === "bottom" ? a.bottom + GAP : a.top - GAP - t.height;
  } else {
    y = a.top + a.height / 2 - t.height / 2;
    x = side === "right" ? a.right + GAP : a.left - GAP - t.width;
  }
  x = Math.min(Math.max(x, MARGIN), vw - t.width - MARGIN);
  y = Math.min(Math.max(y, MARGIN), vh - t.height - MARGIN);

  tip.style.left = `${Math.round(x)}px`;
  tip.style.top = `${Math.round(y)}px`;
}

function show(anchor: HTMLElement): void {
  const text = anchor.dataset.tip;
  if (!text) return;

  // textContent only, never innerHTML - data-tip is plain text
  tip.replaceChildren(document.createTextNode(text));
  const keys = anchor.dataset.keys;
  if (keys) {
    const kbd = document.createElement("kbd");
    kbd.textContent = formatKeys(keys);
    tip.append(kbd);
  }

  // park it at the origin so getBoundingClientRect in position() measures the
  // final size at a known spot, then place it for real
  tip.style.left = "0px";
  tip.style.top = "0px";
  if (!tip.matches(":popover-open")) tip.showPopover();
  position(anchor, (anchor.dataset.tipSide as Side | undefined) ?? "bottom");

  // link it for screen readers, unless the anchor already carries the same
  // text as its aria-label (that would announce it twice)
  if (text !== anchor.getAttribute("aria-label")) {
    anchor.setAttribute("aria-describedby", tip.id);
  }
  current = anchor;
}

function hide(): void {
  window.clearTimeout(timer);
  timer = undefined;
  if (current) {
    current.removeAttribute("aria-describedby");
    current = null;
  }
  if (tip.matches(":popover-open")) {
    tip.hidePopover();
    lastHidden = Date.now();
  }
}

function schedule(anchor: HTMLElement): void {
  if (anchor === current) return;
  hide();
  // sweeping across a toolbar: if something was hidden a moment ago, show now
  const delay = Date.now() - lastHidden < WARM_WINDOW ? 0 : DELAY;
  if (delay === 0) {
    show(anchor);
  } else {
    timer = window.setTimeout(() => show(anchor), delay);
  }
}

const findAnchor = (el: EventTarget | null): HTMLElement | null =>
  el instanceof Element ? el.closest<HTMLElement>("[data-tip]") : null;

function initTooltips(): void {
  tip = document.createElement("div");
  tip.id = "app-tooltip";
  tip.className = "tooltip";
  tip.setAttribute("role", "tooltip");
  tip.setAttribute("popover", "manual");
  document.body.append(tip);

  document.addEventListener("pointerover", (e) => {
    if (e.pointerType === "touch") return;
    const anchor = findAnchor(e.target);
    if (anchor) schedule(anchor);
  });

  document.addEventListener("pointerout", (e) => {
    const anchor = findAnchor(e.target);
    if (anchor && anchor !== findAnchor(e.relatedTarget)) hide();
  });

  // keyboard focus shows the tooltip too, but only for real focus (Tab),
  // never for programmatic/click focus - same delay logic as hover
  document.addEventListener("focusin", (e) => {
    const anchor = findAnchor(e.target);
    if (anchor && anchor.matches(":focus-visible")) schedule(anchor);
  });

  document.addEventListener("focusout", hide);
  document.addEventListener("pointerdown", hide, true);
  document.addEventListener("scroll", hide, true);
  window.addEventListener("blur", hide);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hide();
  });

  // Anchors can vanish while their tooltip is showing (list re-renders wipe
  // innerHTML) without ever firing pointerout - drop the tooltip then.
  new MutationObserver(() => {
    if (current && !current.isConnected) hide();
  }).observe(document.body, { childList: true, subtree: true });
}