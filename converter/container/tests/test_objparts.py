import json
import os
import tempfile
import unittest

import _path  # noqa: F401
from objparts import CantRead, count_triangles, join, plan, textures, write_parts
from test_mesh import write_two_materials


def triangles(path):
    """Every triangle as its material and its corners' own coordinates."""
    v, vt, found, material = [], [], [], None
    with open(path) as f:
        for line in f:
            word, *rest = line.split() or [""]
            if word == "v":
                v.append(tuple(map(float, rest)))
            elif word == "vt":
                vt.append(tuple(map(float, rest)))
            elif word == "usemtl":
                material = rest[0]
            elif word == "f":
                found.append((material, [(v[int(a) - 1], vt[int(b) - 1]) for a, b in (c.split("/")[:2] for c in rest)]))
    return found, len(v), len(vt)


class PartsTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        write_two_materials(self.dir)
        self.obj = os.path.join(self.dir, "mesh.obj")

    def path(self, name):
        return os.path.join(self.dir, name)

    def write(self, text):
        with open(self.obj, "w") as f:
            f.write(text)

    def test_materials_and_triangles_are_read(self):
        self.assertEqual(textures(self.path("mesh.mtl")), {"a": "a.jpg", "b": "b.jpg"})
        self.assertEqual(count_triangles(self.obj), {"a": 2, "b": 2})

    def test_one_part_keeps_every_triangle_and_merges_repeated_texture_points(self):
        write_parts(self.obj, [["a", "b"]], [self.path("all.obj")])
        before, after = triangles(self.obj), triangles(self.path("all.obj"))
        self.assertEqual(after[0], before[0])
        self.assertEqual((before[1:], after[1:]), ((8, 12), (8, 5)))

    def test_two_parts_hold_the_same_triangles_between_them(self):
        write_parts(self.obj, [["a"], ["b"]], [self.path("1.obj"), self.path("2.obj")])
        one, two = triangles(self.path("1.obj")), triangles(self.path("2.obj"))
        self.assertEqual(one[0] + two[0], triangles(self.obj)[0])
        self.assertEqual((one[1:], two[1:]), ((4, 4), (4, 4)))

    def test_no_texture_points_and_normals(self):
        self.write("v 0 0 0\nv 1 0 0\nv 1 1 0\nvn 0 0 1\nf 1//1 2//1 3//1\n")
        write_parts(self.obj, [[""]], [self.path("all.obj")])
        with open(self.path("all.obj")) as f:
            self.assertEqual(f.read().splitlines(), ["v 0 0 0", "v 1 0 0", "v 1 1 0", "f 1 2 3"])

    def test_what_it_cannot_read_is_refused(self):
        points = "v 0 0 0\nv 1 0 0\nv 1 1 0\n"
        for faces in ("f -3 -2 -1\n", "f 1 2 4\n", "f 1 2 3\nf\t1 2 3\n", "f 1 2 \\\n3\n",
                      "f 1 2 3\n  f 1 2 3\n", "\tusemtl a\nf 1 2 3\n"):
            self.write(points + faces)
            with self.assertRaises(CantRead, msg=faces):
                write_parts(self.obj, [[""]], [self.path("all.obj")])

    def test_a_byte_order_mark_is_refused_not_lost(self):
        with open(self.obj, "wb") as f:
            f.write(b"\xef\xbb\xbfmtllib mesh.mtl\nv 0 0 0\nv 1 0 0\nv 1 1 0\nf 1 2 3\n")
        with self.assertRaises(CantRead):
            write_parts(self.obj, [[""]], [self.path("all.obj")])

    def test_plan_keeps_parts_under_both_limits(self):
        tris = {"a": 3, "b": 3, "c": 3, "d": 9, "e": 1}
        self.assertEqual(plan(tris, {}, 6, 100), [["a", "b"], ["c"], ["d"], ["e"]])
        self.assertEqual(plan(tris, {"a": 60, "b": 60}, 100, 100), [["a"], ["b", "c", "d", "e"]])
        self.assertEqual(plan({}, {}, 1, 1), [])


class JoinTest(unittest.TestCase):
    def test_the_parts_become_one_tileset(self):
        with tempfile.TemporaryDirectory() as tmp:
            for name, x in (("p1", 0), ("p2", 10)):
                os.makedirs(os.path.join(tmp, name))
                box = {"box": [x, 0, 0, 1, 0, 0, 0, -2, 0, 0, 0, 3]}
                root = {"boundingVolume": box, "geometricError": 4 + x, "content": {"uri": "root.b3dm"},
                        "children": [{"boundingVolume": box, "geometricError": 0,
                                      "content": {"uri": "LOD-0/a.b3dm"}, "children": None}]}
                with open(os.path.join(tmp, name, "tileset.json"), "w") as f:
                    json.dump({"asset": {"version": "1.0"}, "geometricError": 4 + x, "root": root}, f)
            join(tmp, ["p1", "p2"])
            with open(os.path.join(tmp, "tileset.json")) as f:
                whole = json.load(f)
            self.assertEqual(whole["root"]["boundingVolume"]["box"], [5, 0, 0, 6, 0, 0, 0, 2, 0, 0, 0, 3])
            self.assertEqual((whole["asset"], whole["root"]["geometricError"]), ({"version": "1.0"}, 28))
            self.assertEqual([(c["content"]["uri"], c["children"][0]["content"]["uri"]) for c in whole["root"]["children"]],
                             [("p1/root.b3dm", "p1/LOD-0/a.b3dm"), ("p2/root.b3dm", "p2/LOD-0/a.b3dm")])
            self.assertEqual(os.listdir(os.path.join(tmp, "p1")), [])


if __name__ == "__main__":
    unittest.main()
