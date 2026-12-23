/** Draft recovery without the DOM: a fake store, a hand-run timer. */
import { describe, expect, it } from "vitest";
import { DraftKeeper, draftTime, listDrafts, LiveTabs, removeDraft } from "../../app/drafts.js";

function fakeStore(limit = Infinity) {
  const m = new Map<string, string>();
  return {
    m,
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (v.length > limit) throw new Error("QuotaExceededError");
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
  };
}

function keeper(store: ReturnType<typeof fakeStore> | undefined, id = "a", time = 5) {
  const timers: Array<() => void> = [];
  let fails = 0;
  const k = new DraftKeeper({
    store: () => store,
    id,
    now: () => time,
    setTimer: (fn) => timers.push(fn),
    clearTimer: () => (timers.length = 0),
    onFail: () => fails++,
  });
  return { k, timers, tick: () => timers.shift()?.(), fails: () => fails };
}

describe("draft keeper", () => {
  it("writes once per delay while typing, with the text of that moment", () => {
    const s = fakeStore();
    const { k, timers, tick } = keeper(s);
    let text = "a";
    const read = () => ({ name: "t.qsfc", text });
    k.keep(read);
    text = "ab";
    k.keep(read);
    expect(timers.length).toBe(1);
    expect(listDrafts(s)).toEqual([]);
    tick();
    expect(listDrafts(s)).toEqual([{ id: "a", name: "t.qsfc", text: "ab", time: 5 }]);
  });

  it("drop (saved, or nothing unsaved) removes the draft and what waits", () => {
    const s = fakeStore();
    const { k, tick } = keeper(s);
    k.keep(() => ({ name: "t", text: "x" }));
    k.flush();
    k.keep(() => ({ name: "t", text: "xy" }));
    k.drop();
    tick();
    expect(s.m.size).toBe(0);
  });

  it("an empty text keeps no draft", () => {
    const s = fakeStore();
    const { k } = keeper(s);
    k.keep(() => ({ name: "t", text: " \n" }));
    expect(k.flush()).toBe(true);
    expect(listDrafts(s)).toEqual([]);
  });

  it("says once that the storage is full, and flush tells the text isn't kept", () => {
    const { k, fails } = keeper(fakeStore(80));
    const long = () => ({ name: "t", text: "x".repeat(200) });
    k.keep(long);
    expect(k.flush()).toBe(false);
    k.keep(long);
    expect(k.flush()).toBe(false);
    expect(k.flush()).toBe(false);
    expect(fails()).toBe(1);
    k.keep(() => ({ name: "t", text: "short" }));
    expect(k.flush()).toBe(true);
  });

  it("no storage: fails without throwing", () => {
    const { k, fails } = keeper(undefined);
    k.keep(() => ({ name: "t", text: "x" }));
    expect(k.flush()).toBe(false);
    k.drop();
    expect(fails()).toBe(1);
  });
});

describe("drafts of other tabs", () => {
  it("lists the newest first and skips what isn't a draft", () => {
    const s = fakeStore();
    s.setItem("qsfc.draft.old", JSON.stringify({ name: "a", text: "1", time: 1 }));
    s.setItem("qsfc.draft.new", JSON.stringify({ name: "b", text: "2", time: 2 }));
    s.setItem("qsfc.draft.bad", "{");
    s.setItem("qsfc.draft.none", "null");
    s.setItem("qsfc.view", JSON.stringify({ name: "v", text: "v", time: 9 }));
    expect(listDrafts(s).map((d) => d.id)).toEqual(["new", "old"]);
    removeDraft(s, "new");
    expect(listDrafts(s).map((d) => d.id)).toEqual(["old"]);
  });

  it("a starting tab is offered the drafts of closed tabs, not those of open ones", () => {
    const s = fakeStore();
    for (const id of ["open", "closed"]) s.setItem(`qsfc.draft.${id}`, JSON.stringify({ name: id, text: "x", time: 1 }));
    const other = new LiveTabs(() => s, "open");
    const me = new LiveTabs(() => s, "me");
    me.ask();
    other.onStorage("qsfc.draft-ping", s.getItem("qsfc.draft-ping"));
    me.onStorage("qsfc.draft-live", s.getItem("qsfc.draft-live"));
    expect(me.orphans().map((d) => d.id)).toEqual(["closed"]);
    expect([...s.m.keys()].sort()).toEqual(["qsfc.draft.closed", "qsfc.draft.open"]);
  });
});

describe("draft time", () => {
  it("today, yesterday, or the date", () => {
    const now = new Date(2026, 0, 1, 9, 0).getTime();
    expect(draftTime(new Date(2026, 0, 1, 8, 5).getTime(), now)).toBe("today 08:05");
    expect(draftTime(new Date(2025, 11, 31, 23, 59).getTime(), now)).toBe("yesterday 23:59");
    expect(draftTime(new Date(2025, 11, 30, 7, 0).getTime(), now)).toBe("2025-12-30 07:00");
  });
});
