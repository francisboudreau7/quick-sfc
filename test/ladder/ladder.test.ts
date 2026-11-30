import { describe, expect, it } from "vitest";
import { compile, exportL5X } from "../../src/compile.js";
import { formatRung, parseNeutral } from "../../src/ladder/format.js";
import { importL5X } from "../../src/import/index.js";
import { rungText } from "../../src/ladder/export.js";

const lad = (...rungs: string[]) => ["ladder main", ...rungs, ""].join("\n");
const codes = (src: string) => compile(src, { fileName: "t.qsfc" }).diagnostics.map((d) => `${d.span.line}:${d.code}`);
const rungs = (src: string): string[] => {
  const e = exportL5X(src, { fileName: "t.qsfc" });
  if (!e.text) throw new Error(JSON.stringify(e.diagnostics.map((d) => `${d.span.line}:${d.code} ${d.message}`)));
  return [...e.text.matchAll(/<Text>\r?\n<!\[CDATA\[(.*?)\]\]>/g)].map((m) => m[1]!);
};

describe("ladder: the bar syntax (SPEC §4.6)", () => {
  it("left to right is in series; AND, NOT, comparisons, coils", () => {
    expect(rungs(lad("rung start_btn AND NOT stop_btn  ( motor )", "rung count >= 10  (L done)", "rung NOT (a AND b)  (U done)"))).toEqual([
      "XIC(start_btn)XIO(stop_btn)OTE(motor);",
      "GEQ(count,10)OTL(done);",
      "[XIO(a),XIO(b)]OTU(done);",
    ]);
  });

  it("branches: rows under each other, closing bars, nested, output branches", () => {
    const src = lad(
      'rung | start_btn |  NOT stop_btn  ( motor )  "Seal-in"',
      "     | motor     |",
      "rung reset_btn  | (reset lamp)",
      "                | [RES t1]",
      "rung auto AND NOT fault",
      "  | ( pump )",
      "  | ready  | ( ready_lamp )",
      "           | [TON t1 5s]",
      "rung a OR b  ( c )",
    );
    expect(codes(src)).toEqual([]);
    expect(rungs(src)).toEqual([
      "[XIC(start_btn),XIC(motor)]XIO(stop_btn)OTE(motor);",
      "XIC(reset_btn)[OTU(lamp),RES(t1)];",
      "XIC(auto)XIO(fault)[OTE(pump),XIC(ready)[OTE(ready_lamp),TON(t1,?,?)]];",
      "[XIC(a),XIC(b)]OTE(c);",
    ]);
    expect(exportL5X(src, { fileName: "t.qsfc" }).text).toContain("<Comment>\r\n<![CDATA[Seal-in]]>");
  });

  it("a branch nested in a row: the outer bar may pass through the nested row, or not", () => {
    const want = ["[XIC(a)[XIC(b),XIC(c)],XIC(d)]OTE(out);"];
    expect(rungs(lad("rung | a  | b |  |  ( out )", "     |    | c |  |", "     | d         |"))).toEqual(want);
    expect(rungs(lad("rung | a  | b |  |  ( out )", "          | c |", "     | d         |"))).toEqual(want);
    expect(rungs(lad("rung auto", "  | ( pump )", "  | ready  | ( lamp )", "  |        | [TON t2 5s]", "  | ( x )"))).toEqual([
      "XIC(auto)[OTE(pump),XIC(ready)[OTE(lamp),TON(t2,?,?)],OTE(x)];",
    ]);
  });

  it("a branch with an empty row (a plain wire)", () => {
    expect(rungs(lad("rung | a |  ( out )", "     |   |"))).toEqual(["[XIC(a),]OTE(out);"]);
  });

  it("two branches side by side on the same lines", () => {
    expect(rungs(lad("rung | a | | x |  ( y )", "     | b | | z |"))).toEqual(["[XIC(a),XIC(b)][XIC(x),XIC(z)]OTE(y);"]);
  });

  it("boxes: timers and counters (preset in the tag), :=, call, rising, any instruction", () => {
    const src = lad(
      "rung part_in  [TON t1 2s]",
      "rung t1.done  [CTU c1 10]",
      "rung rising start_btn  [count := count + 1]",
      "rung go  [speed := 5]",
      "rung go  [x := (a + b) * 2]",
      "rung go  [SFR seq, s1]",
      "rung [call seq]",
      "",
      "sfc seq",
      "init s1",
      "-- c1.DN -> s1",
    );
    expect(codes(src)).toEqual([]);
    expect(rungs(src)).toEqual([
      "XIC(part_in)TON(t1,?,?);",
      "XIC(t1.DN)CTU(c1,?,?);",
      "XIC(start_btn)ONS(start_btn_ons)ADD(count,1,count);",
      "XIC(go)MOV(5,speed);",
      "XIC(go)CPT(x,(a + b) * 2);",
      "XIC(go)SFR(seq,Step_001);", // `s1` pins Step_001
      "JSR(seq,0);",
    ]);
    const tags = compile(src, { fileName: "t.qsfc" }).tags;
    expect(tags.find((t) => t.name === "t1")).toMatchObject({ type: "TIMER", initial: 2000 });
    expect(tags.find((t) => t.name === "c1")).toMatchObject({ type: "COUNTER", initial: 10 });
    expect(tags.find((t) => t.name === "start_btn_ons")).toMatchObject({ type: "BOOL" });
    const xml = exportL5X(src, { fileName: "t.qsfc" }).text!;
    expect(xml).toContain('<Tag Name="c1" TagType="Base" DataType="COUNTER"');
  });

  it("Studio's own text on a rung line is kept", () => {
    expect(rungs(lad("rung XIC(a)[XIO(b),XIC(c)]OTE(d);"))).toEqual(["XIC(a)[XIO(b),XIC(c)]OTE(d);"]);
  });

  it("problems", () => {
    expect(codes(lad("x := 1;"))).toContain("2:E800");
    expect(codes(lad("rung | a  ( b )"))).toContain("2:E802");
    expect(codes(lad("rung | a |  ( c )", "     | b  |"))).toContain("2:E802");
    expect(codes(lad("rung | a |  ( c )", "     | b |  ( d )"))).toContain("3:E803");
    expect(codes(lad("rung a  ( b )", "   c"))).toContain("3:E801");
    expect(codes(lad("rung a  [TON t1 2s"))).toContain("2:E804");
    expect(codes(lad("rung NOT ( b )"))).toContain("2:E805");
    expect(codes(lad("rung ( a ) OR ( b )"))).toContain("2:E806");
    expect(codes(lad("rung a"))).toEqual(["2:E807"]);
    expect(codes(lad("rung a  [MOV x]"))).toContain("2:E808");
    expect(codes(lad("rung a  [TON t1 2s]", "rung b  [TON t1 3s]"))).toContain("3:E809");
    expect(codes(lad("rung a  [RES t9]"))).toContain("2:E811");
    expect(codes(lad("rung a AND (b)  ( out )"))).toEqual(["2:E812"]);
    expect(codes(lad("rung a AND (b OR c)  ( out )"))).toEqual([]);
    expect(codes(lad("rung a  ( m )", "rung b  ( m )"))).toEqual(["3:W800"]);
  });

  it("W801: a condition branch with an empty row is a short; numbered from 0, as in Studio", () => {
    const d = compile(lad("rung go  ( q )", "rung | a  b |  ( m )", "     |      |"), { fileName: "t.qsfc" }).diagnostics;
    expect(d.map((x) => `${x.span.line}:${x.code}`)).toEqual(["3:W801"]);
    expect(d[0]!.message).toBe("rung 1: a branch has an empty row, a short: power always goes through it, so `a`, `b` have no effect");
    // nested inside a row (as the import writes it), with a comparison: only the inner branch is shorted
    const nested = compile(lad("rung | a  | n > 5 | |  ( m )", "          |       |", "     | d            |"), { fileName: "t.qsfc" }).diagnostics;
    expect(nested.map((x) => `${x.span.line}:${x.code}`)).toEqual(["2:W801"]);
    expect(nested[0]!.message).toContain("so `n > 5` has no effect");
    // not a short: every row has a condition; an empty row in a branch of outputs
    expect(codes(lad("rung | a |  ( m )", "     | b |"))).toEqual([]);
    expect(codes(lad("rung go  | ( m )", "         | [RES c1]"))).not.toContain("2:W801");
  });
});

describe("ladder: a nested branch with an empty row, written by hand", () => {
  const studio = (...rows: string[]) => {
    const r = compile(lad(...rows), { fileName: "t.qsfc" });
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const node = r.routines[0]!.node;
    if (node.kind !== "ladder") throw new Error("ladder");
    return rungText(node.rungs[0]!, (t) => t);
  };

  it("with or without the outer bar passing through the empty row: the same rung", () => {
    const want = "[XIC(a)[XIC(b),],XIC(d)]OTE(m);";
    expect(studio("rung | a  | b | |  ( m )", "          |   |", "     | d        |")).toBe(want); // as the import writes it
    expect(studio("rung | a  | b |  |  ( m )", "     |    |   |  |", "     | d         |")).toBe(want);
  });

  it("an empty row in the middle, or last, of a nested branch", () => {
    expect(studio("rung | a  | b |  |  ( m )", "     |    |   |  |", "     |    | e |  |", "     | d         |")).toBe("[XIC(a)[XIC(b),,XIC(e)],XIC(d)]OTE(m);");
    expect(studio("rung | a  | b |  |  ( m )", "     |    | e |  |", "     |    |   |  |", "     | d         |")).toBe("[XIC(a)[XIC(b),XIC(e),],XIC(d)]OTE(m);");
  });

  it("unchanged: a nested row with a condition, and an empty row of a top-level branch", () => {
    expect(studio("rung | a  | b |  |  ( m )", "     |    | e |  |", "     | d         |")).toBe("[XIC(a)[XIC(b),XIC(e)],XIC(d)]OTE(m);");
    expect(studio("rung | a |  ( m )", "     |   |")).toBe("[XIC(a),]OTE(m);");
  });
});

describe("ladder: Studio rungs back to bars (import, SPEC §8.7)", () => {
  const back = (text: string, comment?: string) => formatRung(parseNeutral(text)!, comment, { isRoutine: () => true, preset: () => "2s" });

  it("writes branches as rows, the rest in series", () => {
    expect(back("[XIC(start_btn),XIC(motor)]XIO(stop_btn)OTE(motor);", "Seal-in")).toEqual([
      'rung | start_btn |  NOT stop_btn  ( motor )  "Seal-in"',
      "     | motor     |",
    ]);
    expect(back("XIC(auto)XIO(fault)[OTE(pump),XIC(ready)[OTE(lamp),TON(t2,?,?)]];")).toEqual([
      "rung auto  NOT fault  | ( pump )",
      "                      | ready  | ( lamp )",
      "                               | [TON t2 2s]",
    ]);
    expect(back("XIC(a)ONS(a_ons)ADD(n,1,n);")).toEqual(["rung rising a  [n := n + 1]"]);
    expect(back("JSR(seq,0);")).toEqual(["rung [call seq]"]);
  });

  it("an RLL routine round-trips through the import", () => {
    const src = lad(
      'rung | start_btn |  NOT stop_btn  ( motor )  "Seal-in"',
      "     | motor     |",
      "rung part_in  [TON t1 2s]",
      "rung t1.DN  | (L lamp)",
      "            | [RES t1]",
      "rung XIC(a)XIC(b)XIC(c)OTE(d);",
    );
    const xml = exportL5X(src, { fileName: "t.qsfc" }).text!;
    const r = importL5X(xml);
    expect(r.errors).toBe(0);
    expect(r.source).toContain("ladder main\nrung | start_btn |  NOT stop_btn  ( motor )  \"Seal-in\"\n     | motor     |\nrung part_in  [TON t1 2s]\n");
    expect(rungs(r.source)).toEqual(rungs(src));
  });
});

describe("ladder: rung comments", () => {
  const comments = (src: string): string[] => {
    const xml = exportL5X(src, { fileName: "t.qsfc" }).text!;
    return [...xml.matchAll(/<Comment>\r?\n<!\[CDATA\[([\s\S]*?)\]\]>/g)].map((m) => m[1]!.replace(/\r\n/g, "\n"));
  };

  it("the // lines directly above a rung are its comment, line breaks kept", () => {
    const src = lad("// a note, not exported", "", "// Start / stop", "// held by its own contact", "rung a  ( b )", "rung c  ( d )  \"short\"", "// first", "rung e  ( f )  \"then this\"");
    expect(codes(src)).toEqual([]);
    expect(comments(src)).toEqual(["Start / stop\nheld by its own contact", "short", "first\nthen this"]);
  });

  it("a // at the end of a rung line stays in the source", () => {
    expect(comments(lad("rung a  ( b )  // note"))).toEqual([]);
  });

  it("the import writes a comment with line breaks as // lines above the rung", () => {
    expect(formatRung(parseNeutral("XIC(a)OTE(b);")!, "Line one\nLine two")).toEqual(["// Line one", "// Line two", "rung a  ( b )"]);
    const src = lad("// Line one", "//", "// Line three", "rung a  ( b )", "rung XIC(c)XIC(d)OTE(e);  \"x\"");
    const r = importL5X(exportL5X(src, { fileName: "t.qsfc" }).text!);
    expect(r.source).toContain("ladder main\n// Line one\n//\n// Line three\nrung a  ( b )\n");
    expect(comments(r.source)).toEqual(comments(src));
  });
});

describe("I/O addresses written in the code (SPEC §7.6)", () => {
  it("give E413 (name them in an io block) in a rung, an action and a transition", () => {
    expect(codes(lad("rung XIC(Local:1:I.Data.0)OTE(b);"))).toEqual(["2:E413"]);
    expect(codes(lad("rung Local:1:I.Data.0  ( b )"))).toEqual(["2:E413"]);
    expect(codes("init a\n  Local:2:O.Data.3 [:=] 1;\n-- go -> a\n")).toEqual(["2:E413"]);
    expect(codes("init a\n-- Local:1:I.Data.0 -> a\n")).toEqual(["2:E413"]);
    expect(codes("init a\n-- Rack1:I.Data.0 -> a\n")).toEqual(["2:E413"]);
  });
  it("named transitions still work", () => {
    expect(codes("init a\n-- go: start_btn -> a\n")).toEqual([]);
  });
});
