import json
import os
import tempfile
import unittest

import _path  # noqa: F401
from packs import build_pack


class BuildPackTest(unittest.TestCase):
    def test_index_and_chunks_match_publish_flight(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = os.path.join(tmp, "src")
            out = os.path.join(tmp, "out")
            os.makedirs(src)
            data = {"a.bin": os.urandom(10), "empty.bin": b"", "mesh/c.bin": os.urandom(30)}
            files = []
            for rel, content in data.items():
                path = os.path.join(src, *rel.split("/"))
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with open(path, "wb") as f:
                    f.write(content)
                files.append((rel, path))

            index = build_pack("2dabc121", files, out, chunk=16, site="demo", dir="20261117")

            self.assertEqual(index["version"], 1)
            self.assertEqual(index["site"], "demo")
            self.assertEqual(index["dir"], "20261117")
            self.assertEqual(index["pack"], "2dabc121")
            self.assertEqual(index["chunkSize"], 16)
            self.assertEqual(index["total"], 40)
            self.assertEqual(index["chunks"], 3)
            self.assertEqual(index["files"], {"a.bin": [0, 10], "empty.bin": [10, 0], "mesh/c.bin": [10, 30]})
            self.assertTrue(index["packedAt"].endswith("Z"))

            names = sorted(n for n in os.listdir(out) if not n.endswith(".json"))
            self.assertEqual(names, ["2dabc121.000", "2dabc121.001", "2dabc121.002"])
            joined = b""
            for n in names:
                with open(os.path.join(out, n), "rb") as f:
                    joined += f.read()
            self.assertEqual(joined, b"".join(data.values()))
            self.assertEqual([os.path.getsize(os.path.join(out, n)) for n in names], [16, 16, 8])
            with open(os.path.join(out, "2dabc121.json")) as f:
                self.assertEqual(json.load(f), index)

    def test_empty_pack_has_one_empty_chunk(self):
        with tempfile.TemporaryDirectory() as tmp:
            index = build_pack("3dabc121", [], tmp, chunk=16, site="demo", dir="20261117")
            self.assertEqual((index["total"], index["chunks"]), (0, 1))
            self.assertEqual(os.path.getsize(os.path.join(tmp, "3dabc121.000")), 0)


if __name__ == "__main__":
    unittest.main()
