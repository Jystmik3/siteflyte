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


def built_mesh(mesh_dir, out, work, *_):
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
        self.assertEqual(gw.log[first_delete - 2], ("sleep", convert.GRACE_S))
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
        self.assertEqual((status["state"], status["message"]), ("failed", CANT_CONFIRM + convert.KEPT))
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


def fails(*a, **k):
    raise RuntimeError("untwine was killed")


class NewFlightTest(RunCase):
    """No flight on the date yet: the 2D goes live early, marked partial while the 3D builds."""

    def flight_writes(self, gw):
        """Every flight.json this run wrote, in order."""
        writes = []
        real_put = gw.put

        def put(key, data, content_type=None):
            real_put(key, data, content_type)
            if key == FLIGHT:
                writes.append(json.loads(data))
        gw.put = put
        return writes

    def test_2d_goes_live_partial_then_the_complete_flight_replaces_it(self):
        gw = Bucket()
        writes = self.flight_writes(gw)
        status = self.run_job(gw)
        self.assertEqual((status["state"], status["live"]), ("done", ["2d", "3d"]))
        self.assertEqual(len(writes), 2)
        self.assertEqual((writes[0]["packs"], writes[0]["layers"], writes[0].get("partial")),
                         (["2dabc121"], ["ortho", "dsm"], True))
        self.assertEqual((writes[1]["packs"], writes[1]["layers"]),
                         (["2dabc121", "3dabc121"], ["ortho", "dsm", "pointcloud"]))
        self.assertNotIn("partial", writes[1])
        self.assertNotIn("failed3d", writes[1])
        # The 2D was live before the point cloud was even started.
        self.assertLess(gw.log.index(("put", FLIGHT)), gw.log.index(("put", PREFIX + "3dabc121.000")))
        self.assertEqual(self.sleeps, [])
        self.assertFalse([k for op, k in gw.log if op == "delete" and k.startswith(PREFIX)])

    def test_a_flight_without_3d_is_written_once_and_never_partial(self):
        gw = Bucket()
        writes = self.flight_writes(gw)
        status = self.run_job(gw, job(ortho=IN + "ortho/o.tif", dsm=IN + "dsm/d.tif"))
        self.assertEqual((status["state"], status["live"]), ("done", ["2d"]))
        self.assertEqual(len(writes), 1)
        self.assertNotIn("partial", writes[0])

    def test_3d_that_fails_leaves_the_2d_live_and_says_failed3d(self):
        gw = Bucket()
        writes = self.flight_writes(gw)
        with mock.patch.object(convert, "cloud_to_copc", fails):
            status = self.run_job(gw)
        self.assertEqual(status["state"], "failed")
        self.assertEqual(status["message"], "The conversion failed at the pointcloud step. Retry it.")
        self.assertEqual(status["live"], ["2d"])
        self.assertEqual(len(writes), 2)
        self.assertNotIn("partial", writes[1])
        self.assertIs(writes[1]["failed3d"], True)
        self.assertEqual((writes[1]["packs"], writes[1]["layers"]), (["2dabc121"], ["ortho", "dsm"]))
        # The 2D pack is still there, and the failed3d write was asked for at the gate.
        self.assertEqual(gw.flight_objects(), ["2dabc121.000", "2dabc121.json", "flight.json"])
        last = max(i for i, e in enumerate(gw.log) if e == ("put", FLIGHT))
        self.assertEqual(gw.log[last - 1][0], "claim")
        self.assertIn(IN + "pointcloud/c.laz", gw.objects)  # raw files stay for Retry

    def test_a_failed_3d_upload_deletes_only_the_3d_pack(self):
        gw = Bucket()
        real_put = gw.put

        def put(key, data, content_type=None):
            if key == PREFIX + "3dabc121.json":
                raise RuntimeError("PUT failed after 5 tries")
            real_put(key, data, content_type)
        gw.put = put
        status = self.run_job(gw)
        self.assertEqual(status["state"], "failed")
        self.assertEqual(gw.flight_objects(), ["2dabc121.000", "2dabc121.json", "flight.json"])
        self.assertIs(gw.flight()["failed3d"], True)

    def test_stopped_while_3d_builds_writes_nothing_more_and_keeps_the_live_2d(self):
        # check, the 2D write, then refused.
        gw = Bucket(refuse=lambda n: refused_409() if n >= 2 else None)
        writes = self.flight_writes(gw)
        status = self.run_job(gw)
        self.assertEqual((status["state"], status["message"]), ("failed", STOPPED))
        self.assertEqual(len(writes), 1)
        self.assertEqual(gw.flight_objects(), ["2dabc121.000", "2dabc121.json", "flight.json"])

    def test_a_mesh_that_fails_leaves_a_new_flight_live_without_it(self):
        gw = Bucket()
        writes = self.flight_writes(gw)
        with mock.patch.object(convert, "mesh", lambda *a: ([], None)):
            status = self.run_job(gw, job(ortho=IN + "ortho/o.tif", mesh=[IN + "mesh/mesh.obj", IN + "mesh/offset.xyz"]))
        self.assertEqual((status["state"], status["warnings"]), ("done", [convert.MESH_FAILED]))
        self.assertEqual(status["steps"]["mesh"], "failed")
        self.assertEqual([w.get("partial") for w in writes], [True, None])
        self.assertEqual(writes[1]["packs"], ["2dabc121"])


class HeightsInFlightJsonTest(RunCase):
    HEIGHTS = {"datum": "none", "tagged": False, "unit": "ftUS", "toFt": 1, "displayFt": 1,
               "offsetFromPreviousFt": -55.0, "previousDir": "20261101", "suspect": True}

    def test_the_dsm_steps_heights_reach_every_flight_json_write(self):
        def dsm(path, out, reply, found, st, find_previous):
            self.assertTrue(callable(find_previous))
            return {**fake_dsm(path, out), "heights": dict(self.HEIGHTS)}
        gw = Bucket()
        with mock.patch.object(convert, "dsm", dsm):
            self.run_job(gw)
        written = gw.flight()
        self.assertEqual(written["heights"], self.HEIGHTS)
        self.assertEqual((written["dsmRangeFt"], written["dsmDisplayFt"]), ([5270.0, 5310.0], 1))  # kept

    def test_a_unit_mix_up_fails_before_anything_is_uploaded(self):
        def dsm(*a):
            raise convert.JobFailed(convert.UNIT_MIX)
        gw = Bucket()
        with mock.patch.object(convert, "dsm", dsm):
            status = self.run_job(gw)
        self.assertEqual((status["state"], status["message"]), ("failed", convert.UNIT_MIX))
        self.assertEqual(status["steps"]["dsm"], "failed")
        self.assertEqual(gw.flight_objects(), [])

    def test_a_point_cloud_with_no_system_gets_the_sites_and_a_warning(self):
        def check(gw, the_job, local):
            reply, found = fake_check(gw, the_job, local)
            found["pointcloud"].horizontal = None
            return reply, found
        given = []

        def copc(source, target, temp, a_srs=None):
            given.append(a_srs)
            fake_copc(source, target, temp)
        gw = Bucket()
        with mock.patch.object(convert, "check", check), mock.patch.object(convert, "cloud_to_copc", copc):
            status = self.run_job(gw)
        self.assertEqual(status["state"], "done")
        self.assertEqual(status["warnings"], [convert.NO_CLOUD_SYSTEM])
        self.assertEqual(given, [H["wkt"]])


class ReplacementTest(RunCase):
    """A flight is live on the date: nothing of the new one shows until all of it is built."""

    PREVIOUS = ["2dold001", "3dold001"]

    def test_one_complete_flight_json_then_the_old_packs_go_after_the_grace(self):
        gw = Bucket(old_flight())
        seen = []  # flight.json as the portal would serve it at every step
        real_put = gw.put

        def put(key, data, content_type=None):
            real_put(key, data, content_type)
            if key.startswith(PREFIX):
                seen.append(gw.flight()["packs"])
        gw.put = put
        status = self.run_job(gw, job(previous=self.PREVIOUS))
        self.assertEqual((status["state"], status["live"]), ("done", ["2d", "3d"]))
        # Old until the one write, then complete: never a 2D-only flight in between.
        self.assertEqual({tuple(p) for p in seen}, {tuple(self.PREVIOUS), ("2dabc121", "3dabc121")})
        self.assertEqual(len([e for e in gw.log if e == ("put", FLIGHT)]), 1)
        self.assertEqual(gw.log[gw.log.index(("put", FLIGHT)) - 2:gw.log.index(("put", FLIGHT))],
                         [("put", PREFIX + "3dabc121.json"), ("claim", 2)])
        written = gw.flight()
        self.assertEqual(written["layers"], ["ortho", "dsm", "pointcloud"])
        self.assertNotIn("partial", written)
        self.assertEqual(self.sleeps, [convert.GRACE_S])
        self.assertEqual(gw.flight_objects(), ["2dabc121.000", "2dabc121.json", "3dabc121.000", "3dabc121.json",
                                               "flight.json"])

    def test_the_status_shows_nothing_live_until_the_end(self):
        gw = Bucket(old_flight())
        lives = []
        real_put = gw.put

        def put(key, data, content_type=None):
            real_put(key, data, content_type)
            if key == STATUS:
                lives.append((json.loads(data)["live"], FLIGHT in gw.objects and gw.flight()["packs"]))
        gw.put = put
        self.run_job(gw, job(previous=self.PREVIOUS))
        for live, packs in lives:
            if packs == self.PREVIOUS:
                self.assertEqual(live, [])

    def test_a_3d_step_that_fails_leaves_the_old_flight_untouched(self):
        before = old_flight()
        gw = Bucket(before)
        with mock.patch.object(convert, "cloud_to_copc", fails):
            status = self.run_job(gw, job(previous=self.PREVIOUS))
        self.assertEqual(status["state"], "failed")
        self.assertEqual(status["message"], "The conversion failed at the pointcloud step. Retry it."
                                            " The flight already on this date was left as it was.")
        self.assertEqual({k: v for k, v in gw.objects.items() if k.startswith(PREFIX)}, before)
        self.assertNotIn(("put", FLIGHT), gw.log)
        self.assertEqual(self.sleeps, [])
        # Only this attempt's own 2D pack was deleted.
        self.assertEqual({k for op, k in gw.log if op == "delete"}, {PREFIX + "2dabc121.000", PREFIX + "2dabc121.json"})

    def test_a_mesh_that_fails_keeps_the_old_flight_and_its_mesh(self):
        before = old_flight()
        gw = Bucket(before)
        with mock.patch.object(convert, "mesh", lambda *a: ([], None)):
            status = self.run_job(gw, job(previous=self.PREVIOUS, ortho=IN + "ortho/o.tif",
                                          mesh=[IN + "mesh/mesh.obj", IN + "mesh/offset.xyz"]))
        self.assertEqual((status["state"], status["message"]), ("failed", convert.MESH_FAILED_KEPT))
        self.assertEqual({k: v for k, v in gw.objects.items() if k.startswith(PREFIX)}, before)

    def test_a_failure_in_the_last_upload_deletes_both_of_its_packs_and_nothing_else(self):
        before = old_flight()
        gw = Bucket(before)
        real_put = gw.put

        def put(key, data, content_type=None):
            if key == PREFIX + "3dabc121.json":
                raise RuntimeError("PUT failed after 5 tries")
            real_put(key, data, content_type)
        gw.put = put
        status = self.run_job(gw, job(previous=self.PREVIOUS))
        self.assertEqual(status["state"], "failed")
        self.assertEqual({k: v for k, v in gw.objects.items() if k.startswith(PREFIX)}, before)

    def test_a_flight_json_the_job_wasnt_told_about_still_counts_as_live(self):
        # previousPacks is from when the job was started; the date got a flight since.
        before = old_flight()
        gw = Bucket(before)
        with mock.patch.object(convert, "cloud_to_copc", fails):
            self.run_job(gw, job())
        self.assertEqual({k: v for k, v in gw.objects.items() if k.startswith(PREFIX)}, before)

    def test_a_retry_after_failed_3d_replaces_its_own_2d(self):
        gw = Bucket()
        with mock.patch.object(convert, "cloud_to_copc", fails):
            self.run_job(gw)
        self.assertIs(gw.flight()["failed3d"], True)
        self.sleeps.clear()
        status = self.run_job(gw, job(attempt=2, previous=["2dabc121"]))
        self.assertEqual(status["state"], "done")
        written = gw.flight()
        self.assertEqual(written["packs"], ["2dabc122", "3dabc122"])
        self.assertNotIn("failed3d", written)
        self.assertEqual(gw.flight_objects(), ["2dabc122.000", "2dabc122.json", "3dabc122.000", "3dabc122.json",
                                               "flight.json"])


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
