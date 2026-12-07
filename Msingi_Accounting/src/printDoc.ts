// Pure helpers for printing: build a complete HTML page for the preview window and name the saved file.
const esc = (t: string) => t.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
/** Wraps a fragment (it may carry its own <style>) in a complete page. A page that is already complete is returned unchanged. */
export function wrapPrintDoc(title: string, body: string): string {
  if (/^\s*<!doctype html/i.test(body)) return body;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>body{margin:16px;font-family:-apple-system,Segoe UI,sans-serif;color:#111;background:#fff}</style></head><body>${body}</body></html>`;
}
/** A safe file name such as "Trial-balance-2026-12-05.html". */
export function printFileName(title: string, date: string): string {
  const base = title.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "report";
  return `${base}-${date}.html`;
}
