/**
 * Draft recovery: unsaved text is kept in the browser's storage while it is typed, and offered
 * back at the next start if the tab was closed or crashed. Each open tab keeps one draft under
 * its own id; a starting tab asks the others whose drafts are in use (storage events), and
 * offers only the rest. Nothing leaves the computer. Unit-tested in test/app with a fake store.
 */
export interface Draft {
  id: string;
  name: string;
  text: string;
  /** When it was last written (ms). */
  time: number;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "qsfc.draft.";
const PING = "qsfc.draft-ping";
const LIVE = "qsfc.draft-live";
/** The text is written at most this often while typing. */
export const DRAFT_DELAY = 1000;
/** How long a starting tab waits for the open ones to answer. */
export const PING_WAIT = 400;

/** The drafts in storage, the newest first; what can't be read is left out. */
export function listDrafts(store: Store | undefined): Draft[] {
  const out: Draft[] = [];
  try {
    for (let i = 0; store && i < store.length; i++) {
      const k = store.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      const d = readDraft(k.slice(PREFIX.length), store.getItem(k));
      if (d) out.push(d);
    }
  } catch {
    // storage refused: no drafts
  }
  return out.sort((a, b) => b.time - a.time);
}

function readDraft(id: string, raw: string | null): Draft | undefined {
  try {
    const d = JSON.parse(raw ?? "") as Partial<Draft> | null;
    if (typeof d?.name !== "string" || typeof d.text !== "string" || typeof d.time !== "number") return undefined;
    return { id, name: d.name, text: d.text, time: d.time };
  } catch {
    return undefined;
  }
}

export function removeDraft(store: Store | undefined, id: string): void {
  try {
    store?.removeItem(PREFIX + id);
  } catch {
    // storage refused: nothing was kept
  }
}

export interface KeeperOptions {
  store: () => Store | undefined;
  id: string;
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (id: unknown) => void;
  /** The browser refused to keep the draft (storage full or blocked); called once until a draft is kept again. */
  onFail: () => void;
}

/** This tab's draft. */
export class DraftKeeper {
  private timer: unknown;
  private pending: (() => { name: string; text: string }) | undefined;
  private failed = false;
  constructor(private readonly o: KeeperOptions) {}

  /** The text changed and isn't saved: keeps it within DRAFT_DELAY. */
  keep(read: () => { name: string; text: string }): void {
    this.pending = read;
    this.timer ??= this.o.setTimer(() => this.flush(), DRAFT_DELAY);
  }

  /** Writes what waits now (the tab is being hidden or closed). True when no text is left unkept. */
  flush(): boolean {
    this.stop();
    const read = this.pending;
    this.pending = undefined;
    if (!read) return !this.failed;
    const { name, text } = read();
    if (!text.trim()) {
      removeDraft(this.o.store(), this.o.id);
      return true;
    }
    try {
      const s = this.o.store();
      if (!s) throw new Error("no storage");
      s.setItem(PREFIX + this.o.id, JSON.stringify({ name, text, time: this.o.now() }));
      this.failed = false;
    } catch {
      if (!this.failed) this.o.onFail();
      this.failed = true;
    }
    return !this.failed;
  }

  /** Nothing unsaved: no draft. */
  drop(): void {
    this.stop();
    this.pending = undefined;
    removeDraft(this.o.store(), this.o.id);
  }

  private stop(): void {
    if (this.timer !== undefined) this.o.clearTimer(this.timer);
    this.timer = undefined;
  }
}

/** Asks the open tabs for their ids; `onStorage` gets every storage event of the window. */
export class LiveTabs {
  private readonly live = new Set<string>();
  constructor(
    private readonly store: () => Store | undefined,
    private readonly id: string,
  ) {}

  ask(): void {
    try {
      this.store()?.setItem(PING, this.id);
    } catch {
      // storage refused: no drafts to offer either
    }
  }

  onStorage(key: string | null, value: string | null): void {
    if (key === PING && value && value !== this.id) {
      try {
        this.store()?.setItem(LIVE, `${this.id} ${value}`);
      } catch {
        // storage full: the other tab may offer this one's draft, as a copy
      }
    } else if (key === LIVE && value) {
      const [tab, asked] = value.split(" ");
      if (tab && asked === this.id) this.live.add(tab);
    }
  }

  /** The drafts of tabs that didn't answer. */
  orphans(): Draft[] {
    const s = this.store();
    try {
      s?.removeItem(PING);
      s?.removeItem(LIVE);
    } catch {
      // nothing to clean
    }
    return listDrafts(s).filter((d) => d.id !== this.id && !this.live.has(d.id));
  }
}

/** `today 14:32`, `yesterday 09:05`, `2026-12-18 16:40`. */
export function draftTime(time: number, now: number): string {
  const d = new Date(time);
  const two = (n: number): string => String(n).padStart(2, "0");
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  const day = (t: Date): string => `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())}`;
  const today = new Date(now);
  if (day(d) === day(today)) return `today ${clock}`;
  today.setDate(today.getDate() - 1);
  return `${day(d) === day(today) ? "yesterday" : day(d)} ${clock}`;
}
