"""One conversion job: PIX4Dmatic exports in the portal bucket → the portal's served flight layout.

  check       download the inputs, read their coordinate systems, claim / check the site's
  ortho, dsm  COGs (the same gdal_translate lines as build_flight.bat) and the thumbnail
  publish 2D  pack 2d<tag> and flight.json (the map goes live), marked "partial" while 3D builds
  pointcloud  COPC
  mesh        3D Tiles (Obj2Tiles); a mesh that fails leaves the flight live without it
  publish 3D  pack 3d<tag> and flight.json with every layer
  done        raw inputs deleted

A flight with an elevation model says what its heights are in flight.json ("heights": datum,
unit, factors to feet), and is compared with the site's most recent earlier flight that has
one: a whole-site shift is recorded, a meters-against-feet mix fails the job, and a shift of
more than 15 ft where a file names no height datum is flagged (heights.suspect and a warning).

A date that already has a live flight (a replacement, or a retry after this job's own 2D went
live) is different: nothing of the attempt goes live until all of it is built. Its packs are
uploaded under their own names, one flight.json is written at the end, and only then are the
packs it replaced deleted. If any step fails, the flight that was live stays exactly as it
was. A new flight whose 3D fails keeps its 2D live, with "failed3d" in place of "partial".

Before every flight.json write, and before any pack the flight used to name is deleted, the
portal is asked again whether this attempt may still publish (the publish gate). A conversion
that was canceled, started again, replaced by a new upload or whose site was closed writes
nothing live and deletes only the packs it uploaded itself.

A job with only a mesh folder (no orthomosaic) adds or replaces the 3D mesh of a flight that
is already live: the mesh step, then pack ms<tag> listed first in the flight's flight.json.

Progress goes to sites/<code>/jobs/<jobId>/status.json at every change (JobStatus), and at
least every HEARTBEAT_S while the job runs: the portal fails a job whose status is 15 min old.
"""
import json
import os
import re
import shutil
import subprocess
import threading
import time
import traceback
from datetime import date

import gateway as default_gateway
import objparts
from packs import CHUNK, build_pack, chunk_name, now_iso
from units import (TO_FT, US_FT_PER_M, display_factor, heights_verdict, outside_grid, ratio_disagrees, sample_offset,
                   site_grid)

WORK = os.environ.get("WORK_DIR", "/work")
OBJ2TILES = os.environ.get("OBJ2TILES", "/opt/obj2tiles/Obj2Tiles")
MESH_TIMEOUT = int(os.environ.get("MESH_TIMEOUT_S", str(40 * 60)))
# A mesh over either of these is tiled in parts (objparts). Measured with 12 GB and 4 CPUs on
# PIX4Dmatic meshes of 8.3 and 11.3 million triangles: the largest part took 7.7 GB.
MESH_PART_TRIANGLES = 4_500_000
MESH_PART_PIXELS = 1_000_000_000
# The retry starts only with this much of the run left, and stops this long before the end.
MESH_RETRY_MIN_S = 10 * 60
MESH_RETRY_MARGIN_S = 5 * 60
# Any one GDAL/PDAL call (audit E-06). A whole run is capped at MAX_RUN_S anyway; this stops a
# single stuck call from holding the container until then.
STEP_TIMEOUT = int(os.environ.get("STEP_TIMEOUT_S", str(60 * 60)))
# Sizes no real flight reaches (audit E-04): a 1,000-acre site at 1.5 cm is about 1.8e10 pixels,
# and the 7 GB upload limit holds roughly 1e9 LAZ points. A side of 1,000,000 px is about 9 miles
# at 1.5 cm: room for a long road or pipeline corridor, whose total pixels stay small. A file over these is refused before
# GDAL or PDAL starts on it, so a small file claiming a huge size can't fill the disk or the hours.
MAX_PIXELS = 5 * 10**10
MAX_SIDE = 1_000_000
MAX_POINTS = 3 * 10**9
MAX_WKT = 20_000
TOO_BIG = ("The {what} is larger than SiteFlyte takes ({size}). Export it at a coarser resolution, "
           "or split the site into smaller flights.")
# data.ts caches a flight's pack list for 60 s: a pack is deleted at least 120 s after the
# flight.json that stopped naming it.
GRACE_S = 120
# status.json's updatedAt is rewritten this often while a step runs (a 40-min mesh writes no
# step change); the portal's STALL_MS is 15 min.
HEARTBEAT_S = 150
# The portal fails a run older than this (flights.ts MAX_RUN_MS) and may start a new attempt,
# which writes the same status.json: an old run's heartbeat must not outlive it.
MAX_RUN_S = 75 * 60
JSON = "application/json"

STEPS = ("check", "ortho", "dsm", "pointcloud", "mesh", "publish")
PACK_NAME = re.compile(r"^[a-z0-9]{1,8}$")
# A pack that holds only a mesh added after the flight went live ("ms" + the pack tag).
MESH_PACK = re.compile(r"^ms[a-z0-9]{1,6}$")
FILE_NAME = re.compile(r"^[A-Za-z0-9 _.+()-]{1,200}$")
MONTHS = ("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
LAYER_ORDER = ("ortho", "dsm", "pointcloud", "mesh")
PACK_2D = ("ortho.cog.tif", "dsm.cog.tif", "dsm_native.cog.tif", "thumb.jpg")

GEOGRAPHIC = ("The files are in latitude/longitude. Export from PIX4Dmatic in a projected system, "
              "such as State Plane or UTM.")
STOPPED = ("This conversion was stopped, started again or replaced, or its site was closed. "
           "Nothing more was published from it.")
CANT_CONFIRM = ("The portal couldn't be reached to confirm this conversion, so nothing more was published. "
                "Retry it.")
TOO_MANY_RETRIES = "This upload has been retried too many times. Cancel it and upload the flight again."
DISPLAY_CHECK = "The elevation colors for this flight may be off: its heights didn't convert as expected."
OUTSIDE_GRID = "Part of this flight's elevation is outside the site's elevation grid and won't show in color."
TOO_LARGE_HINT = ("If it does, the mesh may be too large: export a smaller area or a lower level of detail, "
                  "then upload the mesh folder again.")
MESH_FAILED = ("The 3D mesh couldn't be built; the flight is live without it. Check that the mesh folder holds "
               "the .obj file, its textures and offset.xyz. " + TOO_LARGE_HINT)
MESH_FAILED_KEPT = ("The 3D mesh couldn't be built, so the flight already on this date was left as it was. "
                    "Check that the folder holds the .obj file, its textures and offset.xyz. " + TOO_LARGE_HINT)
KEPT = " The flight already on this date was left as it was."
NO_FLIGHT_FOR_MESH = "There's no flight on this date to add the 3D mesh to. Upload the flight first."
MESH_ONLY_FAILED = ("The 3D mesh couldn't be built. Check that the folder holds the .obj file, its textures "
                    "and offset.xyz. " + TOO_LARGE_HINT)
NO_CLOUD_SYSTEM = "The point cloud had no coordinate system, so it was given the site's."
UNIT_MIX = ("This flight's heights look like they are in a different unit than the site's earlier flights "
            "(meters against feet). Export the elevation model again with its heights in the same unit as "
            "the earlier flights, then upload the flight again.")
SUSPECT_HEIGHTS = ("This flight's heights differ from the previous flight ({previous}) by about {feet} ft across "
                   "the whole site. That usually means a different height datum (ellipsoid versus NAVD88). Volumes "
                   "and date comparisons against earlier flights may be wrong until this is checked.")
NO_COMPARE = "This flight's heights couldn't be compared with the previous flight's."
# How much of an earlier flight's display DSM is fetched to compare heights: its overviews sit
# at the start of the file. How many earlier flights are looked at for one with a DSM.
PREVIOUS_HEAD = 32 * 1024 * 1024
PREVIOUS_TRIES = 8
# A flight published before flight.json carried dsmDisplayFt: the viewer's own default.
LEGACY_DISPLAY_FT = US_FT_PER_M
ROLE_NAMES = {"ortho": "orthomosaic", "dsm": "elevation model (DSM)", "pointcloud": "point cloud"}

GDAL_CACHE = ["--config", "GDAL_CACHEMAX", "4096"]
# gdal_translate reads its input as GeoTIFF only (see crsinfo.open_tif for why).
TIFF_IN = ["-if", "GTiff"]
ORTHO_COG = ["-of", "COG", "-co", "TILING_SCHEME=GoogleMapsCompatible", "-co", "COMPRESS=WEBP", "-co", "QUALITY=85",
             "-co", "RESAMPLING=BILINEAR", "-co", "OVERVIEW_RESAMPLING=AVERAGE", "-co", "NUM_THREADS=ALL_CPUS",
             "-co", "BIGTIFF=IF_SAFER", "-co", "ADD_ALPHA=YES"]
DSM_DISPLAY_COG = ["-of", "COG", "-co", "TARGET_SRS=EPSG:3857", "-co", "RES=0.29858214173897", "-co", "BLOCKSIZE=256",
                   "-co", "COMPRESS=LERC_DEFLATE", "-co", "MAX_Z_ERROR=0.003", "-co", "RESAMPLING=AVERAGE",
                   "-co", "OVERVIEW_RESAMPLING=AVERAGE", "-co", "NUM_THREADS=ALL_CPUS"]
DSM_NATIVE_COG = ["-of", "COG", "-co", "COMPRESS=LERC_ZSTD", "-co", "MAX_Z_ERROR=0.01", "-co", "BLOCKSIZE=512",
                  "-co", "OVERVIEW_RESAMPLING=AVERAGE", "-co", "NUM_THREADS=ALL_CPUS", "-co", "BIGTIFF=IF_SAFER"]


class JobFailed(Exception):
    """Ends the job with this plain message for the Manage page."""


class Stopped(JobFailed):
    """The portal no longer lets this attempt publish: it was canceled, started again or
    replaced by a new upload, the flight was deleted or the site was closed."""


# ---------- pure parts (tested locally)

def pack_tag(job_id, attempt):
    """First 5 characters of the job id + last digit of the attempt: pack names of 8 characters."""
    return f"{job_id[:5]}{str(attempt)[-1]}"


def base_entry(job):
    d = job["dir"]
    day = date(int(d[:4]), int(d[4:6]), int(d[6:8]))
    short = f"{MONTHS[day.month - 1]} {day.day}"
    label = (job.get("label") or "").strip() or f"{short}, {day.year} flight"
    return {"dir": d, "date": day.isoformat(), "short": short, "label": label, "jobId": job["jobId"]}


def flight_entry(base, extra, layers, packs):
    entry = {k: v for k, v in base.items() if k != "jobId"}
    entry.update({k: v for k, v in extra.items() if v is not None})
    entry["layers"] = [l for l in LAYER_ORDER if l in layers]
    entry["packs"] = list(packs)
    entry["publishedAt"] = now_iso()
    entry["jobId"] = base["jobId"]
    return entry


def flight_vertical(found):
    """The flight's heights (claim Vertical) from the DSM and point cloud; JobFailed if they differ.

    A file with a system but no vertical one counts as datum "none". Only a point cloud with no
    system at all is left out: it gets the site's system. None when neither file was uploaded.
    """
    heights = [(r, found[r]) for r in ("dsm", "pointcloud") if r in found and found[r].horizontal]
    if not heights:
        return None
    verticals = [d.vertical or {"datum": "none", "name": "", "unit": None} for _, d in heights]
    if len({v["datum"] for v in verticals}) > 1:
        names = [v["name"] or "no height system" for v in verticals]
        raise JobFailed(f"The elevation model and the point cloud have different height systems "
                        f"({names[0]} and {names[1]}). Export them again in one system.")
    return verticals[0]


def unit_message(role, unit="", heights=False):
    """The job's message for a file in a unit SiteFlyte doesn't take, naming the unit."""
    named = f" ({unit})" if unit else ""
    if heights:
        return (f"The {ROLE_NAMES[role]}'s heights are in a unit SiteFlyte doesn't take{named}. "
                "Export it again with heights in meters, feet or US survey feet.")
    return (f"The {ROLE_NAMES[role]} uses a unit other than meters, feet or US survey feet{named}. "
            "Export it again in a system that uses one of those.")


def flight_heights(vertical, horizontal_unit):
    """flight.json's `heights` for a DSM: what its heights are in. `tagged`: the file named a
    height datum; without one its values are taken to be in its horizontal unit."""
    datum = (vertical or {}).get("datum") or "none"
    unit = (vertical or {}).get("unit") or horizontal_unit
    return {"datum": datum, "tagged": datum != "none", "unit": unit, "toFt": TO_FT[unit],
            "displayFt": display_factor((vertical or {}).get("unit"), horizontal_unit)}


# A flight's folder: the day, or the day and -02 … -99 for its later flights (upload order). Two
# digits keep text order the same as upload order, so `d < dir` below is "flown or uploaded earlier".
FLIGHT_KEY = re.compile(r"\d{8}(?:-(?:0[2-9]|[1-9]\d))?")


def earlier_flights(dirs, dir):
    """The flight folders before `dir`, the most recent first."""
    return sorted((d for d in dirs if isinstance(d, str) and FLIGHT_KEY.fullmatch(d) and d < dir), reverse=True)


def fetch_head(gw, prefix, index, span, target, head=PREVIOUS_HEAD):
    """Writes the first `head` bytes of one file of a pack to `target`, as long as the whole
    file (the rest reads as zeros): only the chunks that hold those bytes are downloaded."""
    offset, length = int(span[0]), int(span[1])
    chunk = int(index.get("chunkSize") or CHUNK)
    if offset < 0 or length <= 0 or chunk <= 0:
        raise ValueError("bad pack index")
    end = offset + min(length, head)
    part = target + ".part"
    with open(target, "wb") as out:
        for i in range(offset // chunk, (end - 1) // chunk + 1):
            gw.get(f"{prefix}/{chunk_name(index['pack'], i)}", part)
            with open(part, "rb") as f:
                f.seek(max(offset, i * chunk) - i * chunk)
                out.write(f.read(min(end, (i + 1) * chunk) - max(offset, i * chunk)))
            os.remove(part)
        out.truncate(length)
    return target


def previous_dsm(gw, site, dir, target):
    """The site's most recent earlier flight with an elevation model: (its folder, its
    flight.json, the head of its display DSM at `target`), or None if there is none."""
    for d in earlier_flights(gw.list_flights(site), dir)[:PREVIOUS_TRIES]:
        prefix = f"sites/{site}/{d}"
        entry = gw.get_json(f"{prefix}/flight.json")
        if not isinstance(entry, dict) or "dsm" not in (entry.get("layers") or []):
            continue
        for pack in entry.get("packs") or []:
            if not isinstance(pack, str) or not PACK_NAME.match(pack):
                continue
            index = gw.get_json(f"{prefix}/{pack}.json")
            span = (index.get("files") or {}).get("dsm.cog.tif") if isinstance(index, dict) else None
            if span:
                return d, entry, fetch_head(gw, prefix, {**index, "pack": pack}, span, target)
    return None


def _display_ft(entry):
    """The factor from an earlier flight's display DSM to feet, as the viewer takes it."""
    for value in ((entry.get("heights") or {}).get("displayFt"), entry.get("dsmDisplayFt")):
        if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0:
            return value
    return LEGACY_DISPLAY_FT


def compare_with_previous(display, factor, tagged, find_previous, coarse, warn):
    """This flight's heights against the previous flight's: the extra keys of flight.json's
    `heights` (offsetFromPreviousFt, previousDir, suspect). JobFailed for a unit mix-up.

    display, factor: this flight's display DSM and its factor to feet; find_previous:
    previous_dsm with its arguments; coarse: crsinfo.coarse. Both display DSMs are EPSG:3857.
    A previous DSM that can't be found or read is a warning and offsetFromPreviousFt None,
    never a failed job.
    """
    try:
        found = find_previous()
    except Exception:
        traceback.print_exc()
        warn(NO_COMPARE)
        return {"offsetFromPreviousFt": None}
    if not found:
        return {}
    d, entry, path = found
    compared = None
    try:
        compared = sample_offset({**coarse(display), "toFt": factor}, {**coarse(path), "toFt": _display_ft(entry)})
    except Exception:
        traceback.print_exc()
    finally:
        if os.path.exists(path):
            os.remove(path)
    if compared is None:
        warn(NO_COMPARE)
        return {"offsetFromPreviousFt": None, "previousDir": d}
    out = {"offsetFromPreviousFt": round(compared["offsetFt"], 1), "previousDir": d}
    verdict = heights_verdict(compared, tagged, bool((entry.get("heights") or {}).get("tagged")))
    if verdict == "unit":
        raise JobFailed(UNIT_MIX)
    if verdict == "suspect":
        out["suspect"] = True
        day = date(int(d[:4]), int(d[4:6]), int(d[6:8]))
        warn(SUSPECT_HEIGHTS.format(previous=f"{MONTHS[day.month - 1]} {day.day}, {day.year}",
                                    feet=f"{abs(compared['offsetFt']):,.0f}"))
    return out


def mesh_only_entry(current, offset, name):
    """flight.json for a live flight that gets a new mesh pack. The new pack goes first: the
    portal serves a file from the first pack that has it, and the flight's 3D pack may still
    hold an older mesh. Mesh packs from earlier mesh-only uploads are dropped from the list."""
    entry = dict(current)
    layers = set(current.get("layers") or []) | {"mesh"}
    entry["layers"] = [l for l in LAYER_ORDER if l in layers]
    entry["meshOffset"] = offset
    entry["packs"] = [name] + [p for p in current.get("packs") or [] if not MESH_PACK.match(p)]
    entry["publishedAt"] = now_iso()
    return entry


def live_flight(gw, prefix):
    """The flight's flight.json when it is live (it names at least one pack); JobFailed if not."""
    entry = gw.get_json(f"{prefix}/flight.json")
    packs = entry.get("packs") if isinstance(entry, dict) else None
    if not isinstance(packs, list) or not packs or not all(isinstance(p, str) and PACK_NAME.match(p) for p in packs):
        raise JobFailed(NO_FLIGHT_FOR_MESH)
    return entry


def delete_pack(gw, prefix, name, chunks=None):
    """Chunks first, the index last (so a cut-off delete can be finished from the index)."""
    if chunks is None:
        index = gw.get_json(f"{prefix}/{name}.json")
        chunks = int(index.get("chunks", 0)) if isinstance(index, dict) else 0
    for i in range(chunks):
        gw.delete(f"{prefix}/{chunk_name(name, i)}")
    gw.delete(f"{prefix}/{name}.json")


def publish_gate(gw, job, horizontal):
    """The check made right before anything goes live or a pack the flight used to name is
    deleted: the claim again. Returns gate(), which raises Stopped when the portal refuses
    (409: the job isn't converting this attempt any more, or its site or flight is gone) and
    JobFailed when the portal can't be asked (gateway.claim has tried 5 times by then): without
    a yes, nothing is published.

    The claim carries the flight's own horizontal and no heights or grid. check() has claimed
    by now, so the site has its system and this claim fills nothing in. A mesh-only job reads
    no coordinate system: its horizontal is None, a gate-only claim, which the portal checks
    the same way and which writes nothing to the site.
    """
    body = {"jobId": job["jobId"], "attempt": job["attempt"], "site": job["site"],
            "horizontal": horizontal, "vertical": None, "grid": None}

    def gate():
        try:
            gw.claim(body)
        except default_gateway.Refused as e:
            if e.status == 409:
                raise Stopped(STOPPED)
            print(f"publish gate refused: {e}", flush=True)
            raise JobFailed(CANT_CONFIRM)
        except Exception as e:
            print(f"publish gate failed: {e}", flush=True)
            raise JobFailed(CANT_CONFIRM)
    return gate


def retire(gw, prefix, names, sleep=time.sleep, gate=None):
    """Deletes packs flight.json no longer names, once the portal's 60 s pack cache has let go.
    `gate` (publish_gate) is asked after the wait, right before the first delete."""
    names = [n for n in dict.fromkeys(names) if PACK_NAME.match(n)]
    if not names:
        return
    sleep(GRACE_S)
    if gate:
        gate()
    for name in names:
        delete_pack(gw, prefix, name)


def upload_pack(gw, prefix, index, folder):
    """Chunks first, the index last. Nothing names the pack yet: it isn't live."""
    name = index["pack"]
    for i in range(index["chunks"]):
        gw.put(f"{prefix}/{chunk_name(name, i)}", os.path.join(folder, chunk_name(name, i)))
    gw.put(f"{prefix}/{name}.json", os.path.join(folder, f"{name}.json"), content_type=JSON)


def flight_exists(gw, prefix):
    """A flight.json is on this date now. One that can't be read counts: it is not this
    attempt's to write over early."""
    try:
        return gw.get_json(f"{prefix}/flight.json") is not None
    except Exception:
        return True


def publish(gw, site, dir, entry, packs, previous, sleep=time.sleep, gate=None):
    """Uploads packs [(index, folder)], then flight.json; then deletes the `previous` packs it
    no longer names, GRACE_S later (`sleep` is how the wait happens). `gate` (publish_gate) is
    asked right before flight.json is written and again before the deletes: uploaded packs are
    named by nothing until then, so a refused attempt has put nothing live."""
    prefix = f"sites/{site}/{dir}"
    for index, folder in packs:
        upload_pack(gw, prefix, index, folder)
    if gate:
        gate()
    gw.put(f"{prefix}/flight.json", json.dumps(entry).encode(), content_type=JSON)
    retire(gw, prefix, [p for p in previous if p not in entry["packs"]], sleep, gate)


# ---------- status.json

class Status:
    def __init__(self, gw, job, now=now_iso):
        self.gw = gw
        self.now = now
        self.key = f"sites/{job['site']}/jobs/{job['jobId']}/status.json"
        t = now()
        self.data = {"jobId": job["jobId"], "attempt": job["attempt"], "state": "running",
                     "steps": {s: "pending" for s in STEPS}, "live": [], "message": None, "warnings": [],
                     "startedAt": t, "updatedAt": t, "finishedAt": None}
        self.current = "check"
        self._lock = threading.Lock()  # one write at a time: the job's and the heartbeat's
        self._stop = threading.Event()
        self._beat = None
        self._superseded = False

    def superseded(self):
        """A newer attempt of this job owns status.json now (every attempt writes the same key).
        Once seen, it stays: this attempt never writes its status again."""
        if not self._superseded:
            try:
                current = self.gw.get_json(self.key)
            except Exception:
                return False
            attempt = current.get("attempt") if isinstance(current, dict) else None
            self._superseded = isinstance(attempt, int) and attempt > self.data["attempt"]
        return self._superseded

    def write(self):
        with self._lock:
            if self.superseded():  # never this attempt's progress or end over the new attempt's
                return
            self.data["updatedAt"] = self.now()
            try:
                body = json.dumps(self.data).encode()
                self.gw.put(self.key, body, content_type=JSON)
            except Exception as e:  # the portal fails a job whose status stalls; keep converting
                print(f"status write failed: {e}", flush=True)

    def start_heartbeat(self, interval=HEARTBEAT_S, max_run=MAX_RUN_S, clock=time.monotonic):
        """Rewrites status.json every `interval` s while the job runs, for at most `max_run` s;
        finish() stops it."""
        until = clock() + max_run
        def beat():
            while not self._stop.wait(interval):
                if clock() > until:
                    return
                if self.data["state"] == "running":
                    self.write()
        self._beat = threading.Thread(target=beat, name="status-heartbeat", daemon=True)
        self._beat.start()

    def stop_heartbeat(self):
        self._stop.set()
        if self._beat is not None and self._beat is not threading.current_thread():
            self._beat.join(timeout=5)

    def step(self, name, state):
        if state == "running":
            self.current = name
        self.data["steps"][name] = state
        self.write()

    def warn(self, text):
        if text not in self.data["warnings"]:
            self.data["warnings"].append(text)
            self.write()

    def live(self, packs):
        self.data["live"] = list(packs)
        self.write()

    def finish(self, state, message=None):
        self.stop_heartbeat()  # before the final write: no beat may follow it
        self.data["state"] = state
        self.data["message"] = message
        if state == "failed" and self.data["steps"].get(self.current) == "running":
            self.data["steps"][self.current] = "failed"
        self.data["finishedAt"] = now_iso()
        self.write()


# ---------- the job

def validate(job):
    """Raises ValueError unless the job is a JobRequest whose inputs sit under its own folder."""
    if not isinstance(job, dict):
        raise ValueError("job is not an object")
    if not re.fullmatch(r"[a-z0-9]{26}", str(job.get("jobId", ""))):
        raise ValueError("bad jobId")
    if not isinstance(job.get("attempt"), int) or isinstance(job["attempt"], bool) or job["attempt"] < 1:
        raise ValueError("bad attempt")
    if not re.fullmatch(r"[a-z0-9]{4}", str(job.get("site", ""))):
        raise ValueError("bad site")
    if not FLIGHT_KEY.fullmatch(str(job.get("dir", ""))):
        raise ValueError("bad dir")
    if not isinstance(job.get("label", ""), str):
        raise ValueError("bad label")
    inputs = job.get("inputs")
    if not isinstance(inputs, dict):
        raise ValueError("no inputs")
    # No orthomosaic: only a job that brings a mesh and nothing else (it adds the mesh to a live flight).
    if not inputs.get("ortho") and (not inputs.get("mesh") or inputs.get("dsm") or inputs.get("pointcloud")):
        raise ValueError("no orthomosaic")
    base = f"sites/{job['site']}/jobs/{job['jobId']}/in/"
    for role in ("ortho", "dsm", "pointcloud"):
        if inputs.get(role):
            _check_key(inputs[role], base + role + "/")
    mesh = inputs.get("mesh") or []
    if not isinstance(mesh, list):
        raise ValueError("bad mesh")
    for key in mesh:
        _check_key(key, base + "mesh/")
    prev = job.get("previousPacks", [])
    if not isinstance(prev, list) or not all(isinstance(p, str) and PACK_NAME.match(p) for p in prev):
        raise ValueError("bad previousPacks")


def _check_key(key, folder):
    name = key[len(folder):] if isinstance(key, str) and key.startswith(folder) else ""
    if not FILE_NAME.match(name) or name in (".", ".."):
        raise ValueError(f"bad input key {key!r}")


def sh(args, log=None, timeout=STEP_TIMEOUT, env=None):
    """env: added to this process's own environment."""
    print("$", " ".join(a if len(a) < 200 else a[:60] + "…" for a in args), flush=True)
    env = {**os.environ, **env} if env else None
    if log:
        with open(log, "w") as f:
            subprocess.run(args, check=True, stdout=f, stderr=subprocess.STDOUT, timeout=timeout, env=env)
    else:
        subprocess.run(args, check=True, timeout=timeout, env=env)


def copc_command(source, target, temp, a_srs=None):
    """The untwine call that turns a LAS/LAZ file into one COPC file."""
    cmd = ["untwine", "-i", source, "-o", target, "--temp_dir", temp]
    if a_srs:
        cmd += ["--a_srs", a_srs]
    return cmd


def cloud_to_copc(source, target, temp, a_srs=None):
    """Builds the web point cloud on disk. PDAL's writers.copc keeps every point in memory: a
    1.8 GB LAZ file needed more than the container's 12 GB and was killed. untwine sorts the
    points through temporary files instead, so memory no longer grows with the cloud."""
    shutil.rmtree(temp, ignore_errors=True)
    os.makedirs(temp)
    try:
        sh(copc_command(source, target, temp, a_srs))
    finally:
        shutil.rmtree(temp, ignore_errors=True)
    if not os.path.exists(target) or os.path.getsize(target) == 0:
        raise RuntimeError("untwine wrote no point cloud")


def run(job, gw=default_gateway, sleep=time.sleep):
    validate(job)
    if not job["inputs"].get("ortho"):
        return run_mesh_only(job, gw, sleep)
    deadline = time.monotonic() + MAX_RUN_S
    site, dir_, job_id, attempt = job["site"], job["dir"], job["jobId"], job["attempt"]
    prefix = f"sites/{site}/{dir_}"
    tag = pack_tag(job_id, attempt)
    name2d, name3d = f"2d{tag}", f"3d{tag}"
    previous = list(job.get("previousPacks", []))
    inputs = job["inputs"]
    work = os.path.join(WORK, f"{job_id}-{attempt}")
    src, out, packs_dir = (os.path.join(work, d) for d in ("in", "out", "packs"))
    st = Status(gw, job)
    st.start_heartbeat()
    # Pack objects uploaded but not yet live {name: chunks}; the 2D entry (extra, layers) of a
    # new flight that is live and says "partial".
    state = {"uploaded": {}, "partial": None}
    gate = None  # the publish gate, once check() has claimed
    replacing = False

    try:
        # Pack tags repeat every 10 attempts: never overwrite (and later delete) a live pack.
        if name2d in previous or name3d in previous:
            raise JobFailed(TOO_MANY_RETRIES)
        # A flight is live on this date already: this attempt goes live all at once, at the end.
        replacing = bool(previous) or flight_exists(gw, prefix)
        shutil.rmtree(work, ignore_errors=True)
        for d in (src, out, packs_dir):
            os.makedirs(d)
        for role in ("dsm", "pointcloud", "mesh"):
            if not inputs.get(role):
                st.data["steps"][role] = "skipped"

        # 1. check
        st.step("check", "running")
        local = {}
        for role in ("ortho", "dsm", "pointcloud"):
            if inputs.get(role):
                local[role] = gw.get(inputs[role], os.path.join(src, role, inputs[role].rsplit("/", 1)[1]))
        mesh_dir = os.path.join(src, "mesh")
        for key in inputs.get("mesh") or []:
            gw.get(key, os.path.join(mesh_dir, key.rsplit("/", 1)[1]))
        reply, found = check(gw, job, local)
        gate = publish_gate(gw, job, found["ortho"].horizontal)
        st.step("check", "done")

        # 2. ortho, dsm
        st.step("ortho", "running")
        sh(["gdal_translate", "-q", *TIFF_IN, *ORTHO_COG, *GDAL_CACHE, local["ortho"], os.path.join(out, "ortho.cog.tif")])
        sh(["gdal_translate", "-q", *TIFF_IN, "-of", "JPEG", "-outsize", "512", "0", "-b", "1", "-b", "2", "-b", "3",
            os.path.join(out, "ortho.cog.tif"), os.path.join(out, "thumb.jpg")])
        os.remove(local["ortho"])
        st.step("ortho", "done")
        layers, extra = ["ortho"], {}
        if "dsm" in local:
            st.step("dsm", "running")
            extra.update(dsm(local["dsm"], out, reply, found["dsm"], st,
                             lambda: previous_dsm(gw, site, dir_, os.path.join(work, "previous-dsm.tif"))))
            os.remove(local["dsm"])
            layers.append("dsm")
            st.step("dsm", "done")

        # 3. the 2D pack. A new flight goes live with it now, marked partial while its 3D builds.
        # On a date with a live flight it is only uploaded (nothing names it yet).
        base = base_entry(job)
        has_3d = "pointcloud" in local or bool(inputs.get("mesh"))
        files = [(n, os.path.join(out, n)) for n in PACK_2D if os.path.exists(os.path.join(out, n))]
        index2d = build_pack(name2d, files, packs_dir, site=site, dir=dir_)
        for _, path in files:  # disk: the pack holds them now
            os.remove(path)
        state["uploaded"][name2d] = index2d["chunks"]
        if replacing:
            upload_pack(gw, prefix, index2d, packs_dir)
        else:
            st.step("publish", "running")
            extra2d = {**extra, "partial": True} if has_3d else dict(extra)
            publish(gw, site, dir_, flight_entry(base, extra2d, layers, [name2d]), [(index2d, packs_dir)], [],
                    gate=gate)
            del state["uploaded"][name2d]  # live now: kept even if a later step fails
            if has_3d:
                state["partial"] = (dict(extra), list(layers))
            st.step("publish", "done")
            st.live(["2d"])
        for i in range(index2d["chunks"]):
            os.remove(os.path.join(packs_dir, chunk_name(name2d, i)))

        # 4. point cloud
        files3d = []
        if "pointcloud" in local:
            st.step("pointcloud", "running")
            target = os.path.join(out, "pointcloud.copc.laz")
            assign = None
            if not found["pointcloud"].horizontal:
                assign = reply["horizontal"]["wkt"]
                st.warn(NO_CLOUD_SYSTEM)
            cloud_to_copc(local["pointcloud"], target, os.path.join(work, "copc-tmp"), assign)
            os.remove(local["pointcloud"])
            files3d.append(("pointcloud.copc.laz", target))
            layers.append("pointcloud")
            st.step("pointcloud", "done")

        # 5. mesh
        if inputs.get("mesh"):
            st.step("mesh", "running")
            mesh_files, offset = mesh(mesh_dir, out, work, deadline)
            shutil.rmtree(mesh_dir, ignore_errors=True)
            if mesh_files:
                files3d += mesh_files
                extra["meshOffset"] = offset
                layers.append("mesh")
                st.step("mesh", "done")
            elif replacing:  # the live flight may have a mesh: don't trade it for none
                raise JobFailed(MESH_FAILED_KEPT)
            else:
                st.data["steps"]["mesh"] = "failed"
                st.warn(MESH_FAILED)

        # 6. publish: the 3D pack, then the flight.json that names every layer. It is the only
        # write of a replacement, and the one that drops "partial" from a new flight.
        packs = [name2d]
        new3d = []
        if files3d:
            index3d = build_pack(name3d, files3d, packs_dir, site=site, dir=dir_)
            for _, path in files3d:
                os.remove(path)
            state["uploaded"][name3d] = index3d["chunks"]
            packs.append(name3d)
            new3d = [(index3d, packs_dir)]
        if replacing or has_3d:
            st.step("publish", "running")
            publish(gw, site, dir_, flight_entry(base, extra, layers, packs), new3d, [], gate=gate)
            state["uploaded"].clear()  # live
            state["partial"] = None
            st.data["steps"]["publish"] = "done"
        st.live(["2d", "3d"] if files3d else ["2d"])
        # The replaced flight's packs, GRACE_S after the flight.json that stopped naming them.
        _quietly(retire, gw, prefix, [p for p in previous if p not in packs], sleep, gate)

        # 7. done
        for key in _input_keys(inputs):
            _quietly(gw.delete, key)
        st.finish("done")
    except Exception as e:
        if isinstance(e, JobFailed):
            message = str(e)
        else:
            traceback.print_exc()
            message = f"The conversion failed at the {st.current} step. Retry it."
        if replacing and not isinstance(e, Stopped) and "left as it was" not in message:
            message += KEPT
        if state["partial"] and not isinstance(e, Stopped):
            # Before the status says failed: the portal then ends the job, and the gate with it.
            extra2d, layers2d = state["partial"]
            try:
                _mark_failed_3d(gw, prefix, flight_entry(base, {**extra2d, "failed3d": True}, layers2d, [name2d]),
                                gate)
            except Exception:  # stopped meanwhile, or no answer: the 2D stays live as "partial"
                traceback.print_exc()
        st.finish("failed", message)
        _clean_up(gw, prefix, state)
    finally:
        st.stop_heartbeat()
        shutil.rmtree(work, ignore_errors=True)


def run_mesh_only(job, gw=default_gateway, sleep=time.sleep):
    """Adds or replaces the 3D mesh of a live flight; its 2D and 3D packs stay as they are."""
    deadline = time.monotonic() + MAX_RUN_S
    site, dir_, job_id, attempt = job["site"], job["dir"], job["jobId"], job["attempt"]
    prefix = f"sites/{site}/{dir_}"
    name = f"ms{pack_tag(job_id, attempt)}"
    inputs = job["inputs"]
    work = os.path.join(WORK, f"{job_id}-{attempt}")
    src, out, packs_dir = (os.path.join(work, d) for d in ("in", "out", "packs"))
    st = Status(gw, job)
    st.start_heartbeat()
    state = {"uploaded": {}}

    ask = publish_gate(gw, job, None)  # gate-only: a mesh-only job has no system to claim with

    def gate():
        if st.superseded():  # a newer attempt owns status.json: no need to ask
            raise Stopped(STOPPED)
        ask()

    try:
        shutil.rmtree(work, ignore_errors=True)
        for d in (src, out, packs_dir):
            os.makedirs(d)
        for role in ("ortho", "dsm", "pointcloud"):
            st.data["steps"][role] = "skipped"

        # 1. check: the flight is live, the mesh files arrive
        st.step("check", "running")
        if name in live_flight(gw, prefix)["packs"]:
            raise JobFailed(TOO_MANY_RETRIES)
        mesh_dir = os.path.join(src, "mesh")
        for key in inputs["mesh"]:
            gw.get(key, os.path.join(mesh_dir, key.rsplit("/", 1)[1]))
        st.step("check", "done")

        # 2. mesh
        st.step("mesh", "running")
        mesh_files, offset = mesh(mesh_dir, out, work, deadline)
        shutil.rmtree(mesh_dir, ignore_errors=True)
        if not mesh_files:
            raise JobFailed(MESH_ONLY_FAILED)
        st.step("mesh", "done")

        # 3. publish: the flight as it is now, with the new mesh pack first
        st.step("publish", "running")
        index = build_pack(name, mesh_files, packs_dir, site=site, dir=dir_)
        for _, path in mesh_files:
            os.remove(path)
        state["uploaded"][name] = index["chunks"]
        current = live_flight(gw, prefix)
        publish(gw, site, dir_, mesh_only_entry(current, offset, name), [(index, packs_dir)], [], gate=gate)
        del state["uploaded"][name]  # live
        st.step("publish", "done")
        st.live(["2d", "3d"])
        # Mesh packs of earlier mesh-only uploads: named nowhere now.
        _quietly(retire, gw, prefix, [p for p in current["packs"] if MESH_PACK.match(p)], sleep, gate)

        for key in inputs["mesh"]:
            _quietly(gw.delete, key)
        st.finish("done")
    except Exception as e:
        if isinstance(e, JobFailed):
            message = str(e)
        else:
            traceback.print_exc()
            message = f"The conversion failed at the {st.current} step. Retry it."
        st.finish("failed", message)
        _clean_up(gw, prefix, state)
    finally:
        st.stop_heartbeat()
        shutil.rmtree(work, ignore_errors=True)


def _clean_up(gw, prefix, state):
    """Failed or stopped: delete the pack objects this attempt uploaded that no flight.json
    names. Nothing else: the packs of the flight that was live are not this attempt's to
    delete. Raw files stay for Retry."""
    for name, chunks in state["uploaded"].items():
        _quietly(delete_pack, gw, prefix, name, chunks)


def _mark_failed_3d(gw, prefix, entry, gate):
    """A new flight whose 3D failed: its live 2D stays, and its flight.json says so
    ("failed3d" where "partial" was). Asked at the publish gate like every write."""
    gate()
    gw.put(f"{prefix}/flight.json", json.dumps(entry).encode(), content_type=JSON)


def _quietly(fn, *args):
    """Clean-up: a failure leaves an orphan object behind, not a failed job. A refused publish
    gate (Stopped) is not a clean-up failure: it ends the attempt."""
    try:
        fn(*args)
    except Stopped:
        raise
    except Exception:
        traceback.print_exc()


def _input_keys(inputs):
    keys = [inputs[r] for r in ("ortho", "dsm", "pointcloud") if inputs.get(r)]
    return keys + list(inputs.get("mesh") or [])


def size_check(role, size):
    """JobFailed when a file is bigger than any real flight. size: ("pixels", width, height) for
    a raster, ("points", count) for a point cloud."""
    what = ROLE_NAMES[role]
    if size[0] == "pixels":
        _, w, h = size
        if w > MAX_SIDE or h > MAX_SIDE or w * h > MAX_PIXELS:
            raise JobFailed(TOO_BIG.format(what=what, size=f"{w:,} × {h:,} pixels"))
    elif size[1] > MAX_POINTS:
        raise JobFailed(TOO_BIG.format(what=what, size=f"{size[1]:,} points"))


# ---------- steps that need GDAL / PDAL / Obj2Tiles

def check(gw, job, local):
    """Reads every file's system, claims the site's, and fails on any mismatch.
    Returns (claim reply, {role: Detected})."""
    import crsinfo

    found = {}
    for role, path in local.items():
        try:
            found[role] = crsinfo.detect(path)
        except crsinfo.UnsupportedUnit as e:
            raise JobFailed(unit_message(role, getattr(e, "unit", ""), getattr(e, "heights", False)))
    for role, path in local.items():
        size_check(role, crsinfo.size_of(path))
    for role, d in found.items():
        if d.geographic:
            raise JobFailed(GEOGRAPHIC)
        if not d.horizontal and role != "pointcloud":
            raise JobFailed(f"The {ROLE_NAMES[role]} has no coordinate system. "
                            "Export it again from PIX4Dmatic with one.")
    ortho = found["ortho"]
    for role, d in found.items():
        if d.horizontal and not crsinfo.same_horizontal(ortho.wkt, d.wkt):
            raise JobFailed(f"The files are in different coordinate systems: the orthomosaic is in "
                            f"{ortho.horizontal['name']}, the {ROLE_NAMES[role]} in {d.horizontal['name']}. "
                            "Export them again in one system.")

    vertical = flight_vertical(found)
    grid = site_grid(crsinfo.footprint_3857(local["dsm"])) if "dsm" in local else None

    def claim(horizontal):
        try:
            return gw.claim({"jobId": job["jobId"], "attempt": job["attempt"], "site": job["site"],
                             "horizontal": horizontal, "vertical": vertical, "grid": grid})
        except default_gateway.Refused as e:
            if e.status == 409:
                raise JobFailed("This conversion was stopped or started again.")
            raise

    reply = claim(ortho.horizontal)
    site_h = reply.get("horizontal") or {}
    if not site_h.get("wkt") or not crsinfo.same_horizontal(ortho.wkt, site_h["wkt"]):
        raise JobFailed(crsinfo.describe_mismatch(ortho.horizontal, site_h, "horizontal"))
    # The portal fills the site's heights and grid only for a horizontal identical to the stored
    # one (code and WKT). The same system written differently (a custom WKT) passes the check
    # above but filled nothing: claim again with the site's own horizontal, copied exactly.
    exact = (site_h.get("code"), site_h["wkt"]) == (ortho.horizontal["code"], ortho.horizontal["wkt"])
    if not exact and ((vertical and not reply.get("vertical")) or (grid and not reply.get("grid"))):
        try:  # unfilled heights only cost the height lock: keep the first reply if this fails
            reply = claim({**ortho.horizontal, "code": site_h.get("code"), "wkt": site_h["wkt"]})
        except JobFailed:
            raise
        except Exception as e:
            print(f"second claim failed: {e}", flush=True)
    if vertical and reply.get("vertical") and vertical["datum"] != reply["vertical"]["datum"]:
        raise JobFailed(crsinfo.describe_mismatch(vertical, reply["vertical"], "vertical"))
    # The reply's WKT goes to PDAL as an argument later (audit E-05): it must still be a system
    # osr reads and the same one, whichever claim it came from.
    final_wkt = (reply.get("horizontal") or {}).get("wkt")
    if (not isinstance(final_wkt, str) or len(final_wkt) > MAX_WKT
            or not crsinfo.same_horizontal(ortho.wkt, final_wkt)):
        raise JobFailed(crsinfo.describe_mismatch(ortho.horizontal, reply.get("horizontal") or {}, "horizontal"))
    return reply, found


def dsm(path, out, reply, found, st, find_previous=None):
    """The analysis DSM (native) and the display DSM (site grid); returns dsmRangeFt,
    dsmDisplayFt and heights. find_previous: previous_dsm with its arguments, to compare this
    flight's heights with the previous flight's (compare_with_previous)."""
    import crsinfo

    native = os.path.join(out, "dsm_native.cog.tif")
    display = os.path.join(out, "dsm.cog.tif")
    footprint = crsinfo.footprint_3857(path)
    # The site's grid; this flight's own if the site has none (its system wasn't stored exactly).
    grid = reply.get("grid") or site_grid(footprint)
    sh(["gdal_translate", "-q", *TIFF_IN, *DSM_NATIVE_COG, *GDAL_CACHE, path, native])
    sh(["gdal_translate", "-q", *TIFF_IN, *DSM_DISPLAY_COG, "-co", "EXTENT=" + ",".join(repr(float(v)) for v in grid),
        *GDAL_CACHE, path, display])
    if outside_grid(footprint, grid):
        st.warn(OUTSIDE_GRID)
    v_unit = (found.vertical or {}).get("unit")
    if found.vertical and not v_unit:  # crsinfo fails on a unit it can't take; never guess one here
        raise JobFailed(unit_message("dsm", heights=True))
    heights = flight_heights(found.vertical, found.horizontal["unit"])
    to_ft, factor = heights["toFt"], heights["displayFt"]
    lo, hi = crsinfo.min_max(native)
    _, display_hi = crsinfo.min_max(display)
    if ratio_disagrees(hi * to_ft, display_hi or 0, factor):
        st.warn(DISPLAY_CHECK)
    if find_previous:
        heights.update(compare_with_previous(display, factor, heights["tagged"], find_previous, crsinfo.coarse,
                                             st.warn))
    return {"dsmRangeFt": [round(lo * to_ft, 2), round(hi * to_ft, 2)], "dsmDisplayFt": factor, "heights": heights}


# --local: the tileset keeps the mesh's own coordinates (identity matrix). Without it
# Obj2Tiles places the mesh on the globe at its built-in default spot, and the viewer, which
# positions the mesh itself from offset.xyz, never has it in view.
# --max-texture-size 0: Obj2Tiles otherwise shrinks every source texture to 4096 px a side
# before it cuts the tiles. A PIX4D mesh has several textures of 13,000 to 15,000 px, so the
# default threw away about nine tenths of the picture and the mesh looked soft.
MESH_ARGS = ["--lods", "2", "--divisions", "3", "--unlit", "--local", "--max-texture-size", "0"]
IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]


def mesh_is_local(tileset):
    """True when a tileset's root has no placement of its own (none, or the identity matrix)."""
    root = tileset.get("root") if isinstance(tileset, dict) else None
    if not isinstance(root, dict):
        return False
    transform = root.get("transform")
    if transform is None:
        return True
    try:
        return len(transform) == 16 and all(abs(float(a) - b) < 1e-9 for a, b in zip(transform, IDENTITY))
    except (TypeError, ValueError):
        return False


class MeshBuildFailed(RuntimeError):
    """Obj2Tiles ran but left no tileset: worth one more try with smaller parts."""


def image_pixels(path):
    """A picture's width times height, from its header; 0 if it can't be read."""
    try:
        from osgeo import gdal

        with gdal.ExceptionMgr():
            image = gdal.Open(path)
            return image.RasterXSize * image.RasterYSize
    except Exception as e:
        print(f"mesh: no size for {os.path.basename(path)}: {e}", flush=True)
        return 0


def mesh_parts(mesh_dir, obj, folder, max_triangles, max_pixels):
    """The .obj as one or more smaller ones in `folder`, each beside links to the textures; the .obj
    itself if it can't be read that way."""
    source = os.path.join(mesh_dir, obj)
    shutil.rmtree(folder, ignore_errors=True)
    try:
        pixels = {}
        others = [n for n in sorted(os.listdir(mesh_dir)) if n != obj]
        for mtl in (n for n in others if n.lower().endswith(".mtl")):
            for name, texture in objparts.textures(os.path.join(mesh_dir, mtl)).items():
                if not os.path.exists(os.path.join(mesh_dir, texture)):
                    texture = texture.split()[-1]  # options before the name
                pixels[name] = image_pixels(os.path.join(mesh_dir, texture))
        parts = objparts.plan(objparts.count_triangles(source), pixels, max_triangles, max_pixels)
        if not parts:
            raise objparts.CantRead("no triangles")
        targets = []
        for i in range(len(parts)):
            part = os.path.join(folder, f"p{i + 1}")
            os.makedirs(part)
            for n in others:
                os.link(os.path.join(mesh_dir, n), os.path.join(part, n))
            targets.append(os.path.join(part, "mesh.obj"))
        objparts.write_parts(source, parts, targets)
        print(f"mesh: {len(parts)} part(s)", flush=True)
        return targets
    except Exception:
        traceback.print_exc()
        print("mesh: tiling the .obj as it is", flush=True)
        shutil.rmtree(folder, ignore_errors=True)
        return [source]


def mesh(mesh_dir, out, work, deadline=None, clock=time.monotonic):
    """Obj2Tiles into out/mesh; returns ([(path in pack, local path)], meshOffset) or ([], None).

    A large mesh is tiled in parts that are joined into one tileset (objparts). A build that fails
    (Obj2Tiles stopped, often out of memory, or wrote no tileset) runs once more in parts half the
    size, one tile at a time, if `deadline` (a clock() time) leaves room. A timeout is not retried."""
    objs = sorted(n for n in os.listdir(mesh_dir) if n.lower().endswith(".obj")) if os.path.isdir(mesh_dir) else []
    offset_file = os.path.join(mesh_dir, "offset.xyz")
    target = os.path.join(out, "mesh")
    parts_dir = os.path.join(work, "mesh-parts")
    log = os.path.join(work, "obj2tiles.log")

    def show_log():
        if os.path.exists(log):
            with open(log, errors="replace") as f:
                print(f.read()[-4000:], flush=True)

    def build(max_triangles, max_pixels, timeout, env=None):
        ends = clock() + timeout  # for all the parts together
        sources = mesh_parts(mesh_dir, objs[0], parts_dir, max_triangles, max_pixels)
        names = [f"p{i + 1}" for i in range(len(sources))] if len(sources) > 1 else [""]
        for source, name in zip(sources, names):
            folder = os.path.join(target, name) if name else target
            os.makedirs(target, exist_ok=True)
            sh([OBJ2TILES, *MESH_ARGS, source, folder], log=log, timeout=max(1, int(ends - clock())), env=env)
            path = os.path.join(folder, "tileset.json")
            if not os.path.exists(path):
                raise MeshBuildFailed("mesh: Obj2Tiles wrote no tileset.json")
            with open(path, encoding="utf-8-sig") as f:
                if not mesh_is_local(json.load(f)):
                    raise RuntimeError("mesh: the tileset is placed on the globe, not in the mesh's own coordinates")
            if source.startswith(parts_dir):
                os.remove(source)  # disk: its tiles are built
        if len(sources) > 1:
            objparts.join(target, names)

    try:
        if not objs or not os.path.exists(offset_file):
            raise RuntimeError("mesh: no .obj or no offset.xyz")
        with open(offset_file) as f:  # three numbers: a few dozen bytes (audit E-02)
            offset = [float(v) for v in f.read(256).split()[:3]]
        if len(offset) != 3:
            raise RuntimeError("mesh: offset.xyz isn't three numbers")
        try:
            build(MESH_PART_TRIANGLES, MESH_PART_PIXELS, MESH_TIMEOUT)
        except (subprocess.CalledProcessError, MeshBuildFailed):
            traceback.print_exc()
            show_log()
            shutil.rmtree(target, ignore_errors=True)
            timeout = MESH_TIMEOUT
            if deadline is not None:
                remaining = deadline - clock()
                if remaining < MESH_RETRY_MIN_S:
                    raise
                timeout = min(MESH_TIMEOUT, int(remaining - MESH_RETRY_MARGIN_S))
            print("mesh: building again in smaller parts, one tile at a time", flush=True)
            build(MESH_PART_TRIANGLES // 2, MESH_PART_PIXELS // 2, timeout, {"DOTNET_PROCESSOR_COUNT": "1"})
        shutil.copyfile(offset_file, os.path.join(target, "offset.xyz"))
    except Exception:
        traceback.print_exc()
        show_log()
        shutil.rmtree(target, ignore_errors=True)
        return [], None
    finally:
        shutil.rmtree(parts_dir, ignore_errors=True)
    files = []
    for root, _, names in os.walk(target):
        for n in names:
            p = os.path.join(root, n)
            files.append(("mesh/" + os.path.relpath(p, target).replace(os.sep, "/"), p))
    return sorted(files), offset
