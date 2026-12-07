/** A chart carried in the app's address (app/share.ts). */
import { describe, expect, it } from "vitest";
import { chartFromLink, chartLink } from "../../app/share.js";
import { SHOWCASE_CHART } from "../../scripts/showcase-chart.js";

describe("a chart in the address", () => {
  it("round-trips any text, accents included, with its name", () => {
    const link = chartLink(SHOWCASE_CHART, "perceuse");
    expect(link).toMatch(/^name=perceuse&code=[A-Za-z0-9_-]+$/);
    expect(chartFromLink(`#${link}`)).toEqual({ source: SHOWCASE_CHART, fileName: "perceuse.qsfc" });
    expect(chartFromLink(chartLink("init a\n-- go -> a\n"))).toEqual({ source: "init a\n-- go -> a\n", fileName: "shared.qsfc" });
  });

  it("nothing for an address without a chart, or one that can't be read", () => {
    expect(chartFromLink("")).toBeUndefined();
    expect(chartFromLink("#top")).toBeUndefined();
    expect(chartFromLink("#code=not*base64")).toBeUndefined();
    expect(chartFromLink("#code=_w")).toBeUndefined(); // a byte that isn't UTF-8
  });

  it("a name is only letters, digits, _ and -", () => {
    expect(chartFromLink(`#name=${encodeURIComponent("../../etc passwd")}&code=${chartLink("x").slice(5)}`)?.fileName).toBe("etc_passwd.qsfc");
  });
});
