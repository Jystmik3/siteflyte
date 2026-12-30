import json
import os
import re
import struct
import subprocess
import tempfile
import unittest
import zlib
from unittest import mock

import _path  # noqa: F401
import convert
from convert import IDENTITY, MESH_ARGS, mesh, mesh_is_local

# What Obj2Tiles writes without --local: the mesh placed on the globe at the tool's default spot.
ON_GLOBE = [
    -0.15971367836948433, 0.9871633810781724, 0, 0,
    -0.7036627692186165, -0.11384596649119745, 0.7013542636423288, 0,
    0.6923512462307532, 0.11201586928643742, 0.7128128764765174, 0,
    4423440.518572955, 715670.7489476459, 4523682.777249486, 1,
]


def tileset(transform):
    root = {"boundingVolume": {"box": [0] * 12}, "geometricError": 1, "content": {"uri": "root.b3dm"}}
    if transform is not None:
        root["transform"] = transform
    return {"asset": {"version": "1.0"}, "root": root}


class MeshPlacementTest(unittest.TestCase):
    def test_the_converter_asks_for_a_local_tileset(self):
        self.assertIn("--local", MESH_ARGS)
        # The tool's 4096 px default shrinks PIX4D's 13,000+ px textures: the cap is off.
        i = MESH_ARGS.index("--max-texture-size")
        self.assertEqual(MESH_ARGS[i + 1], "0")

    def test_identity_or_no_matrix_is_local(self):
        self.assertTrue(mesh_is_local(tileset(None)))
        self.assertTrue(mesh_is_local(tileset(IDENTITY)))
        self.assertTrue(mesh_is_local(tileset([float(v) for v in IDENTITY])))

    def test_a_globe_placement_is_not_local(self):
        self.assertFalse(mesh_is_local(tileset(ON_GLOBE)))

    def test_odd_tilesets_are_not_local(self):
        self.assertFalse(mesh_is_local({}))
        self.assertFalse(mesh_is_local([]))
        self.assertFalse(mesh_is_local(tileset([1, 0, 0])))
        self.assertFalse(mesh_is_local(tileset(["x"] * 16)))


class MeshStepTest(unittest.TestCase):
    def run_mesh(self, transform):
        """Runs the mesh step with Obj2Tiles stood in for by a function that writes a tileset."""
        with tempfile.TemporaryDirectory() as tmp:
            mesh_dir, out, work = (os.path.join(tmp, n) for n in ("mesh", "out", "work"))
            for d in (mesh_dir, out, work):
                os.makedirs(d)
            open(os.path.join(mesh_dir, "mesh.obj"), "w").close()
            with open(os.path.join(mesh_dir, "offset.xyz"), "w") as f:
                f.write("3180906.0 1613160.0 6243.0")
            calls = []

            def fake_sh(args, log=None, timeout=None, env=None):
                calls.append(args)
                target = args[-1]
                os.makedirs(target, exist_ok=True)
                with open(os.path.join(target, "tileset.json"), "w") as f:
                    json.dump(tileset(transform), f)
                open(os.path.join(target, "root.b3dm"), "w").close()

            with mock.patch.object(convert, "sh", fake_sh), mock.patch("traceback.print_exc"):
                files, offset = mesh(mesh_dir, out, work)
            return [name for name, _ in files], offset, calls, os.path.exists(os.path.join(out, "mesh"))

    def test_a_local_tileset_is_published(self):
        names, offset, calls, kept = self.run_mesh(IDENTITY)
        self.assertEqual(names, ["mesh/offset.xyz", "mesh/root.b3dm", "mesh/tileset.json"])
        self.assertEqual(offset, [3180906.0, 1613160.0, 6243.0])
        self.assertIn("--local", calls[0])
        self.assertTrue(kept)

    def test_a_tileset_on_the_globe_fails_the_mesh(self):
        names, offset, _, kept = self.run_mesh(ON_GLOBE)
        self.assertEqual(names, [])
        self.assertIsNone(offset)
        self.assertFalse(kept)


def write_two_materials(folder):
    """Two squares, two triangles each, with their own materials; every corner has its own vt."""
    with open(os.path.join(folder, "mesh.mtl"), "w") as f:
        f.write("newmtl a\nmap_Kd a.jpg\nnewmtl b\nmap_Kd b.jpg\n")
    with open(os.path.join(folder, "mesh.obj"), "w") as f:
        f.write("mtllib mesh.mtl\n"
                "v 0 0 0\nv 1 0 0\nv 1 1 0\nv 0 1 0\n"
                "vt 0 0\nvt 1 0\nvt 1 1\nvt 0 0\nvt 1 1\nvt 0 1\n"
                "v 5 0 0\nv 6 0 0\nv 6 1 0\nv 5 1 0\n"
                "vt 0 0\nvt 1 0\nvt 1 1\nvt 0 0\nvt 1 1\nvt 0 .5\n"
                "usemtl a\nf 1/1 2/2 3/3\nf 1/4 3/5 4/6\n"
                "usemtl b\nf 5/7 6/8 7/9\nf 5/10 7/11 8/12\n")


class MeshRetryTest(unittest.TestCase):
    """A mesh build that fails is run once more in smaller parts, one tile at a time."""

    def run_mesh(self, outcomes, deadline=None, now=0.0, limit=4):
        """outcomes: per Obj2Tiles call, "ok", "crash" (a non-zero exit), "empty" (no tileset) or "slow"."""
        with tempfile.TemporaryDirectory() as tmp:
            mesh_dir, out, work = (os.path.join(tmp, n) for n in ("mesh", "out", "work"))
            for d in (mesh_dir, out, work):
                os.makedirs(d)
            write_two_materials(mesh_dir)
            with open(os.path.join(mesh_dir, "offset.xyz"), "w") as f:
                f.write("3180906.0 1613160.0 6243.0")
            calls, left = [], list(outcomes)

            def fake_sh(args, log=None, timeout=None, env=None):
                calls.append((args, timeout, env))
                outcome = left.pop(0)
                target = args[-1]
                os.makedirs(target, exist_ok=True)
                if outcome != "ok":
                    open(os.path.join(target, "partial.b3dm"), "w").close()
                if outcome == "crash":
                    raise subprocess.CalledProcessError(137, args)
                if outcome == "slow":
                    raise subprocess.TimeoutExpired(args, timeout)
                if outcome == "ok":
                    with open(os.path.join(target, "tileset.json"), "w") as f:
                        json.dump(tileset(IDENTITY), f)

            with mock.patch.object(convert, "sh", fake_sh), mock.patch("traceback.print_exc"), \
                    mock.patch.object(convert, "MESH_PART_TRIANGLES", limit):
                files, _ = mesh(mesh_dir, out, work, deadline, clock=lambda: now)
            self.assertFalse(os.path.exists(os.path.join(work, "mesh-parts")))
            return [n for n, _ in files], calls

    def test_a_mesh_that_builds_is_not_retried(self):
        names, calls = self.run_mesh(["ok"])
        self.assertIn("mesh/tileset.json", names)
        self.assertEqual([c[2] for c in calls], [None])

    def test_a_large_mesh_is_tiled_in_parts_and_joined(self):
        names, calls = self.run_mesh(["ok", "ok"], limit=2)
        self.assertEqual([os.path.basename(c[0][-1]) for c in calls], ["p1", "p2"])
        self.assertIn("mesh/tileset.json", names)
        self.assertNotIn("mesh/p1/tileset.json", names)

    def test_a_crash_is_built_again_in_smaller_parts(self):
        for first in ("crash", "empty"):
            names, calls = self.run_mesh([first, "ok", "ok"])
            self.assertEqual(len(calls), 3)
            self.assertEqual([c[2] for c in calls], [None] + [{"DOTNET_PROCESSOR_COUNT": "1"}] * 2)
            # The failed build's leftovers are cleared before the retry.
            self.assertNotIn("mesh/partial.b3dm", names)
            self.assertIn("mesh/tileset.json", names)

    def test_a_retry_that_fails_too_fails_the_mesh(self):
        names, calls = self.run_mesh(["crash", "ok", "crash"])
        self.assertEqual((names, len(calls)), ([], 3))

    def test_a_timeout_is_not_retried(self):
        names, calls = self.run_mesh(["slow", "ok"])
        self.assertEqual((names, len(calls)), ([], 1))

    def test_no_retry_when_the_run_is_nearly_out_of_time(self):
        names, calls = self.run_mesh(["crash", "ok"], deadline=1000.0, now=1000.0 - 9 * 60)
        self.assertEqual((names, len(calls)), ([], 1))

    def test_the_retry_ends_before_the_run_does(self):
        _, calls = self.run_mesh(["crash", "ok", "ok"], deadline=1000.0 + 20 * 60, now=1000.0)
        self.assertEqual(calls[1][1], 15 * 60)


IN_IMAGE = os.environ.get("SITEFLYTE_IMAGE") == "1"
# The paths the app serves from a flight's packs: FILE in app/src/server/data.ts. Uploaded names
# may also hold spaces, + and parentheses (NAME in app/src/server/flights.ts).
SERVED = re.compile(r"^[A-Za-z0-9_\-./]+$")


def write_png(path, side=64):
    """A small picture, without needing an image library."""
    rows = b"".join(b"\0" + bytes(v for x in range(side) for v in (x * 4, y * 4, 128)) for y in range(side))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", side, side, 8, 2, 0, 0, 0))
                + chunk(b"IDAT", zlib.compress(rows)) + chunk(b"IEND", b""))


def write_mesh(folder, obj, mtl, texture, n=24):
    """A bumpy textured square, n by n cells, as a photogrammetry program exports it."""
    write_png(os.path.join(folder, texture))
    with open(os.path.join(folder, mtl), "w") as f:
        f.write(f"newmtl ground\nKd 1 1 1\nmap_Kd {texture}\n")
    lines = [f"mtllib {mtl}"]
    for y in range(n + 1):
        for x in range(n + 1):
            lines += [f"v {x} {y} {(x * 7 + y * 5) % 4 / 4}", f"vt {x / n} {y / n}"]
    lines.append("usemtl ground")
    for y in range(n):
        for x in range(n):
            a, b = y * (n + 1) + x + 1, (y + 1) * (n + 1) + x + 1
            lines += [f"f {a}/{a} {a + 1}/{a + 1} {b}/{b}", f"f {a + 1}/{a + 1} {b + 1}/{b + 1} {b}/{b}"]
    with open(os.path.join(folder, obj), "w") as f:
        f.write("\n".join(lines) + "\n")
    with open(os.path.join(folder, "offset.xyz"), "w") as f:
        f.write("3180906.0 1613160.0 6243.0")


@unittest.skipUnless(IN_IMAGE, "runs the real Obj2Tiles, which only the converter image must have")
class TileNamesTest(unittest.TestCase):
    """Audit D-01: an uploaded file's name must not reach a tile name the app won't serve."""

    def tiles(self, obj, mtl, texture):
        with tempfile.TemporaryDirectory() as tmp:
            mesh_dir, out, work = (os.path.join(tmp, n) for n in ("mesh", "out", "work"))
            for d in (mesh_dir, out, work):
                os.makedirs(d)
            write_mesh(mesh_dir, obj, mtl, texture)
            files, _ = mesh(mesh_dir, out, work)
            names = [name for name, _ in files]
            print(obj, "->", names, flush=True)
            self.assertIn("mesh/tileset.json", names)
            with open(os.path.join(out, "mesh", "tileset.json"), encoding="utf-8-sig") as f:
                uris = re.findall(r'"uri":\s*"([^"]+)"', f.read(), re.I)
            return names, uris

    def check(self, *uploaded):
        names, uris = self.tiles(*uploaded)
        self.assertTrue(any(n.startswith("mesh/LOD-") for n in names), names)
        self.assertEqual([n for n in names if not SERVED.match(n)], [])
        self.assertTrue(uris)
        self.assertEqual([u for u in uris if "mesh/" + u not in names], [])

    def test_an_obj_name_with_spaces_plus_and_parentheses(self):
        self.check("My site (1)+final.obj", "mesh.mtl", "mesh.png")

    def test_a_mesh_in_parts_names_every_tile(self):
        with mock.patch.object(convert, "MESH_PART_TRIANGLES", 2), tempfile.TemporaryDirectory() as tmp:
            mesh_dir, out, work = (os.path.join(tmp, n) for n in ("mesh", "out", "work"))
            for d in (mesh_dir, out, work):
                os.makedirs(d)
            write_two_materials(mesh_dir)
            for n in ("a.jpg", "b.jpg"):
                write_png(os.path.join(mesh_dir, n))
            with open(os.path.join(mesh_dir, "offset.xyz"), "w") as f:
                f.write("1 2 3")
            files, _ = mesh(mesh_dir, out, work)
            names = [n for n, _ in files]
            with open(os.path.join(out, "mesh", "tileset.json"), encoding="utf-8") as f:
                uris = re.findall(r'"uri":\s*"([^"]+)"', f.read(), re.I)
        self.assertTrue(any(u.startswith("p1/") for u in uris) and any(u.startswith("p2/") for u in uris), uris)
        self.assertEqual(sorted(n for n in names if n.endswith(".b3dm")), sorted("mesh/" + u for u in uris))

    def test_a_texture_name_with_spaces_plus_and_parentheses(self):
        self.check("mesh.obj", "My site (1)+final.mtl", "My site (1)+final.png")


if __name__ == "__main__":
    unittest.main()
