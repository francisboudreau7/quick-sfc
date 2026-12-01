/**
 * Small encodings shared by the L5X writer's parts (src/l5x/index.ts, src/l5x/structs.ts).
 */

/** A CDATA section (its text can't hold `]]>`). */
export function cdata(text: string): string {
  if (text.includes("]]>")) throw new Error(`L5X: text cannot contain ']]>': ${JSON.stringify(text)}`);
  return `<![CDATA[${text}]]>`;
}

/** Description lines. Line breaks inside the text use CRLF, like the rest of the file. */
export function description(text: string | undefined): string[] {
  if (!text) return [];
  return ["<Description>", cdata(text.replace(/\r\n|\r|\n/g, "\r\n")), "</Description>"];
}

/** L5K `1.50000000e+000` (a 3-digit exponent, as in L5X_GUIDE 6c). */
export function realL5K(v: number): string {
  const [m, e] = v.toExponential(8).split("e");
  const exp = Number(e);
  return `${m}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(3, "0")}`;
}

/** An LREAL's L5K: 16 decimals, `1.0000000000000000e+000` (LogixLibraries' N_LREAL). */
export function lrealL5K(v: number): string {
  const [m, e] = v.toExponential(16).split("e");
  const exp = Number(e);
  return `${m}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(3, "0")}`;
}

/** A REAL as Studio's Decorated data shows it: `2.5`, `0.0`. */
export const realShown = (v: number): string => (Number.isInteger(v) ? v.toFixed(1) : String(v));
