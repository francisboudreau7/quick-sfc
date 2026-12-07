/**
 * A chart carried in the app's address (decided 2026-12-07, for the showcase page's example):
 * `#name=perceuse&code=<base64url of the UTF-8 text>`. The part after `#` never reaches the
 * server. The app opens it as a new, unsaved file, then clears the address. Pure; unit-tested in
 * test/app/share.test.ts.
 */

/** The address fragment (without `#`) that opens `source`, named `name` (`perceuse` → perceuse.qsfc). */
export function chartLink(source: string, name?: string): string {
  const bytes = new TextEncoder().encode(source);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const code = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${name ? `name=${encodeURIComponent(name)}&` : ""}code=${code}`;
}

/** The chart in an address fragment (with or without `#`), or undefined when there is none or it can't be read. */
export function chartFromLink(hash: string): { source: string; fileName: string } | undefined {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const code = params.get("code");
  if (!code || !/^[A-Za-z0-9_-]+$/.test(code)) return undefined;
  try {
    const bin = atob(code.replace(/-/g, "+").replace(/_/g, "/"));
    const source = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    const name = (params.get("name") ?? "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60);
    return { source, fileName: `${name || "shared"}.qsfc` };
  } catch {
    return undefined;
  }
}
