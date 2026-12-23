/**
 * The window's DOM: handles to the elements of app/index.html, and small helpers shared by the
 * app's modules (an element with text, the toast).
 */

export function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing #${id}`);
  return e as T;
}

export const ui = {
  fileInput: el<HTMLInputElement>("file-input"),
  body: el("body"),
  editorPane: el("editor-pane"),
  editorHost: el("editor"),
  canvas: el("canvas"),
  stage: el("stage"),
  routineTabs: el("routine-tabs"),
  stView: el("st-view"),
  staleBadge: el("stale-badge"),
  welcome: el("welcome"),
  broken: el("broken"),
  brokenTitle: el("broken-title"),
  brokenDetail: el("broken-detail"),
  zoomReset: el<HTMLButtonElement>("zoom-reset"),
  tagsToggle: el<HTMLButtonElement>("tags-toggle"),
  tagsPane: el("tags-pane"),
  splitEditor: el("split-editor"),
  splitTags: el("split-tags"),
  splitProblems: el("split-problems"),
  fileInfo: el("file-info"),
  fileDot: el("file-dot"),
  fileDirty: el("file-dirty"),
  fileName: el("file-name"),
  fileRoutine: el("file-routine"),
  exportBtn: el<HTMLButtonElement>("export-btn"),
  simBtn: el<HTMLButtonElement>("sim-btn"),
  simBar: el("sim-bar"),
  simPlay: el<HTMLButtonElement>("sim-play"),
  simSpeed: el<HTMLSelectElement>("sim-speed"),
  simScan: el<HTMLSelectElement>("sim-scan"),
  simClock: el("sim-clock"),
  liveTags: el("live-tags"),
  traceBtn: el<HTMLButtonElement>("trace-btn"),
  traceList: el("trace-list"),
  testsBtn: el<HTMLButtonElement>("tests-btn"),
  testList: el("test-list"),
  tagCount: el("tag-count"),
  tagsEmpty: el("tags-empty"),
  tagTable: el<HTMLTableElement>("tag-table"),
  tagBody: el("tag-body"),
  tagsTabs: el("tags-tabs"),
  tabTags: el<HTMLButtonElement>("tab-tags"),
  tabXref: el<HTMLButtonElement>("tab-xref"),
  xref: el("xref"),
  problems: el("problems"),
  problemsToggle: el<HTMLButtonElement>("problems-toggle"),
  problemsCopy: el<HTMLButtonElement>("problems-copy"),
  problemList: el("problem-list"),
  problemCount: el("problem-count"),
  statusFile: el("status-file"),
  statusCounts: el("status-counts"),
  statusRoutines: el("status-routines"),
  statusRoutine: el("status-routine"),
  statusProblems: el("status-problems"),
  statusCursor: el("status-cursor"),
  watchBanner: el("watch-banner"),
  watchName: el("watch-name"),
  watchItem: el("watch-item"),
  offlineItem: el("offline-item"),
  offlineSep: el("offline-sep"),
  reloadItem: el("reload-item"),
  confirm: el<HTMLDialogElement>("confirm"),
  confirmText: el("confirm-text"),
  renameDlg: el<HTMLDialogElement>("rename-dlg"),
  renameTitle: el("rename-title"),
  renameInput: el<HTMLInputElement>("rename-input"),
  renameInfo: el("rename-info"),
  renameNotes: el("rename-notes"),
  renameTagHint: el("rename-tag-hint"),
  renameGo: el<HTMLButtonElement>("rename-go"),
  draftBanner: el("draft-banner"),
  draftText: el("draft-text"),
  draftRestore: el<HTMLButtonElement>("draft-restore"),
  draftDiscard: el<HTMLButtonElement>("draft-discard"),
  draftLater: el<HTMLButtonElement>("draft-later"),
  dropOverlay: el("drop-overlay"),
  toast: el("toast"),
  tidyInput: el<HTMLInputElement>("tidy-input"),
  tidy: el<HTMLDialogElement>("tidy"),
  tidyFile: el("tidy-file"),
  tidyBody: el("tidy-body"),
  tidyBefore: el("tidy-before"),
  tidyAfter: el("tidy-after"),
  tidyBeforeSub: el("tidy-before-sub"),
  tidyAfterSub: el("tidy-after-sub"),
  tidyNote: el("tidy-note"),
  tidySave: el<HTMLButtonElement>("tidy-save"),
  importInput: el<HTMLInputElement>("import-input"),
  imp: el<HTMLDialogElement>("imp"),
  impFile: el("imp-file"),
  impProgramWrap: el("imp-program-wrap"),
  impProgram: el<HTMLSelectElement>("imp-program"),
  impMoveWrap: el("imp-move-wrap"),
  impMove: el<HTMLInputElement>("imp-move"),
  impMoveText: el("imp-move-text"),
  impBody: el("imp-body"),
  impStudio: el("imp-studio"),
  impStudioSub: el("imp-studio-sub"),
  impCode: el("imp-code"),
  impCodeSub: el("imp-code-sub"),
  impNotesTitle: el("imp-notes-title"),
  impNotes: el("imp-notes"),
  impNote: el("imp-note"),
  impOpen: el<HTMLButtonElement>("imp-open"),
  diagramArea: el("diagram-area"),
  canvasWrap: el("diagram-area").parentElement!,
  overview: el("overview"),
  overviewMap: el("overview-map"),
  overviewFrame: el("overview-frame"),
  overviewHide: el("overview-hide"),
  overviewShow: el("overview-show"),
  search: el("diagram-search"),
  searchInput: el<HTMLInputElement>("search-input"),
  searchCount: el("search-count"),
  printDlg: el<HTMLDialogElement>("print-dlg"),
  printView: el("print-view"),
};

/** An element with text (and a class). */
export function cell(tag: string, text: string, className?: string): HTMLElement {
  const e = document.createElement(tag);
  e.textContent = text;
  if (className) e.className = className;
  return e;
}

let toastTimer: number | undefined;
/** A short message at the bottom of the window. */
export function toast(message: string, kind: "info" | "error" = "info", ms = 3200): void {
  ui.toast.textContent = message;
  ui.toast.className = `toast show ${kind}`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (ui.toast.className = "toast"), ms);
}
