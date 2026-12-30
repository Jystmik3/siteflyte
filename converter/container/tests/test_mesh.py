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
from convert import IDENTITY, MESH_ARGS, MESH_LIGHTER, MESH_RETRY_TEXTURE, lighter, mesh, mesh_is_local

# What Obj2Tiles writes without --local: the mesh placed on the globe at the tool's default spot.
ON_GLOBE = [
    -0.15971367836948433, 0.9871633810781724, 0, 0,
    -0.7036627692186165, -0.11384596649119745, 0.7013542636423288, 0,
    0.6923512462307532, 0.11201586928643742, 0.7128128764765174, 0,
    4423440.518572955, 715670.7489476459, 4523682.777249486, 1,
]


def tileset(transform):
    root = {"boundingVolume": {"box": [0] * 12}, "content": {"uri": "root.b3dm"}}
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

            def fake_sh(args, log=None, timeout=None):
                calls.append(args)
                target = args[-1]
                os.makedirs(target)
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


class MeshRetryTest(unittest.TestCase):
    """A mesh too large for the container at full size is built again with lighter textures."""

    def run_mesh(self, outcomes, deadline=None, now=0.0):
        """outcomes: per Obj2Tiles call, "ok", "crash" (a non-zero exit), "empty" (no tileset) or "slow"."""
        with tempfile.TemporaryDirectory() as tmp:
            mesh_dir, out, work = (os.path.join(tmp, n) for n in ("mesh", "out", "work"))
            for d in (mesh_dir, out, work):
                os.makedirs(d)
            open(os.path.join(mesh_dir, "mesh.obj"), "w").close()
            with open(os.path.join(mesh_dir, "offset.xyz"), "w") as f:
                f.write("3180906.0 1613160.0 6243.0")
            calls, warnings, left = [], [], list(outcomes)

            def fake_sh(args, log=None, timeout=None):
                calls.append((args, timeout))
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

            with mock.patch.object(convert, "sh", fake_sh), mock.patch("traceback.print_exc"):
                files, _ = mesh(mesh_dir, out, work, warnings.append, deadline, clock=lambda: now)
            return [n for n, _ in files], calls, warnings

    def cap(self, args):
        return args[args.index("--max-texture-size") + 1]

    def test_lighter_sets_only_the_texture_cap(self):
        self.assertEqual(self.cap(lighter(MESH_ARGS)), str(MESH_RETRY_TEXTURE))
        self.assertEqual(self.cap(MESH_ARGS), "0")
        self.assertEqual(len(lighter(MESH_ARGS)), len(MESH_ARGS))

    def test_a_full_size_mesh_that_builds_is_not_retried(self):
        names, calls, warnings = self.run_mesh(["ok"])
        self.assertIn("mesh/tileset.json", names)
        self.assertEqual(len(calls), 1)
        self.assertEqual(warnings, [])

    def test_a_crash_is_built_again_with_lighter_textures(self):
        names, calls, warnings = self.run_mesh(["crash", "ok"])
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.cap(calls[0][0]), "0")
        self.assertEqual(self.cap(calls[1][0]), str(MESH_RETRY_TEXTURE))
        # The failed build's leftovers are cleared before the retry.
        self.assertNotIn("mesh/partial.b3dm", names)
        self.assertIn("mesh/tileset.json", names)
        self.assertEqual(warnings, [MESH_LIGHTER])

    def test_no_tileset_is_built_again(self):
        names, calls, warnings = self.run_mesh(["empty", "ok"])
        self.assertEqual(len(calls), 2)
        self.assertEqual(warnings, [MESH_LIGHTER])

    def test_a_retry_that_fails_too_fails_the_mesh_without_a_warning(self):
        names, calls, warnings = self.run_mesh(["crash", "crash"])
        self.assertEqual((names, len(calls), warnings), ([], 2, []))

    def test_a_timeout_is_not_retried(self):
        names, calls, warnings = self.run_mesh(["slow", "ok"])
        self.assertEqual((names, len(calls), warnings), ([], 1, []))

    def test_no_retry_when_the_run_is_nearly_out_of_time(self):
        names, calls, _ = self.run_mesh(["crash", "ok"], deadline=1000.0, now=1000.0 - 9 * 60)
        self.assertEqual((names, len(calls)), ([], 1))

    def test_the_retry_ends_before_the_run_does(self):
        _, calls, _ = self.run_mesh(["crash", "ok"], deadline=1000.0 + 20 * 60, now=1000.0)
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

    def test_a_texture_name_with_spaces_plus_and_parentheses(self):
        self.check("mesh.obj", "My site (1)+final.mtl", "My site (1)+final.png")


if __name__ == "__main__":
    unittest.main()
