/** The cross reference (Phase 6e): reads, writes, declarations and routines, from the tag analysis. */
import { describe, expect, it } from "vitest";
import { compile } from "../../src/compile.js";
import { type XrefFilter, crossReference, passes, routinesText } from "../../app/xref.js";

const xref = (lines: string[]) => {
  const r = compile(lines.join("\n"), { fileName: "t.qsfc" });
  return crossReference(r.tags, r.routines, lines);
};
/** `name: declared · routines · uses as line:col W/R` */
const show = (lines: string[]) =>
  xref(lines).map((x) => `${x.name}: ${x.declared} · ${routinesText(x)} · ${x.uses.map((u) => `${u.span.line}:${u.span.col}${u.write ? "W" : "R"}`).join(" ")}`);

describe("cross reference (6e)", () => {
  it("ST: left of := is written (indexes and members read), an instance is written", () => {
    expect(show(["tag t : TIMER 2s", "tag n : DINT", "tag arr : DINT[4]", "st main", "  TON(t, go, 0);", "  n := n + 1;", "  arr[n] := t.ACC;", "  t.PRE := 3000;", "  FOR i := 0 TO 3 DO", "    arr[i] := 0;", "  END_FOR;", "", "sfc seq", "init idle", "-- go", "step b", "  pump [:=] 1;", "  set lamp;", "-- t.DN -> idle", ""])).toEqual([
      "arr: tag line 3 · main (2) · 7:3W 10:5W",
      "go: from its uses · main (1) · seq (1) · 5:10R 15:4R",
      "i: from its uses · main (2) · 9:7W 10:9R",
      "lamp: from its uses · seq (1) · 18:7W",
      "n: tag line 2 · main (3) · 6:3W 6:8R 7:7R",
      "pump: from its uses · seq (1) · 17:3W",
      "t: tag line 1 · main (3) · seq (1) · 5:7W 7:13R 8:3W 19:4R",
    ]);
  });

  it("ladder: coils, timer and counter instances, a box's destination are written", () => {
    expect(show(["tag n : DINT", "ladder main", "  rung XIC(go) OTE(lamp) MOV(n, m);", "  rung go ( lamp2 ) (set lamp3)", "  rung [MOV n k] [CTU c 5] [TON t 2s]", ""])).toEqual([
      "c: from its uses · main (1) · 5:23W",
      "go: from its uses · main (2) · 3:12R 4:8R",
      "k: from its uses · main (1) · 5:15W",
      "lamp: from its uses · main (1) · 3:20W",
      "lamp2: from its uses · main (1) · 4:13W",
      "lamp3: from its uses · main (1) · 4:26W",
      "m: from its uses · main (1) · 3:33W",
      "n: tag line 1 · main (2) · 3:30R 5:13R",
      "t: from its uses · main (1) · 5:33W",
    ]);
  });

  it("other instructions' destinations are written, in ladder and in ST", () => {
    const written = (lines: string[]) => xref(lines).filter((x) => x.writes).map((x) => x.name);
    expect(written(["tag s : STRING", "ladder main", "  rung [AND a 15 b]", "  rung [SQR a c]", "  rung [FLL 0 d 1] [NEG a e] [DTOS a s]", "  rung XIC(go) GSV(WallClockTime,?,CurrentValue,w) AND(a,15,f);", ""])).toEqual(["b", "c", "d", "e", "f", "s", "w"]);
    expect(written(["tag s1 : STRING", "tag s2 : STRING", "tag s3 : STRING", "st main", "  GSV(WallClockTime, , CurrentValue, w);", "  CONCAT(s1, s2, s3);", "  SWPB(a, REVERSE, c);", "  n := ABS(a);", ""])).toEqual(["c", "n", "s3", "w"]);
  });

  it("a tag given to an InOut parameter is read, and written if the instruction's logic writes it", () => {
    const rows = (call: string[]) => xref(["aoi Bump", "  inout N : DINT", "  inout Step_by : DINT", "  st logic", "    N := N + Step_by;", "end", "tag b1 : Bump", "tag total : DINT", "tag by2 : DINT", ...call, ""]);
    for (const call of [["st main", "  Bump(b1, total, by2);"], ["ladder main", "  rung [Bump b1 total by2]"]]) {
      expect(rows(call).filter((x) => x.name !== "b1").map((x) => [x.name, x.writes, x.reads])).toEqual([["by2", 0, 1], ["total", 1, 1]]);
    }
  });

  it("counts reads and writes, and an io tag is declared on its io line", () => {
    const [go] = xref(["io", "  go Local:1:I.Data.0", "end", "sfc seq", "init idle", "-- go", "step b", "-- NOT go -> idle", ""]);
    expect(go).toMatchObject({ name: "go", declared: "io line 2", reads: 2, writes: 0, routines: [{ name: "seq", count: 2 }] });
    expect(go!.uses[0]!.text).toBe("-- go");
  });

  it("filters: this routine, written in 2+ routines, never written, never read", () => {
    const rows = xref(["tag spare : DINT", "st main", "  lamp := go;", "  n := 1;", "", "st other", "  n := 2;", "  x := n;", ""]);
    const names = (f: XrefFilter, routine?: string) => rows.filter((r) => passes(r, f, routine)).map((r) => r.name);
    expect(names("all")).toEqual(["go", "lamp", "n", "spare", "x"]);
    expect(names("routine", "other")).toEqual(["n", "x"]);
    expect(names("routine")).toEqual([]);
    expect(names("multi")).toEqual(["n"]);
    expect(names("unwritten")).toEqual(["go", "spare"]);
    expect(names("unread")).toEqual(["lamp", "spare", "x"]);
  });
});
