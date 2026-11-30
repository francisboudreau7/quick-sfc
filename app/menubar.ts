/**
 * The menu bar (WAI-ARIA menu button pattern): File, View, Examples, Help. Mouse and keyboard
 * (arrows, Home / End, Escape, Tab), hover switches between open menus, submenus (File → Import ▸,
 * Export ▸). Choosing an item closes the menu and runs its command (`data-cmd`).
 */
import { el } from "./dom.js";

interface Menu {
  button: HTMLButtonElement;
  list: HTMLElement;
}

let menus: Menu[] = [];
let openMenu: Menu | undefined;
/** The open submenu: a `.menu-sub` holds the trigger item and its `.sub` list. */
let openSub: HTMLElement | undefined;

/** A menu's own items (not those of its submenus), as shown now. */
const itemsOf = (m: Menu): HTMLElement[] =>
  [...m.list.querySelectorAll<HTMLElement>('[role^="menuitem"]')].filter((i) => !i.hidden && !i.closest(".sub"));
const subTrigger = (w: HTMLElement): HTMLElement => w.querySelector<HTMLElement>(":scope > [aria-haspopup]")!;
const subList = (w: HTMLElement): HTMLElement => w.querySelector<HTMLElement>(":scope > .sub")!;
const subItems = (w: HTMLElement): HTMLElement[] => [...subList(w).querySelectorAll<HTMLElement>('[role^="menuitem"]')].filter((i) => !i.hidden);

/** A menu is open. */
export const menuIsOpen = (): boolean => openMenu !== undefined;

function showSub(w: HTMLElement, focusFirst: boolean): void {
  if (openSub && openSub !== w) hideSub(false);
  openSub = w;
  subList(w).hidden = false;
  subTrigger(w).setAttribute("aria-expanded", "true");
  if (focusFirst) subItems(w)[0]?.focus();
}

function hideSub(focusTrigger: boolean): void {
  const w = openSub;
  if (!w) return;
  openSub = undefined;
  subList(w).hidden = true;
  subTrigger(w).setAttribute("aria-expanded", "false");
  if (focusTrigger) subTrigger(w).focus();
}

function showMenu(m: Menu, focus: "first" | "last" | "none" = "first"): void {
  if (openMenu && openMenu !== m) hideMenu(false);
  openMenu = m;
  m.list.hidden = false;
  m.button.setAttribute("aria-expanded", "true");
  m.button.classList.add("open");
  const items = itemsOf(m);
  if (focus !== "none") (focus === "first" ? items[0] : items[items.length - 1])?.focus();
}

/** Closes the open menu (and its submenu); `restoreFocus` puts the focus back on its button. */
export function hideMenu(restoreFocus: boolean): void {
  const m = openMenu;
  if (!m) return;
  hideSub(false);
  openMenu = undefined;
  m.list.hidden = true;
  m.button.setAttribute("aria-expanded", "false");
  m.button.classList.remove("open");
  if (restoreFocus) m.button.focus();
}

/** The menus' handlers (once, at startup, after the Examples menu has its items). */
export function installMenuBar(runCommand: (item: HTMLElement) => void): void {
  menus = [
    { button: el<HTMLButtonElement>("file-btn"), list: el("file-menu") },
    { button: el<HTMLButtonElement>("view-btn"), list: el("view-menu") },
    { button: el<HTMLButtonElement>("examples-btn"), list: el("examples-menu") },
    { button: el<HTMLButtonElement>("help-btn"), list: el("help-menu") },
  ];

  for (const w of document.querySelectorAll<HTMLElement>(".menu-sub")) {
    const trigger = subTrigger(w);
    trigger.addEventListener("pointerenter", () => {
      trigger.focus({ preventScroll: true });
      showSub(w, false);
    });
    trigger.addEventListener("click", () => {
      if (openSub === w && subList(w).contains(document.activeElement)) hideSub(true);
      else showSub(w, true);
    });
    subList(w).addEventListener("keydown", (e) => {
      const items = subItems(w);
      const i = items.indexOf(document.activeElement as HTMLElement);
      const move = (to: number): void => items[(to + items.length) % items.length]?.focus();
      switch (e.key) {
        case "ArrowDown":
          move(i + 1);
          break;
        case "ArrowUp":
          move(i - 1);
          break;
        case "Home":
          move(0);
          break;
        case "End":
          move(items.length - 1);
          break;
        case "ArrowLeft":
        case "Escape":
          hideSub(true);
          break;
        default:
          return; // ArrowRight, Tab: the menu bar handles them
      }
      e.preventDefault();
      e.stopPropagation();
    });
  }

  for (const m of menus) {
    m.button.addEventListener("click", () => {
      if (openMenu === m) hideMenu(false);
      else showMenu(m, "first");
    });
    m.button.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        showMenu(m, "first");
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        showMenu(m, "last");
      }
    });
    m.button.addEventListener("pointerenter", () => {
      // Menu bar behavior: once one menu is open, hovering another switches to it.
      if (openMenu && openMenu !== m) showMenu(m, "none");
    });
    m.list.addEventListener("keydown", (e) => {
      const items = itemsOf(m);
      const i = items.indexOf(document.activeElement as HTMLElement);
      const move = (to: number): void => {
        hideSub(false);
        items[(to + items.length) % items.length]?.focus();
      };
      const sub = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>(".menu-sub");
      if (e.key === "ArrowRight" && sub && document.activeElement === subTrigger(sub)) {
        showSub(sub, true);
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      switch (e.key) {
        case "ArrowDown":
          move(i + 1);
          break;
        case "ArrowUp":
          move(i - 1);
          break;
        case "Home":
          move(0);
          break;
        case "End":
          move(items.length - 1);
          break;
        case "ArrowRight":
        case "ArrowLeft": {
          const j = menus.indexOf(m) + (e.key === "ArrowRight" ? 1 : -1);
          const next = menus[(j + menus.length) % menus.length]!;
          showMenu(next, "first");
          break;
        }
        case "Escape":
          hideMenu(true);
          break;
        case "Tab":
          hideMenu(false);
          return; // let focus move on
        default:
          return;
      }
      e.preventDefault();
      e.stopPropagation();
    });
    // Every item, including those hidden for now (Watch / Reload depend on the browser).
    for (const item of m.list.querySelectorAll<HTMLElement>('[role^="menuitem"]')) {
      if (item.hasAttribute("aria-haspopup")) continue; // a submenu's trigger (above)
      item.addEventListener("pointerenter", () => {
        if (!item.closest(".sub")) hideSub(false);
        item.focus({ preventScroll: true });
      });
      item.addEventListener("click", () => {
        hideMenu(false);
        runCommand(item);
      });
    }
  }

  document.addEventListener("pointerdown", (e) => {
    if (!openMenu) return;
    const t = e.target as Node;
    if (!openMenu.list.contains(t) && !openMenu.button.contains(t)) hideMenu(false);
  });
}
