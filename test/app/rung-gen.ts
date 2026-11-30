/** Random rung conditions for the ladder tests (test/app/ladder-convert, test/app/simview). */
export type E =
  | { k: "v"; n: string }
  | { k: "cmp"; op: string; c: number }
  | { k: "not"; a: E }
  | { k: "and"; a: E; b: E; jux: boolean }
  | { k: "or"; a: E; b: E };

export const ATOMS = ["a", "b", "c", "d", "e", "t1.DN"];

export function generator(seed: number, atoms: readonly string[] = ATOMS) {
  let s = seed;
  const rnd = (): number => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const gen = (depth: number): E => {
    const r = rnd();
    if (depth <= 0 || r < 0.25) return rnd() < 0.15 ? { k: "cmp", op: pick([">=", ">", "<=", "<", "=", "<>"]), c: pick([3, 5]) } : { k: "v", n: pick(atoms) };
    if (r < 0.4) return { k: "not", a: gen(depth - 1) };
    if (r < 0.7) return { k: "and", a: gen(depth - 1), b: gen(depth - 1), jux: rnd() < 0.5 };
    return { k: "or", a: gen(depth - 1), b: gen(depth - 1) };
  };
  const text = (e: E, ctx: "top" | "and" | "not"): string => {
    const extra = rnd() < 0.1; // redundant parentheses
    switch (e.k) {
      case "v":
        return e.n;
      case "cmp": {
        const t = `n ${e.op} ${e.c}`;
        return ctx === "not" || extra ? `(${t})` : t;
      }
      case "not":
        return `NOT ${text(e.a, "not")}`;
      case "and": {
        const t = `${text(e.a, "and")}${e.jux ? "  " : " AND "}${text(e.b, "and")}`;
        return ctx === "not" || extra ? `(${t})` : t;
      }
      case "or": {
        const t = `${text(e.a, "top")} OR ${text(e.b, "top")}`;
        return ctx !== "top" || extra ? `(${t})` : t;
      }
    }
  };
  return { gen, text, rnd };
}

export function truth(e: E, v: Record<string, boolean>, n: number): boolean {
  switch (e.k) {
    case "v":
      return v[e.n]!;
    case "cmp":
      return ({ ">=": n >= e.c, ">": n > e.c, "<=": n <= e.c, "<": n < e.c, "=": n === e.c, "<>": n !== e.c } as Record<string, boolean>)[e.op]!;
    case "not":
      return !truth(e.a, v, n);
    case "and":
      return truth(e.a, v, n) && truth(e.b, v, n);
    case "or":
      return truth(e.a, v, n) || truth(e.b, v, n);
  }
}

