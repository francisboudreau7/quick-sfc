/**
 * Print / PDF (Phase 4c): File → Print… asks which parts to print, builds a print-only layout,
 * then window.print(). The browser's own Print command prints the same layout, everything
 * ticked. The pure part (the page's content) is app/print.ts.
 */
import { el, toast, ui } from "./dom.js";
import { buildPrintModel, DEFAULT_PRINT, printHtml, type PrintInput, type PrintOptions } from "./print.js";

/** What printing needs from the window. */
export interface PrintHost {
  /** The open chart, compiled now, as print input (without `include`); undefined when none is open. */
  input(): Omit<PrintInput, "include"> | undefined;
  /** Puts the window's own theme back after printing. */
  restoreTheme(): void;
}

let host: PrintHost;
/** window.print() was called by File → Print (the layout is already built). */
let printing = false;

/** File → Print… */
export function printCmd(): void {
  if (!host.input()) {
    toast("Open a chart first: there is nothing to print", "error");
    return;
  }
  ui.printDlg.returnValue = "";
  syncPrintGo();
  ui.printDlg.showModal();
  el("print-go").focus();
}

const printBox = (id: string): HTMLInputElement => el<HTMLInputElement>(id);
function printChoice(): PrintOptions {
  return { diagram: printBox("print-diagram").checked, tags: printBox("print-tags").checked, code: printBox("print-code").checked };
}
function syncPrintGo(): void {
  const c = printChoice();
  const go = el<HTMLButtonElement>("print-go");
  go.disabled = !c.diagram && !c.tags && !c.code;
  go.title = go.disabled ? "Tick at least one part" : "";
}

/** Builds the print-only layout (light colors, whatever the theme). Returns the number of routines. */
export function buildPrintView(include: PrintOptions): number {
  const input = host.input();
  if (!input) return 0;
  const model = buildPrintModel({ ...input, include });
  ui.printView.innerHTML = printHtml(model);
  for (const svg of ui.printView.querySelectorAll("svg")) {
    svg.removeAttribute("role");
    svg.setAttribute("aria-hidden", "true");
  }
  // Light colors when printing: the diagrams' dark palette follows the root's classes.
  const root = document.documentElement;
  root.classList.remove("qsfc-dark");
  root.classList.add("qsfc-light", "qsfc-printing");
  return model.routines.length;
}

export function clearPrintView(): void {
  ui.printView.replaceChildren();
  document.documentElement.classList.remove("qsfc-printing");
  host.restoreTheme();
}

/** The dialog's and the window's print handlers (once, at startup). */
export function installPrint(h: PrintHost): void {
  host = h;
  for (const id of ["print-diagram", "print-tags", "print-code"]) printBox(id).addEventListener("change", syncPrintGo);
  ui.printDlg.addEventListener("close", () => {
    if (ui.printDlg.returnValue !== "print") return;
    const choice = printChoice();
    // After the dialog has left the screen.
    window.setTimeout(() => {
      if (!buildPrintView(choice)) return;
      printing = true;
      window.print();
    }, 0);
  });
  // The browser's own Print command (its menu) prints the same layout, everything ticked.
  window.addEventListener("beforeprint", () => {
    if (!printing && host.input()) buildPrintView(DEFAULT_PRINT);
  });
  window.addEventListener("afterprint", () => {
    printing = false;
    clearPrintView();
  });
}
