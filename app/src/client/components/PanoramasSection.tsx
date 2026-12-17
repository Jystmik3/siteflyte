import { Camera, Download, Film, Trash2, Upload } from "lucide-react";
import { Heading, Text } from "@astryxdesign/core/Text";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/client/components/ui/button";
import { Input } from "@/client/components/ui/input";
import {
  flightDirOf,
  isPanorama,
  makePanoramaCopies,
  makePhotoCopies,
  readPanoramaInfo,
} from "@/client/lib/panorama";
import { readDroneTrack, readPlayable, videoCodecOf } from "@/client/lib/video";
import { isDay, isoOf, longDate } from "@/client/lib/dates";
import { useConfirm } from "@/client/components/useConfirm";

/*
 * Manage page: drone photos, 360° panoramas and videos. Pick JPGs straight from the drone;
 * the browser reads each one's GPS, height, heading and time, tells a stitched 360°
 * sphere from a regular photo, makes the copies and uploads them (src/server/panoramas.ts). Each is filed under the flight
 * taken the same day (or the nearest one), which can be changed here. With `only` (a day,
 * "YYYYMMDD") the section is that day's alone: it lists that day's items and files every
 * upload under it, whether or not the day has a flight yet.
 *
 * A video takes two files: the camera original, read here for its flight path and never
 * uploaded, and the version people watch (an H.264 MP4, e.g. a graded 1080p export of the
 * same clip). It goes up to R2 in 50 MB pieces.
 */

type Flight = { dir: string; date: string };
type Panorama = {
  id: string;
  kind: "pano" | "photo" | "video";
  flightDir: string;
  name: string;
  description: string;
  lat: number;
  lon: number;
  heightM: number | null;
  yaw: number;
  pitch: number | null;
  takenAt: string | null;
  width: number;
  height: number;
  ready: boolean;
};

const FT_PER_M = 3.28084;
const PART = 50 * 1024 * 1024;
const minutes = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

export function PanoramasSection({
  code,
  flights,
  only,
  closed = false,
}: {
  code: string;
  flights: Flight[];
  only?: string;
  /** The site is closed: items can be seen and downloaded, not added, renamed, moved or deleted. */
  closed?: boolean;
}) {
  const base = `/data/${code.toLowerCase()}/panoramas`;
  const [panos, setPanos] = useState<Panorama[] | null>(null);
  const { ask, confirmDialog } = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const [videoForm, setVideoForm] = useState(false);
  const [original, setOriginal] = useState<File | null>(null);
  const [shown, setShown] = useState<File | null>(null);
  // Shown inside the video form, next to its button, so a failed check is seen.
  const [videoError, setVideoError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(base, { cache: "no-store" });
    if (res.ok) setPanos(((await res.json()) as { panoramas: Panorama[] }).panoramas);
  }, [base]);
  useEffect(() => {
    void load();
  }, [load]);

  // Same day as a flight, else the nearest flight date.
  function flightFor(takenAt: string | null): string | null {
    if (only) return only;
    if (flights.length === 0) return null;
    const day = flightDirOf(takenAt);
    if (day && flights.some((f) => f.dir === day)) return day;
    if (!day) return flights[flights.length - 1].dir;
    const t = Number(day);
    return [...flights].sort((a, b) => Math.abs(Number(a.dir) - t) - Math.abs(Number(b.dir) - t))[0].dir;
  }

  async function upload(files: FileList) {
    setError(null);
    for (const file of Array.from(files)) {
      let id: string | null = null;
      try {
        setBusy(`${file.name}: reading the position…`);
        const info = await readPanoramaInfo(file);
        if (!info)
          throw new Error(`${file.name} has no GPS position. Use the photo straight from the drone.`);
        const flightDir = flightFor(info.takenAt);
        if (!flightDir) throw new Error("This site has no flights yet; publish a flight first.");
        // A 2:1 equirectangular sphere gets the 360° viewer and full-resolution tiles;
        // anything else is a regular photo.
        const pano = info.equirectangular && info.width > 0 && isPanorama(info, info.width, info.height);
        let parts: [string, Blob][];
        let meta: Record<string, unknown>;
        if (pano) {
          setBusy(`${file.name}: making the copies…`);
          const copies = await makePanoramaCopies(file, (done, total) =>
            setBusy(`${file.name}: cutting full-resolution tiles… ${done} of ${total}`),
          );
          if (!isPanorama(info, copies.width, copies.height))
            throw new Error(`${file.name} isn't a full 360° panorama (it should be twice as wide as it is tall).`);
          meta = { kind: "pano", width: copies.width, height: copies.height, tiles: copies.index };
          parts = [
            ["thumb.jpg", copies.thumb],
            ["phone.jpg", copies.phone],
            ["tiles.bin", copies.tiles],
            ["original.jpg", file],
          ];
        } else {
          setBusy(`${file.name}: making the copies…`);
          const copies = await makePhotoCopies(file);
          meta = { kind: "photo", width: copies.width, height: copies.height, pitch: info.pitch };
          parts = [
            ["thumb.jpg", copies.thumb],
            ["phone.jpg", copies.phone],
            ["full.jpg", copies.full],
            ["original.jpg", file],
          ];
        }
        const res = await fetch(base, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            flightDir,
            lat: info.lat,
            lon: info.lon,
            heightM: info.heightM,
            yaw: info.yaw,
            takenAt: info.takenAt,
            ...meta,
          }),
        });
        if (!res.ok) throw new Error(await res.text());
        id = ((await res.json()) as { id: string }).id;
        const total = parts.reduce((s, [, b]) => s + b.size, 0);
        let done = 0;
        for (const [name, blob] of parts) {
          await put(`${base}/${id}/${name}`, blob, (sent) =>
            setBusy(`${file.name}: uploading… ${Math.round(((done + sent) / total) * 100)}%`),
          );
          done += blob.size;
        }
        const ready = await fetch(`${base}/${id}/ready`, { method: "POST" });
        if (!ready.ok) throw new Error(await ready.text());
        id = null;
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : "That upload didn't work.");
        // Don't leave a half-uploaded panorama behind.
        if (id) await fetch(`${base}/${id}`, { method: "DELETE" }).catch(() => {});
        await load();
      }
    }
    setBusy(null);
    if (input.current) input.current.value = "";
  }

  async function uploadVideo() {
    if (!original) return;
    setVideoError(null);
    let id: string | null = null;
    const label = shown?.name ?? original.name;
    try {
      setBusy(`${original.name}: reading the flight path…`);
      const track = await readDroneTrack(original);
      if (!track)
        throw new Error(
          `${original.name} has no flight data. Pick the video straight from the drone (a DJI Mini 5 Pro original).`,
        );
      if (!shown && (await videoCodecOf(original)) !== "avc1")
        throw new Error(
          "This MP4 is recorded in HEVC (H.265), which many browsers can't play. Also pick a version to show: the same clip, not trimmed, exported as MP4 with the H.264 codec (e.g. 1080p from Resolve).",
        );
      const playable = shown ?? original;
      setBusy(`${label}: checking it plays…`);
      const info = await readPlayable(playable);
      if (Math.abs(info.duration - track.duration) > 1)
        throw new Error(
          `The two videos are different lengths (${original.name} is ${minutes(track.duration)}, ${playable.name} is ${minutes(info.duration)}), so the flight path wouldn't line up. Pick the drone original this export was made from, and export the whole clip without trimming.`,
        );
      const flightDir = flightFor(track.takenAt);
      if (!flightDir) throw new Error("This site has no flights yet; publish a flight first.");
      const [, lat, lon, heightM, yaw, pitch] = track.points[0];
      const res = await fetch(base, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "video",
          flightDir,
          lat,
          lon,
          heightM,
          yaw,
          pitch,
          takenAt: track.takenAt,
          width: info.width,
          height: info.height,
          track: { points: track.points },
        }),
      });
      if (!res.ok) throw new Error(await res.text());
      id = ((await res.json()) as { id: string }).id;
      await put(`${base}/${id}/thumb.jpg`, info.thumb, () => {});
      // Cloudflare refuses requests over 100 MB, so the video goes up in pieces.
      const file = `${base}/${id}/video.mp4`;
      const start = await fetch(`${file}?uploads`, { method: "POST" });
      if (!start.ok) throw new Error(await start.text());
      const { uploadId } = (await start.json()) as { uploadId: string };
      const q = `uploadId=${encodeURIComponent(uploadId)}`;
      const parts: { partNumber: number; etag: string }[] = [];
      for (let n = 1, o = 0; o < playable.size; n++, o += PART) {
        const piece = playable.slice(o, o + PART);
        const reply = await put(`${file}?${q}&part=${n}`, piece, (sent) =>
          setBusy(`${label}: uploading… ${Math.round(((o + sent) / playable.size) * 100)}%`),
        );
        parts.push(JSON.parse(reply) as { partNumber: number; etag: string });
      }
      const done = await fetch(`${file}?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ parts }),
      });
      if (!done.ok) throw new Error(await done.text());
      const ready = await fetch(`${base}/${id}/ready`, { method: "POST" });
      if (!ready.ok) throw new Error(await ready.text());
      id = null;
      setVideoForm(false);
      setOriginal(null);
      setShown(null);
    } catch (e) {
      setVideoError(e instanceof Error ? e.message : "That upload didn't work.");
      if (id) await fetch(`${base}/${id}`, { method: "DELETE" }).catch(() => {});
    }
    setBusy(null);
    await load();
  }

  async function patch(id: string, fields: Partial<Pick<Panorama, "name" | "flightDir">>) {
    setError(null);
    const res = await fetch(`${base}/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(fields),
    });
    if (!res.ok) setError(await res.text());
    await load();
  }

  async function remove(p: Panorama) {
    const what = { photo: "this photo", video: "this video", pano: "this panorama" }[p.kind];
    const yes = await ask({
      title: `Delete ${p.name || what}?`,
      description:
        'It\'s removed for everyone. An owner can restore it for 30 days under "Recently deleted" on the site\'s Manage page.',
      confirmLabel: "Delete",
      destructive: true,
    });
    if (!yes) return;
    await fetch(`${base}/${p.id}`, { method: "DELETE" });
    await load();
  }

  const list = only ? (panos?.filter((p) => p.flightDir === only) ?? null) : panos;
  // Every day an item can be moved to: the site's flights, days that already hold media, this day.
  const days = [
    ...new Set([...flights.map((f) => f.dir), ...(panos ?? []).map((p) => p.flightDir), ...(only ? [only] : [])]),
  ]
    .filter(isDay)
    .sort();

  return (
    <section className="space-y-2">
      {confirmDialog}
      <Heading level={2}>Photos, 360° panoramas and videos</Heading>
      <Text type="supporting" color="secondary">
        Drone photos and stitched 360° panoramas (JPG, straight from the drone), and drone videos.
        Each one is pinned on the map where it was taken; photos show which way the camera faced,
        and a video shows its flight path. Everyone who can open the site sees them.
        {closed
          ? " This site is closed, so nothing can be added, renamed, moved or deleted until an owner reopens it."
          : only && ` Everything added here is filed under ${longDate(only)}, whatever day the camera recorded.`}
      </Text>
      {error && <p className="text-destructive">{error}</p>}
      <ul className="divide-y divide-border rounded-lg border border-border">
        {list !== null && list.length === 0 && (
          <li className="px-3 py-2 text-muted-foreground">{only ? "None for this date yet" : "None yet"}</li>
        )}
        {list?.map((p) => (
          <li key={p.id} className="flex items-center gap-3 px-3 py-2">
            {p.ready ? (
              <img
                src={`${base}/${p.id}/thumb.jpg`}
                alt=""
                className="h-12 w-24 shrink-0 rounded object-cover"
              />
            ) : (
              <Camera className="size-5 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <Input
                defaultValue={p.name}
                disabled={closed}
                placeholder={p.kind === "photo" ? "Name, e.g. North elevation" : "Name, e.g. North parking lot"}
                maxLength={80}
                aria-label={p.kind === "photo" ? "Photo name" : "Panorama name"}
                className="h-7"
                onBlur={(e) => {
                  if (e.target.value.trim() !== p.name) void patch(p.id, { name: e.target.value });
                }}
              />
              <p className="text-xs text-muted-foreground">
                {{ photo: "Photo · ", video: "Video · ", pano: "360° · " }[p.kind]}
                {p.ready ? "" : "Upload didn't finish · "}
                {p.takenAt ? p.takenAt.replace("T", " ").slice(0, 16) : "No time"}
                {p.heightM !== null ? ` · ${Math.round(p.heightM * FT_PER_M)} ft above takeoff` : ""}
                {only ? " · move to " : " · flight "}
                <select
                  value={p.flightDir}
                  aria-label={only ? "Move to another date" : "Flight date"}
                  disabled={closed}
                  className="rounded border border-border bg-card"
                  onChange={(e) => void patch(p.id, { flightDir: e.target.value })}
                >
                  {days.map((d) => (
                    <option key={d} value={d}>
                      {isoOf(d)}
                    </option>
                  ))}
                </select>
              </p>
            </div>
            {p.kind !== "video" && (
              <a
                href={`${base}/${p.id}/original.jpg`}
                aria-label="Download the original"
                title="Download the original"
                className="text-muted-foreground hover:text-foreground"
              >
                <Download className="size-4" />
              </a>
            )}
            {!closed && (
              <Button size="icon-xs" variant="ghost" aria-label={`Delete ${p.name || "panorama"}`} onClick={() => void remove(p)}>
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
        accept="image/jpeg"
        multiple
        hidden
        onChange={(e) => e.target.files?.length && void upload(e.target.files)}
      />
      <div className="flex items-center gap-3">
        <Button size="sm" disabled={!!busy || (!only && flights.length === 0)} onClick={() => input.current?.click()}>
          <Upload /> Add photos
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={!!busy || (!only && flights.length === 0)}
          onClick={() => {
            setVideoForm((v) => !v);
            setVideoError(null);
          }}
        >
          <Film /> Add a video
        </Button>
        {busy && !videoForm && <span className="text-muted-foreground">{busy}</span>}
      </div>
      {videoForm && (
        <div className="space-y-2 rounded-lg border border-border p-3">
          <label className="block space-y-1">
            <span className="font-medium">1. The original from the drone</span>
            <span className="block text-xs text-muted-foreground">
              Read here for the flight path; it isn't uploaded.
            </span>
            <input
              type="file"
              accept="video/mp4,.mp4,.mov"
              onChange={(e) => {
                setOriginal(e.target.files?.[0] ?? null);
                setVideoError(null);
              }}
            />
          </label>
          <label className="block space-y-1">
            <span className="font-medium">2. The version to show</span>
            <span className="block text-xs text-muted-foreground">
              An H.264 MP4 of the same clip, not trimmed (e.g. a graded 1080p export). Leave empty
              to upload the original as it is.
            </span>
            <input
              type="file"
              accept="video/mp4,.mp4"
              onChange={(e) => {
                setShown(e.target.files?.[0] ?? null);
                setVideoError(null);
              }}
            />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" disabled={!original || !!busy} onClick={() => void uploadVideo()}>
              <Upload /> Upload video
            </Button>
            {busy && <span className="text-muted-foreground">{busy}</span>}
          </div>
          {videoError && (
            <p role="alert" className="text-destructive">
              {videoError}
            </p>
          )}
        </div>
      )}
      </>
      )}
    </section>
  );
}

/** PUT with upload progress (fetch can't report it). */
function put(url: string, blob: Blob, progress: (sent: number) => void) {
  return new Promise<string>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    const jpeg = new URL(url, location.href).pathname.endsWith(".jpg");
    xhr.setRequestHeader("content-type", jpeg ? "image/jpeg" : "application/octet-stream");
    xhr.upload.onprogress = (e) => progress(e.loaded);
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300 ? resolve(xhr.responseText) : reject(new Error(xhr.responseText || `Upload failed (${xhr.status})`));
    xhr.onerror = () => reject(new Error("Upload failed: network error"));
    xhr.send(blob);
  });
}
