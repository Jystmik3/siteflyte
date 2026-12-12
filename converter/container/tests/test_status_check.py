"""Pure tests: the status heartbeat and check()'s second claim (crsinfo faked, no GDAL)."""
import json
import sys
import threading
import types
import unittest
from unittest import mock

import _path  # noqa: F401
import convert
from convert import JobFailed, Status, check, size_check

JOB = {"jobId": "a" * 26, "attempt": 1, "site": "demo", "dir": "20261117"}


class StatusGateway:
    def __init__(self):
        self.puts = []
        self.lock = threading.Lock()

    def put(self, key, data, content_type=None):
        with self.lock:
            self.puts.append(json.loads(data))


class Clock:
    def __init__(self):
        self.n = 0

    def __call__(self):
        self.n += 1
        return f"t{self.n}"


class HeartbeatTest(unittest.TestCase):
    def test_rewrites_updated_at_while_running(self):
        gw = StatusGateway()
        st = Status(gw, JOB, now=Clock())
        st.step("mesh", "running")
        st.start_heartbeat(interval=0.01)
        try:
            for _ in range(200):
                if len(gw.puts) >= 4:
                    break
                threading.Event().wait(0.01)
        finally:
            st.finish("done")
        self.assertGreaterEqual(len(gw.puts), 4)
        beats = gw.puts[1:-1]
        self.assertTrue(all(p["state"] == "running" and p["steps"]["mesh"] == "running" for p in beats))
        stamps = [p["updatedAt"] for p in gw.puts]
        self.assertEqual(len(set(stamps)), len(stamps))  # every write a new updatedAt

    def test_finish_stops_it_and_is_the_last_write(self):
        gw = StatusGateway()
        st = Status(gw, JOB, now=Clock())
        st.start_heartbeat(interval=0.01)
        threading.Event().wait(0.05)
        st.finish("failed", "x")
        count = len(gw.puts)
        threading.Event().wait(0.05)
        self.assertEqual(len(gw.puts), count)
        self.assertEqual(gw.puts[-1]["state"], "failed")
        self.assertFalse(st._beat.is_alive())

    def test_no_beat_before_the_interval(self):
        gw = StatusGateway()
        st = Status(gw, JOB, now=Clock())
        st.start_heartbeat(interval=60)
        st.finish("done")
        self.assertEqual(len(gw.puts), 1)

    def test_a_failed_write_doesnt_stop_it(self):
        class Flaky(StatusGateway):
            def put(self, key, data, content_type=None):
                if not self.puts and not getattr(self, "failed", False):
                    self.failed = True
                    raise OSError("network")
                super().put(key, data, content_type)
        gw = Flaky()
        st = Status(gw, JOB, now=Clock())
        st.start_heartbeat(interval=0.01)
        for _ in range(200):
            if gw.puts:
                break
            threading.Event().wait(0.01)
        st.finish("done")
        self.assertTrue(gw.failed)
        self.assertGreaterEqual(len(gw.puts), 2)

    def test_stops_beating_past_the_portals_run_limit(self):
        # A run the portal failed at 75 min may be retried; the new attempt writes the same
        # status.json, so the old run's heartbeat must not keep overwriting it.
        gw = StatusGateway()
        st = Status(gw, JOB, now=Clock())
        t = [0.0]
        st.start_heartbeat(interval=0.01, max_run=100, clock=lambda: t[0])
        for _ in range(200):
            if gw.puts:
                break
            threading.Event().wait(0.01)
        t[0] = 101.0
        st._beat.join(timeout=2)
        self.assertFalse(st._beat.is_alive())
        count = len(gw.puts)
        threading.Event().wait(0.05)
        self.assertEqual(len(gw.puts), count)
        st.finish("failed", "x")


class SupersededTest(unittest.TestCase):
    """Every attempt of a job writes the same status.json: an old attempt yields to a newer one."""

    class Shared(StatusGateway):
        def __init__(self):
            super().__init__()
            self.current = None

        def get_json(self, key):
            return self.current

        def put(self, key, data, content_type=None):
            super().put(key, data, content_type)
            self.current = json.loads(data)

    def test_writes_while_the_status_is_its_own(self):
        gw = self.Shared()
        st = Status(gw, JOB, now=Clock())
        st.step("check", "running")
        st.step("check", "done")
        self.assertEqual(len(gw.puts), 2)
        self.assertFalse(st.superseded())

    def test_never_writes_over_a_newer_attempt(self):
        gw = self.Shared()
        st = Status(gw, JOB, now=Clock())
        st.step("check", "running")
        newer = {"jobId": JOB["jobId"], "attempt": 2, "state": "running"}
        gw.current = newer
        st.step("check", "done")
        st.warn("w")
        st.finish("failed", "x")
        self.assertEqual(len(gw.puts), 1)
        self.assertEqual(gw.current, newer)
        self.assertTrue(st.superseded())

    def test_an_older_or_unreadable_status_is_written_over(self):
        gw = self.Shared()
        st = Status(gw, {**JOB, "attempt": 2}, now=Clock())
        gw.current = {"attempt": 1, "state": "failed"}
        st.step("check", "running")
        gw.current = "not a status"
        st.step("check", "done")
        self.assertEqual(len(gw.puts), 2)


# ---------- check(): the custom-system height lock

# A footprint in EPSG:3857 (any box: the tests only look at whether a grid is there).
FOOTPRINT = [-11688000.0, 4826000.0, -11687000.0, 4827000.0]
SITE_WKT = 'PROJCRS["custom",BASEGEOGCRS["NAD83"]]'
FLIGHT_WKT = 'PROJCRS["custom" , BASEGEOGCRS["NAD83"]]'  # the same system, other text
NAVD88 = {"datum": "EPSG:5103", "name": "NAVD88 height (ftUS)", "unit": "ftUS"}


def horizontal(wkt):
    return {"code": "custom", "name": "Custom", "wkt": wkt, "proj4": "+proj=tmerc", "unit": "ftUS"}


def fake_crsinfo():
    m = types.ModuleType("crsinfo")

    class Unsupported(Exception):
        pass

    def detect(path):
        return types.SimpleNamespace(wkt=FLIGHT_WKT, horizontal=horizontal(FLIGHT_WKT), vertical=NAVD88,
                                     geographic=False)

    m.UnsupportedUnit = Unsupported
    m.detect = detect
    m.same_horizontal = lambda a, b: a.replace(" ", "") == b.replace(" ", "")  # IsSame, faked
    m.describe_mismatch = lambda a, b, kind: f"{kind} mismatch"
    m.footprint_3857 = lambda path: FOOTPRINT
    m.size_of = lambda path: ("pixels", 1000, 1000)
    return m


class PortalClaims:
    """converter.ts claim rules: horizontal fills an empty site; heights and grid fill empty
    columns only when the site had no horizontal or it is identical (code and WKT)."""

    def __init__(self, site):
        self.site = site
        self.claims = []

    def claim(self, body):
        self.claims.append(json.loads(json.dumps(body)))
        s, h = self.site, body["horizontal"]
        same = s["horizontal"] is None or (s["horizontal"]["code"], s["horizontal"]["wkt"]) == (h["code"], h["wkt"])
        if s["horizontal"] is None:
            s["horizontal"] = dict(h)
        if same and s["vertical"] is None and body["vertical"]:
            s["vertical"] = dict(body["vertical"])
        if same and s["grid"] is None and body["grid"]:
            s["grid"] = list(body["grid"])
        return json.loads(json.dumps(s))


class CheckClaimTest(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(sys.modules, {"crsinfo": fake_crsinfo()})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.local = {"ortho": "o.tif", "dsm": "d.tif"}

    def test_ortho_only_site_then_a_custom_wkt_flight_locks_heights(self):
        # An ortho-only flight claimed the horizontal (same system, other WKT text).
        gw = PortalClaims({"horizontal": horizontal(SITE_WKT), "vertical": None, "grid": None})
        reply, _ = check(gw, JOB, self.local)
        self.assertEqual(len(gw.claims), 2)
        self.assertEqual(gw.claims[1]["horizontal"]["wkt"], SITE_WKT)  # the site's, copied exactly
        self.assertEqual(gw.claims[1]["horizontal"]["code"], "custom")
        self.assertEqual(reply["vertical"], NAVD88)
        self.assertIsNotNone(reply["grid"])
        self.assertEqual(gw.site["horizontal"]["wkt"], SITE_WKT)  # never overwritten

    def test_second_reply_gets_the_vertical_check(self):
        gw = PortalClaims({"horizontal": horizontal(SITE_WKT), "vertical": None, "grid": None})
        orig = gw.claim

        def racing(body):  # another flight locked other heights between the two claims
            if len(gw.claims) == 1:
                gw.site["vertical"] = {"datum": "none", "name": "", "unit": None}
            return orig(body)
        gw.claim = racing
        with self.assertRaises(JobFailed):
            check(gw, JOB, self.local)

    def test_one_claim_when_the_horizontal_is_identical(self):
        gw = PortalClaims({"horizontal": None, "vertical": None, "grid": None})
        reply, _ = check(gw, JOB, self.local)
        self.assertEqual(len(gw.claims), 1)
        self.assertEqual(reply["vertical"], NAVD88)

    def test_one_claim_when_the_site_has_its_heights(self):
        gw = PortalClaims({"horizontal": horizontal(SITE_WKT), "vertical": dict(NAVD88), "grid": [1, 2, 3, 4]})
        check(gw, JOB, self.local)
        self.assertEqual(len(gw.claims), 1)

    def test_a_failing_second_claim_keeps_the_first_reply(self):
        gw = PortalClaims({"horizontal": horizontal(SITE_WKT), "vertical": None, "grid": None})
        orig = gw.claim

        def flaky(body):
            if gw.claims:
                gw.claims.append(body)
                raise convert.default_gateway.Refused(400, "Not a claim")
            return orig(body)
        gw.claim = flaky
        reply, _ = check(gw, JOB, self.local)
        self.assertIsNone(reply["vertical"])



# ---------- audit E-04 / E-05: sizes and the reply's WKT

class SizeCheckTest(unittest.TestCase):
    def test_real_flights_pass(self):
        size_check("ortho", ("pixels", 42_000, 42_000))      # 100 acres at 1.5 cm
        size_check("dsm", ("pixels", 135_000, 135_000))      # 1,000 acres at 1.5 cm
        size_check("pointcloud", ("points", 1_000_000_000))
        size_check("ortho", ("pixels", 600_000, 20_000))     # a 5-mile corridor at 1.5 cm

    def test_huge_sizes_are_refused(self):
        with self.assertRaises(JobFailed):
            size_check("ortho", ("pixels", 1_200_000, 10))    # one side too long
        with self.assertRaises(JobFailed):
            size_check("dsm", ("pixels", 240_000, 240_000))   # too many pixels in all
        with self.assertRaises(JobFailed) as e:
            size_check("pointcloud", ("points", 4_000_000_000))
        self.assertIn("point cloud", str(e.exception))


class CheckHardeningTest(unittest.TestCase):
    def setUp(self):
        self.fake = fake_crsinfo()
        patcher = mock.patch.dict(sys.modules, {"crsinfo": self.fake})
        patcher.start()
        self.addCleanup(patcher.stop)
        self.local = {"ortho": "o.tif", "dsm": "d.tif"}

    def test_an_oversized_file_fails_before_any_claim(self):
        self.fake.size_of = lambda path: ("pixels", 400_000, 400_000)
        gw = PortalClaims({"horizontal": None, "vertical": None, "grid": None})
        with self.assertRaises(JobFailed):
            check(gw, JOB, self.local)
        self.assertEqual(gw.claims, [])

    def test_a_second_reply_with_another_system_fails(self):
        gw = PortalClaims({"horizontal": horizontal(SITE_WKT), "vertical": None, "grid": None})
        orig = gw.claim

        def swapped(body):  # the second reply names a system the flight isn't in
            reply = orig(body)
            if len(gw.claims) == 2:
                reply["horizontal"] = horizontal('PROJCRS["other",BASEGEOGCRS["WGS84"]]')
            return reply
        gw.claim = swapped
        with self.assertRaises(JobFailed):
            check(gw, JOB, self.local)

    def test_an_oversized_wkt_fails(self):
        long_wkt = SITE_WKT + " " * 30_000  # the same system to the fake IsSame, but too long
        gw = PortalClaims({"horizontal": horizontal(long_wkt), "vertical": dict(NAVD88), "grid": [1, 2, 3, 4]})
        with self.assertRaises(JobFailed):
            check(gw, JOB, self.local)


if __name__ == "__main__":
    unittest.main()
