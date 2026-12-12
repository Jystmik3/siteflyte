"""Pure tests of a whole run(): what goes live, when the portal is asked, and what a stopped or
failed attempt leaves behind. GDAL, PDAL and Obj2Tiles are faked; the bucket is a dict."""
import json
import os
import tempfile
import types
import unittest
from unittest import mock

import _path  # noqa: F401
import convert
from convert import CANT_CONFIRM, STOPPED

SITE, DIR = "demo", "20261201"
PREFIX = f"sites/{SITE}/{DIR}/"
JOB_ID = "abc12" + "x" * 21
IN = f"sites/{SITE}/jobs/{JOB_ID}/in/"
STATUS = f"sites/{SITE}/jobs/{JOB_ID}/status.json"
FLIGHT = PREFIX + "flight.json"
H = {"code": "EPSG:6428", "name": "NAD83(2011) / Colorado Central (ftUS)", "wkt": "PROJCRS[]",
     "proj4": "+proj=lcc", "unit": "ftUS"}


def job(attempt=1, previous=(), **inputs):
    inputs = inputs or {"ortho": IN + "ortho/o.tif", "dsm": IN + "dsm/d.tif", "pointcloud": IN + "pointcloud/c.laz"}
    return {"jobId": JOB_ID, "attempt": attempt, "site": SITE, "dir": DIR, "label": "",
            "inputs": inputs, "previousPacks": list(previous)}


def old_index(name, chunks):
    return json.dumps({"version": 1, "pack": name, "chunks": chunks, "files": {}}).encode()


def old_flight(packs=("2dold001", "3dold001")):
    """A flight already live on the date, with its packs' objects."""
    objects = {FLIGHT: json.dumps({"dir": DIR, "layers": ["ortho", "dsm", "pointcloud"], "packs": list(packs),
                                   "jobId": "old00" + "y" * 21}).encode()}
    for p in packs:
        objects[PREFIX + p + ".json"] = old_index(p, 1)
        objects[PREFIX + p + ".000"] = b"old"
    return objects


class Bucket:
    """The bucket as a dict and the portal's claim; every call is logged in order.
    `refuse`: called with the number of claims so far, returns an exception to raise or None."""

    def __init__(self, objects=None, refuse=lambda n: None):
        self.objects = {IN + "ortho/o.tif": b"o", IN + "dsm/d.tif": b"d", IN + "pointcloud/c.laz": b"c",
                        IN + "mesh/mesh.obj": b"v", IN + "mesh/offset.xyz": b"1 2 3", **(objects or {})}
        self.log = []
        self.claims = []
        self.refuse = refuse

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
        error = self.refuse(len(self.claims))
        self.claims.append(body)
        self.log.append(("claim", len(self.claims)))
        if error:
            raise error
        return {"horizontal": H, "vertical": None, "grid": None}

    def flight(self):
        return json.loads(self.objects[FLIGHT]) if FLIGHT in self.objects else None

    def status(self):
        return json.loads(self.objects[STATUS])

    def flight_objects(self):
        return sorted(k[len(PREFIX):] for k in self.objects if k.startswith(PREFIX))


def refused_409():
    return convert.default_gateway.Refused(409, "No such conversion running")


def fake_check(gw, job, local):
    """check() without GDAL: one claim (the site's system), every file in it."""
    reply = gw.claim({"jobId": job["jobId"], "attempt": job["attempt"], "site": job["site"],
                      "horizontal": H, "vertical": None, "grid": None})
    found = {role: types.SimpleNamespace(horizontal=H, vertical=None, wkt="PROJCRS[]") for role in local}
    return reply, found


def fake_sh(args, log=None, timeout=None):
    """gdal_translate: writes its last argument."""
    with open(args[-1], "wb") as f:
        f.write(os.urandom(32))


def fake_dsm(path, out, *rest):
    for name in ("dsm_native.cog.tif", "dsm.cog.tif"):
        with open(os.path.join(out, name), "wb") as f:
            f.write(os.urandom(32))
    return {"dsmRangeFt": [5270.0, 5310.0], "dsmDisplayFt": 1}


def fake_copc(source, target, temp, a_srs=None):
    with open(target, "wb") as f:
        f.write(os.urandom(64))


def built_mesh(mesh_dir, out, work):
    target = os.path.join(out, "mesh")
    os.makedirs(target)
    files = []
    for name in ("offset.xyz", "tileset.json"):
        with open(os.path.join(target, name), "wb") as f:
            f.write(b"{}")
        files.append(("mesh/" + name, os.path.join(target, name)))
    return files, [1.0, 2.0, 3.0]


class RunCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.sleeps = []
        for name, fake in (("WORK", self.tmp.name), ("check", fake_check), ("sh", fake_sh), ("dsm", fake_dsm),
                           ("cloud_to_copc", fake_copc), ("mesh", built_mesh)):
            patcher = mock.patch.object(convert, name, fake)
            patcher.start()
            self.addCleanup(patcher.stop)
        quiet = mock.patch("traceback.print_exc")
        quiet.start()
        self.addCleanup(quiet.stop)

    def run_job(self, gw, the_job=None):
        convert.run(the_job or job(), gw=gw, sleep=lambda s: (self.sleeps.append(s), gw.log.append(("sleep", s))))
        return gw.status()

    def before(self, gw, entry):
        """The log entry right before `entry` (its first occurrence)."""
        return gw.log[gw.log.index(entry) - 1]


class PublishGateTest(RunCase):
    def test_the_portal_is_asked_right_before_every_flight_json_write(self):
        gw = Bucket()
        status = self.run_job(gw)
        self.assertEqual(status["state"], "done")
        writes = [i for i, e in enumerate(gw.log) if e == ("put", FLIGHT)]
        self.assertTrue(writes)
        for i in writes:
            self.assertEqual(gw.log[i - 1][0], "claim")
        # check()'s claim, then one for each write.
        self.assertEqual(len(gw.claims), 1 + len(writes))
        for body in gw.claims[1:]:  # the gate claims nothing: no heights, no grid
            self.assertEqual((body["jobId"], body["attempt"], body["site"]), (JOB_ID, 1, SITE))
            self.assertEqual((body["horizontal"], body["vertical"], body["grid"]), (H, None, None))

    def test_the_portal_is_asked_after_the_wait_right_before_old_packs_are_deleted(self):
        gw = Bucket(old_flight())
        status = self.run_job(gw, job(previous=["2dold001", "3dold001"]))
        self.assertEqual(status["state"], "done")
        first_delete = next(i for i, e in enumerate(gw.log) if e[0] == "delete" and e[1].startswith(PREFIX))
        self.assertEqual(gw.log[first_delete - 1][0], "claim")
        self.assertEqual(gw.log[first_delete - 2][0], "sleep")
        self.assertGreater(first_delete, max(i for i, e in enumerate(gw.log) if e == ("put", FLIGHT)))
        self.assertEqual(gw.flight_objects(), ["2dabc121.000", "2dabc121.json", "3dabc121.000", "3dabc121.json",
                                               "flight.json"])

    def test_a_conversion_stopped_before_its_first_publish_writes_nothing_live(self):
        before = old_flight()
        gw = Bucket(before, refuse=lambda n: refused_409() if n >= 1 else None)
        status = self.run_job(gw, job(previous=["2dold001", "3dold001"]))
        self.assertEqual((status["state"], status["message"]), ("failed", STOPPED))
        # The old flight is as it was, and the packs this attempt uploaded are gone again.
        self.assertEqual({k: v for k, v in gw.objects.items() if k.startswith(PREFIX)}, before)
        self.assertEqual(self.sleeps, [])
        deleted = {k for op, k in gw.log if op == "delete"}
        self.assertTrue(deleted)
        self.assertTrue(all(k.startswith((PREFIX + "2dabc121", PREFIX + "3dabc121")) for k in deleted))
        # The raw files stay.
        self.assertIn(IN + "ortho/o.tif", gw.objects)

    def test_a_portal_that_cant_be_reached_publishes_nothing(self):
        before = old_flight()
        gw = Bucket(before, refuse=lambda n: RuntimeError("POST claim failed after 5 tries") if n >= 1 else None)
        status = self.run_job(gw, job(previous=["2dold001", "3dold001"]))
        self.assertEqual((status["state"], status["message"]), ("failed", CANT_CONFIRM))
        self.assertEqual({k: v for k, v in gw.objects.items() if k.startswith(PREFIX)}, before)

    def test_a_refusal_that_isnt_409_also_publishes_nothing(self):
        gw = Bucket(refuse=lambda n: convert.default_gateway.Refused(403, "Not this job's claim") if n >= 1 else None)
        status = self.run_job(gw)
        self.assertEqual((status["state"], status["message"]), ("failed", CANT_CONFIRM))
        self.assertEqual(gw.flight_objects(), [])

    def test_stopped_between_publish_and_clean_up_deletes_no_old_pack(self):
        # Refused only at the retire gate: the last claim of the run.
        probe = Bucket(old_flight())
        self.run_job(probe, job(previous=["2dold001", "3dold001"]))
        last = len(probe.claims) - 1
        self.sleeps.clear()

        gw = Bucket(old_flight(), refuse=lambda n: refused_409() if n >= last else None)
        status = self.run_job(gw, job(previous=["2dold001", "3dold001"]))
        self.assertEqual((status["state"], status["message"]), ("failed", STOPPED))
        self.assertFalse([k for op, k in gw.log if op == "delete"])
        for name in ("2dold001.json", "2dold001.000", "3dold001.json", "3dold001.000"):
            self.assertIn(name, gw.flight_objects())

    def test_a_stopped_attempt_leaves_a_newer_attempts_status_alone(self):
        gw = Bucket(refuse=lambda n: refused_409() if n >= 1 else None)
        newer = {"jobId": JOB_ID, "attempt": 2, "state": "running"}
        real_put = gw.put

        def put(key, data, content_type=None):  # attempt 2 starts while attempt 1 uploads its pack
            real_put(key, data, content_type)
            if key.endswith("2dabc121.json"):
                gw.objects[STATUS] = json.dumps(newer).encode()
        gw.put = put
        self.run_job(gw)
        self.assertEqual(gw.status(), newer)
        self.assertEqual(gw.flight_objects(), [])


class MeshOnlyGateTest(RunCase):
    def test_a_newer_attempt_stops_a_mesh_only_job_before_it_publishes(self):
        live = json.dumps({"dir": DIR, "layers": ["ortho"], "packs": ["2dold001"], "jobId": "o" * 26}).encode()
        gw = Bucket({FLIGHT: live})
        newer = {"jobId": JOB_ID, "attempt": 2, "state": "running"}

        def mesh_then_retry(*a):
            gw.objects[STATUS] = json.dumps(newer).encode()
            return built_mesh(*a)

        with mock.patch.object(convert, "mesh", mesh_then_retry):
            self.run_job(gw, job(mesh=[IN + "mesh/mesh.obj", IN + "mesh/offset.xyz"]))
        self.assertEqual(gw.objects[FLIGHT], live)
        self.assertEqual(gw.flight_objects(), ["flight.json"])
        self.assertEqual(gw.status(), newer)


if __name__ == "__main__":
    unittest.main()
