/**
 * Text placed in XML, SVG or HTML: `& < > " '` escaped, so it is safe in element text and in
 * quoted attributes. Used by every renderer, the L5X export and the app's HTML views.
 */
export function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
