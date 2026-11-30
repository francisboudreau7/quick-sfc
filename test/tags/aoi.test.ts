import { describe, expect, it } from "vitest";
import { parse } from "../../src/parse/index.js";

const GEMMA = `program m
aoi GEMMA rev 1.2 "Mode manager"
  in Cde_Start, Cde_Hold : BOOL "Start command"
  out A1_Idle : BOOL "Idle"
  local Gemma_FS : BOOL
  ladder Logic
  rung Cde_Start ( A1_Idle )
end
tag Gma : GEMMA
sfc m
init idle
-- go
step run
-- NOT go -> idle
`;

describe("aoi blocks (6b-1)", () => {
  it("parses an aoi block, its parameters and its logic", () => {
    const r = parse(GEMMA);
    expect(r.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    const a = r.program.aois![0]!;
    expect(a.name.text).toBe("GEMMA");
    expect(a.revision).toBe("1.2");
    expect(a.description).toBe("Mode manager");
    expect(a.params.map((p) => `${p.usage} ${p.name.text}:${p.type}`)).toEqual(["in Cde_Start:BOOL", "in Cde_Hold:BOOL", "out A1_Idle:BOOL", "local Gemma_FS:BOOL"]);
    expect(a.routines.map((x) => x.name.text)).toEqual(["Logic"]);
    expect(r.program.routines.map((x) => x.kind)).toEqual(["sfc"]);
  });
});

import { analyzeTags } from "../../src/tags/analyze.js";

const errs = (src: string): string[] => {
  const p = parse(src);
  return [...p.diagnostics, ...analyzeTags(p.program).diagnostics].filter((d) => d.severity === "error").map((d) => `${d.code} ${d.span.line}`);
};

describe("aoi instances and calls (6b-1)", () => {
  const head = `program m
aoi Mix
  in Run : BOOL
  inout Level : REAL
  out Done : BOOL
  local Busy : BOOL
  ladder Logic
  rung Run ( Busy )
  rung Busy ( Done )
end
tag k1 : Mix
tag lv : REAL
tag ks : ARRAY[0..1] OF Mix
`;
  it("accepts calls in ladder and ST, instances whole or elements", () => {
    expect(errs(`${head}ladder r\nrung go [Mix k1 lv] ( x )\nrung go [Mix ks[1] lv]\nrung k1.Done ( y )\nst s\n  Mix(k1, lv);\n`)).toEqual([]);
  });
  it("E403: the first argument isn't an instance, or the count is wrong", () => {
    expect(errs(`${head}ladder r\nrung go [Mix lv lv]\nrung go [Mix k1]\nrung go [Mix ks lv]\n`)).toEqual(["E403 15", "E403 16", "E403 17"]);
  });
  it("E421: the logic names something that isn't its own", () => {
    expect(errs(`program m
aoi A
  in Run : BOOL
  ladder Logic
  rung Run lv ( EnableOut )
end
tag lv : BOOL
ladder r
rung lv ( q )
`)).toEqual(["E421 5"]);
  });
  it("E409: no Logic routine, or an SFC; E206: no end", () => {
    expect(errs("program m\naoi A\n  in Run : BOOL\n  ladder Other\n  rung Run ( EnableOut )\nend\n")).toContain("E409 2");
    expect(errs("program m\naoi A\n  in Run : BOOL\n  ladder Logic\n  rung Run ( EnableOut )\n")).toContain("E206 2");
  });
});
