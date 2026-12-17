import { Download, Map as MapIcon, Trash2, Upload } from "lucide-react";
import { Heading, Text } from "@astryxdesign/core/Text";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/client/components/ui/button";
import { Input } from "@/client/components/ui/input";
import {
  checkPlanImage,
  deviceInfo,
  isPdf,
  makePyramid,
  openPdf,
  PDF_DPI,
  PDF_LOW_DPI,
  planName,
  type PdfDoc,
} from "@/client/lib/overlay";
import { pdfPixelBudget, pixelBudget } from "@/client/lib/planSize";
import { useConfirm } from "@/client/components/useConfirm";

/*
 * Manage page: plan overlays. Pick a plan as a PDF (a multi-page set asks which sheet), PNG or
 * JPG; the browser draws PDF pages at 300 dpi (150 with "Lower resolution", or less to fit this
 * device's memory: src/client/lib/planSize.ts), cuts the image into tiles and uploads them
 * (src/server/overlays.ts), keeping the file itself as the downloadable original. Then
 * "Place on map" opens the viewer to line it up over the site. Until it's placed, only admins
 * see it.
 */

type PdfPick = { file: File; doc: PdfDoc; page: number; thumb: string | null };

type Overlay = {
  id: string;
  name: string;
  width: number;
  height: number;
  transform: { lon: number; lat: number; mpp: number; rotation: number } | null;
  ready: boolean;
};

/** closed: the site is closed, so plans can be seen and downloaded but not added, placed, renamed or deleted. */
export function OverlaysSection({ code, closed = false }: { code: string; closed?: boolean }) {
  const base = `/data/${code.toLowerCase()}/overlays`;
  const viewer = (id: string) =>
    `/viewer/map?data=${encodeURIComponent(`/data/${code.toLowerCase()}`)}&place=${id}`;
  const [overlays, setOverlays] = useState<Overlay[] | null>(null);
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Said after an upload: e.g. the sheet was drawn below the dpi asked for.
  const [notice, setNotice] = useState<string | null>(null);
  const [lower, setLower] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const res = await fetch(base, { cache: "no-store" });
    if (res.ok) setOverlays(((await res.json()) as { overlays: Overlay[] }).overlays);
  }, [base]);
  useEffect(() => {
    void load();
  }, [load]);

  const [pdf, setPdf] = useState<PdfPick | null>(null);
  const closePdf = () => {
    void pdf?.doc.destroy();
    setPdf(null);
  };

  // A file was picked: PDFs with more than one page wait for the sheet to be chosen.
  async function picked(file: File) {
    setError(null);
    setNotice(null);
    if (input.current) input.current.value = "";
    if (!isPdf(file)) return upload(file);
    try {
      if (file.size > 95 * 1024 * 1024) throw new Error(`${file.name} is over 95 MB.`);
      setBusy(`${file.name}: opening…`);
      const doc = await openPdf(file);
      setBusy(null);
      if (doc.pages.length === 1) return upload(file, doc, 1);
      setPdf({ file, doc, page: 1, thumb: null });
      void showPage(doc, 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That PDF couldn't be opened.");
      setBusy(null);
    }
  }

  async function showPage(doc: PdfDoc, page: number) {
    setPdf((p) => (p && p.doc === doc ? { ...p, page, thumb: null } : p));
    const thumb = await doc.thumb(page, 360).catch(() => null);
    setPdf((p) => (p && p.doc === doc && p.page === page ? { ...p, thumb } : p));
  }

  async function upload(file: File, doc?: PdfDoc, page = 1) {
    setError(null);
    setNotice(null);
    let id: string | null = null;
    const many = (doc?.pages.length ?? 1) > 1;
    const label = many ? `${file.name} page ${page}` : file.name;
    try {
      if (!doc && !/^image\/(png|jpeg)$/.test(file.type))
        throw new Error(`${file.name} isn't a PDF, PNG or JPG.`);
      if (file.size > 95 * 1024 * 1024) throw new Error(`${file.name} is over 95 MB.`);
      let source: File | HTMLCanvasElement = file;
      let drawnNote: string | null = null;
      if (doc) {
        setBusy(`${label}: drawing the sheet…`);
        const drawn = await doc.draw(page, {
          dpi: lower ? PDF_LOW_DPI : PDF_DPI,
          maxPixels: pdfPixelBudget(deviceInfo()),
        });
        source = drawn.canvas;
        if (drawn.reduced) drawnNote = `Rendered at ${drawn.dpi} dpi to fit this device.`;
      } else {
        setBusy(`${label}: opening…`);
        // Measured from the file's header first: a plan too big for this device is refused
        // before the browser tries to hold it.
        await checkPlanImage(file, pixelBudget(deviceInfo()));
      }
      const made = await makePyramid(source, (done, total) =>
        setBusy(`${label}: cutting tiles… ${done} of ${total}`),
      );
      const res = await fetch(base, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: (planName(file.name) + (many ? ` p${page}` : "")).slice(0, 80),
          width: made.width,
          height: made.height,
          tiles: made.pyramid,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      id = ((await res.json()) as { id: string }).id;
      const parts: [string, Blob, string][] = [
        ["tiles.bin", made.tiles, "application/octet-stream"],
        ["original", file, doc ? "application/pdf" : file.type],
      ];
      const total = parts.reduce((s, [, b]) => s + b.size, 0);
      let done = 0;
      for (const [name, blob, type] of parts) {
        await put(`${base}/${id}/${name}`, blob, type, (sent) =>
          setBusy(`${label}: uploading… ${Math.round(((done + sent) / total) * 100)}%`),
        );
        done += blob.size;
      }
      const ready = await fetch(`${base}/${id}/ready`, { method: "POST" });
      if (!ready.ok) throw new Error(await ready.text());
      const placed = id;
      id = null;
      await load();
      setBusy(null);
      setNotice(drawnNote);
      // A one-page PDF is done with; a set stays open to add more sheets.
      if (doc && !many) void doc.destroy();
      // Straight on to placing it.
      window.open(viewer(placed), "_blank");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That upload didn't work.");
      if (id) await fetch(`${base}/${id}`, { method: "DELETE" }).catch(() => {});
      await load();
      setBusy(null);
    }
    if (input.current) input.current.value = "";
  }

  async function rename(o: Overlay, name: string) {
    const res = await fetch(`${base}/${o.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) setError(await res.text());
    await load();
  }

  async function remove(o: Overlay) {
    const yes = await ask({
      title: o.name ? `Delete the plan ${o.name}?` : "Delete this plan?",
      description: "It's removed for everyone.",
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!yes) return;
    await fetch(`${base}/${o.id}`, { method: "DELETE" });
    await load();
  }

  return (
    <section className="space-y-2">
      {confirmDialog}
      <Heading level={2}>Plan overlays</Heading>
      <Text type="supporting" color="secondary">
        Plan sheets laid over the map on every date, with an opacity slider for everyone. Upload
        the plan as a PDF (pick the sheet from a set), PNG or JPG; a white background is made
        clear. After the upload, line it up on the map by matching points or by dragging.
        {closed && " This site is closed, so no plan can be added, placed, renamed or deleted until an owner reopens it."}
      </Text>
      {error && <p className="text-destructive">{error}</p>}
      {notice && <p className="text-muted-foreground">{notice}</p>}
      <ul className="divide-y divide-border rounded-lg border border-border">
        {overlays !== null && overlays.length === 0 && (
          <li className="px-3 py-2 text-muted-foreground">None yet</li>
        )}
        {overlays?.map((o) => (
          <li key={o.id} className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1 space-y-1">
              <Input
                defaultValue={o.name}
                disabled={closed}
                placeholder="Name, e.g. C201-204 Grading"
                maxLength={80}
                aria-label="Plan name"
                className="h-7"
                onBlur={(e) => {
                  if (e.target.value.trim() !== o.name) void rename(o, e.target.value);
                }}
              />
              <p className="text-xs text-muted-foreground">
                {!o.ready
                  ? "Upload didn't finish"
                  : o.transform
                    ? `Placed · ${(1 / (o.transform.mpp * 3.28084)).toFixed(1)} px per ft · rotated ${o.transform.rotation.toFixed(1)}°`
                    : "Not placed yet: clients don't see it"}
                {` · ${o.width} × ${o.height} px`}
              </p>
            </div>
            {o.ready && !closed && (
              <a
                href={viewer(o.id)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
              >
                <MapIcon className="size-4" /> {o.transform ? "Adjust" : "Place on map"}
              </a>
            )}
            <a
              href={`${base}/${o.id}/original`}
              aria-label="Download the original"
              title="Download the original"
              className="text-muted-foreground hover:text-foreground"
            >
              <Download className="size-4" />
            </a>
            {!closed && (
              <Button size="icon-xs" variant="ghost" aria-label={`Delete ${o.name || "plan"}`} onClick={() => void remove(o)}>
                <Trash2 />
              </Button>
            )}
          </li>
        ))}
      </ul>
      {!closed && (
      <>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf,image/png,image/jpeg"
        hidden
        onChange={(e) => e.target.files?.[0] && void picked(e.target.files[0])}
      />
      {pdf && (
        <div className="flex flex-wrap items-start gap-3 rounded-lg border border-border p-3">
          <div className="grid size-[180px] place-items-center overflow-hidden rounded bg-muted">
            {pdf.thumb ? (
              <img src={pdf.thumb} alt={`Page ${pdf.page}`} className="max-h-full max-w-full bg-white" />
            ) : (
              <span className="text-xs text-muted-foreground">Loading…</span>
            )}
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <p className="font-medium break-all">{pdf.file.name}</p>
            <label className="flex items-center gap-2 text-sm">
              Sheet
              <select
                className="rounded-md border border-border bg-background px-2 py-1"
                value={pdf.page}
                disabled={!!busy}
                onChange={(e) => void showPage(pdf.doc, Number(e.target.value))}
              >
                {pdf.doc.pages.map((p) => (
                  <option key={p.number} value={p.number}>
                    Page {p.number} · {p.widthIn.toFixed(0)} × {p.heightIn.toFixed(0)} in
                  </option>
                ))}
              </select>
              <span className="text-muted-foreground">of {pdf.doc.pages.length}</span>
            </label>
            <div className="flex gap-2">
              <Button size="sm" disabled={!!busy} onClick={() => void upload(pdf.file, pdf.doc, pdf.page)}>
                <Upload /> Add this sheet
              </Button>
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={closePdf}>
                Done
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">Add as many sheets from this set as you need, one at a time.</p>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" disabled={!!busy} onClick={() => input.current?.click()}>
          <Upload /> Add a plan
        </Button>
        <label className="flex items-center gap-1.5 text-sm" title="PDF sheets are drawn at 150 dpi instead of 300: lighter for a phone, a tablet or a very large sheet.">
          <input
            type="checkbox"
            checked={lower}
            disabled={!!busy}
            onChange={(e) => setLower(e.target.checked)}
          />
          Lower resolution (PDF at 150 dpi)
        </label>
        {busy && <span className="text-muted-foreground">{busy}</span>}
      </div>
      </>
      )}
    </section>
  );
}

function put(url: string, blob: Blob, type: string, progress: (sent: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("content-type", type);
    xhr.upload.onprogress = (e) => progress(e.loaded);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(xhr.responseText || `Upload failed (${xhr.status})`));
    xhr.onerror = () => reject(new Error("Upload failed: network error"));
    xhr.send(blob);
  });
}
