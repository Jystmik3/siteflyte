import { Heading, Text } from "@astryxdesign/core/Text";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/client/components/ui/button";
import { useConfirm } from "@/client/components/useConfirm";
import {
  checkShotsSystem,
  describeFit,
  FLAG_FT,
  HEADLINES,
  pairPoints,
  readPointsCsv,
  suggestSwap,
  type PointsFile,
  type Verdict,
} from "@/client/lib/projectPoints";
import { applySimilarity, fitSimilarity } from "@/client/lib/similarity";
import type { XY } from "@/client/lib/dxf/types";
import type { ProjectCoords } from "@/server/projectCoords";

/*
 * Manage page: a site's project coordinates (WET-75). The surveyor's control points (a CSV)
 * and the pilot's shots of the same points (a CSV in the site's state plane) are paired by
 * name and fitted; the verdict says in plain words whether the surveyor's drawings are in
 * state plane, a modified state plane or a local grid. Saved, the fit places DXF drawings
 * from that surveyor (src/server/projectCoords.ts). The pilot is never asked for a scale
 * factor, base point or EPSG code.
 */

const NO_SYSTEM_MESSAGE =
  "This site has no coordinate system on record, so its data cannot be placed on the map. It is set when a flight is converted.";
const TO_FT = { ftUS: 1, ft: 1, m: 1 / 0.3048 } as const;

type Picked = { fileName: string; text: string; swap: boolean; read: PointsFile | { error: string } };

const said = (v: string) => HEADLINES[v as Verdict] ?? v;
const us = (v: number, digits: number) =>
  v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const when = (iso: string) =>
  new Date(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`).toLocaleString("en-US", {
    timeZone: "America/Denver",
    dateStyle: "medium",
    timeStyle: "short",
  });

function PointsPicker({
  label,
  picked,
  onPick,
  onSwap,
  disabled,
}: {
  label: string;
  picked: Picked | null;
  onPick: (file: File) => void;
  onSwap: () => void;
  disabled: boolean;
}) {
  const read = picked?.read;
  return (
    <div className="min-w-0 flex-1 space-y-1 rounded-lg border border-border p-3">
      <label className="block text-sm font-medium">
        {label}
        <input
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          className="mt-1 block w-full text-sm"
          disabled={disabled}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onPick(f);
            e.target.value = "";
          }}
        />
      </label>
      {picked && read && "error" in read && <p className="text-sm text-destructive">{read.error}</p>}
      {picked && read && !("error" in read) && (
        <>
          <p className="text-xs text-muted-foreground break-all">
            {picked.fileName}: {read.points.length} points. Took {read.columns.e} as easting, {read.columns.n} as
            northing.{" "}
            <button type="button" className="text-primary hover:underline" onClick={onSwap} disabled={disabled}>
              Swap easting and northing
            </button>
          </p>
          <table className="w-full text-xs tabular-nums">
            <thead className="text-muted-foreground">
              <tr>
                <th className="text-left font-normal">Name</th>
                <th className="text-right font-normal">Easting</th>
                <th className="text-right font-normal">Northing</th>
              </tr>
            </thead>
            <tbody>
              {read.points.slice(0, 3).map((p, i) => (
                <tr key={i}>
                  <td>{p.name}</td>
                  <td className="text-right">{us(p.x, 3)}</td>
                  <td className="text-right">{us(p.y, 3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {read.warnings.map((w, i) => (
            <p key={i} className="text-xs text-amber-600">
              {w}
            </p>
          ))}
        </>
      )}
    </div>
  );
}

export function ProjectCoordsSection({
  code,
  closed = false,
  crs,
}: {
  code: string;
  closed?: boolean;
  crs: { proj4: string | null; unit: "ftUS" | "ft" | "m" | null } | null;
}) {
  const base = `/data/${code.toLowerCase()}`;
  const mapLink = `/viewer/map?data=${encodeURIComponent(base)}&coords=1`;
  const unitToFt = TO_FT[crs?.unit ?? "ftUS"];
  const { ask, confirmDialog } = useConfirm();
  const [current, setCurrent] = useState<ProjectCoords | null>(null);
  const [history, setHistory] = useState<ProjectCoords[]>([]);
  const [surveyor, setSurveyor] = useState<Picked | null>(null);
  const [shots, setShots] = useState<Picked | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`${base}/project-coords`, { cache: "no-store" });
    if (!res.ok) return;
    const body = (await res.json()) as { current: ProjectCoords | null; history: ProjectCoords[] };
    setCurrent(body.current);
    setHistory(body.history);
  }, [base]);
  useEffect(() => {
    if (crs?.proj4) void load();
  }, [load, crs?.proj4]);

  const pick = async (file: File, set: (p: Picked) => void) => {
    setSaved(null);
    setError(null);
    const text = await file.text();
    set({ fileName: file.name, text, swap: false, read: readPointsCsv(text) });
  };
  const swap = (p: Picked | null, set: (p: Picked) => void) => {
    if (!p) return;
    set({ ...p, swap: !p.swap, read: readPointsCsv(p.text, { swap: !p.swap }) });
  };

  const sPoints = surveyor && !("error" in surveyor.read) ? surveyor.read.points : null;
  const tPoints = shots && !("error" in shots.read) ? shots.read.points : null;

  const result = useMemo(() => {
    if (!sPoints || !tPoints) return null;
    const paired = pairPoints(sPoints, tPoints);
    const xy = (p: { x: number; y: number }): XY => [p.x, p.y];
    const active = paired.pairs.filter((p) => !off.has(p.name));
    const fit = fitSimilarity(active.map((p) => ({ from: xy(p.from), to: xy(p.to) })));
    const errorsFt = paired.pairs.map((p) => {
      if (!fit) return null;
      const q = applySimilarity(fit, xy(p.from));
      return Math.hypot(q[0] - p.to.x, q[1] - p.to.y) * unitToFt;
    });
    const words = fit
      ? describeFit(fit, {
          unitToFt,
          surveyor: active.map((p) => xy(p.from)),
          kind: "points",
          activePairs: active.length,
        })
      : null;
    return {
      ...paired,
      active,
      fit,
      errorsFt,
      words,
      swapHint: suggestSwap(paired.pairs),
      shotsWarning: crs?.proj4 ? checkShotsSystem(tPoints, crs.proj4, unitToFt) : null,
    };
  }, [sPoints, tPoints, off, unitToFt, crs?.proj4]);

  async function save() {
    if (!result || !result.fit) return;
    setError(null);
    let replaceDrawings = false;
    if (current) {
      // Drawings placed with the old points: move them too?
      const res = await fetch(`${base}/overlays`, { cache: "no-store" });
      const list = res.ok
        ? ((await res.json()) as { overlays: { kind?: string; transform: { source?: string } | null }[] }).overlays
        : [];
      const n = list.filter((o) => o.kind === "dxf" && o.transform?.source === "site").length;
      if (n > 0)
        replaceDrawings = await ask({
          title: `Move the ${n} drawing${n === 1 ? "" : "s"} placed with the old points onto the new ones?`,
          description: "If not, they stay where they are now.",
          confirmLabel: "Move them",
        });
    }
    setBusy(true);
    try {
      const res = await fetch(`${base}/project-coords`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "points",
          replaceDrawings,
          pairs: result.pairs.map((p) => ({
            name: p.name,
            from: [p.from.x, p.from.y, p.from.z],
            to: [p.to.x, p.to.y, p.to.z],
            on: !off.has(p.name),
          })),
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      const body = (await res.json()) as { current: ProjectCoords; replaced: number };
      setSaved(
        `Saved ${when(body.current.createdAt)}.` +
          (body.replaced ? ` ${body.replaced} drawing${body.replaced === 1 ? "" : "s"} moved.` : ""),
      );
      setSurveyor(null);
      setShots(null);
      setOff(new Set());
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't save.");
    }
    setBusy(false);
  }

  if (!crs?.proj4)
    return (
      <section className="space-y-2">
        <Heading level={2}>Project coordinates</Heading>
        <Text type="supporting" color="secondary">
          {NO_SYSTEM_MESSAGE}
        </Text>
      </section>
    );

  const worstFt = (c: ProjectCoords) =>
    c.fit.residuals.length ? Math.max(...c.fit.residuals) * unitToFt : 0;

  return (
    <section className="space-y-2">
      {confirmDialog}
      <Heading level={2}>Project coordinates</Heading>
      <Text type="supporting" color="secondary">
        Drawings from engineers often use their own coordinates. Load the surveyor's control points and your
        shots of the same points, and SiteFlyte works out how to put their drawings on this site.
      </Text>
      {current && (
        <div className="rounded-lg border border-border px-3 py-2 text-sm">
          <p>
            In use since {when(current.createdAt)}: {said(current.verdict)}{" "}
            <a href={mapLink} target="_blank" rel="noreferrer" className="text-primary hover:underline">
              See on map
            </a>
          </p>
          {!current.strong && (
            <p className="text-xs text-amber-600">
              Not confirmed: drawings placed with these are checked on the map before others see them.
            </p>
          )}
        </div>
      )}
      {saved && (
        <p className="text-sm">
          {saved}{" "}
          <a href={mapLink} target="_blank" rel="noreferrer" className="text-primary hover:underline">
            See on map
          </a>
        </p>
      )}
      {error && <p className="text-destructive">{error}</p>}
      {!closed && (
        <div className="flex flex-wrap gap-3">
          <PointsPicker
            label="Surveyor's points (CSV)"
            picked={surveyor}
            disabled={busy}
            onPick={(f) => void pick(f, setSurveyor)}
            onSwap={() => swap(surveyor, setSurveyor)}
          />
          <PointsPicker
            label="Your shots (CSV)"
            picked={shots}
            disabled={busy}
            onPick={(f) => void pick(f, setShots)}
            onSwap={() => swap(shots, setShots)}
          />
        </div>
      )}
      {closed && (
        <Text type="supporting" color="secondary">
          This site is closed, so its project coordinates can't be changed until an owner reopens it.
        </Text>
      )}
      {result && (
        <div className="space-y-2">
          {result.swapHint && (
            <p className="rounded-lg border border-amber-500 px-3 py-2 text-sm">
              The surveyor's file looks like it has easting and northing the other way round.{" "}
              <button type="button" className="text-primary hover:underline" onClick={() => swap(surveyor, setSurveyor)}>
                Swap easting and northing
              </button>
            </p>
          )}
          {result.pairs.length === 0 ? (
            <p className="text-sm text-destructive">No point names match between the two files.</p>
          ) : (
            <table className="w-full text-xs tabular-nums">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="text-left font-normal">Use</th>
                  <th className="text-left font-normal">Point</th>
                  <th className="text-right font-normal">Surveyor E</th>
                  <th className="text-right font-normal">Surveyor N</th>
                  <th className="text-right font-normal">Shot E</th>
                  <th className="text-right font-normal">Shot N</th>
                  <th className="text-right font-normal">Off (ft)</th>
                </tr>
              </thead>
              <tbody>
                {result.pairs.map((p, i) => {
                  const e = result.errorsFt[i];
                  const on = !off.has(p.name);
                  return (
                    <tr key={p.name} className={on ? "" : "text-muted-foreground"}>
                      <td>
                        <input
                          type="checkbox"
                          checked={on}
                          aria-label={`Use point ${p.name}`}
                          onChange={(ev) => {
                            const next = new Set(off);
                            if (ev.target.checked) next.delete(p.name);
                            else next.add(p.name);
                            setOff(next);
                          }}
                        />
                      </td>
                      <td>{p.name}</td>
                      <td className="text-right">{us(p.from.x, 3)}</td>
                      <td className="text-right">{us(p.from.y, 3)}</td>
                      <td className="text-right">{us(p.to.x, 3)}</td>
                      <td className="text-right">{us(p.to.y, 3)}</td>
                      <td className={`text-right ${e !== null && e > FLAG_FT ? "font-semibold text-destructive" : ""}`}>
                        {e === null ? "" : us(e, 2)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {result.unpairedShots.length > 0 && (
            <p className="text-xs text-muted-foreground">Not in the surveyor's file: {result.unpairedShots.join(", ")}</p>
          )}
          {result.unpairedSurveyor.length > 0 && (
            <p className="text-xs text-muted-foreground">Not in your shots: {result.unpairedSurveyor.join(", ")}</p>
          )}
          {result.words && (
            <div className="rounded-lg border border-border px-3 py-2 text-sm">
              <p className="font-medium">{result.words.headline}</p>
              {result.shotsWarning && <p className="text-amber-600">{result.shotsWarning}</p>}
              {result.active.length < 3 && (
                <p className="text-muted-foreground">
                  With fewer than 3 points a bad one can't show. Add more for a fit you can trust.
                </p>
              )}
              <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">Details</summary>
                {result.words.details}
              </details>
            </div>
          )}
          {!closed && (
            <Button size="sm" disabled={busy || !result.fit} onClick={() => void save()}>
              Use for this site
            </Button>
          )}
        </div>
      )}
      {history.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground">Earlier project coordinates ({history.length})</summary>
          <ul className="mt-1 space-y-1 text-xs">
            {history.map((h) => (
              <li key={h.id}>
                {when(h.createdAt)} · {h.createdBy} · {said(h.verdict)} · worst point {us(worstFt(h), 2)} ft
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
