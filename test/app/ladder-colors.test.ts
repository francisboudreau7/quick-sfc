import { describe, expect, it } from "vitest";
import { ladderTokens } from "../../app/highlight.js";

/** Each colored piece as `text:role`. */
const roles = (line: string) => ladderTokens(line).map((t) => `${line.slice(t.from, t.to)}:${t.role}`);

describe("ladder rungs colored by role (docs/mockups/ladder-colors, A)", () => {
  it("rung, bars, contacts, logic, coils, comment", () => {
    expect(roles('rung | start_btn |  NOT stop_btn  ( run )  "Start / stop"')).toEqual([
      "rung:stepkw", "|:branch", "start_btn:trans", "|:branch", "NOT:logic", "stop_btn:trans", "( run ):action", '"Start / stop":comment',
    ]);
    expect(roles("rung reset_btn  | (U full_lamp)")).toEqual(["rung:stepkw", "reset_btn:trans", "|:branch", "(U full_lamp):action"]);
  });

  it("boxes: instruction, target, preset as time or value", () => {
    expect(roles("rung run  [TON settle 1s]")).toEqual(["rung:stepkw", "run:trans", "[:op", "TON:func", "settle:target", "1s:time", "]:op"]);
    expect(roles("rung rising settle.DN  [CTU parts 5]")).toEqual(["rung:stepkw", "rising:logic", "settle.DN:trans", "[:op", "CTU:func", "parts:target", "5:value", "]:op"]);
    expect(roles("rung go  [count := count + 1]")).toEqual(["rung:stepkw", "go:trans", "[:op", "count:target", ":=:action", "count:ident", "+:op", "1:value", "]:op"]);
    expect(roles("rung [call filling]")).toEqual(["rung:stepkw", "[:op", "call:func", "filling:target", "]:op"]);
  });

  it("comparisons, groups with AND / OR, Studio text, comments", () => {
    expect(roles("rung auto AND (level < 80 OR fill_btn)  ( q )")).toEqual([
      "rung:stepkw", "auto:trans", "AND:logic", "(:op", "level:trans", "<:op", "80:value", "OR:logic", "fill_btn:trans", "):op", "( q ):action",
    ]);
    expect(roles("rung XIC(a)OTE(b);")).toEqual(["rung:stepkw", "XIC:func", "(:op", "a:trans", "):op", "OTE:func", "(:op", "b:trans", "):op", ";:op"]);
    expect(roles("// a note")).toEqual(["// a note:comment"]);
  });
});
