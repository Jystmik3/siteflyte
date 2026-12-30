/*
 * Drone videos, read in the browser before upload (Manage page).
 *
 * Newer DJI drones (the Mini 5 Pro here) write no .SRT file; the flight data rides
 * inside the camera's MP4 as a data track ("CAM meta", sample type `djmd`): one small
 * protobuf message per frame (DJI's dvtm_Mini5Pro.proto) with GPS, height above takeoff
 * and the gimbal's angles. We read only the MP4's index (`moov`, ~1 MB) and a couple of
 * those messages per second, so a 2 GB original is never read in full or uploaded.
 *
 * Editing software drops that track, so a graded export (the version people watch) is
 * paired with the camera original it came from. The export is the whole clip, or one stretch
 * of it cut from the original by "Starts at" and "Ends at" (trimTrack); nothing out of the middle.
 */

export type TrackPoint = [number, number, number, number | null, number, number | null];
// [seconds, lat, lon, heightM above takeoff, gimbal yaw°, gimbal pitch°]
export type DroneTrack = { points: TrackPoint[]; duration: number; takenAt: string | null };

// ---------- MP4 boxes

type Box = { type: string; start: number; size: number; body: number };

function boxes(view: DataView, from: number, to: number): Box[] {
  const out: Box[] = [];
  let o = from;
  while (o + 8 <= to) {
    let size = view.getUint32(o);
    const type = String.fromCharCode(view.getUint8(o + 4), view.getUint8(o + 5), view.getUint8(o + 6), view.getUint8(o + 7));
    let body = o + 8;
    if (size === 1) {
      size = Number(view.getBigUint64(o + 8));
      body = o + 16;
    } else if (size === 0) size = to - o;
    if (size < 8) break;
    out.push({ type, start: o, size, body });
    o += size;
  }
  return out;
}

const child = (view: DataView, box: Box, type: string) =>
  boxes(view, box.body, box.start + box.size).find((b) => b.type === type);

function path(view: DataView, box: Box, ...types: string[]): Box | undefined {
  let b: Box | undefined = box;
  for (const t of types) b = b && child(view, b, t);
  return b;
}

/** Finds the top-level `moov` box without reading the media data. */
async function readMoov(file: Blob): Promise<DataView | null> {
  let o = 0;
  while (o + 8 <= file.size) {
    const head = new DataView(await file.slice(o, o + 16).arrayBuffer());
    let size = head.getUint32(0);
    const type = String.fromCharCode(head.getUint8(4), head.getUint8(5), head.getUint8(6), head.getUint8(7));
    if (size === 1) size = Number(head.getBigUint64(8));
    else if (size === 0) size = file.size - o;
    if (size < 8) return null;
    if (type === "moov") {
      if (size > 64 * 1024 * 1024) return null;
      return new DataView(await file.slice(o, o + size).arrayBuffer());
    }
    o += size;
  }
  return null;
}

type Trak = {
  handler: string; // "vide", "soun", "meta"…
  name: string; // "CAM meta"
  format: string; // sample entry: "avc1", "hvc1", "djmd"…
  timescale: number;
  stbl: Box;
};

function traks(view: DataView): Trak[] {
  const moov = boxes(view, 0, view.byteLength)[0];
  return boxes(view, moov.body, moov.start + moov.size)
    .filter((b) => b.type === "trak")
    .map((trak) => {
      const mdia = child(view, trak, "mdia")!;
      const hdlr = child(view, mdia, "hdlr")!;
      const mdhd = child(view, mdia, "mdhd")!;
      const stbl = path(view, mdia, "minf", "stbl")!;
      const stsd = child(view, stbl, "stsd")!;
      const v1 = view.getUint8(mdhd.body) === 1;
      const handler = text(view, hdlr.body + 8, 4);
      let name = "";
      for (let i = hdlr.body + 24; i < hdlr.start + hdlr.size && view.getUint8(i); i++)
        name += String.fromCharCode(view.getUint8(i));
      return {
        handler,
        name: name.trim(),
        format: text(view, stsd.body + 8 + 4, 4),
        timescale: view.getUint32(mdhd.body + (v1 ? 20 : 12)),
        stbl,
      };
    });
}

function text(view: DataView, at: number, n: number) {
  let s = "";
  for (let i = 0; i < n; i++) s += String.fromCharCode(view.getUint8(at + i));
  return s;
}

/** Each sample's [time in seconds, file offset, size], from the track's sample tables. */
function samples(view: DataView, t: Trak): [number, number, number][] {
  const box = (type: string) => child(view, t.stbl, type);
  const stsz = box("stsz")!;
  const fixed = view.getUint32(stsz.body + 4);
  const count = view.getUint32(stsz.body + 8);
  const sizeOf = (i: number) => fixed || view.getUint32(stsz.body + 12 + i * 4);
  const co = box("stco") ?? box("co64")!;
  const wide = co.type === "co64";
  const chunks = view.getUint32(co.body + 4);
  const chunkAt = (c: number) =>
    wide ? Number(view.getBigUint64(co.body + 8 + c * 8)) : view.getUint32(co.body + 8 + c * 4);
  const stsc = box("stsc")!;
  const runs = view.getUint32(stsc.body + 4);
  const stts = box("stts")!;
  const deltas = view.getUint32(stts.body + 4);

  const out: [number, number, number][] = [];
  let s = 0;
  for (let r = 0; r < runs; r++) {
    const first = view.getUint32(stsc.body + 8 + r * 12) - 1;
    const per = view.getUint32(stsc.body + 8 + r * 12 + 4);
    const next = r + 1 < runs ? view.getUint32(stsc.body + 8 + (r + 1) * 12) - 1 : chunks;
    for (let c = first; c < next && s < count; c++) {
      let o = chunkAt(c);
      for (let k = 0; k < per && s < count; k++, s++) {
        out.push([0, o, sizeOf(s)]);
        o += sizeOf(s);
      }
    }
  }
  let i = 0;
  let time = 0;
  for (let e = 0; e < deltas; e++) {
    const n = view.getUint32(stts.body + 8 + e * 8);
    const d = view.getUint32(stts.body + 8 + e * 8 + 4);
    for (let k = 0; k < n && i < out.length; k++, i++) {
      out[i][0] = time / t.timescale;
      time += d;
    }
  }
  return out;
}

// ---------- DJI telemetry (protobuf)

function varint(b: Uint8Array, i: number): [bigint, number] {
  let r = 0n;
  let shift = 0n;
  for (;;) {
    const c = b[i++];
    if (c === undefined) throw new Error("truncated");
    r |= BigInt(c & 0x7f) << shift;
    shift += 7n;
    if (c < 0x80) return [r, i];
  }
}

/** The first value of field `f` in a protobuf message: number, or bytes for a nested message. */
function field(b: Uint8Array, f: number): number | Uint8Array | undefined {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 0;
  while (i < b.length) {
    const [k, j] = varint(b, i);
    i = j;
    const num = Number(k >> 3n);
    const wire = Number(k & 7n);
    let v: number | Uint8Array;
    if (wire === 0) {
      const [x, j2] = varint(b, i);
      i = j2;
      v = Number(BigInt.asIntN(64, x));
    } else if (wire === 1) {
      v = view.getFloat64(i, true);
      i += 8;
    } else if (wire === 5) {
      v = view.getFloat32(i, true);
      i += 4;
    } else if (wire === 2) {
      const [len, j2] = varint(b, i);
      v = b.subarray(j2, j2 + Number(len));
      i = j2 + Number(len);
    } else return undefined;
    if (num === f) return v;
  }
  return undefined;
}

function at(b: Uint8Array, ...fields: number[]): number | undefined {
  let v: number | Uint8Array | undefined = b;
  for (const f of fields) {
    if (!(v instanceof Uint8Array)) return undefined;
    v = field(v, f);
  }
  return typeof v === "number" ? v : undefined;
}

/**
 * One frame's position and camera angles from a DJI Mini 5 Pro `djmd` message
 * (field numbers worked out from a real flight; other models may differ).
 */
export function parseDjiFrame(b: Uint8Array) {
  let lat = at(b, 3, 3, 4, 1, 2);
  let lon = at(b, 3, 3, 4, 1, 3);
  if (lat === undefined || lon === undefined || Math.abs(lat) > 90 || Math.abs(lon) > 180 || (lat === 0 && lon === 0))
    return null;
  // Some originals (the Dec 1, 2026 Mini 5 Pro flight) store the position in radians.
  // Values that small in degrees would be within ~100 miles of 0°, 0° in the Atlantic,
  // so they can only be radians for the US sites the portal serves.
  if (Math.abs(lat) <= Math.PI / 2 && Math.abs(lon) <= Math.PI) {
    lat = (lat * 180) / Math.PI;
    lon = (lon * 180) / Math.PI;
  }
  const heightMm = at(b, 3, 3, 5, 1);
  const pitch = at(b, 3, 4, 3, 1);
  const yaw = at(b, 3, 4, 3, 3) ?? 0;
  return {
    lat,
    lon,
    heightM: heightMm === undefined ? null : heightMm / 1000,
    pitch: pitch === undefined ? null : pitch / 10,
    yaw: yaw / 10,
  };
}

// ---------- the two files

const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

/** The flight path from a DJI camera original, `perSecond` points a second; null if it has none. */
export async function readDroneTrack(file: File, perSecond = 2): Promise<DroneTrack | null> {
  const moov = await readMoov(file);
  if (!moov) return null;
  const t = traks(moov).find((x) => x.format === "djmd" || x.name === "CAM meta");
  if (!t) return null;
  const all = samples(moov, t);
  if (all.length < 2) return null;
  const duration = all[all.length - 1][0];
  const pick: [number, number, number][] = [];
  let next = 0;
  for (const s of all) {
    if (s[0] + 1e-6 >= next) {
      pick.push(s);
      next = s[0] + 1 / perSecond;
    }
  }
  if (pick[pick.length - 1] !== all[all.length - 1]) pick.push(all[all.length - 1]);
  const points: TrackPoint[] = [];
  for (let i = 0; i < pick.length; i += 32) {
    const batch = await Promise.all(
      pick.slice(i, i + 32).map(async ([time, o, size]) => {
        const f = parseDjiFrame(new Uint8Array(await file.slice(o, o + size).arrayBuffer()));
        return f
          ? ([
              round(time, 2),
              round(f.lat, 7),
              round(f.lon, 7),
              f.heightM === null ? null : round(f.heightM, 1),
              round(f.yaw, 1),
              f.pitch === null ? null : round(f.pitch, 1),
            ] as TrackPoint)
          : null;
      }),
    );
    for (const p of batch) if (p) points.push(p);
  }
  if (points.length < 2) return null;
  return { points, duration, takenAt: takenAtOf(file.name) };
}

/** "2026-11-17T12:11:12" from DJI's file name "DJI_20261117121112_0001_D.MP4" (camera local time). */
export function takenAtOf(name: string): string | null {
  const m = /DJI_(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/.exec(name);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : null;
}

/** The video's codec from its MP4 index: "avc1" (H.264) plays everywhere; "hvc1" (HEVC) doesn't. */
export async function videoCodecOf(file: File): Promise<string | null> {
  const moov = await readMoov(file);
  return moov ? (traks(moov).find((x) => x.handler === "vide")?.format ?? null) : null;
}

/** Size, length and a preview frame, using the browser's own video player. */
export function readPlayable(file: File): Promise<{ width: number; height: number; duration: number; thumb: Blob }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.muted = true;
    v.preload = "auto";
    const fail = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`This browser can't play ${file.name}. Export it as H.264 MP4.`));
    };
    v.onerror = fail;
    v.onloadedmetadata = () => {
      v.currentTime = Math.min(2, v.duration / 2);
    };
    v.onseeked = () => {
      const w = 640;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = Math.round((w * v.videoHeight) / v.videoWidth);
      canvas.getContext("2d")!.drawImage(v, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (thumb) => {
          URL.revokeObjectURL(url);
          if (!thumb) return fail();
          resolve({ width: v.videoWidth, height: v.videoHeight, duration: v.duration, thumb });
        },
        "image/jpeg",
        0.8,
      );
    };
    v.src = url;
  });
}

/** Seconds from "m:ss", "h:mm:ss" or plain seconds ("90", "1:30", "0:01:30.5"); null if it isn't a time. Empty is null. */
export function parseClock(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  if (!/^\d+(:\d{1,2})*(\.\d+)?$/.test(t)) return null;
  const parts = t.split(":").map(Number);
  if (parts.length > 3 || parts.slice(1).some((p) => p >= 60)) return null;
  return parts.reduce((s, p) => s * 60 + p, 0);
}

/** "2026-11-17T12:11:12" moved on by `seconds` (whole seconds, same local clock). */
export function shiftTakenAt(takenAt: string | null, seconds: number): string | null {
  if (!takenAt || !seconds) return takenAt;
  const d = new Date(`${takenAt}Z`);
  if (Number.isNaN(d.getTime())) return takenAt;
  return new Date(d.getTime() + Math.round(seconds) * 1000).toISOString().slice(0, 19);
}

/**
 * The part of a flight from `start` to `end` seconds (end null = to the last point), re-timed to
 * start at 0, for a version to show that was trimmed from the original: cut where the original
 * starts and ends, nothing taken out of the middle. Null if that leaves under two points.
 */
export function trimTrack(track: DroneTrack, start: number, end: number | null): DroneTrack | null {
  const stop = end ?? track.duration;
  if (start === 0 && stop >= track.duration) return track;
  const slack = 0.01;
  const points = track.points
    .filter((p) => p[0] >= start - slack && p[0] <= stop + slack)
    .map((p) => [Math.max(0, round(p[0] - start, 2)), ...p.slice(1)] as TrackPoint);
  if (points.length < 2) return null;
  return { points, duration: stop - start, takenAt: shiftTakenAt(track.takenAt, start) };
}

/** [lat, lon] from "40.0241, -104.9836" (as Google Maps copies a point) or "40.0241 -104.9836"; null if not a point. */
export function parsePoint(text: string): [number, number] | null {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)\s*$/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]);
  const lon = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [lat, lon] : null;
}
