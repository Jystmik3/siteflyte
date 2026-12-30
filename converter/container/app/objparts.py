"""Gets a large textured .obj ready for Obj2Tiles, and joins the tilesets built from its parts.

Two things in a PIX4Dmatic mesh cost Obj2Tiles more memory than the container has (WET-111):

- PIX4Dmatic writes a texture point (vt) for every corner of every triangle, about four times as
  many as there are different ones. Obj2Tiles treats each as its own vertex, so no two triangles
  share an edge: it can't simplify any ("0 decimatable") and needs about four times the memory.
  write_parts merges the points written exactly alike.
- Obj2Tiles keeps every texture it has read in memory at full size, whatever --max-texture-size
  says. A mesh with more textures than fit is cut into parts by material: each part is tiled by
  itself, and join puts the parts' tilesets under one root.

Neither changes a triangle or its picture.
"""
import json
import os
from array import array


class CantRead(ValueError):
    """An .obj written in a way write_parts doesn't handle: tile it as it is."""


def textures(mtl_path):
    """{material: its texture's file name} from an .mtl."""
    found, name = {}, None
    with open(mtl_path, encoding="utf-8-sig", errors="replace") as f:
        for line in f:
            words = line.strip().split(None, 1)
            if len(words) < 2:
                continue
            if words[0] == "newmtl":
                name = words[1]
            elif words[0].lower() == "map_kd" and name is not None:
                found[name] = words[1]
    return found


def count_triangles(obj_path):
    """{material: triangles}, in the order the .obj uses them."""
    counts, name = {}, ""
    with open(obj_path, "rb") as f:
        for line in f:
            if line.startswith(b"f "):
                counts[name] = counts.get(name, 0) + max(1, len(line.split()) - 3)
            elif line.startswith(b"usemtl"):
                name = line[6:].strip().decode("utf-8", "replace")
    return counts


def plan(triangles, pixels, max_triangles, max_pixels):
    """Materials grouped into parts, neighbors together, none over either limit unless one
    material alone is. pixels: {material: its texture's pixels}."""
    parts, tris, px = [], 0, 0
    for name, n in triangles.items():
        p = pixels.get(name, 0)
        if not parts or tris + n > max_triangles or px + p > max_pixels:
            parts.append([])
            tris = px = 0
        parts[-1].append(name)
        tris, px = tris + n, px + p
    return parts


class _Part:
    def __init__(self, path):
        self.out = open(path, "wb", buffering=1 << 20)
        self.v, self.vt = array("I"), array("I")  # number in the source -> number in this part
        self.nv = self.nvt = 0
        self.material = None


def write_parts(source, parts, targets):
    """Writes each of `parts` (lists of material names) of the .obj to its own path in `targets`,
    with only the points it uses and repeated texture points merged."""
    v_lines, vt_lines, vt_index = [], [], {}
    vt_new = array("I")  # texture point in the source -> its place in vt_lines
    out = []
    try:
        out += [_Part(t) for t in targets]
        of = {name: p for names, p in zip(parts, out) for name in names}
        name, part = "", of.get("")

        def number(text, count):
            try:
                n = int(text)
            except ValueError:
                raise CantRead(f"point {text!r}") from None
            if not 0 < n <= count:  # counted back from the end, or a point further down the file
                raise CantRead(f"point {n} of {count}")
            return n - 1

        with open(source, "rb") as f:
            for line in f:
                if line.startswith(b"v "):
                    v_lines.append(line)
                elif line.startswith(b"vt"):
                    key = line[2:].strip()
                    i = vt_index.get(key)
                    if i is None:
                        i = vt_index[key] = len(vt_lines)
                        vt_lines.append(key)
                    vt_new.append(i)
                elif line.startswith(b"f "):
                    if part is None:
                        raise CantRead(f"material {name!r} isn't in any part")
                    # Room for the points read since this part's last triangle (0: not used yet).
                    if len(part.v) < len(v_lines):
                        part.v.extend(bytes_zero(len(v_lines) - len(part.v)))
                    if len(part.vt) < len(vt_lines):
                        part.vt.extend(bytes_zero(len(vt_lines) - len(part.vt)))
                    corners = []
                    for corner in line.split()[1:]:
                        bits = corner.split(b"/")
                        i = number(bits[0], len(v_lines))
                        n = part.v[i]
                        if not n:
                            part.nv += 1
                            n = part.v[i] = part.nv
                            part.out.write(v_lines[i])
                        if len(bits) > 1 and bits[1]:
                            i = vt_new[number(bits[1], len(vt_new))]
                            t = part.vt[i]
                            if not t:
                                part.nvt += 1
                                t = part.vt[i] = part.nvt
                                part.out.write(b"vt " + vt_lines[i] + b"\n")
                            corners.append(b"%d/%d" % (n, t))
                        else:
                            corners.append(b"%d" % n)
                    if name and part.material != name:
                        part.out.write(b"usemtl " + name.encode("utf-8") + b"\n")
                        part.material = name
                    part.out.write(b"f " + b" ".join(corners) + b"\n")
                elif line.startswith(b"usemtl"):
                    name = line[6:].strip().decode("utf-8", "replace")
                    part = of.get(name)
                elif line.startswith(b"mtllib"):
                    for p in out:
                        p.out.write(line)
                elif (line[:2] in (b"f\t", b"v\t") or line.endswith((b"\\\n", b"\\\r\n"))
                      or line.startswith(b"\xef\xbb\xbf") or (line[:1] in b" \t" and line.strip())):
                    raise CantRead("lines that are indented, use tabs, run on, or start with a byte order mark")
                # Normals (vn), groups and comments are dropped: the tiles are unlit.
    finally:
        for p in out:
            p.out.close()


def bytes_zero(n):
    return array("I", bytes(4 * n))


def _span(box):
    """A 3D Tiles box (center, three half axes) as (lowest, highest) corner."""
    half = [sum(abs(box[3 + 3 * axis + i]) for axis in range(3)) for i in range(3)]
    return [box[i] - half[i] for i in range(3)], [box[i] + half[i] for i in range(3)]


def join(folder, names):
    """Writes folder/tileset.json: one root over the tilesets in folder/<name>/. The parts' own
    tileset.json files are removed, so the tiles are all named from the one at the top."""
    roots, first = [], None
    for name in names:
        path = os.path.join(folder, name, "tileset.json")
        with open(path, encoding="utf-8-sig") as f:
            tileset = json.load(f)
        first = first or tileset
        waiting = [tileset["root"]]
        while waiting:
            tile = waiting.pop()
            if tile.get("content"):
                tile["content"]["uri"] = f"{name}/{tile['content']['uri']}"
            waiting += tile.get("children") or []
        roots.append(tileset["root"])
    spans = [_span(r["boundingVolume"]["box"]) for r in roots]
    low = [min(s[0][i] for s in spans) for i in range(3)]
    high = [max(s[1][i] for s in spans) for i in range(3)]
    mid, half = [(a + b) / 2 for a, b in zip(low, high)], [(b - a) / 2 for a, b in zip(low, high)]
    error = 2 * max(r["geometricError"] for r in roots)
    root = {"boundingVolume": {"box": [*mid, half[0], 0, 0, 0, half[1], 0, 0, 0, half[2]]},
            "geometricError": error, "refine": "REPLACE", "children": roots}
    with open(os.path.join(folder, "tileset.json"), "w", encoding="utf-8") as f:
        json.dump({**first, "geometricError": max(error, first.get("geometricError", 0)), "root": root}, f)
    for name in names:
        os.remove(os.path.join(folder, name, "tileset.json"))
