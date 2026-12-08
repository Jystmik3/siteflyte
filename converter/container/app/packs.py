"""Packs: a flight's files concatenated and cut into chunks, plus an index.

Same format as pipeline/publish_flight.mjs, read by the portal's src/server/data.ts:
  <pack>.000, <pack>.001 …  the files back to back, cut every `chunk` bytes
  <pack>.json               {version, site, dir, pack, chunkSize, total, chunks, files: {path: [offset, length]}, packedAt}
"""
import json
import math
import os
from datetime import datetime, timezone

CHUNK = 24 * 1024 * 1024
BLOCK = 8 * 1024 * 1024


def chunk_name(pack, i):
    return f"{pack}.{i:03d}"


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def build_pack(name, files, out_dir, chunk=CHUNK, *, site="", dir=""):
    """Writes <name>.000… and <name>.json into out_dir. files: [(path in the pack, local path)]."""
    os.makedirs(out_dir, exist_ok=True)
    index, total = {}, 0
    for rel, path in files:
        size = os.path.getsize(path)
        index[rel] = [total, size]
        total += size
    chunks = max(1, math.ceil(total / chunk))
    meta = {"version": 1, "site": site, "dir": dir, "pack": name, "chunkSize": chunk, "total": total,
            "chunks": chunks, "files": index, "packedAt": now_iso()}

    ci, in_chunk = 0, 0
    out = open(os.path.join(out_dir, chunk_name(name, 0)), "wb")
    try:
        for _, path in files:
            with open(path, "rb") as f:
                while True:
                    buf = f.read(BLOCK)
                    if not buf:
                        break
                    while buf:
                        part = buf[: chunk - in_chunk]
                        out.write(part)
                        in_chunk += len(part)
                        buf = buf[len(part):]
                        if in_chunk == chunk and (ci + 1) * chunk < total:
                            out.close()
                            ci, in_chunk = ci + 1, 0
                            out = open(os.path.join(out_dir, chunk_name(name, ci)), "wb")
    finally:
        out.close()

    for i in range(chunks):
        want = chunk if i < chunks - 1 else total - chunk * (chunks - 1)
        if os.path.getsize(os.path.join(out_dir, chunk_name(name, i))) != want:
            raise RuntimeError(f"{chunk_name(name, i)} has the wrong size")
    with open(os.path.join(out_dir, f"{name}.json"), "w") as f:
        json.dump(meta, f)
    return meta
