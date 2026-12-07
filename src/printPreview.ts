import { downloadHtml } from "./ui";
import { printFileName, wrapPrintDoc } from "./printDoc";

const today = () => { const d = new Date(), p = (n: number) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };
const note = (m: string) => { try { window.dispatchEvent(new CustomEvent("msingi:notice", { detail: m })); } catch { /* no window */ } };

/**
 * Shows what will be printed in a preview window inside the app. The page is always visible, even when no printer is installed or the
 * system print dialog does not open. From here the user can print, or save the page as a file and print it from another computer or browser.
 */
export function showPrintPreview(title: string, body: string): void {
  document.getElementById("print-preview")?.remove();
  const html = wrapPrintDoc(title, body);
  const host = document.createElement("div"); host.id = "print-preview"; host.className = "modal-backdrop";
  host.innerHTML = `<section class="modal journal-form-modal" style="display:flex;flex-direction:column;max-height:92vh;width:min(920px,96vw)">
    <div class="modal-head"><div><span class="eyebrow">PRINT PREVIEW</span><h2></h2></div><button type="button" class="icon-button pp-x" aria-label="Close">×</button></div>
    <iframe class="pp-frame" title="Print preview" style="flex:1;min-height:55vh;border:1px solid #d9e0e8;border-radius:6px;background:#fff;margin-top:10px"></iframe>
    <p class="pp-msg" style="font-size:12px;color:#59697a;margin:10px 0 0">No printer? Choose <b>Save as file</b>, then open the file on any computer or browser and print it or save it as PDF.</p>
    <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap"><button type="button" class="primary pp-print">Print…</button><button type="button" class="secondary pp-save">Save as file</button><button type="button" class="secondary pp-close">Close</button></div></section>`;
  (host.querySelector("h2") as HTMLElement).textContent = title;
  const frame = host.querySelector(".pp-frame") as HTMLIFrameElement, msgEl = host.querySelector(".pp-msg") as HTMLElement;
  frame.srcdoc = html;
  const close = () => host.remove();
  host.addEventListener("mousedown", e => { if (e.target === host) close(); });
  host.querySelector(".pp-x")!.addEventListener("click", close); host.querySelector(".pp-close")!.addEventListener("click", close);
  host.querySelector(".pp-save")!.addEventListener("click", () => downloadHtml(printFileName(title, today()), html));
  host.querySelector(".pp-print")!.addEventListener("click", () => {
    try {
      const w = frame.contentWindow; if (!w) throw new Error("The preview is not ready yet.");
      w.focus(); w.print();
      msgEl.innerHTML = "If no print window appeared, no printer is available on this computer. Choose <b>Save as file</b> instead.";
    } catch (e) {
      msgEl.textContent = `Could not start printing (${e instanceof Error ? e.message : String(e)}). Choose Save as file instead.`; note("Printing could not start. Use Save as file in the preview.");
    }
  });
  document.body.appendChild(host);
}
