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
import { putFile, putPack } from "@/client/lib/uploadPieces";
import { useConfirm } from "@/client/components/useConfirm";
import { choosePlacement, dropOffLayers, siteBoxInSiteCoords } from "@/client/lib/dxf/place";
import type { DrawingMeta, Linework, Placement } from "@/client/lib/dxf/types";
import type { ProjectCoords } from "@/server/projectCoords";

/*
 * Manage page: plan overlays. Pick a plan as a PDF (a multi-page set asks which sheet), PNG or
 * JPG; the browser draws PDF pages at 300 dpi (150 with "Lower resolution", or less to fit this
 * device's memory: src/client/lib/planSize.ts), cuts the image into tiles and uploads them
 * (src/server/overlays.ts), keeping the file itself as the downloadable original. Then
 * "Place on map" opens the viewer to line it up over the site. Until it's placed, only admins
 * see it.
 *
 * DXF drawings (WET-75) are read in the browser (a Web Worker: src/client/lib/dxf/worker.ts)
 * into linework per CAD layer, then placed with the site's project coordinates, as they are
 * (already in the site's system), or not yet (lined up by eye on the map):
 * src/client/lib/dxf/place.ts. DWG files get a note on converting them to DXF.
 */

const MAX_BYTES = 95 * 1024 * 1024;
const NO_SYSTEM_MESSAGE =
  "This site has no coordinate system on record, so its data cannot be placed on the map. It is set when a flight is converted.";
const DWG_MESSAGE =
  "SiteFlyte reads DXF, not DWG. If you have CAD software (BricsCAD, AutoCAD or similar), open the drawing and Save As DXF. If not, a free online converter such as CloudConvert (cloudconvert.com) turns a DWG into a DXF in your browser; it uploads the file to their service to do it. Then upload the DXF here.";
const isDxfFile = (f: File) => /\.dxf$/i.test(f.name);
const isDwgFile = (f: File) => /\.dwg$/i.test(f.name);

type SiteCrs = { proj4: string | null; unit: string | null; bounds: [[number, number], [number, number]] | null } | null;

type DxfPick = {
  file: File;
  linework: Linework;
  meta: DrawingMeta;
  on: Record<string, boolean>;
  placement: Placement | null;
  checkNeeded: boolean;
  message: string;
  // Over the upload limit as it is: offer to leave out the switched-off layers.
  tooLarge: boolean;
};

/** Reads a DXF in a Web Worker; `progress` gets "reading" then "drawing". */
function readDxfInWorker(text: string, progress: (step: string) => void) {
  return new Promise<{ linework: Linework; meta: DrawingMeta }>((resolve, reject) => {
    const worker = new Worker(new URL("../lib/dxf/worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as
        | { type: "progress"; step: string }
        | { type: "done"; linework: Linework; meta: DrawingMeta }
        | { type: "error"; error: string };
      if (m.type === "progress") return progress(m.step);
      worker.terminate();
      if (m.type === "done") resolve({ linework: m.linework, meta: m.meta });
      else reject(new Error(m.error));
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("This drawing couldn't be read."));
    };
    worker.postMessage({ text });
  });
}

async function gzipJson(value: unknown): Promise<Blob> {
  const stream = new Blob([JSON.stringify(value)]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).blob();
}

type PdfPick = { file: File; doc: PdfDoc; page: number; thumb: string | null };

type Overlay = {
  id: string;
  kind?: "image" | "dxf";
  name: string;
  width: number;
  height: number;
  transform: { lon: number; lat: number; mpp: number; rotation: number } | Placement | null;
  ready: boolean;
  checkNeeded?: boolean;
  drawing?: DrawingMeta | null;
};
const imagePlacement = (t: Overlay["transform"]) => (t && "mpp" in t ? t : null);

/** closed: the site is closed, so plans can be seen and downloaded but not added, placed, renamed or deleted. */
export function OverlaysSection({ code, closed = false, crs = null }: { code: string; closed?: boolean; crs?: SiteCrs }) {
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
  const [dxf, setDxf] = useState<DxfPick | null>(null);
  const [dwg, setDwg] = useState(false);
  const closePdf = () => {
    void pdf?.doc.destroy();
    setPdf(null);
  };

  // A file was picked: PDFs with more than one page wait for the sheet to be chosen.
  async function picked(file: File) {
    setError(null);
    setNotice(null);
    setDwg(false);
    if (input.current) input.current.value = "";
    if (isDwgFile(file)) return setDwg(true);
    if (isDxfFile(file)) return dxfPicked(file);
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
      const notes: string[] = [];
      if (doc) {
        setBusy(`${label}: drawing the sheet…`);
        const drawn = await doc.draw(page, {
          dpi: lower ? PDF_LOW_DPI : PDF_DPI,
          maxPixels: pdfPixelBudget(deviceInfo()),
        });
        source = drawn.canvas;
        if (drawn.missingImages)
          notes.push(
            `${label}: an image on this sheet couldn't be drawn, so part of it may be missing. Compare it with the original. If something is gone, export the sheet as a PNG and upload that instead.`,
          );
        if (drawn.reduced) notes.push(`Rendered at ${drawn.dpi} dpi to fit this device.`);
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
      const total = made.tiles.size + file.size;
      const show = (sent: number) => setBusy(`${label}: uploading… ${Math.round((sent / total) * 100)}%`);
      await putPack(`${base}/${id}/tiles.bin`, made.tiles, show);
      await putFile(`${base}/${id}/original`, file, doc ? "application/pdf" : file.type, (sent) =>
        show(made.tiles.size + sent),
      );
      const ready = await fetch(`${base}/${id}/ready`, { method: "POST" });
      if (!ready.ok) throw new Error(await ready.text());
      const placed = id;
      id = null;
      await load();
      setBusy(null);
      setNotice(notes.join(" ") || null);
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

  // ---------- DXF drawings
  async function dxfPicked(file: File) {
    setDxf(null);
    try {
      if (!crs?.proj4) throw new Error(NO_SYSTEM_MESSAGE);
      if (file.size > MAX_BYTES) throw new Error(`${file.name} is over 95 MB.`);
      setBusy(`${file.name}: opening…`);
      const text = await file.text();
      const { linework, meta } = await readDxfInWorker(text, (step) =>
        setBusy(`${file.name}: ${step === "reading" ? "reading the drawing…" : "drawing it…"}`),
      );
      // Where it goes: the site's project coordinates, as it is, or lined up on the map.
      let current: ProjectCoords | null = null;
      const res = await fetch(`/data/${code.toLowerCase()}/project-coords`, { cache: "no-store" });
      if (res.ok) current = ((await res.json()) as { current: ProjectCoords | null }).current;
      const choice = crs.bounds
        ? choosePlacement(meta.bbox, siteBoxInSiteCoords(crs.bounds, crs.proj4), current)
        : {
            placement: null,
            checkNeeded: false,
            message: "SiteFlyte can't tell where this site is yet, so line the drawing up on the map after the upload.",
          };
      setDxf({
        file,
        linework,
        meta,
        on: Object.fromEntries(meta.layers.map((l) => [l.name, l.on])),
        ...choice,
        tooLarge: false,
      });
      setBusy(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "This drawing couldn't be read.");
      setBusy(null);
    }
  }

  async function uploadDxf(pick: DxfPick, leaveOut = false) {
    setError(null);
    setNotice(null);
    let id: string | null = null;
    const label = pick.file.name;
    try {
      const layers = pick.linework.layers.map((l) => ({ ...l, on: pick.on[l.name] !== false }));
      let linework: Linework = { v: 1, layers };
      const notes = [...pick.meta.notes];
      if (leaveOut) {
        const left = layers.filter((l) => !l.on).map((l) => l.name);
        linework = dropOffLayers(linework);
        if (left.length) notes.push(`Left out to fit: ${left.join(", ")}.`);
      }
      setBusy(`${label}: packing…`);
      const packed = await gzipJson(linework);
      if (packed.size > MAX_BYTES) {
        if (leaveOut) throw new Error("Still too large: split the drawing in CAD and upload the parts.");
        setDxf({ ...pick, tooLarge: true });
        setBusy(null);
        return;
      }
      const kept = new Set(linework.layers.map((l) => l.name));
      const drawing: DrawingMeta = {
        bbox: pick.meta.bbox,
        layers: pick.meta.layers.filter((l) => kept.has(l.name)).map((l) => ({ ...l, on: pick.on[l.name] !== false })),
        notes: notes.slice(0, 20).map((n) => n.slice(0, 300)),
      };
      const res = await fetch(base, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "dxf",
          name: planName(pick.file.name).slice(0, 80),
          drawing,
          transform: pick.placement,
          checkNeeded: pick.checkNeeded,
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      id = ((await res.json()) as { id: string }).id;
      const total = packed.size + pick.file.size;
      const show = (sent: number) => setBusy(`${label}: uploading… ${Math.round((sent / total) * 100)}%`);
      await putFile(`${base}/${id}/linework`, packed, "application/gzip", show);
      await putFile(`${base}/${id}/original`, pick.file, "application/dxf", (sent) => show(packed.size + sent));
      const ready = await fetch(`${base}/${id}/ready`, { method: "POST" });
      if (!ready.ok) throw new Error(await ready.text());
      const placed = id;
      id = null;
      setDxf(null);
      await load();
      setBusy(null);
      setNotice(pick.message);
      // Not placed, or placed with points that need a look: straight to the map.
      if (!pick.placement || pick.checkNeeded) window.open(viewer(placed), "_blank");
    } catch (e) {
      setError(e instanceof Error ? e.message : "That upload didn't work.");
      if (id) await fetch(`${base}/${id}`, { method: "DELETE" }).catch(() => {});
      await load();
      setBusy(null);
    }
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
        clear. After the upload, line it up on the map by matching points or by dragging. A design
        drawing as a DXF is drawn as sharp lines, placed with the site's project coordinates (below)
        when it has them.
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
                {o.kind === "dxf"
                  ? `DXF · ${
                      !o.ready
                        ? "Upload didn't finish"
                        : !o.transform
                          ? "Not placed: line it up on the map"
                          : o.checkNeeded
                            ? "Check on map: clients don't see it yet"
                            : "Placed"
                    } · ${o.drawing?.layers.length ?? 0} layers`
                  : !o.ready
                    ? "Upload didn't finish"
                    : imagePlacement(o.transform)
                      ? `Placed · ${(1 / (imagePlacement(o.transform)!.mpp * 3.28084)).toFixed(1)} px per ft · rotated ${imagePlacement(o.transform)!.rotation.toFixed(1)}°`
                      : "Not placed yet: clients don't see it"}
                {o.kind !== "dxf" && ` · ${o.width} × ${o.height} px`}
              </p>
            </div>
            {o.ready && !closed && (
              <a
                href={viewer(o.id)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-sm text-primary hover:underline"
              >
                <MapIcon className="size-4" />{" "}
                {o.kind === "dxf"
                  ? !o.transform
                    ? "Line it up"
                    : o.checkNeeded
                      ? "Check on map"
                      : "Adjust"
                  : o.transform
                    ? "Adjust"
                    : "Place on map"}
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
        accept="application/pdf,.pdf,image/png,image/jpeg,.dxf,.dwg"
        hidden
        onChange={(e) => e.target.files?.[0] && void picked(e.target.files[0])}
      />
      {dwg && (
        <p className="rounded-lg border border-amber-500 px-3 py-2 text-sm">
          {DWG_MESSAGE}{" "}
          <a href="/guide#dxf" target="_blank" rel="noreferrer" className="text-primary hover:underline">
            How to convert
          </a>
        </p>
      )}
      {dxf && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <p className="font-medium break-all">{dxf.file.name}</p>
          <p className="text-sm">{dxf.message}</p>
          {dxf.meta.notes.map((n, i) => (
            <p key={i} className="text-xs text-muted-foreground">
              {n}
            </p>
          ))}
          <details open={dxf.meta.layers.length <= 12}>
            <summary className="cursor-pointer text-sm">Layers ({dxf.meta.layers.length})</summary>
            <div className="mt-1 grid gap-x-4 gap-y-0.5 text-sm sm:grid-cols-2">
              {dxf.meta.layers.map((l) => (
                <label key={l.name} className="flex min-w-0 items-center gap-1.5">
                  <input
                    type="checkbox"
                    checked={dxf.on[l.name] !== false}
                    disabled={!!busy}
                    onChange={(e) => setDxf({ ...dxf, on: { ...dxf.on, [l.name]: e.target.checked } })}
                  />
                  <span className="inline-block size-2.5 shrink-0 rounded-sm border border-black/40" style={{ background: l.color }} />
                  <span className="truncate">{l.name}</span>
                  <span className="text-xs text-muted-foreground">{l.count}</span>
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">
              Switched-off layers start hidden on the map; anyone can turn them on there.
            </p>
          </details>
          {dxf.tooLarge && (
            <p className="text-sm text-destructive">
              This drawing is too large to show as it is. Switch off the layers you don't need, then leave them out.
            </p>
          )}
          <div className="flex gap-2">
            {dxf.tooLarge ? (
              <Button
                size="sm"
                disabled={
                  !!busy ||
                  dxf.meta.layers.every((l) => dxf.on[l.name] !== false) ||
                  dxf.meta.layers.every((l) => dxf.on[l.name] === false)
                }
                onClick={() => void uploadDxf(dxf, true)}
              >
                <Upload /> Leave out the switched-off layers
              </Button>
            ) : (
              <Button size="sm" disabled={!!busy} onClick={() => void uploadDxf(dxf)}>
                <Upload /> Upload
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setDxf(null)}>
              Cancel
            </Button>
          </div>
          {dxf.tooLarge && (
            <p className="text-xs text-muted-foreground">Layers left out are gone from this plan; upload again to get them back.</p>
          )}
        </div>
      )}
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
