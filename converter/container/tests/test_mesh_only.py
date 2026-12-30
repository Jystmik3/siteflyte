import json
import os
import tempfile
import unittest
from unittest import mock

import _path  # noqa: F401
import convert
from convert import MESH_ONLY_FAILED, NO_FLIGHT_FOR_MESH, TOO_MANY_RETRIES, mesh_only_entry, validate

SITE, DIR = "demo", "20261201"
PREFIX = f"sites/{SITE}/{DIR}/"
JOB_ID = "mesh1" + "x" * 21
IN = f"sites/{SITE}/jobs/{JOB_ID}/in/"
STATUS = f"sites/{SITE}/jobs/{JOB_ID}/status.json"
OFFSET = [3100000.0, 1700000.0, 5280.0]


def job(attempt=1, **inputs):
    inputs = inputs or {"mesh": [IN + "mesh/mesh.obj", IN + "mesh/offset.xyz"]}
    return {"jobId": JOB_ID, "attempt": attempt, "site": SITE, "dir": DIR, "label": "",
            "inputs": inputs, "previousPacks": ["2dabc121", "3dabc121"]}


def flight(packs, layers=("ortho", "dsm", "pointcloud")):
    return {"dir": DIR, "date": "2026-12-01", "short": "Dec 1", "label": "After grading",
            "dsmRangeFt": [5270.0, 5310.0], "layers": list(layers), "packs": list(packs),
            "publishedAt": "2026-12-02T00:00:00Z", "jobId": "abc12" + "y" * 21}


def old_index(name, chunks):
    return json.dumps({"version": 1, "pack": name, "chunks": chunks, "files": {}}).encode()


class Gateway:
    """The bucket as a dict; every call is logged in order."""

    def __init__(self, objects):
        self.objects = dict(objects)
        self.log = []

    def get(self, key, path=None):
        self.log.append(("get", key))
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "wb") as f:
            f.write(self.objects[key])
        return path

    def get_json(self, key):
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

    def claim(self, body):
        """The portal's gate-only claim: `refuse` is raised instead, when set."""
        self.log.append(("claim", body))
        if getattr(self, "refuse", None):
            raise self.refuse
        return {"horizontal": None, "vertical": None, "grid": None}


def built_mesh(mesh_dir, out, work, *_):
    """Stands in for Obj2Tiles: a tileset and one tile."""
    target = os.path.join(out, "mesh")
    os.makedirs(target)
    files = []
    for name, body in (("offset.xyz", b"1 2 3"), ("root.b3dm", os.urandom(64)), ("tileset.json", b"{}")):
        with open(os.path.join(target, name), "wb") as f:
            f.write(body)
        files.append(("mesh/" + name, os.path.join(target, name)))
    return files, OFFSET


class ValidateTest(unittest.TestCase):
    def test_a_mesh_alone_is_a_job(self):
        validate(job())

    def test_no_orthomosaic_needs_a_mesh_and_nothing_else(self):
        for inputs in ({"dsm": IN + "dsm/dsm.tif"},
                       {"mesh": [IN + "mesh/mesh.obj"], "dsm": IN + "dsm/dsm.tif"},
                       {"mesh": [IN + "mesh/mesh.obj"], "pointcloud": IN + "pointcloud/c.laz"},
                       {"mesh": []}):
            with self.assertRaises(ValueError):
                validate(job(**inputs))

    def test_mesh_keys_stay_in_the_jobs_mesh_folder(self):
        with self.assertRaises(ValueError):
            validate(job(mesh=[f"sites/{SITE}/jobs/{'o' * 26}/in/mesh/mesh.obj"]))


class EntryTest(unittest.TestCase):
    def test_the_new_pack_goes_first_and_the_rest_of_the_flight_stays(self):
        e = mesh_only_entry(flight(["2dabc121", "3dabc121"]), OFFSET, "msmesh11")
        self.assertEqual(e["packs"], ["msmesh11", "2dabc121", "3dabc121"])
        self.assertEqual(e["layers"], ["ortho", "dsm", "pointcloud", "mesh"])
        self.assertEqual(e["meshOffset"], OFFSET)
        self.assertEqual((e["label"], e["dsmRangeFt"], e["jobId"]),
                         ("After grading", [5270.0, 5310.0], "abc12" + "y" * 21))
        self.assertNotEqual(e["publishedAt"], "2026-12-02T00:00:00Z")

    def test_an_earlier_mesh_pack_is_dropped(self):
        before = flight(["msolder1", "2dabc121", "3dabc121"], ("ortho", "mesh"))
        e = mesh_only_entry(before, OFFSET, "msmesh11")
        self.assertEqual(e["packs"], ["msmesh11", "2dabc121", "3dabc121"])
        self.assertEqual(e["layers"], ["ortho", "mesh"])
        self.assertEqual(before["packs"], ["msolder1", "2dabc121", "3dabc121"])


class RunTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        work = mock.patch.object(convert, "WORK", self.tmp.name)
        work.start()
        self.addCleanup(work.stop)
        self.sleeps = []
        self.inputs = {IN + "mesh/mesh.obj": b"v 0 0 0\n", IN + "mesh/offset.xyz": b"1 2 3"}

    def run_job(self, gw, mesh=built_mesh, attempt=1):
        with mock.patch.object(convert, "mesh", mesh):
            convert.run(job(attempt), gw=gw, sleep=self.sleeps.append)
        return json.loads(gw.objects[STATUS])

    def test_adds_the_mesh_to_a_live_flight(self):
        gw = Gateway({**self.inputs, PREFIX + "flight.json": json.dumps(flight(["2dabc121", "3dabc121"])).encode()})
        status = self.run_job(gw)

        self.assertEqual(status["state"], "done")
        self.assertEqual(status["steps"], {"check": "done", "ortho": "skipped", "dsm": "skipped",
                                           "pointcloud": "skipped", "mesh": "done", "publish": "done"})
        self.assertEqual(status["live"], ["2d", "3d"])
        written = json.loads(gw.objects[PREFIX + "flight.json"])
        self.assertEqual(written["packs"], ["msmesh11", "2dabc121", "3dabc121"])
        self.assertIn("mesh", written["layers"])
        self.assertEqual(written["meshOffset"], OFFSET)
        index = json.loads(gw.objects[PREFIX + "msmesh11.json"])
        self.assertEqual(sorted(index["files"]), ["mesh/offset.xyz", "mesh/root.b3dm", "mesh/tileset.json"])
        # The pack is whole before flight.json names it; nothing of the flight is deleted.
        puts = [k for op, k in gw.log if op == "put" and k.startswith(PREFIX)]
        self.assertEqual(puts[-1], PREFIX + "flight.json")
        deleted = [k for op, k in gw.log if op == "delete"]
        self.assertEqual(sorted(deleted), sorted(self.inputs))
        self.assertEqual(self.sleeps, [])

    def test_replaces_an_earlier_mesh_pack_after_the_grace(self):
        gw = Gateway({**self.inputs,
                      PREFIX + "flight.json": json.dumps(flight(["msolder1", "2dabc121"], ("ortho", "mesh"))).encode(),
                      PREFIX + "msolder1.json": old_index("msolder1", 1), PREFIX + "msolder1.000": b"x"})
        status = self.run_job(gw)
        self.assertEqual(status["state"], "done")
        self.assertEqual(json.loads(gw.objects[PREFIX + "flight.json"])["packs"], ["msmesh11", "2dabc121"])
        self.assertEqual(self.sleeps, [convert.GRACE_S])
        self.assertNotIn(PREFIX + "msolder1.json", gw.objects)
        self.assertNotIn(PREFIX + "msolder1.000", gw.objects)

    def test_no_flight_on_the_date_fails_and_keeps_the_upload(self):
        gw = Gateway(self.inputs)
        status = self.run_job(gw)
        self.assertEqual((status["state"], status["message"]), ("failed", NO_FLIGHT_FOR_MESH))
        self.assertEqual(status["steps"]["check"], "failed")
        self.assertTrue(all(k in gw.objects for k in self.inputs))
        self.assertNotIn(PREFIX + "flight.json", gw.objects)

    def test_a_mesh_that_doesnt_build_fails_the_job_and_leaves_the_flight(self):
        before = json.dumps(flight(["2dabc121", "3dabc121"])).encode()
        gw = Gateway({**self.inputs, PREFIX + "flight.json": before})
        status = self.run_job(gw, mesh=lambda *a: ([], None))
        self.assertEqual((status["state"], status["message"]), ("failed", MESH_ONLY_FAILED))
        self.assertEqual(status["steps"]["mesh"], "failed")
        self.assertEqual(gw.objects[PREFIX + "flight.json"], before)
        self.assertFalse([k for k in gw.objects if k.startswith(PREFIX + "ms")])
        self.assertTrue(all(k in gw.objects for k in self.inputs))

    def test_a_flight_deleted_during_the_build_leaves_no_pack_behind(self):
        gw = Gateway({**self.inputs, PREFIX + "flight.json": json.dumps(flight(["2dabc121"])).encode()})

        def build_then_delete(*a):
            del gw.objects[PREFIX + "flight.json"]
            return built_mesh(*a)

        status = self.run_job(gw, mesh=build_then_delete)
        self.assertEqual((status["state"], status["message"]), ("failed", NO_FLIGHT_FOR_MESH))
        self.assertFalse([k for k in gw.objects if k.startswith(PREFIX)])

    def test_the_portal_is_asked_with_a_gate_only_claim_right_before_flight_json(self):
        gw = Gateway({**self.inputs, PREFIX + "flight.json": json.dumps(flight(["2dabc121"])).encode()})
        self.run_job(gw)
        write = gw.log.index(("put", PREFIX + "flight.json"))
        self.assertEqual(gw.log[write - 1], ("claim", {"jobId": JOB_ID, "attempt": 1, "site": SITE,
                                                       "horizontal": None, "vertical": None, "grid": None}))
        self.assertEqual(len([e for e in gw.log if e[0] == "claim"]), 1)  # no old mesh pack: nothing to delete

    def test_the_portal_is_asked_again_before_an_earlier_mesh_pack_is_deleted(self):
        gw = Gateway({**self.inputs,
                      PREFIX + "flight.json": json.dumps(flight(["msolder1", "2dabc121"], ("ortho", "mesh"))).encode(),
                      PREFIX + "msolder1.json": old_index("msolder1", 1), PREFIX + "msolder1.000": b"x"})
        self.run_job(gw)
        first_delete = next(i for i, e in enumerate(gw.log) if e[0] == "delete" and e[1].startswith(PREFIX))
        self.assertEqual(gw.log[first_delete - 1][0], "claim")
        self.assertGreater(first_delete, gw.log.index(("put", PREFIX + "flight.json")))

    def test_a_canceled_job_or_closed_site_publishes_nothing_and_leaves_the_flight(self):
        before = {PREFIX + "flight.json": json.dumps(flight(["msolder1", "2dabc121"], ("ortho", "mesh"))).encode(),
                  PREFIX + "msolder1.json": old_index("msolder1", 1), PREFIX + "msolder1.000": b"x"}
        gw = Gateway({**self.inputs, **before})
        gw.refuse = convert.default_gateway.Refused(409, "No such conversion running")
        status = self.run_job(gw)
        self.assertEqual((status["state"], status["message"]), ("failed", convert.STOPPED))
        self.assertEqual({k: v for k, v in gw.objects.items() if k.startswith(PREFIX)}, before)
        self.assertEqual(self.sleeps, [])
        self.assertTrue(all(k in gw.objects for k in self.inputs))  # raw files stay

    def test_a_portal_that_cant_be_asked_publishes_nothing(self):
        before = json.dumps(flight(["2dabc121"])).encode()
        gw = Gateway({**self.inputs, PREFIX + "flight.json": before})
        gw.refuse = convert.default_gateway.Refused(400, "Not a claim")  # a portal without the gate-only claim
        status = self.run_job(gw)
        self.assertEqual((status["state"], status["message"]), ("failed", convert.CANT_CONFIRM))
        self.assertEqual({k: v for k, v in gw.objects.items() if k.startswith(PREFIX)}, {PREFIX + "flight.json": before})

    def test_a_pack_name_already_live_is_never_overwritten(self):
        gw = Gateway({**self.inputs, PREFIX + "flight.json": json.dumps(flight(["msmesh11", "2dabc121"])).encode()})
        status = self.run_job(gw, attempt=11)
        self.assertEqual((status["state"], status["message"]), ("failed", TOO_MANY_RETRIES))


if __name__ == "__main__":
    unittest.main()
