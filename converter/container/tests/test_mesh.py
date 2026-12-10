import json
import os
import tempfile
import unittest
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


if __name__ == "__main__":
    unittest.main()
