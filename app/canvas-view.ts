/**
 * The diagram canvas: zoom (buttons, Ctrl+wheel, keys), fit to the window or its width, panning
 * by drag, and the overview map (Phase 4c) of the whole chart in a corner when it doesn't fit.
 * The pure geometry is app/state.ts (zoom steps) and app/overview.ts (the map).
 */
import { el, ui } from "./dom.js";
import { clampScroll, dragScroll, overviewGeometry, overviewMax, scrollToPoint } from "./overview.js";
import { clampZoom, fitZoom, formatZoom, wheelZoom, zoomIn, zoomOut } from "./state.js";

/** What the canvas needs from the window. */
export interface CanvasHost {
  /** A chart is open. */
  hasDoc(): boolean;
  /** The drawing is a ladder routine (fitted by width, at most 100 %). */
  isLadder(): boolean;
  /** View → Overview map. */
  overviewOn(): boolean;
  setOverviewOn(on: boolean): void;
  /** A click (not a drag) on the canvas. */
  click(target: EventTarget | null, shift: boolean): void;
}

let host: CanvasHost;
let zoom = 1;
let svgSize = { width: 0, height: 0 };

/** The zoom now (1 = 100 %). */
export const currentZoom = (): number => zoom;

/**
 * A new drawing was placed in the stage: its size is taken, the map gets a copy, then it is
 * fitted (`fit`) or drawn at the zoom it had.
 */
export function placed(svg: SVGSVGElement, svgText: string, fit: boolean): void {
  svgSize = { width: Number(svg.getAttribute("width")) || 1, height: Number(svg.getAttribute("height")) || 1 };
  setOverviewSvg(svgText);
  if (fit) requestAnimationFrame(() => fitToWindow());
  else setZoom(zoom);
}

/** Sets the zoom, keeping the diagram point under (clientX, clientY) in place. */
export function setZoom(z: number, anchor?: { x: number; y: number }): void {
  const next = clampZoom(z);
  const svg = ui.stage.querySelector("svg");
  ui.zoomReset.textContent = formatZoom(next);
  ui.zoomReset.setAttribute("aria-label", `Zoom ${formatZoom(next)}, reset to 100 %`);
  if (!svg) {
    zoom = next;
    return;
  }
  const c = ui.canvas.getBoundingClientRect();
  const a = anchor ?? { x: c.left + c.width / 2, y: c.top + c.height / 2 };
  const before = svg.getBoundingClientRect();
  const px = (a.x - before.left) / zoom;
  const py = (a.y - before.top) / zoom;
  zoom = next;
  svg.setAttribute("width", String(Math.round(svgSize.width * zoom)));
  svg.setAttribute("height", String(Math.round(svgSize.height * zoom)));
  const after = svg.getBoundingClientRect();
  ui.canvas.scrollLeft += after.left + px * zoom - a.x;
  ui.canvas.scrollTop += after.top + py * zoom - a.y;
  scheduleOverview();
}

export function fitToWindow(): void {
  if (!ui.stage.querySelector("svg")) return;
  const c = ui.canvas.getBoundingClientRect();
  if (c.width === 0 || c.height === 0) return;
  // a ladder is read top to bottom: fit its width (at most 100 %) and scroll
  const ladder = host.isLadder();
  const height = ladder ? Number.MAX_SAFE_INTEGER : c.height;
  setZoom(Math.min(ladder ? 1 : Infinity, fitZoom(svgSize, { width: c.width, height }, 24)));
  ui.canvas.scrollTo({ left: 0, top: 0 });
}

/** Fit width (a tall chart): the diagram as wide as the window, read by scrolling down. */
export function fitToWidth(): void {
  if (!ui.stage.querySelector("svg")) return;
  const c = ui.canvas.getBoundingClientRect();
  if (c.width === 0) return;
  const top = ui.canvas.scrollTop / Math.max(1, ui.canvas.scrollHeight);
  setZoom(fitZoom(svgSize, { width: c.width, height: Number.MAX_SAFE_INTEGER }, 24));
  // stay at the same place in the chart, from the left edge
  ui.canvas.scrollTo({ left: 0, top: top * ui.canvas.scrollHeight });
}

// ---- overview map ----------------------------------------------------------------------------

/** Thumbnail pixels per canvas pixel, from the last update. */
let overviewScale = 1;
let overviewFrame: number | undefined;

export function setOverviewSvg(svgText: string): void {
  if (!svgText) {
    ui.overviewMap.replaceChildren();
    ui.overview.hidden = true;
    return;
  }
  ui.overviewMap.innerHTML = svgText;
  const mini = ui.overviewMap.querySelector("svg");
  mini?.removeAttribute("role");
  mini?.setAttribute("aria-hidden", "true");
  mini?.setAttribute("focusable", "false");
}

export function scheduleOverview(): void {
  if (overviewFrame !== undefined) return;
  overviewFrame = requestAnimationFrame(() => {
    overviewFrame = undefined;
    updateOverview();
  });
}

function updateOverview(): void {
  const c = ui.canvas;
  const svg = ui.stage.querySelector("svg");
  const mini = ui.overviewMap.querySelector("svg");
  const room = (px: number): void => {
    // room under the diagram as tall as the map, so what the map covers can be scrolled clear of it
    const want = px ? `${px}px` : "";
    if (ui.stage.style.paddingBottom !== want) ui.stage.style.paddingBottom = want;
  };
  if (!host.hasDoc() || !svg || !mini || c.hidden || c.clientWidth === 0) {
    ui.overview.hidden = true;
    ui.overviewShow.hidden = true;
    room(0);
    return;
  }
  const content = { width: c.scrollWidth, height: c.scrollHeight };
  const box = { width: c.clientWidth, height: c.clientHeight };
  const g = overviewGeometry(content, box, { x: c.scrollLeft, y: c.scrollTop }, overviewMax(box));
  const on = host.overviewOn();
  const shown = on && g.needed;
  ui.overview.hidden = !shown;
  // the map turned off while the diagram doesn't fit: a small button brings it back
  ui.overviewShow.hidden = on || !g.needed;
  ui.overviewShow.style.right = `${12 + (c.offsetWidth - c.clientWidth)}px`;
  ui.overviewShow.style.bottom = `${12 + (c.offsetHeight - c.clientHeight)}px`;
  if (!shown) {
    room(0);
    return;
  }
  room(g.height + 36);
  overviewScale = g.scale;
  // Keep clear of the canvas scroll bars.
  ui.overview.style.right = `${12 + (c.offsetWidth - c.clientWidth)}px`;
  ui.overview.style.bottom = `${12 + (c.offsetHeight - c.clientHeight)}px`;
  ui.overview.style.width = `${g.width}px`;
  ui.overview.style.height = `${g.height}px`;
  const cr = c.getBoundingClientRect();
  const sr = svg.getBoundingClientRect();
  mini.style.left = `${(sr.left - cr.left + c.scrollLeft) * g.scale}px`;
  mini.style.top = `${(sr.top - cr.top + c.scrollTop) * g.scale}px`;
  mini.setAttribute("width", String(Math.max(1, sr.width * g.scale)));
  mini.setAttribute("height", String(Math.max(1, sr.height * g.scale)));
  const f = ui.overviewFrame.style;
  f.left = `${g.frame.x}px`;
  f.top = `${g.frame.y}px`;
  f.width = `${g.frame.width}px`;
  f.height = `${g.frame.height}px`;
}

const canvasBoxes = (): { content: { width: number; height: number }; box: { width: number; height: number } } => ({
  content: { width: ui.canvas.scrollWidth, height: ui.canvas.scrollHeight },
  box: { width: ui.canvas.clientWidth, height: ui.canvas.clientHeight },
});

/** The canvas's and the map's event handlers (once, at startup). */
export function installCanvasView(h: CanvasHost): void {
  host = h;

  // ---- zoom
  el("zoom-fit-width").addEventListener("click", fitToWidth);
  el("zoom-in").addEventListener("click", () => setZoom(zoomIn(zoom)));
  el("zoom-out").addEventListener("click", () => setZoom(zoomOut(zoom)));
  ui.zoomReset.addEventListener("click", () => setZoom(1));
  el("zoom-fit").addEventListener("click", fitToWindow);
  ui.canvas.addEventListener(
    "wheel",
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return; // plain wheel scrolls (native)
      e.preventDefault();
      const delta = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      setZoom(wheelZoom(zoom, delta), { x: e.clientX, y: e.clientY });
    },
    { passive: false },
  );
  ui.canvas.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "+" || e.key === "=") setZoom(zoomIn(zoom));
    else if (e.key === "-" || e.key === "_") setZoom(zoomOut(zoom));
    else if (e.key === "0") fitToWindow();
    else if (e.key === "w" || e.key === "W") fitToWidth();
    else return;
    e.preventDefault();
  });

  // ---- pan by drag; a click without a drag goes to the host
  let drag: { x: number; y: number; left: number; top: number; id: number; target: EventTarget | null; moved: boolean } | undefined;
  ui.canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, left: ui.canvas.scrollLeft, top: ui.canvas.scrollTop, id: e.pointerId, target: e.target, moved: false };
    if (e.pointerType !== "touch") ui.canvas.setPointerCapture(e.pointerId); // touch pans natively
  });
  ui.canvas.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 4) return;
    drag.moved = true;
    if (e.pointerType === "touch") return;
    ui.canvas.classList.add("dragging");
    ui.canvas.scrollLeft = drag.left - (e.clientX - drag.x);
    ui.canvas.scrollTop = drag.top - (e.clientY - drag.y);
  });
  ui.canvas.addEventListener("pointerup", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = undefined;
    ui.canvas.classList.remove("dragging");
    if (!d.moved) host.click(d.target, e.shiftKey);
  });
  ui.canvas.addEventListener("pointercancel", () => {
    drag = undefined;
    ui.canvas.classList.remove("dragging");
  });

  // ---- overview map
  ui.overviewHide.addEventListener("pointerdown", (e) => e.stopPropagation());
  ui.overviewHide.addEventListener("click", () => {
    host.setOverviewOn(false);
    scheduleOverview();
  });
  ui.overviewShow.addEventListener("click", () => {
    host.setOverviewOn(true);
    scheduleOverview();
  });
  ui.canvas.addEventListener("scroll", scheduleOverview, { passive: true });
  new ResizeObserver(scheduleOverview).observe(ui.canvas);

  let overviewDrag: { x: number; y: number; scroll: { x: number; y: number }; id: number } | undefined;
  ui.overview.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const r = ui.overview.getBoundingClientRect();
    const p = { x: e.clientX - r.left, y: e.clientY - r.top };
    const f = ui.overviewFrame.getBoundingClientRect();
    const inFrame = e.clientX >= f.left && e.clientX <= f.right && e.clientY >= f.top && e.clientY <= f.bottom;
    const { content, box } = canvasBoxes();
    if (!inFrame) {
      // A click outside the frame: go there, and keep dragging from there.
      const to = scrollToPoint(p, overviewScale, content, box);
      ui.canvas.scrollTo({ left: to.x, top: to.y });
    }
    overviewDrag = { x: e.clientX, y: e.clientY, scroll: { x: ui.canvas.scrollLeft, y: ui.canvas.scrollTop }, id: e.pointerId };
    ui.overview.setPointerCapture(e.pointerId);
    ui.overview.classList.add("dragging");
  });
  ui.overview.addEventListener("pointermove", (e) => {
    if (!overviewDrag || e.pointerId !== overviewDrag.id) return;
    const { content, box } = canvasBoxes();
    const to = dragScroll(overviewDrag.scroll, { x: e.clientX - overviewDrag.x, y: e.clientY - overviewDrag.y }, overviewScale, content, box);
    ui.canvas.scrollTo({ left: to.x, top: to.y });
  });
  const endOverviewDrag = (): void => {
    overviewDrag = undefined;
    ui.overview.classList.remove("dragging");
  };
  ui.overview.addEventListener("pointerup", endOverviewDrag);
  ui.overview.addEventListener("pointercancel", endOverviewDrag);
  ui.overview.addEventListener(
    "wheel",
    (e) => {
      // The wheel over the map scrolls the diagram, as over the canvas.
      if (e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      const { content, box } = canvasBoxes();
      const to = clampScroll({ x: ui.canvas.scrollLeft + e.deltaX, y: ui.canvas.scrollTop + e.deltaY }, content, box);
      ui.canvas.scrollTo({ left: to.x, top: to.y });
    },
    { passive: false },
  );
}
