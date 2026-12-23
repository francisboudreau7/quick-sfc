/**
 * QuickSFC window (Phase 3: live coding). Editor | diagram | Tags, Problems at the bottom.
 * The chart is recompiled ~150 ms after typing stops; on errors the last valid diagram
 * stays, dimmed. Plain DOM plus CodeMirror (app/editor.ts). The markup lives in
 * app/index.html; the pure logic in app/{state,problems,format,highlight,complete,nav,
 * dirty,drafts,rename,splitter,watch,tidy,taguse,overview,search,snippets,print}.ts.
 */
import { compile, exportL5X, routineName, type CompiledRoutine, type CompileResult } from "../src/compile.js";
import type { Layout } from "../src/layout/index.js";
import { allSteps, key, programStepNames, sfcCharts } from "../src/model/ast.js";
import type { Diagnostic } from "../src/model/diagnostics.js";
import type { Graph } from "../src/model/graph.js";
import { renderSvg, type SimDraw } from "../src/render/svg.js";
import { ladderRoutineSvg } from "../src/render/ladder.js";
import type { TagInfo } from "../src/model/graph.js";
import type { CompletionInfo } from "./complete.js";
import {
  isDirty,
  markSaved,
  needsDiscardConfirm,
  newFileState,
  openedFileState,
  qsfcFileName,
  saveRoute,
  STARTER,
  windowTitle,
  type FileState,
} from "./dirty.js";
import { createEditor, setStructureColumnDefault } from "./editor.js";
import { chartCounts, DEFAULT_TAG_SORT, nextTagSort, plural, sortTags, usesTitle, type TagSort, type TagSortKey } from "./format.js";
import { definitionAt, elementAtLine, pickElement, sourceOfElement } from "./nav.js";
import {
  callTree,
  findRoutine,
  notCalledText,
  programName,
  routineAtLine,
  routineSummary,
  stLinesText,
  treeLines,
} from "./routines.js";
import { countProblems, orderProblems, problemKey, problemLocation, problemsText, problemTag, problemTarget } from "./problems.js";
import {
  dragFraction,
  dragProblems,
  dragTags,
  gridColumns,
  keyDelta,
  loadLayout,
  MIN_PANE,
  NARROW,
  saveLayout,
} from "./splitter.js";
import {
  l5xFileName,
  loadViewOptions,
  looksLikeChart,
  saveViewOptions,
  stripBom,
  svgFileName,
  type Syntax,
  type Theme,
  type ViewOptions,
} from "./state.js";
import { currentZoom, installCanvasView, placed, scheduleOverview, setOverviewSvg } from "./canvas-view.js";
import { DEFAULT_PRINT, type PrintOptions } from "./print.js";
import { buildPrintView, clearPrintView, installPrint, printCmd } from "./print-dialog.js";
import { cycleIndex, matchLabel, searchDiagram, type DiagramMatch } from "./search.js";
import { LONG_LINK, PUBLISHED_APP, chartFromLink, chartLink } from "./share.js";
import { nextUse, routinesUsing, splitOnName, tagElements, useIndex } from "./taguse.js";
import { XREF_FILTERS, type XrefFilter, crossReference, passes, routinesText } from "./xref.js";
import { cardsNeeded } from "../src/model/modules.js";
import type { Span } from "../src/model/diagnostics.js";
import { looksLikeL5X } from "./tidy.js";
import { EXAMPLES, findExample } from "./examples.js";
import { createHelp } from "./help/view.js";
import { Simulator } from "../src/sim/index.js";
import { simDraw } from "./sim.js";
import { hideMenu, installMenuBar, menuIsOpen } from "./menubar.js";
import { currentSim, hideTrace, installSimPanel, renderSim, simClick, simRevision, simRoutineShown, simulateTest, startSim, stopSim, syncTraceShown } from "./sim-panel.js";
import { shouldApplyText, Watcher } from "./watch.js";
import { DraftKeeper, draftTime, LiveTabs, PING_WAIT, removeDraft, type Draft } from "./drafts.js";
import { installTestsPanel, testsCompiled } from "./tests-panel.js";
import { installRenameDialog, openRename } from "./rename-dialog.js";
import { cell, el, toast, ui } from "./dom.js";
import { canPickOpen, canPickSave, download, fsWindow, PICKER_TYPES, writeHandle, type FileHandle } from "./files.js";
import { openTidy, tidyCmd, tidyDebug, installTidyDialog } from "./tidy-dialog.js";
import { acceptImport, chooseImportProgram, importCmd, importDebugState, installImportDialog, openImport } from "./import-dialog.js";

/** Inlined at build time (scripts/build-app.ts): docs/cheatsheet.html and the package version. */
declare const QSFC_CHEATSHEET: string;
declare const QSFC_VERSION: string;
declare const QSFC_BUILT: string;

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

interface Doc {
  file: FileState;
  /** Text the chart started from (to know when a new chart becomes dirty). */
  initial: string;
  handle: FileHandle | undefined;
}

const storage = (): Storage | undefined => window.localStorage;
const view: ViewOptions = loadViewOptions(storage);
const layout = loadLayout(storage);
let doc: Doc | undefined;
/** Result of the latest compile of the editor text. */
let result: CompileResult | undefined;
let diagnostics: Diagnostic[] = [];
let exportable = false;
/** A diagram of one SFC routine. */
interface Diagram {
  graph: Graph;
  layout: Layout;
  name: string;
}
/**
 * Last valid diagram of each SFC routine (by routine name, case-insensitive), and of each
 * routine position (used when a routine was renamed since): they stay when the text gets errors.
 */
const lastGood = new Map<string, Diagram>();
let lastGoodByIndex: Array<Diagram | undefined> = [];
/** The diagram in the stage now, the routine position it belongs to, and the view options it was drawn with. */
let drawn: { diagram: Diagram; index: number; key: string } | undefined;
/** The ladder routine in the pane (Phase 5b): its position and the SVG drawn. */
let ladderDrawn: { index: number; svg: string } | undefined;
/** SVG text in the stage now: an edit that does not change the drawing skips the DOM update. */
let drawnSvg = "";
let selectedProblem: string | undefined;
let tagSort: TagSort = DEFAULT_TAG_SORT;
/** The tag picked in the Tags sidebar (lower case): its uses light up in the diagram. */
let selectedTag: string | undefined;
/** The Tags panel's view (6e): the list, or the cross reference. */
let tagsView: "list" | "xref" = "list";
/** Tags expanded in the cross reference (kept across recompiles). */
const xrefOpen = new Set<string>();
/** The cross reference's filter (6e). */
let xrefFilter: XrefFilter = "all";
let cursor = { line: 1, col: 1 };
let watching: { watcher: Watcher; name: string; first: boolean } | undefined;
let dirty = false;
/** The browser's storage for the drafts; undefined when it is blocked. */
const draftStore = (): Storage | undefined => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};
/** This tab, among those keeping a draft (app/drafts.ts). */
const tabId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
const keeper = new DraftKeeper({
  store: draftStore,
  id: tabId,
  now: () => Date.now(),
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (id) => window.clearTimeout(id as number),
  onFail: () => toast("The browser can't keep a draft of this file: save it often", "error", 6000),
});
/** Timings of the last compile (ms), for the status bar tooltip and measurements. */
const perf = { compile: 0, render: 0, total: 0, count: 0 };

// ---------------------------------------------------------------------------------------------
// Editor and the live compile loop
// ---------------------------------------------------------------------------------------------

installTidyDialog();
installImportDialog({
  ladderPreview: (source, name) => ladderPreview(source, name),
  async openAsNewFile(action, fileName, source) {
    if (!(await confirmDiscard(action))) return false;
    stopWatch(false);
    setDoc(newFileState(fileName), source, undefined, "");
    editor.goTo(1, 1, true);
    return true;
  },
});

const COMPILE_DELAY = 150;
let compileTimer: number | undefined;
let cursorFrame: number | undefined;

const editor = createEditor(ui.editorHost, {
  onChange() {
    updateDirty();
    window.clearTimeout(compileTimer);
    compileTimer = window.setTimeout(runCompile, COMPILE_DELAY);
  },
  onCursor(line, col) {
    cursor = { line, col };
    if (cursorFrame === undefined) {
      cursorFrame = requestAnimationFrame(() => {
        cursorFrame = undefined;
        ui.statusCursor.textContent = doc ? `Ln ${cursor.line}, Col ${cursor.col}` : "";
        // The diagram follows the cursor: another routine's line switches the tab.
        if (doc && activeIndex() !== shownIndex) {
          renderDiagram(false);
          renderHeader();
          renderStatus();
          if (tagsView === "xref" && xrefFilter === "routine") renderTags();
        }
        highlightCursorElement(true);
      });
    }
  },
  completionInfo,
  definition(lineText, pos) {
    const r = result;
    if (!r) return undefined;
    const steps = sfcCharts(r.program).flatMap(allSteps).map((s) => ({ name: s.name.text, line: s.name.span.line, col: s.name.span.col }));
    return definitionAt(lineText, pos, { routines: r.routines.map((x) => ({ name: x.name, line: x.lines.from })), steps });
  },
  rename: (line, col) => openRename({ line, col }),
});

installRenameDialog({
  file() {
    flushCompile();
    return doc && result ? { result, source: editor.getText(), fileName: doc.file.name } : undefined;
  },
  locked: () => (currentSim() ? "Stop the simulation to rename" : watching ? "Read-only while watching: rename in your editor" : undefined),
  apply(lines, from, to) {
    editor.changeLines(lines);
    // the picked and expanded tags keep their state under the new name
    if (selectedTag === key(from)) selectedTag = key(to);
    if (xrefOpen.delete(key(from))) xrefOpen.add(key(to));
    runCompile(false);
  },
  closed: () => editor.focus(),
});

function completionInfo(): CompletionInfo {
  return completionFor(result);
}

/** Completion data of a compile result (the editor's, or a Help playground's). */
function completionFor(r: CompileResult | undefined): CompletionInfo {
  if (!r) return { steps: [], tags: [] };
  // Step names are shared by the whole file (SPEC §4.5): offer the steps of every SFC routine.
  const steps = sfcCharts(r.program).flatMap(allSteps).map((s) => {
    const o: { name: string; presetMs?: number; description?: string; initial: boolean } = { name: s.name.text, initial: s.initial };
    if (s.presetMs !== undefined) o.presetMs = s.presetMs;
    if (s.description !== undefined) o.description = s.description;
    return o;
  });
  const routines = r.routines.map((x, i) => ({ name: x.name, kind: x.kind, main: i === 0 }));
  return { steps, tags: r.tags, routines };
}

/** Compiles the editor text now and updates every view. */
function runCompile(fit = false): void {
  window.clearTimeout(compileTimer);
  compileTimer = undefined;
  if (!doc) return;
  const t0 = performance.now();
  const source = editor.getText();
  try {
    result = compile(source, { fileName: doc.file.name });
  } catch (e) {
    toast(`Internal error while compiling: ${(e as Error).message}`, "error");
    return;
  }
  diagnostics = result.diagnostics;
  editor.setStepNames(programStepNames(result.program));
  exportable = false;
  // Without errors every SFC routine has a graph (src/compile.ts).
  const valid = result.routines.length > 0 && countProblems(result.diagnostics).errors === 0;
  if (valid) {
    // Export-only checks (routine and program names) show up as problems too.
    const check = exportL5X(source, { fileName: doc.file.name });
    exportable = check.text !== undefined;
    diagnostics = check.diagnostics;
    lastGoodByIndex = result.routines.map((r) => diagramOf(r));
    for (const d of lastGoodByIndex) if (d) lastGood.set(key(d.name), d);
  }
  const t1 = performance.now();
  editor.setDiagnostics(diagnostics);
  testsCompiled(result, valid);
  if (selectedProblem && !diagnostics.some((d) => problemKey(d) === selectedProblem)) selectedProblem = undefined;
  renderAll();
  renderDiagram(fit);
  const t2 = performance.now();
  perf.compile = t1 - t0;
  perf.render = t2 - t1;
  perf.total = t2 - t0;
  perf.count++;
}

// Exposed for debugging and measurements.
(window as unknown as { qsfc: unknown }).qsfc = {
  get zoom() {
    return currentZoom();
  },
  get perf() {
    return { ...perf };
  },
  get dirty() {
    return dirty;
  },
  get watching() {
    return watching?.name;
  },
  editor,
  /** Tidy dialog: open(file) as a drop would; output() is the text Save would write. */
  tidy: {
    open: (file: File) => openTidy(file),
    get state() {
      return tidyDebug.state;
    },
    output: () => tidyDebug.output(),
  },
  /** Phase 4d. Import dialog: open(file) as a drop would; accept() as "Open in the editor". */
  importL5X: {
    open: (file: File) => openImport(file),
    get state() {
      return importDebugState();
    },
    accept: () => acceptImport(),
    program: (name: string) => chooseImportProgram(name),
  },
  /** Phase 4c. The tag picked in the Tags sidebar; selectTag(name) as a click on its row. */
  get selectedTag() {
    return selectedTag;
  },
  selectTag: (name: string | undefined) => setSelectedTag(name),
  /** The print layout as File → Print builds it, without opening the print dialog; clear() removes it. */
  print: {
    build: (o: Partial<PrintOptions> = {}) => buildPrintView({ ...DEFAULT_PRINT, ...o }),
    clear: () => clearPrintView(),
  },
  get search() {
    return { open: !ui.search.hidden, query: ui.searchInput.value, count: search.matches.length, index: search.index };
  },
};

// ---------------------------------------------------------------------------------------------
// Theme and view options
// ---------------------------------------------------------------------------------------------

function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  root.classList.toggle("qsfc-dark", theme === "dark");
  root.classList.toggle("qsfc-light", theme === "light");
  // editor colors (View → Colors) and the S / T column
  root.dataset["syntax"] = view.syntax;
  setStructureColumnDefault(view.structureColumn);
  editor?.setStructureColumn(view.structureColumn);
}

function syncViewMenu(): void {
  for (const item of document.querySelectorAll<HTMLElement>("#view-menu [data-cmd]")) {
    const cmd = item.dataset["cmd"];
    let on = false;
    if (cmd === "numbers") on = view.numbers;
    else if (cmd === "actions") on = view.showActions;
    else if (cmd === "overview") on = view.overview;
    else if (cmd === "structure-column") on = view.structureColumn;
    else if (cmd === "rung-power") on = view.rungPower;
    else if (cmd === "syntax") on = item.dataset["value"] === view.syntax;
    else if (cmd === "theme") on = item.dataset["value"] === view.theme;
    item.setAttribute("aria-checked", String(on));
  }
}

function setView(patch: Partial<ViewOptions>): void {
  Object.assign(view, patch);
  saveViewOptions(storage, view);
  applyTheme(view.theme);
  syncViewMenu();
  setProblemsOpen(view.problemsOpen);
  renderDiagram(false);
}

// ---------------------------------------------------------------------------------------------
// Toast and confirm dialog
// ---------------------------------------------------------------------------------------------

/** Asks before discarding unsaved changes. Resolves true when it is OK to go on. */
async function confirmDiscard(action: string): Promise<boolean> {
  if (!doc || !needsDiscardConfirm(dirty, !!watching)) return true;
  ui.confirmText.textContent = `${doc.file.name} has unsaved changes. Save them before you ${action}?`;
  ui.confirm.returnValue = "";
  const answer = await new Promise<string>((resolve) => {
    ui.confirm.addEventListener("close", () => resolve(ui.confirm.returnValue || "cancel"), { once: true });
    ui.confirm.showModal();
    el("confirm-save").focus();
  });
  if (answer === "discard") return true;
  if (answer === "save") return save(false);
  return false;
}

// ---------------------------------------------------------------------------------------------
// Documents: new, open, save
// ---------------------------------------------------------------------------------------------

function setDoc(file: FileState, text: string, handle: FileHandle | undefined, initial: string): void {
  stopSim();
  doc = { file, initial, handle };
  result = undefined;
  lastGood.clear();
  lastGoodByIndex = [];
  drawn = undefined;
  shownIndex = -1;
  selectedProblem = undefined;
  editor.setText(text, true);
  updateDirty();
  runCompile(true);
}

/** The Examples menu: an example chart as a new, unsaved file (asks first about unsaved changes). */
async function openExample(id: string): Promise<void> {
  const ex = findExample(id);
  if (!ex) return;
  if (!(await confirmDiscard(`open the example ${ex.label}`))) return;
  stopWatch(false);
  setDoc(newFileState(ex.fileName), ex.source, undefined, ex.source);
  editor.goTo(1, 1, true);
  toast(`Example: ${ex.label}`);
}

function fillExampleMenu(): void {
  el("example-items").replaceChildren(
    ...EXAMPLES.map((ex) => {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("role", "menuitem");
      b.tabIndex = -1;
      b.dataset["cmd"] = "example";
      b.dataset["value"] = ex.id;
      b.title = ex.detail;
      b.append(cell("span", ex.label), cell("kbd", ""));
      return b;
    }),
  );
}

async function newChart(text: string): Promise<void> {
  if (!(await confirmDiscard("start a new chart"))) return;
  stopWatch(false);
  setDoc(newFileState(), text, undefined, text);
  editor.goTo(text ? Math.min(4, editor.view.state.doc.lines) : 1, 1, true);
}

function load(name: string, rawText: string, handle?: FileHandle): void {
  const text = stripBom(rawText);
  setDoc(openedFileState(name, text, !!handle), text, handle, text);
}

async function readFile(file: File, handle?: FileHandle): Promise<void> {
  if (!looksLikeChart(file.name)) {
    toast(`${file.name} is not a .qsfc file`, "error");
    return;
  }
  try {
    load(file.name, await file.text(), handle);
  } catch (e) {
    toast(`Could not read ${file.name}: ${(e as Error).message}`, "error");
  }
}

async function pickOpen(): Promise<FileHandle | undefined | "fallback"> {
  if (!canPickOpen) return "fallback";
  try {
    const [handle] = await fsWindow.showOpenFilePicker!({ types: PICKER_TYPES, excludeAcceptAllOption: false, multiple: false });
    return handle;
  } catch (e) {
    if ((e as DOMException).name === "AbortError") return undefined;
    return "fallback"; // SecurityError and friends: plain input
  }
}

async function openFile(): Promise<void> {
  if (!(await confirmDiscard("open another chart"))) return;
  const picked = await pickOpen();
  if (picked === undefined) return;
  if (picked !== "fallback") {
    stopWatch(false);
    await readFile(await picked.getFile(), picked);
    return;
  }
  ui.fileInput.value = "";
  ui.fileInput.click();
}

ui.fileInput.addEventListener("change", () => {
  const file = ui.fileInput.files?.[0];
  if (!file) return;
  stopWatch(false);
  void readFile(file).then(() => {
    if (reloading) toast(`Reloaded ${file.name} from disk`);
    reloading = false;
  });
});

let reloading = false;
async function reloadFromDisk(): Promise<void> {
  if (!(await confirmDiscard("reload the chart from disk"))) return;
  reloading = true;
  ui.fileInput.value = "";
  ui.fileInput.click();
}

/** Save or Save As. Resolves true when the text was saved (or downloaded). */
async function save(saveAs: boolean): Promise<boolean> {
  if (!doc) {
    toast("Nothing to save: start a new chart or open one", "error");
    return false;
  }
  const text = editor.getText();
  const name = qsfcFileName(doc.file.name);
  let route = saveRoute(doc.file, canPickSave(), saveAs);
  if (route === "handle" && doc.handle) {
    try {
      await writeHandle(doc.handle, text);
      doc.file = markSaved(doc.file, text);
      updateDirty();
      toast(`Saved ${doc.file.name}`);
      return true;
    } catch (e) {
      if ((e as DOMException).name === "AbortError" || (e as DOMException).name === "NotAllowedError") {
        toast("Not saved: permission to write the file was refused", "error");
        return false;
      }
      route = canPickSave() ? "picker" : "download";
    }
  }
  if (route === "picker") {
    try {
      const handle = await fsWindow.showSaveFilePicker!({ suggestedName: name, types: PICKER_TYPES });
      await writeHandle(handle, text);
      doc.handle = handle;
      doc.file = markSaved(doc.file, text, handle.name, true);
      updateDirty();
      renderAll();
      toast(`Saved ${handle.name}`);
      return true;
    } catch (e) {
      if ((e as DOMException).name === "AbortError") return false;
      route = "download";
    }
  }
  download(name, text, "text/plain");
  doc.file = markSaved(doc.file, text, name, doc.file.hasHandle);
  updateDirty();
  renderAll();
  toast(`Downloaded ${name}`);
  return true;
}

function updateDirty(): void {
  dirty = !!doc && !watching && isDirty(doc.file, editor.getText(), doc.initial);
  document.title = windowTitle(doc?.file.name, dirty);
  ui.fileDirty.hidden = !dirty;
  ui.fileName.textContent = doc?.file.name ?? "";
  if (dirty) keeper.keep(() => ({ name: doc?.file.name ?? "", text: editor.getText() }));
  else keeper.drop();
}

// ---- unsaved work of an earlier session (app/drafts.ts) ----

const tabs = new LiveTabs(draftStore, tabId);
let orphans: Draft[] = [];
window.addEventListener("storage", (e) => {
  tabs.onStorage(e.key, e.newValue);
  // another tab restored or discarded it
  const gone = orphans.findIndex((d) => e.key?.endsWith(`.${d.id}`) && e.newValue === null);
  if (gone >= 0) {
    orphans.splice(gone, 1);
    renderDrafts();
  }
});

function renderDrafts(): void {
  const d = orphans[0];
  ui.draftBanner.hidden = !d;
  ui.draftDiscard.textContent = "Discard";
  if (!d) return;
  const more = orphans.length > 1 ? ` (1 of ${orphans.length})` : "";
  ui.draftText.replaceChildren("Unsaved work from an earlier session: ", cell("b", d.name || "untitled"), `, ${plural(d.text.split("\n").length, "line")}, ${draftTime(d.time, Date.now())}${more}`);
}

ui.draftRestore.addEventListener("click", () => {
  const d = orphans[0];
  if (!d) return;
  void confirmDiscard(`restore ${d.name}`).then((ok) => {
    if (!ok) return;
    stopWatch(false);
    setDoc(newFileState(d.name), d.text, undefined, "");
    // the old draft goes only once this tab keeps the text itself
    if (keeper.flush()) removeDraft(draftStore(), d.id);
    orphans = orphans.filter((x) => x !== d);
    renderDrafts();
    editor.goTo(1, 1, true);
    toast(`Restored ${d.name}: not saved yet, Save asks where`);
  });
});
ui.draftDiscard.addEventListener("click", () => {
  const d = orphans[0];
  if (!d) return;
  // a second click: a discarded draft can't be brought back
  if (ui.draftDiscard.textContent === "Discard") {
    ui.draftDiscard.textContent = "Discard for good?";
    return;
  }
  removeDraft(draftStore(), d.id);
  orphans.shift();
  renderDrafts();
});
ui.draftLater.addEventListener("click", () => {
  orphans = [];
  renderDrafts();
});

window.addEventListener("pagehide", () => keeper.flush());
document.addEventListener("visibilitychange", () => {
  if (document.hidden) keeper.flush();
});

window.addEventListener("beforeunload", (e) => {
  if (!dirty) return;
  keeper.flush();
  e.preventDefault();
  e.returnValue = "";
});

// Drag and drop anywhere on the window.
let dragDepth = 0;
const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  ui.dropOverlay.hidden = false;
});
window.addEventListener("dragover", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
});
window.addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) ui.dropOverlay.hidden = true;
});
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  ui.dropOverlay.hidden = true;
  const item = e.dataTransfer?.items?.[0] as (DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileHandle | null> }) | undefined;
  const file = e.dataTransfer?.files[0];
  if (!file) return;
  // An L5X opens the import dialog (Phase 4d), which can hand it to Tidy instead.
  if (looksLikeL5X(file.name)) {
    void openImport(file);
    return;
  }
  const handlePromise = item?.getAsFileSystemHandle?.().catch(() => null) ?? Promise.resolve(null);
  void handlePromise.then(async (h) => {
    if (!(await confirmDiscard(`open ${file.name}`))) return;
    stopWatch(false);
    await readFile(file, h && h.kind === "file" ? h : undefined);
  });
});

// ---------------------------------------------------------------------------------------------
// Watch mode (Edge/Chrome)
// ---------------------------------------------------------------------------------------------

async function watchFile(): Promise<void> {
  if (!canPickOpen) return;
  if (!(await confirmDiscard("watch another file"))) return;
  const picked = await pickOpen();
  if (!picked || picked === "fallback") {
    if (picked === "fallback") toast("Watching files is not available in this browser", "error");
    return;
  }
  stopWatch(false);
  const handle = picked;
  const watcher = new Watcher({
    getFile: () => handle.getFile(),
    onChange(text) {
      const clean = stripBom(text);
      if (!watching) return;
      if (watching.first) {
        watching.first = false;
        setDoc(openedFileState(handle.name, clean, true), clean, handle, clean);
        editor.setReadOnly(true);
        return;
      }
      if (!doc || !shouldApplyText(editor.getText(), clean)) return;
      doc.file = markSaved(doc.file, clean);
      editor.setText(clean, false);
      runCompile(false);
    },
    onStop(reason) {
      stopWatch(true);
      toast(`Stopped watching ${handle.name}: ${reason}`, "error");
    },
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (id) => window.clearTimeout(id as number),
  });
  watching = { watcher, name: handle.name, first: true };
  ui.watchName.textContent = handle.name;
  ui.watchBanner.hidden = false;
  ui.body.classList.add("watching");
  await watcher.start();
}

function stopWatch(keepDoc: boolean): void {
  if (!watching) return;
  watching.watcher.stop();
  watching = undefined;
  ui.watchBanner.hidden = true;
  ui.body.classList.remove("watching");
  editor.setReadOnly(false);
  if (keepDoc) updateDirty();
}

el("watch-stop").addEventListener("click", () => {
  const name = watching?.name;
  stopWatch(true);
  if (name) toast(`Stopped watching ${name}: the editor is editable again`);
  editor.focus();
});

// ---------------------------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------------------------

function exportReason(): string | undefined {
  if (!doc) return "Start a new chart or open a .qsfc file first";
  if (!exportable) {
    const { errors } = countProblems(diagnostics);
    return errors ? `Fix the ${plural(errors, "error")} in the Problems panel before exporting` : "The chart can't be exported yet";
  }
  return undefined;
}

function flushCompile(): void {
  if (compileTimer !== undefined) runCompile(false);
}

function exportL5XCmd(): void {
  flushCompile();
  const reason = exportReason();
  if (reason || !doc) {
    toast(reason ?? "Nothing to export", "error");
    return;
  }
  const { text } = exportL5X(editor.getText(), { fileName: doc.file.name });
  if (text === undefined) {
    toast("The chart could not be exported", "error");
    return;
  }
  const out = l5xFileName(doc.file.name);
  download(out, text, "application/xml");
  // a Program export refers to the cards; the project must have them (6d)
  const cards = cardsNeeded(result?.program.modules);
  if (cards) toast(`Exported ${out}. The project needs these cards (I/O configuration): ${cards}`, "info", 9000);
  else toast(`Exported ${out}: review and verify it in Studio 5000 before use`);
}

/** Why the active routine's diagram can't be exported as SVG, or undefined. */
function svgReason(): string | undefined {
  if (!doc) return "Open a .qsfc file first";
  const active = activeRoutine();
  if (active?.kind === "st") return `${active.name} is an ST routine: it has no diagram. Open an SFC routine's tab to export its diagram`;
  if (active?.kind === "ladder") return countProblems(diagnostics).errors > 0 ? "Fix the errors first: there is no diagram to export" : undefined;
  if (!active?.graph) return "Fix the errors first: there is no diagram to export";
  return undefined;
}

function exportSvgCmd(): void {
  flushCompile();
  const reason = svgReason();
  const active = activeRoutine();
  const d = active && diagramOf(active);
  const ladder = active && ladderSvgOf(active);
  if (!reason && doc && active && ladder) {
    const out = (result?.routines.length ?? 0) > 1 ? `${active.name}.svg` : svgFileName(doc.file.name);
    download(out, ladder, "image/svg+xml");
    toast(`Exported ${out}`);
    return;
  }
  if (reason || !doc || !d) {
    toast(reason ?? "Nothing to export", "error");
    return;
  }
  // Several routines: one SVG per routine, named after it.
  const out = (result?.routines.length ?? 0) > 1 ? `${d.name}.svg` : svgFileName(doc.file.name);
  download(out, svgOf(d), "image/svg+xml");
  toast(`Exported ${out}`);
}

function diagramOf(r: CompiledRoutine): Diagram | undefined {
  return r.graph && r.layout ? { graph: r.graph, layout: r.layout, name: r.name } : undefined;
}

/** The diagram as the app draws it; `override` is a Help playground's own simulation. */
function svgOf(d: Diagram, override?: SimDraw): string {
  const sim = currentSim();
  const routine = sim && !override ? result?.routines.find((r) => r.name === d.name && r.graph === d.graph) : undefined;
  const live = override ?? (sim && routine ? simDraw(sim, routine) : undefined);
  return renderSvg(d.graph, d.layout, {
    look: "textbook",
    numbering: view.numbers ? "numbers" : "names",
    showActions: view.showActions,
    ...(live ? { sim: live } : {}),
  });
}

// ---------------------------------------------------------------------------------------------
// Simulation (Phase 4e, docs/mockups/sim): the chart runs like the PLC, scan by scan
// ---------------------------------------------------------------------------------------------

installSimPanel({
  editor,
  chart: () => (doc ? { result, errors: countProblems(diagnostics).errors } : undefined),
  readOnlyAfter: () => !!watching,
  rungPower: () => view.rungPower,
  drawnGraph: () => drawn?.diagram.graph,
  redraw: () => renderDiagram(false),
  forgetDrawing: () => {
    drawn = undefined;
  },
  afterStop: () => {
    renderDiagram(false);
    renderTabs(result?.routines ?? [], activeIndex());
  },
  renderTags: () => renderTags(),
  activeRoutine: () => activeRoutine(),
});

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

function renderAll(): void {
  ui.welcome.hidden = !!doc;
  ui.body.classList.toggle("no-doc", !doc);
  renderHeader();
  renderTags();
  renderProblems();
  renderStatus();
}

function renderHeader(): void {
  ui.fileInfo.hidden = !doc;
  const reason = exportReason();
  for (const b of document.querySelectorAll<HTMLElement>('[data-cmd="export-l5x"]')) {
    b.setAttribute("aria-disabled", String(!!reason));
    b.title = reason ?? (doc ? `Download ${l5xFileName(doc.file.name)} for Studio 5000` : "");
  }
  const svgItem = document.querySelector<HTMLElement>('[data-cmd="export-svg"]')!;
  const noSvg = svgReason();
  svgItem.setAttribute("aria-disabled", String(!!noSvg));
  svgItem.title = noSvg ?? "";
  for (const cmd of ["save", "save-as"]) {
    document.querySelector<HTMLElement>(`[data-cmd="${cmd}"]`)!.setAttribute("aria-disabled", String(!doc));
  }
  if (!doc || !result) return;
  const { errors, warnings } = countProblems(diagnostics);
  ui.fileName.textContent = doc.file.name;
  ui.fileRoutine.textContent =
    result.routines.length > 1
      ? `program ${programName(result.program, result.routines)}`
      : `routine ${result.routines[0]?.name ?? routineName(result.chart, doc.file.name)}`;
  ui.fileDot.className = `dot ${errors ? "err" : warnings ? "warn" : "ok"}`;
  ui.fileInfo.title = errors ? plural(errors, "error") : warnings ? plural(warnings, "warning") : "No problems";
}

function viewKey(): string {
  return `${view.numbers}|${view.showActions}|${currentSim() ? simRevision() : ""}`;
}

/** Index of the routine the cursor is in (-1: none). */
function activeIndex(): number {
  if (!doc || !result) return -1;
  // in a test (SPEC §7.8), the routine the cursor was in stays on screen
  if (!result.program.tests?.some((t) => cursor.line >= t.span.line && cursor.line <= t.to)) routineLine = cursor.line;
  return routineAtLine(result.routines, routineLine);
}
/** The cursor's last line outside the tests. */
let routineLine = 1;

function activeRoutine(): CompiledRoutine | undefined {
  const i = activeIndex();
  return i >= 0 ? result?.routines[i] : undefined;
}

/** What the diagram pane shows for the active routine. */
function activeView(): { index: number; active?: CompiledRoutine; shown?: Diagram; stale: boolean } {
  const index = activeIndex();
  const active = index >= 0 ? result?.routines[index] : undefined;
  if (!doc) return { index, stale: false };
  if (active?.kind === "st" || active?.kind === "ladder") return { index, active, stale: false };
  const now = active && diagramOf(active);
  if (now) return { index, active, shown: now, stale: false };
  // Errors (or an empty text): the routine's last valid diagram, dimmed.
  const old = active ? (lastGood.get(key(active.name)) ?? lastGoodByIndex[index]) : lastGoodByIndex[0];
  const out: { index: number; active?: CompiledRoutine; shown?: Diagram; stale: boolean } = { index, stale: !!old };
  if (active) out.active = active;
  if (old) out.shown = old;
  return out;
}

/** Routine position shown in the diagram pane now (to notice when the cursor leaves it). */
let shownIndex = -1;
/** Signature of the routine tabs in the DOM (rebuilt only when routines change). */
let tabsKey = "";

function renderTabs(routines: readonly CompiledRoutine[], index: number): void {
  const show = !!doc && routines.length > 1;
  ui.routineTabs.hidden = !show;
  if (!show) {
    if (tabsKey) ui.routineTabs.replaceChildren();
    tabsKey = "";
    return;
  }
  const sig = routines.map((r) => `${r.kind}:${r.name}`).join("|");
  if (sig !== tabsKey) {
    tabsKey = sig;
    const tabs = routines.map((r, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "routine-tab";
      b.setAttribute("role", "tab");
      b.setAttribute("aria-controls", "diagram-area");
      b.id = `routine-tab-${i}`;
      b.dataset["index"] = String(i);
      b.append(kindBadge(r.kind), cell("span", r.name, "tab-name"));
      if (i === 0) {
        const main = cell("span", "main", "main-pill");
        main.title = "Main routine: Studio runs it every scan";
        b.append(main);
      }
      b.title = `${r.kind.toUpperCase()} routine ${r.name}${i === 0 ? " (main routine)" : ""}: lines ${r.lines.from}-${r.lines.to}`;
      b.addEventListener("click", () => openRoutine(i, true));
      return b;
    });
    ui.routineTabs.replaceChildren(...tabs);
  }
  for (const b of ui.routineTabs.querySelectorAll<HTMLElement>('[role="tab"]')) {
    const on = Number(b.dataset["index"]) === index;
    b.setAttribute("aria-selected", String(on));
    b.tabIndex = on ? 0 : -1;
    b.classList.toggle("on", on);
    if (on && index !== shownIndex) b.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
}

function kindBadge(kind: "sfc" | "st" | "ladder"): HTMLElement {
  const k = cell("span", kind === "ladder" ? "LD" : kind.toUpperCase(), `kind kind-${kind}`);
  k.setAttribute("aria-label", kind === "sfc" ? "SFC" : kind === "st" ? "ST" : "Ladder");
  return k;
}

/** Shows routine `i`: moves the editor cursor to its first line (the diagram follows). */
function openRoutine(i: number, focusEditor: boolean): void {
  const r = result?.routines[i];
  if (!r) return;
  editor.goTo(r.lines.from, 1, focusEditor);
}

function openRoutineNamed(name: string): void {
  const r = result && findRoutine(result.routines, name);
  if (r) openRoutine(result!.routines.indexOf(r), true);
}

ui.routineTabs.addEventListener("keydown", (e) => {
  const tabs = [...ui.routineTabs.querySelectorAll<HTMLElement>('[role="tab"]')];
  const i = tabs.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  let to: number;
  if (e.key === "ArrowRight") to = (i + 1) % tabs.length;
  else if (e.key === "ArrowLeft") to = (i - 1 + tabs.length) % tabs.length;
  else if (e.key === "Home") to = 0;
  else if (e.key === "End") to = tabs.length - 1;
  else return;
  e.preventDefault();
  openRoutine(to, false);
  tabs[to]!.focus();
});

/** The ST of an ST routine is shown on its card; clicking the code (or its title) hides it. */
let stCodeOpen = true;

function stCodeSection(r: CompiledRoutine): HTMLElement[] {
  const body = r.node.kind === "st" || r.node.kind === "ladder" ? r.node.body : [];
  const head = document.createElement("button");
  head.type = "button";
  head.className = "st-code-toggle";
  head.setAttribute("aria-expanded", String(stCodeOpen));
  head.append(cell("span", r.kind === "ladder" ? "Rungs" : "ST code"), cell("span", "", "chev"));
  head.title = stCodeOpen ? "Hide the ST" : "Show the ST";
  const toggle = (): void => {
    stCodeOpen = !stCodeOpen;
    renderDiagram(false);
  };
  head.addEventListener("click", toggle);
  if (!stCodeOpen) {
    const more = cell("button", `${body.length} line${body.length === 1 ? "" : "s"} hidden: click to show`, "st-code-more") as HTMLButtonElement;
    more.type = "button";
    more.addEventListener("click", toggle);
    return [head, more];
  }
  const pre = document.createElement("pre");
  pre.className = "st-code";
  pre.title = "Click to hide the ST";
  if (body.length === 0) pre.append(cell("span", "(empty)", "st-comment"));
  body.forEach((l, i) => {
    if (i > 0) pre.append("\n");
    pre.append(cell("span", String(l.span.line), "st-ln"));
    const text = l.text;
    const c = text.indexOf("//");
    if (c >= 0 && !/'[^']*\/\/[^']*'/.test(text)) {
      pre.append(text.slice(0, c), cell("span", text.slice(c), "st-comment"));
    } else pre.append(text);
  });
  pre.addEventListener("click", toggle);
  return [head, pre];
}

/** The card shown instead of a diagram for an ST routine. */
function renderStCard(r: CompiledRoutine, index: number): void {
  const routines = result?.routines ?? [];
  const isMain = index === 0;
  const card = document.createElement("div");
  card.className = "st-card";
  const title = document.createElement("h2");
  title.className = "st-title";
  title.append(kindBadge(r.kind), cell("b", r.name));
  if (isMain) title.append(cell("span", "main routine", "badge"));
  card.append(title, cell("p", stLinesText(r, isMain), "muted"));

  const chips = (names: readonly string[]): HTMLElement => {
    const box = document.createElement("div");
    box.className = "chips";
    for (const n of names) {
      const target = findRoutine(routines, n);
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip";
      if (target) b.append(kindBadge(target.kind));
      b.append(cell("span", target?.name ?? n));
      b.title = target ? `Open ${target.name} (line ${target.lines.from})` : `There is no routine ${n}`;
      b.disabled = !target;
      b.addEventListener("click", () => openRoutineNamed(n));
      box.append(b);
    }
    return box;
  };
  card.append(...stCodeSection(r));
  card.append(cell("h3", "Calls"));
  card.append(r.calls.length ? chips(r.calls) : cell("p", "nothing", "muted"));
  card.append(cell("h3", "Called by"));
  card.append(r.calledBy.length ? chips(r.calledBy) : cell("p", notCalledText(isMain), "muted"));

  card.append(cell("h3", "Call tree"));
  const tree = document.createElement("pre");
  tree.className = "tree";
  treeLines(callTree(routines, result?.calls ?? [])).forEach((l, i) => {
    if (i > 0) tree.append("\n");
    tree.append(l.lead);
    const target = findRoutine(routines, l.name);
    if (target) {
      const b = cell("button", l.name, `tree-name${key(target.name) === key(r.name) ? " current" : ""}`) as HTMLButtonElement;
      b.type = "button";
      b.title = `Open ${target.name}`;
      b.addEventListener("click", () => openRoutineNamed(l.name));
      tree.append(b);
    } else tree.append(l.name);
    tree.append(l.tail);
  });
  card.append(tree);
  ui.stView.replaceChildren(card);
}

function renderDiagram(fit: boolean): void {
  const v = activeView();
  const { shown, stale } = v;
  // ST routines: a card with the code; ladder routines: the ladder drawing (Phase 5b)
  const st = v.active?.kind === "st";
  const ladder = v.active?.kind === "ladder" ? v.active : undefined;
  renderTabs(result?.routines ?? [], v.index);
  const routineChanged = shownIndex !== v.index;
  shownIndex = v.index;
  if (routineChanged) simRoutineShown();
  // Position of the routine in the pane (an empty text keeps the first routine's last diagram).
  const pos = Math.max(0, v.index);
  ui.stView.hidden = !doc || !st;
  ui.canvas.hidden = !doc || (!shown && !ladder);
  ui.broken.hidden = !doc || !!shown || st || !!ladder;
  ui.staleBadge.hidden = !stale;
  if (!shown && !ui.search.hidden) closeSearch(false);
  ui.canvas.classList.toggle("stale", stale);
  for (const id of ["zoom-out", "zoom-reset", "zoom-in", "zoom-fit", "zoom-fit-width"]) el<HTMLButtonElement>(id).disabled = !shown && !ladder;
  if (!doc) return;
  if (st) renderStCard(v.active!, v.index);
  else ui.stView.replaceChildren();
  if (ladder) {
    drawLadder(ladder, pos, fit);
    return;
  }
  ladderDrawn = undefined;
  if (!shown) {
    ui.stage.replaceChildren();
    drawn = undefined;
    drawnSvg = "";
    setOverviewSvg("");
    applyTagHighlight();
    refreshSearch();
    const empty = editor.view.state.doc.length === 0 || editor.getText().trim() === "";
    const { errors } = countProblems(diagnostics);
    ui.brokenTitle.textContent = empty ? "Type a chart in the editor" : "Fix the errors below to see the diagram";
    ui.brokenDetail.textContent = empty
      ? "For example: init idle, then -- start_btn, then step run. The diagram appears as soon as the chart is valid."
      : `${doc.file.name} has ${plural(errors, "error")}. The diagram is drawn as soon as the chart is valid.`;
    ui.broken.classList.toggle("is-empty", empty);
    return;
  }
  const vk = viewKey();
  if (!drawn || drawn.diagram.graph !== shown.graph || drawn.key !== vk || drawn.index !== pos) {
    // A new routine in the pane (tab switch) is fitted like a newly opened chart.
    const first = !drawn || drawn.index !== pos;
    const svgText = svgOf(shown);
    const same = !first && svgText === drawnSvg;
    drawn = { diagram: shown, index: pos, key: vk };
    if (same) {
      afterDraw();
      return;
    }
    drawnSvg = svgText;
    ui.stage.innerHTML = svgText;
    const svg = ui.stage.querySelector("svg")!;
    svg.setAttribute("aria-label", `SFC diagram of ${shown.name}`);
    placed(svg, svgText, fit || first);
  }
  afterDraw();
}

/** A ladder routine in the pane (Phase 5b): drawn like a diagram (zoom, fit, overview). */
function drawLadder(r: CompiledRoutine, pos: number, fit: boolean): void {
  const svgText = ladderSvgOf(r);
  if (svgText === undefined) return;
  drawn = undefined;
  const first = !ladderDrawn || ladderDrawn.index !== pos;
  if (!first && ladderDrawn!.svg === svgText) {
    highlightLadderCursor();
    return;
  }
  ladderDrawn = { index: pos, svg: svgText };
  drawnSvg = svgText;
  ui.stage.innerHTML = svgText;
  const svg = ui.stage.querySelector("svg")!;
  placed(svg, svgText, fit || first);
  highlightLadderCursor();
  scheduleOverview();
}

/** A ladder routine drawn (pane, SVG export, print); undefined for other routines. */
function ladderSvgOf(r: CompiledRoutine): string | undefined {
  if (r.node.kind !== "ladder") return undefined;
  const rungs = r.node.rungs;
  const s = currentSim();
  return ladderRoutineSvg(rungs, r.lines.to, {
    look: "textbook",
    name: r.name,
    ...(s ? { sim: ladderLive(s, r.name) } : {}),
  });
}

/** What the ladder drawing needs from the simulation (Phase 5f: power flow and values). */
function ladderLive(s: Simulator, routine: string) {
  return {
    rungs: s.ladderState(routine),
    isInput: (t: string) => s.isInput(t),
    ran: s.ranLastScan(routine),
    power: view.rungPower,
    value: (p: string) => s.valueOf(p)?.value,
  };
}

/** The import preview's drawing of ladder routine `name` (from the imported text), cached. */
let ladderPreviewCache: { source: string; result: CompileResult } | undefined;
function ladderPreview(source: string, name: string): string | undefined {
  if (ladderPreviewCache?.source !== source) ladderPreviewCache = { source, result: compile(source) };
  const r = ladderPreviewCache.result.routines.find((x) => x.name.toLowerCase() === name.toLowerCase());
  return r && ladderSvgOf(r);
}

/** Lights the rung the cursor is in. */
function highlightLadderCursor(): void {
  if (!ladderDrawn) return;
  for (const g of ui.stage.querySelectorAll<SVGGElement>(".qsfc-rung")) {
    const from = Number(g.dataset["from"]);
    const to = Number(g.dataset["to"]);
    g.classList.toggle("qsfc-cursor", cursor.line >= from && cursor.line <= to);
  }
}

/** Highlights that live in the drawn SVG, put back after each drawing. */
function afterDraw(): void {
  applySelectionHighlight(false);
  applyTagHighlight();
  refreshSearch();
  highlightCursorElement(false);
  scheduleOverview();
}

function renderTags(): void {
  const tags = result?.tags ?? [];
  ui.tagCount.textContent = String(tags.length);
  ui.tagTable.hidden = tags.length === 0 || tagsView !== "list";
  ui.xref.hidden = tags.length === 0 || tagsView !== "xref";
  ui.tagsTabs.hidden = tags.length === 0;
  for (const [b, v] of [[ui.tabTags, "list"], [ui.tabXref, "xref"]] as const) {
    b.classList.toggle("on", tagsView === v);
    b.setAttribute("aria-selected", String(tagsView === v));
    b.tabIndex = tagsView === v ? 0 : -1;
  }
  ui.tagsEmpty.hidden = tags.length > 0;
  ui.tagsEmpty.textContent = doc ? "This chart uses no tags yet." : "Open a chart to see its tags.";
  for (const th of ui.tagTable.querySelectorAll("th")) {
    const key = th.querySelector<HTMLElement>("button")?.dataset["sort"];
    if (key === tagSort.key) th.setAttribute("aria-sort", tagSort.dir === "asc" ? "ascending" : "descending");
    else th.removeAttribute("aria-sort");
  }
  // The I/O address column only when the file has an `io` block (SPEC §7.6).
  const hasAddr = tags.some((t) => t.address);
  ui.tagTable.classList.toggle("has-addr", hasAddr);
  if (selectedTag && !tags.some((t) => t.name.toLowerCase() === selectedTag)) selectedTag = undefined;
  const rows = sortTags(tags, tagSort).map((t) => {
    const tr = document.createElement("tr");
    const k = t.name.toLowerCase();
    tr.dataset["tag"] = k;
    tr.tabIndex = 0;
    tr.classList.add("link");
    if (k === selectedTag) tr.classList.add("sel");
    tr.setAttribute("aria-label", `${t.name}, ${t.type}${t.address ? `, ${t.address}` : ""}, ${plural(t.uses.length, "use")}`);
    tr.title = `${usesTitle(t)}. Click to show where it is used in the diagram; Enter goes to the next use, F2 renames it.`;
    const name = cell("td", t.name, "mono name");
    if (!t.declared) name.title = "Not declared: type inferred from its uses";
    if (hasAddr && t.address) name.append(cell("span", t.address, "addr-sub"));
    const type = document.createElement("td");
    type.append(cell("span", t.type, `type type-${t.type.toLowerCase()}`));
    const addr = cell("td", t.address ?? "—", `mono addr${t.address ? "" : " none"}`);
    const uses = document.createElement("td");
    uses.className = "num";
    const usesBtn = cell("button", String(t.uses.length), "uses-btn") as HTMLButtonElement;
    usesBtn.type = "button";
    usesBtn.tabIndex = -1;
    usesBtn.disabled = t.uses.length === 0;
    usesBtn.title = t.uses.length ? `${usesTitle(t)}. Click to go to the next use.` : usesTitle(t);
    uses.append(usesBtn);
    const desc = cell("td", t.description ?? "", "desc");
    tr.append(name, type, ...(hasAddr ? [addr] : []), uses, desc);
    return tr;
  });
  ui.tagBody.replaceChildren(...rows);
  if (tagsView === "xref") renderXref(tags);
}

/** The cross reference (6e): each tag, where it is declared, its routines; expanded, each use. */
function renderXref(tags: readonly TagInfo[]): void {
  if (!result) return;
  const lines = editor.getText().split(/\r?\n/);
  const all = crossReference(sortTags([...tags], tagSort), result.routines, lines);
  const routine = activeRoutine()?.name;
  const rows = all.filter((r) => passes(r, xrefFilter, routine));
  const bar = document.createElement("div");
  bar.className = "xref-filters";
  bar.setAttribute("role", "radiogroup");
  bar.setAttribute("aria-label", "Show");
  for (const f of XREF_FILTERS) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `chip xref-filter${f.id === xrefFilter ? " on" : ""}`;
    b.dataset["filter"] = f.id;
    b.setAttribute("role", "radio");
    b.setAttribute("aria-checked", String(f.id === xrefFilter));
    const n = all.filter((r) => passes(r, f.id, routine)).length;
    b.textContent = `${f.label} ${n}`;
    b.title = f.id === "routine" ? `${f.title}${routine ? ` (${routine})` : ": put the cursor in a routine"}` : f.title;
    bar.append(b);
  }
  const useBtn = (kind: "D" | "W" | "R", span: Span, where: string, text: string, len: number): HTMLLIElement => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.className = "xref-use";
    b.dataset["line"] = String(span.line);
    b.dataset["col"] = String(span.col);
    b.dataset["end"] = String(span.endLine === span.line && span.endCol !== undefined ? span.endCol : span.col + len);
    const title = { D: "Declared", W: "Written", R: "Read" }[kind];
    b.title = `${title}, line ${span.line}: go there`;
    b.append(cell("span", kind, `xref-kind ${kind.toLowerCase()}`), cell("span", where, "xref-at"), cell("span", `line ${span.line}`, "xref-at"), cell("span", text, "xref-text"));
    li.append(b);
    return li;
  };
  const none = rows.length ? [] : [cell("p", "No tag matches this filter.", "panel-empty")];
  ui.xref.replaceChildren(
    bar,
    ...none,
    ...rows.map((row) => {
      const k = row.name.toLowerCase();
      const d = document.createElement("details");
      d.className = "xref-tag";
      d.dataset["tag"] = k;
      d.open = xrefOpen.has(k);
      if (k === selectedTag) d.classList.add("sel");
      const sum = document.createElement("summary");
      const type = cell("span", row.type, `type type-${row.type.toLowerCase().replace(/\W.*$/, "")}`);
      const rw = cell("span", `${row.writes} W · ${row.reads} R`, "xref-rw");
      rw.title = `Written ${plural(row.writes, "time")}, read ${plural(row.reads, "time")}`;
      const name = cell("span", row.name, "xref-name");
      name.append(" ", type);
      const where = cell("span", [row.declared, routinesText(row) || "no uses"].join(" · "), "xref-where");
      sum.append(name, rw, where);
      const ul = document.createElement("ul");
      ul.className = "xref-uses";
      if (row.declaredAt) ul.append(useBtn("D", row.declaredAt, "declared", (lines[row.declaredAt.line - 1] ?? "").trim(), row.name.length));
      for (const u of row.uses) ul.append(useBtn(u.write ? "W" : "R", u.span, u.routine || "(file)", u.text, row.name.length));
      const ren = cell("button", "Rename…", "xref-rename") as HTMLButtonElement;
      ren.type = "button";
      ren.title = `Rename ${row.name} everywhere it is written (F2)`;
      d.append(sum, ul, ren);
      return d;
    }),
  );
}

function showTagsView(v: "list" | "xref"): void {
  if (tagsView === v) return;
  tagsView = v;
  renderTags();
}

ui.tabTags.addEventListener("click", () => showTagsView("list"));
ui.tabXref.addEventListener("click", () => showTagsView("xref"));
ui.tagsTabs.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  showTagsView(tagsView === "list" ? "xref" : "list");
  (tagsView === "list" ? ui.tabTags : ui.tabXref).focus();
  e.preventDefault();
});
// <details> toggles don't bubble: listen in the capture phase
ui.xref.addEventListener(
  "toggle",
  (e) => {
    const d = e.target as HTMLDetailsElement;
    const k = d.dataset["tag"];
    if (!k) return;
    if (d.open) xrefOpen.add(k);
    else xrefOpen.delete(k);
  },
  true,
);
ui.xref.addEventListener("keydown", (e) => {
  const k = (e.target as Element).closest<HTMLElement>("details[data-tag]")?.dataset["tag"];
  if (e.key !== "F2" || !k) return;
  e.preventDefault();
  openRename({ name: k });
});
ui.xref.addEventListener("click", (e) => {
  const t = e.target as Element;
  const f = t.closest<HTMLElement>(".xref-filter");
  if (f) {
    xrefFilter = f.dataset["filter"] as XrefFilter;
    renderTags();
    ui.xref.querySelector<HTMLElement>(`.xref-filter[data-filter="${xrefFilter}"]`)?.focus();
    return;
  }
  const d = t.closest<HTMLElement>("details[data-tag]");
  if (!d) return;
  const k = d.dataset["tag"];
  if (selectedTag !== k) {
    setSelectedTag(k);
    for (const x of ui.xref.querySelectorAll<HTMLElement>("details[data-tag]")) x.classList.toggle("sel", x.dataset["tag"] === selectedTag);
  }
  if (t.closest(".xref-rename") && k) {
    openRename({ name: k });
    return;
  }
  const b = t.closest<HTMLElement>(".xref-use");
  if (!b) return;
  const line = Number(b.dataset["line"]);
  editor.select(line, Number(b.dataset["col"]), Number(b.dataset["end"]), false);
});

// ---------------------------------------------------------------------------------------------
// Where a tag is used (Phase 4c): click a tag row to light up its uses in the diagram
// ---------------------------------------------------------------------------------------------

function tagNamed(k: string | undefined): TagInfo | undefined {
  return k ? result?.tags.find((t) => t.name.toLowerCase() === k) : undefined;
}

function setSelectedTag(name: string | undefined): void {
  selectedTag = name?.toLowerCase();
  if (!tagNamed(selectedTag)) selectedTag = undefined;
  for (const tr of ui.tagBody.querySelectorAll<HTMLElement>("tr[data-tag]")) tr.classList.toggle("sel", tr.dataset["tag"] === selectedTag);
  applyTagHighlight();
  // Scroll the first element using it into view.
  const first = ui.stage.querySelector(".qsfc-tag");
  if (first) scrollIntoCanvas(first);
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** Outlines the steps and transitions using the picked tag, its name in their text, and the tabs of other routines using it. */
function applyTagHighlight(): void {
  for (const e of ui.stage.querySelectorAll(".qsfc-tag")) e.classList.remove("qsfc-tag");
  for (const span of ui.stage.querySelectorAll("tspan.qsfc-tag-name")) {
    const parent = span.parentNode;
    span.replaceWith(document.createTextNode(span.textContent ?? ""));
    parent?.normalize();
  }
  for (const b of ui.routineTabs.querySelectorAll(".uses-tag")) b.classList.remove("uses-tag");
  const tag = tagNamed(selectedTag);
  if (!tag || !doc) return;
  for (const id of tagElements(drawn?.diagram.graph, tag.uses)) {
    const g = stageElement(id);
    if (!g) continue;
    g.classList.add("qsfc-tag");
    for (const text of g.querySelectorAll("text.qsfc-code")) emphasizeName(text, tag.name);
  }
  const routines = result?.routines ?? [];
  if (routines.length > 1) {
    for (const i of routinesUsing(routines, tag.uses)) {
      if (i === shownIndex) continue;
      const b = ui.routineTabs.querySelector(`[data-index="${i}"]`);
      if (b) {
        b.classList.add("uses-tag");
        b.setAttribute("title", `${b.getAttribute("title")?.replace(/ · uses .*$/, "") ?? ""} · uses ${tag.name}`);
      }
    }
  }
}

/** Wraps each whole-word `name` in the text nodes of an SVG <text> in a <tspan class="qsfc-tag-name">. */
function emphasizeName(text: Element, name: string): void {
  for (const node of [...text.childNodes]) {
    if (node.nodeType !== Node.TEXT_NODE) continue; // the <title> holding the full text
    const parts = splitOnName(node.textContent ?? "", name);
    if (!parts.some((p) => p.hit)) continue;
    const frag = document.createDocumentFragment();
    for (const p of parts) {
      if (!p.hit) frag.append(p.text);
      else {
        const t = document.createElementNS(SVG_NS, "tspan");
        t.setAttribute("class", "qsfc-tag-name");
        t.textContent = p.text;
        frag.append(t);
      }
    }
    node.replaceWith(frag);
  }
}

/** Moves the editor to the next use of the tag after the cursor (cycling), selecting it. */
function goToNextUse(tag: TagInfo, focusEditor: boolean): void {
  const u = nextUse(tag.uses, cursor);
  if (!u) return;
  editor.select(u.line, u.col, u.endLine === u.line && u.endCol !== undefined ? u.endCol : u.col + tag.name.length, focusEditor);
  toast(`${tag.name}: use ${useIndex(tag.uses, u)} of ${tag.uses.length}, line ${u.line}`);
}

ui.tagBody.addEventListener("click", (e) => {
  const tr = (e.target as Element).closest<HTMLElement>("tr[data-tag]");
  if (!tr) return;
  const k = tr.dataset["tag"];
  if ((e.target as Element).closest(".uses-btn")) {
    if (selectedTag !== k) setSelectedTag(k);
    const tag = tagNamed(k);
    if (tag) goToNextUse(tag, false);
    tr.focus();
    return;
  }
  setSelectedTag(selectedTag === k ? undefined : k);
});

ui.tagBody.addEventListener("keydown", (e) => {
  const tr = (e.target as Element).closest<HTMLElement>("tr[data-tag]");
  if (!tr || e.target !== tr || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = tr.dataset["tag"];
  if (e.key === "Enter") {
    if (selectedTag !== k) setSelectedTag(k);
    const tag = tagNamed(k);
    if (tag) goToNextUse(tag, false);
  } else if (e.key === " ") {
    setSelectedTag(selectedTag === k ? undefined : k);
  } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    const next = (e.key === "ArrowDown" ? tr.nextElementSibling : tr.previousElementSibling) as HTMLElement | null;
    next?.focus();
  } else if (e.key === "F2" && k) openRename({ name: k });
  else return;
  e.preventDefault();
});

function renderProblems(): void {
  const diags = orderProblems(diagnostics);
  ui.problemCount.textContent = String(diags.length);
  const { errors } = countProblems(diags);
  ui.problemCount.className = `count${errors ? " err" : diags.length ? " warn" : ""}`;
  ui.problemsCopy.hidden = diags.length === 0;
  if (diags.length === 0) {
    const li = cell("li", doc ? "No problems in this chart." : "No chart open.", "problem-empty");
    ui.problemList.replaceChildren(li);
    return;
  }
  const items = diags.map((d) => {
    const li = document.createElement("li");
    const b = document.createElement("button");
    b.type = "button";
    b.className = `problem ${d.severity}`;
    const k = problemKey(d);
    b.dataset["key"] = k;
    b.setAttribute("aria-pressed", String(k === selectedProblem));
    const sev = cell("span", d.severity === "error" ? "✕" : "!", "sev");
    sev.setAttribute("aria-hidden", "true");
    const label = cell("span", d.severity === "error" ? "Error" : "Warning", "sr-only");
    // the code opens its Help (Reference → Problems); the rest of the row goes to the line
    const code = cell("span", d.code, "code code-help");
    code.title = `${d.code} in Help: what it means, how to fix it (or press ? on the problem)`;
    code.addEventListener("click", (e) => {
      e.stopPropagation();
      selectProblem(k);
      help.openProblem(d.code);
    });
    const body = document.createElement("span");
    body.className = "text";
    body.append(cell("span", d.message, "msg"));
    if (d.hint) body.append(cell("span", `hint: ${d.hint}`, "hint"));
    const loc = cell("span", problemLocation(d), "loc");
    loc.title = `Line ${d.span.line}, column ${d.span.col}`;
    b.append(sev, label, code, body, loc);
    b.addEventListener("click", () => {
      selectProblem(k);
      editor.goTo(d.span.line, d.span.col, true);
    });
    // I1 (Phase 4d+): the text of a problem can be copied (Ctrl+C on it, or its Copy button)
    b.addEventListener("keydown", (e) => {
      if (e.key === "?") {
        e.preventDefault();
        help.openProblem(d.code);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c") {
        e.preventDefault();
        void copyProblems([d]);
      }
    });
    const copy = cell("button", "Copy", "problem-copy") as HTMLButtonElement;
    copy.type = "button";
    copy.title = "Copy this problem as text";
    copy.setAttribute("aria-label", `Copy ${d.code} as text`);
    copy.addEventListener("click", () => void copyProblems([d]));
    li.append(b, copy);
    return li;
  });
  ui.problemList.replaceChildren(...items);
}

function renderStatus(): void {
  if (!doc) {
    ui.statusFile.textContent = "No chart open";
    ui.statusCounts.textContent = "";
    ui.statusProblems.replaceChildren();
    ui.statusCursor.textContent = "";
    return;
  }
  ui.statusFile.textContent = doc.file.name;
  const routines = result?.routines ?? [];
  const multi = routines.length > 1;
  const v = activeView();
  ui.statusRoutines.hidden = !multi;
  ui.statusRoutines.textContent = multi ? routineSummary(routines) : "";
  ui.statusRoutine.hidden = !multi || !v.active;
  ui.statusRoutine.replaceChildren(...(multi && v.active ? [cell("b", v.active.name)] : []));
  ui.statusRoutine.title = v.active ? `Active routine (${v.active.kind.toUpperCase()})` : "";
  const c = chartCounts(v.active?.graph);
  ui.statusCounts.textContent =
    v.active?.kind === "st"
      ? `ST routine · ${plural(v.active.node.kind === "st" ? v.active.node.body.length : 0, "line")}`
      : v.active?.node.kind === "ladder"
        ? `ladder routine · ${plural(v.active.node.rungs.length, "rung")}`
      : c
        ? `${plural(c.steps, "step")} · ${plural(c.transitions, "transition")} · ${plural(c.branches, "branch", "branches")}`
        : v.stale
          ? "Showing last valid diagram"
          : "No diagram";
  const { errors, warnings } = countProblems(diagnostics);
  ui.statusProblems.replaceChildren(
    cell("span", plural(errors, "error"), errors ? "err" : "ok"),
    cell("span", plural(warnings, "warning"), warnings ? "warn" : ""),
  );
  ui.statusCursor.textContent = `Ln ${cursor.line}, Col ${cursor.col}`;
}

// ---------------------------------------------------------------------------------------------
// Problems selection, cursor highlight and diagram clicks
// ---------------------------------------------------------------------------------------------

function setProblemsOpen(open: boolean): void {
  ui.problems.classList.toggle("collapsed", !open);
  ui.problemsToggle.setAttribute("aria-expanded", String(open));
  ui.splitProblems.hidden = !open;
  // the problem list, or the trace while simulating
  syncTraceShown();
}

installTestsPanel({
  goTo: (line) => editor.goTo(line, 1, true),
  simulate: simulateTest,
  reveal() {
    if (!view.problemsOpen) setView({ problemsOpen: true });
    hideTrace();
  },
  shown: syncTraceShown,
});
ui.problemsToggle.addEventListener("click", () => setView({ problemsOpen: !view.problemsOpen }));
ui.problemsCopy.addEventListener("click", () => void copyProblems(orderProblems(diagnostics)));

/** Copies problems as the CLI prints them (`file:line:col: error E405: …`). */
async function copyProblems(diags: readonly Diagnostic[]): Promise<void> {
  if (!diags.length) return;
  const text = problemsText(diags, doc?.file.name ?? "chart.qsfc");
  if (await copyText(text)) toast(diags.length === 1 ? `Copied ${diags[0]!.code}` : `Copied ${plural(diags.length, "problem")}`);
  else toast("Could not copy: the browser blocked the clipboard", "error");
}

/** Text to the clipboard: the async clipboard, else a selection-based copy (some file:// pages, older browsers). */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // the selection-based copy below
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
  const back = document.activeElement as HTMLElement | null;
  document.body.append(area);
  area.select();
  const ok = document.execCommand("copy");
  area.remove();
  back?.focus();
  return ok;
}

/**
 * File → Copy link to this chart: the app's address with the chart in it (app/share.ts). From a
 * copy on disk (file://) the link points to the published app, so others can open it.
 */
async function copyChartLink(): Promise<void> {
  if (!doc) {
    toast("Open a chart to share it", "error");
    return;
  }
  const web = location.protocol === "http:" || location.protocol === "https:";
  const base = web ? location.href.split("#")[0]! : PUBLISHED_APP;
  const link = `${base}#${chartLink(editor.getText(), doc.file.name.replace(/\.qsfc$/i, ""))}`;
  if (!(await copyText(link))) {
    toast("Could not copy: the browser blocked the clipboard", "error");
    return;
  }
  // a very long link may be cut by some mail and chat apps
  toast(link.length > LONG_LINK ? `Link copied (${Math.round(link.length / 1000)} k characters: some apps cut long links; send the .qsfc file instead)` : "Link copied: whoever opens it gets this chart as a new file");
}

function selectProblem(k: string | undefined): void {
  selectedProblem = k;
  for (const b of ui.problemList.querySelectorAll<HTMLElement>("button.problem")) {
    b.setAttribute("aria-pressed", String(b.dataset["key"] === k));
  }
  applySelectionHighlight(true);
}

function stageElement(id: string): Element | null {
  return ui.stage.querySelector(`[data-id="${CSS.escape(id)}"]`);
}

function applySelectionHighlight(scroll: boolean): void {
  for (const e of ui.stage.querySelectorAll(".qsfc-hl")) e.classList.remove("qsfc-hl");
  for (const e of ui.tagBody.querySelectorAll(".hl")) e.classList.remove("hl");
  if (!doc || !selectedProblem || !result) return;
  const d = diagnostics.find((x) => problemKey(x) === selectedProblem);
  if (!d) return;
  const id = problemTarget(d, drawn?.diagram.graph);
  if (id) {
    const target = stageElement(id);
    if (target) {
      target.classList.add("qsfc-hl");
      if (scroll) scrollIntoCanvas(target);
    }
  }
  const decls = new Map(result.chart.tagDecls.map((t) => [t.name.text, t.span.line] as const));
  const tag = problemTag(d, result.tags, decls);
  if (tag) {
    const row = ui.tagBody.querySelector(`tr[data-tag="${CSS.escape(tag.toLowerCase())}"]`);
    if (row) {
      row.classList.add("hl");
      if (scroll) row.scrollIntoView({ block: "nearest" });
    }
  }
}

let cursorElement: string | undefined;
/** Highlights the diagram element written on the cursor line. */
function highlightCursorElement(scroll: boolean): void {
  if (ladderDrawn) {
    highlightLadderCursor();
    return;
  }
  const id = doc ? elementAtLine(drawn?.diagram.graph, cursor.line) : undefined;
  const changed = id !== cursorElement;
  cursorElement = id;
  for (const e of ui.stage.querySelectorAll(".qsfc-cur")) {
    if (e.getAttribute("data-id") !== id) e.classList.remove("qsfc-cur");
  }
  if (!id) return;
  const target = stageElement(id);
  if (!target) return;
  target.classList.add("qsfc-cur");
  if (scroll && changed) scrollIntoCanvas(target);
}

/** Centers an SVG element in the canvas when it is not fully visible. */
function scrollIntoCanvas(target: Element): void {
  if (ui.canvas.hidden) return;
  const r = target.getBoundingClientRect();
  const c = ui.canvas.getBoundingClientRect();
  const visible = r.left >= c.left && r.right <= c.right && r.top >= c.top && r.bottom <= c.bottom;
  if (visible) return;
  ui.canvas.scrollBy({
    left: r.left + r.width / 2 - (c.left + c.width / 2),
    top: r.top + r.height / 2 - (c.top + c.height / 2),
    behavior: "smooth",
  });
}

/** A click (not a drag) on the diagram: put the cursor on the element's line. */
function diagramClick(target: EventTarget | null, shift = false): void {
  if (simClick(target, shift)) return;
  if (ladderDrawn) {
    // a ladder part (or its rung) goes to its place in the text
    const at = (target as Element | null)?.closest?.("[data-line]");
    if (at) editor.goTo(Number(at.getAttribute("data-line")), Number(at.getAttribute("data-col")) || 1, true);
    return;
  }
  const graph = drawn?.diagram.graph;
  if (!graph) return;
  const ids: string[] = [];
  for (let n = target as Element | null; n && n !== ui.stage; n = n.parentElement) {
    const id = n.getAttribute?.("data-id");
    if (id) ids.push(id);
  }
  const id = pickElement(ids, graph);
  if (!id) return;
  const at = sourceOfElement(graph, id);
  if (at) editor.goTo(at.line, at.col, true);
}

// ---------------------------------------------------------------------------------------------
// Zoom, pan and the overview map: app/canvas-view.ts
// ---------------------------------------------------------------------------------------------

installCanvasView({
  hasDoc: () => !!doc,
  isLadder: () => !!ladderDrawn,
  overviewOn: () => view.overview,
  setOverviewOn: (on) => setView({ overview: on }),
  click: (target, shift) => diagramClick(target, shift),
});

// ---------------------------------------------------------------------------------------------
// Find in the diagram (Ctrl+F on the canvas, Phase 4c); the editor keeps CodeMirror's search
// ---------------------------------------------------------------------------------------------

const search: { matches: DiagramMatch[]; index: number } = { matches: [], index: -1 };

function openSearch(): void {
  if (!drawn) {
    toast("There is no diagram to search", "error");
    return;
  }
  ui.search.hidden = false;
  ui.searchInput.focus();
  ui.searchInput.select();
  refreshSearch();
}

function closeSearch(focusCanvas: boolean): void {
  ui.search.hidden = true;
  search.matches = [];
  search.index = -1;
  paintSearch();
  if (focusCanvas && !ui.canvas.hidden) ui.canvas.focus();
}

/** Recomputes the matches (new query or new diagram), keeping the current one when it still matches. */
function refreshSearch(): void {
  if (ui.search.hidden) return;
  const old = search.matches[search.index]?.id;
  search.matches = searchDiagram(drawn?.diagram.graph, ui.searchInput.value);
  const keep = search.matches.findIndex((m) => m.id === old);
  search.index = keep >= 0 ? keep : search.matches.length ? 0 : -1;
  paintSearch();
}

function paintSearch(): void {
  for (const e of ui.stage.querySelectorAll(".qsfc-find, .qsfc-find-cur")) e.classList.remove("qsfc-find", "qsfc-find-cur");
  ui.searchCount.textContent = matchLabel(search.index, search.matches.length, ui.searchInput.value);
  ui.search.classList.toggle("none", !!ui.searchInput.value.trim() && search.matches.length === 0);
  search.matches.forEach((m, i) => stageElement(m.id)?.classList.add(i === search.index ? "qsfc-find-cur" : "qsfc-find"));
}

/** Shows match `i`: scrolled into view, its text selected in the editor (the search box keeps the focus). */
function showMatch(i: number): void {
  search.index = i;
  paintSearch();
  const m = search.matches[i];
  if (!m) return;
  const target = stageElement(m.id);
  if (target) scrollIntoCanvas(target);
  editor.select(m.line, m.col, m.col + m.length, false);
}

function stepSearch(dir: 1 | -1): void {
  if (!search.matches.length) return;
  showMatch(cycleIndex(search.index, search.matches.length, dir));
}

ui.searchInput.addEventListener("input", () => {
  search.index = -1;
  refreshSearch();
  if (search.matches.length) showMatch(0);
});
ui.searchInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") stepSearch(e.shiftKey ? -1 : 1);
  else if (e.key === "Escape") closeSearch(true);
  else return;
  e.preventDefault();
  e.stopPropagation();
});
el("search-next").addEventListener("click", () => stepSearch(1));
el("search-prev").addEventListener("click", () => stepSearch(-1));
el("search-close").addEventListener("click", () => closeSearch(true));

// ---------------------------------------------------------------------------------------------
// Print / PDF view (Phase 4c): app/print-dialog.ts
// ---------------------------------------------------------------------------------------------

installPrint({
  input() {
    flushCompile();
    const r = result;
    if (!doc || !r) return undefined;
    return {
      program: r.program,
      routines: r.routines,
      tags: r.tags,
      source: editor.getText(),
      date: new Date(),
      diagram: (i) => {
        const routine = r.routines[i];
        if (routine?.node.kind === "ladder") return ladderSvgOf(routine);
        const d = routine && diagramOf(routine);
        return d && svgOf(d);
      },
    };
  },
  restoreTheme: () => applyTheme(view.theme),
});

// ---------------------------------------------------------------------------------------------
// Pane layout: splitters and the Tags toggle
// ---------------------------------------------------------------------------------------------

const SPLITTER = 6;
const narrow = (): boolean => window.innerWidth < NARROW;

function applyLayout(save = true): void {
  ui.body.style.setProperty("--cols", gridColumns(layout, SPLITTER));
  ui.problemList.style.setProperty("--problems-h", `${Math.round(layout.problemsHeight)}px`);
  ui.tagsPane.hidden = !layout.tagsOpen;
  ui.splitTags.hidden = !layout.tagsOpen;
  ui.tagsToggle.setAttribute("aria-pressed", String(layout.tagsOpen));
  ui.splitEditor.setAttribute("aria-valuenow", String(Math.round(layout.editorFrac * 100)));
  if (save) saveLayout(storage, layout);
}

/** Width shared by the editor and the diagram. */
function sharedWidth(): number {
  const tags = layout.tagsOpen ? layout.tagsWidth + SPLITTER : 0;
  return ui.body.clientWidth - SPLITTER - tags;
}

function moveSplitter(which: HTMLElement, startValue: number, delta: number): void {
  if (which === ui.splitEditor) {
    layout.editorFrac = dragFraction(startValue, delta, sharedWidth());
  } else if (which === ui.splitTags) {
    layout.tagsWidth = dragTags(startValue, delta, ui.body.clientWidth - 2 * MIN_PANE - 2 * SPLITTER);
  } else {
    layout.problemsHeight = dragProblems(startValue, delta, Math.max(120, window.innerHeight * 0.6));
  }
  applyLayout(false);
}

function splitterValue(which: HTMLElement): number {
  if (which === ui.splitEditor) return layout.editorFrac;
  if (which === ui.splitTags) return layout.tagsWidth;
  return layout.problemsHeight;
}

for (const sp of [ui.splitEditor, ui.splitTags, ui.splitProblems]) {
  const vertical = sp !== ui.splitProblems;
  sp.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, value: splitterValue(sp) };
    sp.setPointerCapture(e.pointerId);
    sp.classList.add("active");
    document.body.classList.add(vertical ? "resizing-x" : "resizing-y");
    const move = (ev: PointerEvent): void => moveSplitter(sp, start.value, vertical ? ev.clientX - start.x : ev.clientY - start.y);
    const up = (): void => {
      sp.removeEventListener("pointermove", move);
      sp.removeEventListener("pointerup", up);
      sp.removeEventListener("pointercancel", up);
      sp.classList.remove("active");
      document.body.classList.remove("resizing-x", "resizing-y");
      saveLayout(storage, layout);
    };
    sp.addEventListener("pointermove", move);
    sp.addEventListener("pointerup", up);
    sp.addEventListener("pointercancel", up);
  });
  sp.addEventListener("keydown", (e) => {
    const d = keyDelta(e.key, e.shiftKey, vertical ? "vertical" : "horizontal");
    if (!d) return;
    e.preventDefault();
    moveSplitter(sp, splitterValue(sp), d);
    saveLayout(storage, layout);
  });
  sp.addEventListener("dblclick", () => {
    if (sp === ui.splitEditor) layout.editorFrac = 0.42;
    else if (sp === ui.splitTags) layout.tagsWidth = 320;
    else layout.problemsHeight = 160;
    applyLayout();
  });
}

ui.tagsToggle.addEventListener("click", () => {
  layout.tagsOpen = !layout.tagsOpen;
  applyLayout();
});

let resizeFrame: number | undefined;
window.addEventListener("resize", () => {
  if (resizeFrame !== undefined) return;
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = undefined;
    document.documentElement.classList.toggle("narrow", narrow());
  });
});

// ---------------------------------------------------------------------------------------------
// Tags sorting
// ---------------------------------------------------------------------------------------------

for (const b of ui.tagTable.querySelectorAll<HTMLButtonElement>("button.sort")) {
  b.addEventListener("click", () => {
    tagSort = nextTagSort(tagSort, b.dataset["sort"] as TagSortKey);
    renderTags();
    applySelectionHighlight(false);
  });
}

// ---------------------------------------------------------------------------------------------
// Menus (menu button pattern: mouse and keyboard, Escape closes)
// ---------------------------------------------------------------------------------------------

fillExampleMenu();
installMenuBar((item) => runCommand(item));

function runCommand(item: HTMLElement): void {
  const cmd = item.dataset["cmd"];
  if (item.getAttribute("aria-disabled") === "true") {
    toast(item.title || "Not available now", "error");
    return;
  }
  switch (cmd) {
    case "new":
      void newChart("");
      break;
    case "open":
      void openFile();
      break;
    case "save":
      void save(false);
      break;
    case "save-as":
      void save(true);
      break;
    case "share-link":
      void copyChartLink();
      break;
    case "watch":
      void watchFile();
      break;
    case "reload":
      void reloadFromDisk();
      break;
    case "export-l5x":
      exportL5XCmd();
      break;
    case "export-svg":
      exportSvgCmd();
      break;
    case "tidy":
      void tidyCmd();
      break;
    case "import-l5x":
      void importCmd();
      break;
    case "cheatsheet":
      help.open("cheatsheet");
      break;
    case "simulate":
      if (currentSim()) stopSim();
      else startSim();
      break;
    case "help-learning":
      help.open("learning");
      break;
    case "help-reference":
      help.open("reference");
      break;
    case "about":
      showAbout();
      break;
    case "download-app":
      void downloadApp();
      break;
    case "numbers":
      setView({ numbers: !view.numbers });
      break;
    case "actions":
      setView({ showActions: !view.showActions });
      break;
    case "rung-power":
      setView({ rungPower: !view.rungPower });
      if (currentSim()) renderSim();
      break;
    case "overview":
      setView({ overview: !view.overview });
      scheduleOverview();
      break;
    case "structure-column":
      setView({ structureColumn: !view.structureColumn });
      break;
    case "syntax":
      setView({ syntax: (item.dataset["value"] as Syntax | undefined) ?? "vivid" });
      break;
    case "print":
      printCmd();
      break;
      break;
    case "example":
      void openExample(item.dataset["value"] ?? "");
      break;
    case "theme":
      setView({ theme: (item.dataset["value"] as Theme | undefined) ?? "system" });
      break;
  }
}

ui.exportBtn.addEventListener("click", () => runCommand(ui.exportBtn));
ui.simBtn.addEventListener("click", () => runCommand(ui.simBtn));
el("welcome-open").addEventListener("click", () => void openFile());
el("welcome-new").addEventListener("click", () => void newChart(STARTER));

// ---------------------------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------------------------

const CHEATSHEET_NAME = "qsfc-cheatsheet.html";
let cheatsheetUrl: string | undefined;

/**
 * Opens the cheat sheet in a new tab (to put beside the app in split screen). It is a
 * Blob URL of the inlined page, so it works offline; kept alive so the tab can be reloaded.
 * If a popup blocker stops the tab, the page is downloaded instead.
 */
function openCheatSheet(): void {
  cheatsheetUrl ??= URL.createObjectURL(new Blob([QSFC_CHEATSHEET], { type: "text/html" }));
  openUrl(cheatsheetUrl, CHEATSHEET_NAME, QSFC_CHEATSHEET);
}

/** Opens an HTML page in a new tab, or downloads it when the tab is blocked. */
function openUrl(url: string, fileName: string, html: string): void {
  let tab: Window | null = null;
  try {
    tab = window.open(url, "_blank");
  } catch {
    tab = null;
  }
  if (!tab) {
    download(fileName, html, "text/html");
    toast(`The new tab was blocked: downloaded ${fileName} instead`);
  }
}

// ---------------------------------------------------------------------------------------------
// Help: Learning qSFC, Reference, cheat sheet (Phase 4d+, docs/mockups/help)
// ---------------------------------------------------------------------------------------------

const help = createHelp(el("help"), {
  makeEditor: (parent, cb) => createEditor(parent, cb),
  completionFor,
  svg: (r, i, live, ladder) => {
    const routine = r.routines[i]!;
    if (routine.node.kind === "ladder") {
      return ladderRoutineSvg(routine.node.rungs, routine.lines.to, { look: "textbook", name: routine.name, ...(ladder ? { sim: ladder } : {}) });
    }
    const d = diagramOf(r.routines[i]!);
    return d ? svgOf(d, live) : "";
  },
  openInEditor: (source, label) => void openHelpExample(source, label),
  cheatsheetHtml: QSFC_CHEATSHEET,
  openPage: (html, fileName) => {
    if (fileName === CHEATSHEET_NAME) {
      openCheatSheet();
      return;
    }
    openUrl(URL.createObjectURL(new Blob([html], { type: "text/html" })), fileName, html);
  },
  onClose: () => {
    if (doc) editor.focus();
  },
});

/** A Help playground's code as a new, unsaved file. */
async function openHelpExample(source: string, label: string): Promise<void> {
  if (!(await confirmDiscard(`open the example ${label}`))) return;
  help.close();
  stopWatch(false);
  const name = `example_${label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "help"}.qsfc`;
  setDoc(newFileState(name), source, undefined, source);
  editor.goTo(1, 1, true);
  toast(`Opened ${label} in the editor`);
}

/**
 * A chart in the address (`#name=…&code=…`, app/share.ts): opened as a new, unsaved file (asking
 * first about unsaved changes); the address is then cleared, so a reload doesn't open it again.
 */
async function openFromLink(): Promise<void> {
  const shared = chartFromLink(location.hash);
  if (!shared) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (!(await confirmDiscard(`open ${shared.fileName}`))) return;
  stopWatch(false);
  setDoc(newFileState(shared.fileName), shared.source, undefined, shared.source);
  editor.goTo(1, 1, true);
  toast(`Opened ${shared.fileName} from the link`);
}

/** Served from the web (GitHub Pages): File offers the app itself as one HTML file. Opened from disk, it already is one. */
function offerOfflineCopy(): void {
  const web = location.protocol === "http:" || location.protocol === "https:";
  ui.offlineItem.hidden = !web;
  ui.offlineSep.hidden = !web;
}

/** File → Download QuickSFC for offline use: the page's own file, as served (not the live page). */
async function downloadApp(): Promise<void> {
  try {
    const res = await fetch(location.href.split("#")[0]!, { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    download("QuickSFC.html", await res.text(), "text/html");
    toast("Downloaded QuickSFC.html: open it from your disk, it works offline");
  } catch (e) {
    toast(`Could not download the app: ${(e as Error).message}`, "error");
  }
}

function showAbout(): void {
  const about = el<HTMLDialogElement>("about");
  el("about-version").textContent = QSFC_VERSION;
  el("about-build").textContent = `Built ${QSFC_BUILT}${QSFC_VERSION.endsWith("+") ? ", with changes not yet committed" : ""}.`;
  about.showModal();
}

// Global shortcuts (capture phase, so they also work while the editor has focus).
window.addEventListener(
  "keydown",
  (e) => {
    if (e.key === "F5" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !help.isOpen) {
      e.preventDefault();
      e.stopPropagation();
      if (currentSim()) stopSim();
      else startSim();
      return;
    }
    if (e.key === "F1" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      hideMenu(false);
      if (help.isOpen) help.close();
      else help.open("cheatsheet");
      return;
    }
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || ui.tidy.open) return;
    const k = e.key.toLowerCase();
    if (ui.printDlg.open) {
      if (k === "p") e.preventDefault(); // already asking what to print
      return;
    }
    let run: (() => void) | undefined;
    // Ctrl+F in the diagram (canvas, tabs, map or the search box) searches the diagram; in the editor, CodeMirror's search.
    const inDiagram = ui.canvasWrap.contains(document.activeElement);
    if (!e.altKey && !e.shiftKey && k === "f" && inDiagram && !ui.canvas.hidden) run = () => openSearch();
    if (e.altKey && !e.shiftKey && (k === "n" || e.code === "KeyN")) run = () => void newChart("");
    else if (!e.altKey && !e.shiftKey && k === "o") run = () => void openFile();
    else if (!e.altKey && k === "s") run = () => void save(e.shiftKey);
    else if (!e.altKey && !e.shiftKey && k === "e") run = () => runCommand(ui.exportBtn);
    else if (!e.altKey && !e.shiftKey && k === "p") run = () => printCmd();
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    hideMenu(false);
    run();
  },
  true,
);

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  const inEditor = ui.editorHost.contains(e.target as Node);
  if (menuIsOpen()) hideMenu(true);
  else if (!ui.search.hidden && ui.canvasWrap.contains(e.target as Node)) closeSearch(true);
  else if (selectedTag && !inEditor) setSelectedTag(undefined);
  else if (selectedProblem && !inEditor) selectProblem(undefined);
});

// ---------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------

ui.watchItem.hidden = !canPickOpen;
offerOfflineCopy();
ui.reloadItem.hidden = canPickOpen;
document.documentElement.classList.toggle("narrow", narrow());
applyTheme(view.theme);
syncViewMenu();
setProblemsOpen(view.problemsOpen);
applyLayout(false);
renderAll();
renderDiagram(false);
void openFromLink();
tabs.ask();
window.setTimeout(() => {
  orphans = tabs.orphans();
  renderDrafts();
}, PING_WAIT);
window.addEventListener("hashchange", () => void openFromLink());
