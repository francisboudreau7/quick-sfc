/**
 * The Import dialog (Phase 4d): a Studio program export back to qSFC, opened as a new unsaved
 * file. The pure part is app/importl5x.ts.
 */
import { importL5X, type ImportResult } from "../src/import/index.js";
import { renderStudioSketch } from "../src/render/sketch.js";
import { cell, el, toast, ui } from "./dom.js";
import { pickL5X } from "./files.js";
import { plural } from "./format.js";
import { importFileName, importProblem, noteItems, notesTitle, previewHtml, routineStatus } from "./importl5x.js";
import { openTidy } from "./tidy-dialog.js";
import { decodeL5X } from "./tidy.js";

/** What the dialog needs from the window. */
export interface ImportHost {
  /** A ladder routine of imported text, drawn (undefined when it has no rungs to draw). */
  ladderPreview(source: string, name: string): string | undefined;
  /**
   * Opens `source` in the editor as a new unsaved file named `fileName`, after asking about
   * unsaved changes ("… before you `action`?"). Resolves false when the user said no.
   */
  openAsNewFile(action: string, fileName: string, source: string): Promise<boolean>;
}

interface ImportState {
  file: File;
  fileName: string;
  /** The file's text as read. */
  original: string;
  result: ImportResult;
  /** Index of the routine shown in the Studio pane. */
  shown: number;
  returnFocus: HTMLElement | null;
}

let host: ImportHost;
let impState: ImportState | undefined;

/** File → Import → Studio 5000 L5X program. */
export async function importCmd(): Promise<void> {
  await pickL5X(ui.importInput, (file) => openImport(file, el("file-btn")));
}

export async function openImport(file: File, returnFocus: HTMLElement | null = document.activeElement as HTMLElement | null): Promise<void> {
  let original: string;
  try {
    original = decodeL5X(await file.arrayBuffer());
  } catch (e) {
    toast(`Could not read ${file.name}: ${(e as Error).message}`, "error");
    return;
  }
  ui.impMove.checked = false;
  const result = importL5X(original);
  const problem = importProblem(file.name, result);
  if (problem) {
    toast(problem, "error");
    return;
  }
  impState = { file, fileName: file.name, original, result, shown: firstSfc(result), returnFocus: impState?.returnFocus ?? returnFocus };
  ui.impFile.textContent = file.name;
  ui.impProgram.replaceChildren(...result.programs.map((p) => new Option(p, p, false, p === result.program)));
  ui.impProgramWrap.hidden = result.programs.length < 2;
  renderImport();
  if (!ui.imp.open) ui.imp.showModal();
  ui.impOpen.focus();
}

function firstSfc(result: ImportResult): number {
  const i = result.routines.findIndex((r) => r.imported && r.type === "SFC");
  return i >= 0 ? i : 0;
}

export function chooseImportProgram(name: string): void {
  const s = impState;
  if (!s) return;
  const result = importL5X(s.original, { program: name, sfcTagsAtProgram: ui.impMove.checked });
  if (result.error) {
    toast(`${s.fileName}: ${result.error}`, "error");
    return;
  }
  s.result = result;
  s.shown = firstSfc(result);
  renderImport();
}

/** For window.qsfc: the dialog's state. */
export function importDebugState() {
  return impState && { fileName: impState.fileName, program: impState.result.program, programs: impState.result.programs, shown: impState.shown, source: impState.result.source, notes: impState.result.notes };
}

function renderImport(): void {
  const s = impState;
  if (!s) return;
  const r = s.result;
  ui.impMoveWrap.hidden = r.controllerSfcTags === 0;
  ui.impMoveText.textContent = `Make the ${plural(r.controllerSfcTags, "controller-scope step tag")} program tags`;
  ui.impMoveWrap.title =
    "In Studio these step and transition tags are controller tags. Checked: they become program tags (the usual place). Unchecked: the file lists them on `sfc tags`, so the export keeps them at controller scope.";
  ui.impBody.replaceChildren(
    ...r.routines.map((x, i) => {
      const tr = document.createElement("tr");
      tr.dataset["i"] = String(i);
      if (i === s.shown) {
        tr.className = "sel";
        tr.setAttribute("aria-current", "true");
      }
      const show = document.createElement("button");
      show.type = "button";
      show.className = "tidy-show";
      show.title = "Show it as Studio draws it";
      const kind = document.createElement("span");
      kind.className = "tidy-kind";
      kind.textContent = `(${x.type})`;
      show.append(`${x.name} `, kind);
      const tdName = cell("td", "");
      tdName.append(show);
      const st = routineStatus(x);
      tr.append(tdName, cell("td", st.text, `st-${st.kind}`));
      return tr;
    }),
  );
  const shown = r.routines[s.shown];
  const ladder = shown?.type === "RLL" ? host.ladderPreview(r.source, shown.name) : undefined;
  if (shown?.type === "SFC") {
    ui.impStudio.innerHTML = renderStudioSketch(s.original, shown.name);
    ui.impStudioSub.textContent = `· ${shown.name}`;
  } else if (ladder) {
    // a ladder routine: drawn from its rungs as imported (Phase 5b)
    ui.impStudio.innerHTML = ladder;
    ui.impStudioSub.textContent = `· ${shown!.name}`;
  } else {
    const p = document.createElement("p");
    p.className = "imp-sketch-none";
    p.textContent = shown ? `${shown.name} is ${shown.type === "ST" ? "an ST routine" : `a ${shown.type} routine`}: no chart to draw.` : "";
    ui.impStudio.replaceChildren(p);
    ui.impStudioSub.textContent = shown ? `· ${shown.name}` : "";
  }
  const pre = document.createElement("pre");
  pre.innerHTML = previewHtml(r.source);
  ui.impCode.replaceChildren(pre);
  ui.impCodeSub.textContent = r.errors ? `· ${plural(r.errors, "error")} to fix in the editor` : "· no errors";
  ui.impNotesTitle.textContent = notesTitle(r.notes);
  ui.impNotes.replaceChildren(
    ...noteItems(r.notes).map((n) => {
      const li = document.createElement("li");
      li.className = n.level === "warning" ? "w" : "i";
      li.textContent = n.text;
      return li;
    }),
  );
  ui.impNote.textContent = `Opens as a new file, ${importFileName(r.program)} (not saved yet). Check it against the original: the conversion may contain errors. Export it again with File → Export L5X.`;
  for (const pane of [ui.impStudio, ui.impCode]) pane.scrollTo(0, 0);
}

/** "Open in the editor": the imported text as a new, unsaved file (asks first about unsaved changes). */
export async function acceptImport(): Promise<boolean> {
  const s = impState;
  if (!s) return false;
  const { source, program } = s.result;
  ui.imp.close();
  if (!(await host.openAsNewFile(`open the program imported from ${s.fileName}`, importFileName(program), source))) return false;
  toast(`Imported ${program} from ${s.fileName}`);
  return true;
}

/** The dialog's event handlers (once, at startup). */
export function installImportDialog(h: ImportHost): void {
  host = h;
  ui.importInput.addEventListener("change", () => {
    const file = ui.importInput.files?.[0];
    if (file) void openImport(file, el("file-btn"));
  });
  ui.impProgram.addEventListener("change", () => chooseImportProgram(ui.impProgram.value));
  // SPEC §7.7: the import mirrors the L5X; this moves controller-scope step tags to the program
  ui.impMove.addEventListener("change", () => impState && chooseImportProgram(impState.result.program));

  ui.impBody.addEventListener("click", (e) => {
    const tr = (e.target as Element).closest<HTMLElement>("tr[data-i]");
    if (!impState || !tr) return;
    const i = Number(tr.dataset["i"]);
    if (i === impState.shown) return;
    impState.shown = i;
    renderImport();
    ui.impBody.querySelector<HTMLElement>(`tr[data-i="${i}"] .tidy-show`)?.focus();
  });

  ui.impOpen.addEventListener("click", () => void acceptImport());

  el("imp-tidy").addEventListener("click", () => {
    const s = impState;
    if (!s) return;
    const file = s.file;
    const back = s.returnFocus;
    ui.imp.close();
    void openTidy(file, back);
  });

  ui.imp.addEventListener("close", () => {
    if (ui.imp.open) return; // reopened (another file) meanwhile
    const back = impState?.returnFocus;
    impState = undefined;
    ui.impStudio.replaceChildren();
    ui.impCode.replaceChildren();
    if (back?.isConnected && back.offsetParent !== null && !ui.tidy.open) back.focus();
  });
}
