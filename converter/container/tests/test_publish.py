import json
import os
import tempfile
import unittest
from types import SimpleNamespace

import _path  # noqa: F401
import convert
from convert import JobFailed, base_entry, flight_vertical, pack_tag, publish
from packs import build_pack

PREFIX = "sites/demo/20261117/"


class FakeGateway:
    """Records every call in order; old pack indexes are served from `objects`."""

    def __init__(self, log, objects=None):
        self.log = log
        self.objects = objects or {}

    def get(self, key, path=None):
        self.log.append(("get", key))
        if key not in self.objects:
            raise KeyError(key)
        return self.objects[key]

    def get_json(self, key):
        self.log.append(("get", key))
        return json.loads(self.objects[key]) if key in self.objects else None

    def put(self, key, data, content_type=None):
        if not isinstance(data, (bytes, bytearray)):
            with open(data, "rb") as f:
                data = f.read()
        self.log.append(("put", key))
        self.objects[key] = bytes(data)

    def delete(self, key):
        self.log.append(("delete", key))
        self.objects.pop(key, None)


def old_index(name, chunks):
    return json.dumps({"version": 1, "pack": name, "chunks": chunks, "chunkSize": 16, "total": 16 * chunks, "files": {}}).encode()


class PublishTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        src = os.path.join(self.tmp.name, "ortho.cog.tif")
        with open(src, "wb") as f:
            f.write(os.urandom(40))
        self.out = os.path.join(self.tmp.name, "out")
        self.index = build_pack("2dabc121", [("ortho.cog.tif", src)], self.out, chunk=16, site="demo", dir="20261117")
        self.log = []

    def tearDown(self):
        self.tmp.cleanup()

    def entry(self, packs):
        return {"dir": "20261117", "layers": ["ortho"], "packs": packs, "jobId": "abc12" + "x" * 21}

    def test_replacement_writes_pack_then_flight_json_then_deletes_old_after_grace(self):
        gw = FakeGateway(self.log, {PREFIX + "2d.json": old_index("2d", 2), PREFIX + "3d.json": old_index("3d", 1)})
        publish(gw, "demo", "20261117", self.entry(["2dabc121"]), [(self.index, self.out)], ["2d", "3d"],
                sleep=lambda s: self.log.append(("sleep", s)))

        flight = self.log.index(("put", PREFIX + "flight.json"))
        puts_before = {k for op, k in self.log[:flight] if op == "put"}
        self.assertEqual(puts_before, {PREFIX + "2dabc121.000", PREFIX + "2dabc121.001",
                                       PREFIX + "2dabc121.002", PREFIX + "2dabc121.json"})
        # Chunks before the index that points at them.
        self.assertLess(self.log.index(("put", PREFIX + "2dabc121.002")), self.log.index(("put", PREFIX + "2dabc121.json")))

        sleep = self.log.index(("sleep", 120))
        self.assertGreater(sleep, flight)
        deletes = [(i, k) for i, (op, k) in enumerate(self.log) if op == "delete"]
        self.assertEqual({k for _, k in deletes}, {PREFIX + "2d.000", PREFIX + "2d.001", PREFIX + "2d.json",
                                                   PREFIX + "3d.000", PREFIX + "3d.json"})
        self.assertTrue(all(i > sleep for i, _ in deletes))
        # A pack's index goes last, so a cut-off delete can be finished from it.
        self.assertGreater(self.log.index(("delete", PREFIX + "2d.json")), self.log.index(("delete", PREFIX + "2d.001")))

        written = json.loads(gw.objects[PREFIX + "flight.json"])
        self.assertEqual(written["packs"], ["2dabc121"])

    def test_new_flight_neither_waits_nor_deletes(self):
        gw = FakeGateway(self.log)
        publish(gw, "demo", "20261117", self.entry(["2dabc121"]), [(self.index, self.out)], [],
                sleep=lambda s: self.log.append(("sleep", s)))
        self.assertFalse([e for e in self.log if e[0] in ("sleep", "delete")])
        self.assertEqual(self.log[-1], ("put", PREFIX + "flight.json"))

    def test_keeps_packs_the_new_flight_json_still_names(self):
        gw = FakeGateway(self.log, {PREFIX + "2dabc111.json": old_index("2dabc111", 1)})
        publish(gw, "demo", "20261117", self.entry(["2dabc121"]), [(self.index, self.out)], ["2dabc111", "2dabc121"],
                sleep=lambda s: self.log.append(("sleep", s)))
        deleted = {k for op, k in self.log if op == "delete"}
        self.assertEqual(deleted, {PREFIX + "2dabc111.000", PREFIX + "2dabc111.json"})

    def test_missing_old_index_deletes_nothing_else(self):
        gw = FakeGateway(self.log)
        publish(gw, "demo", "20261117", self.entry(["2dabc121"]), [(self.index, self.out)], ["2d"],
                sleep=lambda s: self.log.append(("sleep", s)))
        self.assertEqual([k for op, k in self.log if op == "delete"], [PREFIX + "2d.json"])


class EntryTest(unittest.TestCase):
    def test_pack_tag(self):
        self.assertEqual(pack_tag("abc12defghijklmnopqrstuvwx", 1), "abc121")
        self.assertEqual(pack_tag("abc12defghijklmnopqrstuvwx", 12), "abc122")

    def test_base_entry_default_label(self):
        e = base_entry({"jobId": "j" * 26, "dir": "20261117", "label": ""})
        self.assertEqual((e["dir"], e["date"], e["short"], e["label"], e["jobId"]),
                         ("20261117", "2026-11-17", "Nov 17", "Nov 17, 2026 flight", "j" * 26))
        self.assertEqual(base_entry({"jobId": "j" * 26, "dir": "20260305", "label": "Pour day"})["label"], "Pour day")
        self.assertEqual(base_entry({"jobId": "j" * 26, "dir": "20260305", "label": ""})["short"], "Mar 5")


NAVD88 = {"datum": "EPSG:6360", "name": "NAVD88 height (ftUS)", "unit": "ftUS"}
H = {"code": "EPSG:6428", "name": "NAD83(2011) / Colorado Central (ftUS)", "unit": "ftUS"}


def file(horizontal=H, vertical=None):
    return SimpleNamespace(horizontal=horizontal, vertical=vertical)


class FlightVerticalTest(unittest.TestCase):
    def test_dsm_without_heights_system_and_laz_in_navd88_disagree(self):
        with self.assertRaises(JobFailed) as e:
            flight_vertical({"ortho": file(), "dsm": file(), "pointcloud": file(vertical=NAVD88)})
        self.assertIn("different height systems", str(e.exception))
        with self.assertRaises(JobFailed):
            flight_vertical({"ortho": file(), "dsm": file(vertical=NAVD88), "pointcloud": file()})

    def test_matching_heights(self):
        both = {"ortho": file(), "dsm": file(vertical=NAVD88), "pointcloud": file(vertical=NAVD88)}
        self.assertEqual(flight_vertical(both), NAVD88)
        none = flight_vertical({"ortho": file(), "dsm": file(), "pointcloud": file()})
        self.assertEqual(none, {"datum": "none", "name": "", "unit": None})

    def test_laz_with_no_system_is_left_out(self):
        self.assertEqual(flight_vertical({"ortho": file(), "dsm": file(vertical=NAVD88),
                                          "pointcloud": file(horizontal=None)}), NAVD88)
        self.assertIsNone(flight_vertical({"ortho": file(), "pointcloud": file(horizontal=None)}))

    def test_no_heights_uploaded(self):
        self.assertIsNone(flight_vertical({"ortho": file(vertical=NAVD88)}))


class RetryLimitTest(unittest.TestCase):
    def test_reused_pack_name_fails_before_anything_is_uploaded(self):
        log = []
        gw = FakeGateway(log)
        job = {"jobId": "abc12" + "d" * 21, "attempt": 11, "site": "demo", "dir": "20261117", "label": "",
               "inputs": {"ortho": f"sites/demo/jobs/abc12{'d' * 21}/in/ortho/o.tiff"},
               "previousPacks": ["2dabc121"]}
        with tempfile.TemporaryDirectory() as tmp:
            old, convert.WORK = convert.WORK, tmp
            try:
                convert.run(job, gw=gw, sleep=lambda s: log.append(("sleep", s)))
            finally:
                convert.WORK = old
        self.assertEqual({op for op, _ in log}, {"put"})
        self.assertEqual({k for _, k in log}, {f"sites/demo/jobs/abc12{'d' * 21}/status.json"})
        status = json.loads(gw.objects[f"sites/demo/jobs/abc12{'d' * 21}/status.json"])
        self.assertEqual(status["state"], "failed")
        self.assertEqual(status["message"],
                         "This upload has been retried too many times. Cancel it and upload the flight again.")


if __name__ == "__main__":
    unittest.main()
