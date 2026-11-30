/**
 * The Tidy dialog (Phase 4a): a Studio export in, the same file with a clean SFC layout out.
 * Works with or without a chart open; never touches the editor. The pure part is app/tidy.ts.
 */
import { renderStudioSketch } from "../src/render/sketch.js";
import { tidyL5X, type TidyReport } from "../src/tidy/index.js";
import { cell, el, toast, ui } from "./dom.js";
import { pickL5X, saveL5X } from "./files.js";
import { plural } from "./format.js";
import { canTick, decodeL5X, defaultTicked, programsLabel, statusLine, tidiedText, tidyFileName, tidyProblem } from "./tidy.js";

interface TidyState {
  fileName: string;
  /** The file's text as read, BOM and CRLF included. */
  original: string;
  /** tidyL5X(original).text: every tidiable routine tidied (for the After pane). */
  tidied: string;
  routines: TidyReport[];
  ticked: Set<string>;
  /** Index of the routine shown in the panes. */
  shown: number;
  /** Where the focus goes back when the dialog closes. */
  returnFocus: HTMLElement | null;
}

let tidyState: TidyState | undefined;

/** File → Import → Tidy a Studio 5000 L5X. */
export async function tidyCmd(): Promise<void> {
  await pickL5X(ui.tidyInput, (file) => openTidy(file, el("file-btn")));
}

export async function openTidy(file: File, returnFocus: HTMLElement | null = document.activeElement as HTMLElement | null): Promise<void> {
  let original: string;
  try {
    original = decodeL5X(await file.arrayBuffer());
  } catch (e) {
    toast(`Could not read ${file.name}: ${(e as Error).message}`, "error");
    return;
  }
  const result = tidyL5X(original);
  const problem = tidyProblem(file.name, result);
  if (problem) {
    toast(problem, "error");
    return;
  }
  const routines = result.routines;
  const first = routines.findIndex(canTick);
  tidyState = {
    fileName: file.name,
    original,
    tidied: result.text,
    routines,
    ticked: new Set(defaultTicked(routines)),
    shown: first >= 0 ? first : 0,
    returnFocus: tidyState?.returnFocus ?? returnFocus,
  };
  const programs = programsLabel(original);
  ui.tidyFile.textContent = programs ? `${file.name} · ${programs}` : file.name;
  ui.tidyNote.textContent = routines.some(canTick)
    ? "Only positions change. Import the saved file into Studio: right-click the program's task → Import Program, or replace the routine."
    : "Nothing to tidy: every SFC routine is already tidy or is left as it is.";
  renderTidyTable();
  renderTidyPanes();
  if (!ui.tidy.open) ui.tidy.showModal();
  (ui.tidySave.disabled ? el("tidy-cancel") : ui.tidySave).focus();
}

/** For window.qsfc: the dialog's state, and the text Save would write. */
export const tidyDebug = {
  get state() {
    return tidyState && { fileName: tidyState.fileName, routines: tidyState.routines, ticked: [...tidyState.ticked], shown: tidyState.shown };
  },
  output: () => tidyState && tidiedText(tidyState.original, [...tidyState.ticked]),
};

function renderTidyTable(): void {
  const t = tidyState;
  if (!t) return;
  const rows = t.routines.map((r, i) => {
    const tr = document.createElement("tr");
    tr.dataset["i"] = String(i);
    if (i === t.shown) {
      tr.className = "sel";
      tr.setAttribute("aria-current", "true");
    }
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = t.ticked.has(r.name);
    box.disabled = !canTick(r);
    box.setAttribute("aria-label", `Tidy ${r.name}`);
    const show = document.createElement("button");
    show.type = "button";
    show.className = "tidy-show";
    show.title = "Show it before and after";
    const kind = document.createElement("span");
    kind.className = "tidy-kind";
    kind.textContent = "(SFC)";
    show.append(`${r.name} `, kind);
    const st = statusLine(r);
    const tdTick = cell("td", "", "tick");
    tdTick.append(box);
    const tdName = cell("td", "");
    tdName.append(show);
    const extra = r.status === "tidied" ? "links, actions, conditions and tags unchanged" : "";
    tr.append(tdTick, tdName, cell("td", st.text, `st-${st.kind}`), cell("td", extra, "tidy-extra"));
    return tr;
  });
  ui.tidyBody.replaceChildren(...rows);
  const n = t.ticked.size;
  ui.tidySave.disabled = n === 0;
  ui.tidySave.title = n ? `Save ${tidyFileName(t.fileName)} with ${plural(n, "routine")} tidied` : "Tick a routine to tidy first";
}

function renderTidyPanes(): void {
  const t = tidyState;
  const r = t?.routines[t.shown];
  if (!t || !r) return;
  const ticked = t.ticked.has(r.name);
  ui.tidyBefore.innerHTML = renderStudioSketch(t.original, r.name);
  ui.tidyAfter.innerHTML = renderStudioSketch(ticked ? t.tidied : t.original, r.name);
  ui.tidyBeforeSub.textContent = `· ${r.name}`;
  ui.tidyAfterSub.textContent =
    r.status !== "tidied" ? `· ${r.name}, ${statusLine(r).text}` : ticked ? `· ${r.name}` : `· ${r.name}, not ticked: kept as it is`;
  for (const pane of [ui.tidyBefore, ui.tidyAfter]) pane.scrollTo(0, 0);
}

function showTidyRoutine(i: number, focus: "name" | "box"): void {
  const t = tidyState;
  if (!t) return;
  t.shown = i;
  renderTidyTable();
  renderTidyPanes();
  ui.tidyBody.querySelector<HTMLElement>(`tr[data-i="${i}"] ${focus === "box" ? "input" : ".tidy-show"}`)?.focus();
}

/** Writes the original text with only the ticked routines tidied, as is (BOM, CRLF kept). */
async function saveTidy(): Promise<void> {
  const t = tidyState;
  if (!t || !t.ticked.size) return;
  const saved = await saveL5X(tidyFileName(t.fileName), tidiedText(t.original, [...t.ticked]));
  if (!saved) return;
  ui.tidy.close();
  toast(saved.downloaded ? `Downloaded ${saved.name}: review and verify it in Studio 5000 before use` : `Saved ${saved.name}`);
}

/** The dialog's event handlers (once, at startup). */
export function installTidyDialog(): void {
  ui.tidyInput.addEventListener("change", () => {
    const file = ui.tidyInput.files?.[0];
    if (file) void openTidy(file, el("file-btn"));
  });

  ui.tidyBody.addEventListener("click", (e) => {
    const tr = (e.target as Element).closest<HTMLElement>("tr[data-i]");
    if (!tidyState || !tr || (e.target as Element).closest("input")) return; // a checkbox: the change handler
    const i = Number(tr.dataset["i"]);
    if (i !== tidyState.shown) showTidyRoutine(i, "name");
  });

  ui.tidyBody.addEventListener("change", (e) => {
    const t = tidyState;
    const box = e.target as HTMLInputElement;
    const tr = box.closest<HTMLElement>("tr[data-i]");
    if (!t || !tr) return;
    const i = Number(tr.dataset["i"]);
    const r = t.routines[i]!;
    if (box.checked) t.ticked.add(r.name);
    else t.ticked.delete(r.name);
    showTidyRoutine(i, "box");
  });

  ui.tidySave.addEventListener("click", () => void saveTidy());

  ui.tidy.addEventListener("close", () => {
    if (ui.tidy.open) return; // the close event is queued: reopened (another file) meanwhile
    const back = tidyState?.returnFocus;
    tidyState = undefined;
    ui.tidyBefore.replaceChildren();
    ui.tidyAfter.replaceChildren();
    if (back?.isConnected && back.offsetParent !== null) back.focus();
  });
}
