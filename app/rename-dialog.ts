/**
 * The Rename dialog (F2, and Rename… in the cross reference): the new name, where it will be
 * written, and why it can't be. The rename itself is app/rename.ts.
 */
import type { CompileResult } from "../src/compile.js";
import { cell, toast, ui } from "./dom.js";
import { plural } from "./format.js";
import { newNameProblem, placesText, rename, renameAt, renameTarget, type RenameTarget } from "./rename.js";

export interface RenameHost {
  /** The latest compile (after what was just typed), its text and file name; undefined without a file. */
  file(): { result: CompileResult; source: string; fileName: string } | undefined;
  /** Why the text can't be changed now (simulating, watching). */
  locked(): string | undefined;
  /** Writes the new lines in the editor, as one change to undo. */
  apply(lines: string[], from: string, to: string): void;
  /** The dialog closed: where the focus goes back to. */
  closed(): void;
}

let host: RenameHost;
let open: { result: CompileResult; source: string; fileName: string; target: RenameTarget } | undefined;

/** A message with its `code` parts. */
function message(text: string): Node[] {
  return text.split("`").map((p, i) => (i % 2 ? cell("code", p) : document.createTextNode(p)));
}

/** Opens the dialog for the name at a place of the text, or for a tag by its name. */
export function openRename(what: { line: number; col: number } | { name: string }): void {
  const why = host.locked();
  if (why) {
    toast(why, "error");
    return;
  }
  const f = host.file();
  if (!f) return;
  const target = "name" in what ? renameTarget(f.result, f.source, what.name) : renameAt(f.result, f.source, what.line, what.col);
  if ("problem" in target) {
    toast(target.problem.replaceAll("`", ""), "error", 5000);
    return;
  }
  open = { ...f, target };
  ui.renameTitle.replaceChildren(`Rename the ${target.kind} `, cell("code", target.name));
  ui.renameInput.value = target.name;
  ui.renameNotes.replaceChildren(
    ...target.notes.map((n) => {
      const li = document.createElement("li");
      li.append(...message(n.charAt(0).toUpperCase() + n.slice(1)));
      return li;
    }),
  );
  ui.renameNotes.hidden = target.notes.length === 0;
  ui.renameTagHint.hidden = target.kind !== "tag";
  check();
  ui.renameDlg.showModal();
  ui.renameInput.focus();
  ui.renameInput.select();
}

/** The line under the name: where it is written, or what is wrong with the new one. */
function check(problem?: string): void {
  if (!open) return;
  const to = ui.renameInput.value.trim();
  const same = to === "" || to === open.target.name;
  const bad = problem ?? (same ? undefined : newNameProblem(open.result, open.target, to));
  ui.renameInfo.replaceChildren(...message(bad ?? placesText(open.target, open.result.routines, open.result.program.tests)));
  ui.renameInfo.classList.toggle("bad", !!bad);
  ui.renameInput.setAttribute("aria-invalid", String(!!bad));
  ui.renameGo.disabled = same || !!bad;
}

export function installRenameDialog(h: RenameHost): void {
  host = h;
  ui.renameInput.addEventListener("input", () => check());
  ui.renameDlg.querySelector("form")!.addEventListener("submit", (e) => {
    if ((e.submitter as HTMLButtonElement | null)?.value === "cancel" || !open) return;
    e.preventDefault();
    const to = ui.renameInput.value.trim();
    const { result, source, fileName, target } = open;
    const r = rename(result, source, target, to, fileName);
    if ("problem" in r) {
      check(r.problem);
      return;
    }
    ui.renameDlg.close();
    host.apply(r.lines, target.name, to);
    toast(`Renamed ${target.name} to ${to} in ${plural(target.at.length, "place")}: Ctrl+Z undoes it`);
  });
  ui.renameDlg.addEventListener("close", () => {
    open = undefined;
    host.closed();
  });
}
