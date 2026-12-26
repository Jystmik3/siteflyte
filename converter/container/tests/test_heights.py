"""Pure tests: a flight's height facts and its heights against the previous flight's (no GDAL)."""
import json
import os
import sys
import tempfile
import types
import unittest
from unittest import mock

import _path  # noqa: F401
import convert
from convert import (NO_COMPARE, UNIT_MIX, JobFailed, compare_with_previous, earlier_flights, fetch_head,
                     flight_heights, previous_dsm, unit_message)
from packs import build_pack
from units import FT_PER_M, US_FT_PER_M, heights_verdict, sample_offset

NAVD88 = {"datum": "EPSG:6360", "name": "NAVD88 height (ftUS)", "unit": "ftUS"}
NAVD88_M = {"datum": "EPSG:5703", "name": "NAVD88 height", "unit": "m"}


def grid(value, bounds=(0, 0, 100, 100), w=20, h=20, to_ft=1.0, nodata=-9999.0, holes=()):
    """A flat grid at `value` (a function of (col, row) also works), with no-data cells in `holes`."""
    values = []
    for row in range(h):
        for col in range(w):
            v = value(col, row) if callable(value) else value
            values.append(nodata if (col, row) in holes else v)
    return {"bounds": list(bounds), "width": w, "height": h, "values": values, "nodata": nodata, "toFt": to_ft}


class SampleOffsetTest(unittest.TestCase):
    def test_a_constant_shift_is_the_offset(self):
        c = sample_offset(grid(5300.0), grid(5200.0))
        self.assertEqual((c["newFt"], c["oldFt"], c["offsetFt"]), (5300.0, 5200.0, 100.0))
        self.assertEqual(c["n"], 64 * 64)

    def test_each_grid_is_converted_to_feet_by_its_own_factor(self):
        c = sample_offset(grid(1600.0, to_ft=FT_PER_M), grid(5249.0))
        self.assertAlmostEqual(c["newFt"], 1600 / 0.3048)
        self.assertAlmostEqual(c["offsetFt"], 1600 / 0.3048 - 5249.0)

    def test_the_median_ignores_local_earthwork(self):
        # A third of the site was cut 30 ft; the rest didn't move.
        new = grid(lambda col, row: 5170.0 if col < 7 else 5200.0)
        c = sample_offset(new, grid(5200.0))
        self.assertEqual(c["offsetFt"], 0.0)

    def test_only_the_shared_footprint_is_sampled(self):
        # The old flight covers the west half only, and slopes; the new one is 2 ft higher there.
        old = grid(lambda col, row: 100.0 + col, bounds=(0, 0, 50, 100))
        new = grid(lambda col, row: 102.0 + col if col < 20 else 9000.0, bounds=(0, 0, 100, 100), w=40)
        c = sample_offset(new, old)
        self.assertEqual(c["offsetFt"], 2.0)

    def test_rows_run_from_the_top(self):
        # Heights rise to the north in both; the new grid has twice the rows.
        old = grid(lambda col, row: 100.0 + (9 - row) * 10, h=10)
        new = grid(lambda col, row: 101.0 + (9 - row // 2) * 10, h=20)
        self.assertEqual(sample_offset(new, old)["offsetFt"], 1.0)

    def test_no_data_cells_are_left_out(self):
        holes = {(c, r) for c in range(20) for r in range(10)}
        c = sample_offset(grid(10.0, holes=holes), grid(4.0))
        self.assertEqual((c["offsetFt"], c["n"]), (6.0, 64 * 32))
        nan = grid(10.0)
        nan["values"][0] = float("nan")
        self.assertEqual(sample_offset(nan, grid(4.0))["offsetFt"], 6.0)

    def test_too_little_in_common_is_no_comparison(self):
        self.assertIsNone(sample_offset(grid(10.0), grid(4.0, bounds=(200, 200, 300, 300))))
        self.assertIsNone(sample_offset(grid(10.0), grid(4.0, bounds=(100, 0, 200, 100))))  # they only touch
        almost_empty = {(c, r) for c in range(20) for r in range(20)} - {(0, 0)}
        self.assertIsNone(sample_offset(grid(10.0, holes=almost_empty), grid(4.0)))


def compared(new, old):
    return {"n": 4096, "newFt": new, "oldFt": old, "offsetFt": new - old}


class VerdictTest(unittest.TestCase):
    def test_meters_against_feet_is_a_unit_mix_up_either_way_round(self):
        self.assertEqual(heights_verdict(compared(1600.0, 5249.3), True, True), "unit")
        self.assertEqual(heights_verdict(compared(5249.3, 1600.0), False, False), "unit")
        self.assertEqual(heights_verdict(compared(5249.3 * 1.02, 1600.0), False, True), "unit")  # within 3 %

    def test_past_3_percent_it_is_not_a_unit_mix_up(self):
        self.assertEqual(heights_verdict(compared(5249.3 * 1.05, 1600.0), True, True), "ok")

    def test_near_sea_level_a_small_difference_is_not_called_a_unit_mix_up(self):
        self.assertEqual(heights_verdict(compared(6.56, 2.0), False, False), "ok")
        self.assertEqual(heights_verdict(compared(-3.0, -0.9), False, False), "ok")

    def test_a_whole_site_shift_is_suspect_when_a_file_names_no_datum(self):
        # Ellipsoid against NAVD88 in Colorado: about 55 ft.
        for tags in ((False, False), (True, False), (False, True)):
            self.assertEqual(heights_verdict(compared(5255.0, 5200.0), *tags), "suspect")
            self.assertEqual(heights_verdict(compared(5200.0, 5255.0), *tags), "suspect")

    def test_two_files_that_name_their_datum_are_not_suspect(self):
        self.assertEqual(heights_verdict(compared(5255.0, 5200.0), True, True), "ok")

    def test_up_to_15_ft_is_ordinary_change(self):
        self.assertEqual(heights_verdict(compared(5215.0, 5200.0), False, False), "ok")
        self.assertEqual(heights_verdict(compared(5215.1, 5200.0), False, False), "suspect")


class FlightHeightsTest(unittest.TestCase):
    def test_a_file_that_names_its_datum(self):
        self.assertEqual(flight_heights(NAVD88, "ftUS"),
                         {"datum": "EPSG:6360", "tagged": True, "unit": "ftUS", "toFt": 1, "displayFt": US_FT_PER_M})
        self.assertEqual(flight_heights(NAVD88_M, "ftUS"),
                         {"datum": "EPSG:5703", "tagged": True, "unit": "m", "toFt": FT_PER_M, "displayFt": FT_PER_M})

    def test_a_file_without_one_is_taken_in_its_horizontal_unit_and_says_so(self):
        self.assertEqual(flight_heights(None, "ftUS"),
                         {"datum": "none", "tagged": False, "unit": "ftUS", "toFt": 1, "displayFt": 1})
        self.assertEqual(flight_heights(None, "m"),
                         {"datum": "none", "tagged": False, "unit": "m", "toFt": FT_PER_M, "displayFt": FT_PER_M})

    def test_the_unit_message_names_the_unit(self):
        self.assertEqual(unit_message("dsm", "chain", heights=True),
                         "The elevation model (DSM)'s heights are in a unit SiteFlyte doesn't take (chain). "
                         "Export it again with heights in meters, feet or US survey feet.")
        self.assertIn("(yard)", unit_message("ortho", "yard"))
        self.assertNotIn("()", unit_message("pointcloud", "", heights=True))


# ---------- the previous flight's DSM

SITE = "demo"


class Bucket:
    def __init__(self, objects=None, dirs=()):
        self.objects = dict(objects or {})
        self.dirs = list(dirs)
        self.gets = []

    def list_flights(self, site):
        return list(self.dirs)

    def get_json(self, key):
        return json.loads(self.objects[key]) if key in self.objects else None

    def get(self, key, path=None):
        self.gets.append(key)
        with open(path, "wb") as f:
            f.write(self.objects[key])
        return path


class PreviousDsmTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.target = os.path.join(self.tmp.name, "previous-dsm.tif")

    def publish(self, gw, d, layers=("ortho", "dsm"), dsm_bytes=None, pack="2dold001", chunk=64):
        """Puts a flight with a 2D pack (ortho, then the display DSM) in the bucket."""
        folder = os.path.join(self.tmp.name, d)
        os.makedirs(folder)
        files = []
        for name, body in (("ortho.cog.tif", os.urandom(100)), ("dsm.cog.tif", dsm_bytes), ("thumb.jpg", b"t" * 10)):
            if body is not None:
                with open(os.path.join(folder, name), "wb") as f:
                    f.write(body)
                files.append((name, os.path.join(folder, name)))
        index = build_pack(pack, files, os.path.join(folder, "pack"), chunk=chunk, site=SITE, dir=d)
        prefix = f"sites/{SITE}/{d}/"
        for name in os.listdir(os.path.join(folder, "pack")):
            with open(os.path.join(folder, "pack", name), "rb") as f:
                gw.objects[prefix + name] = f.read()
        gw.objects[prefix + "flight.json"] = json.dumps({"dir": d, "layers": list(layers), "packs": [pack],
                                                         "dsmDisplayFt": 1}).encode()
        gw.dirs.append(d)
        return index

    def test_earlier_flights_most_recent_first(self):
        self.assertEqual(earlier_flights(["20261201", "20260115", "20261117", "jobs", "20261202", None], "20261201"),
                         ["20261117", "20260115"])

    def test_earlier_flights_counts_a_days_later_flights_in_upload_order(self):
        dirs = ["20261117", "20261117-02", "20261117-10", "20261118", "20261117-1"]
        self.assertEqual(earlier_flights(dirs, "20261117-10"), ["20261117-02", "20261117"])
        self.assertEqual(earlier_flights(dirs, "20261118"), ["20261117-10", "20261117-02", "20261117"])

    def test_the_most_recent_earlier_flight_with_a_dsm(self):
        gw = Bucket()
        body = os.urandom(150)
        self.publish(gw, "20261001", dsm_bytes=os.urandom(150))
        self.publish(gw, "20261101", dsm_bytes=body)
        self.publish(gw, "20261115", layers=("ortho",))      # no elevation model
        self.publish(gw, "20261220", dsm_bytes=os.urandom(150))  # later than this flight
        d, entry, path = previous_dsm(gw, SITE, "20261201", self.target)
        self.assertEqual((d, entry["dir"], path), ("20261101", "20261101", self.target))
        with open(path, "rb") as f:
            self.assertEqual(f.read(), body)
        # Only the chunks that hold the DSM were downloaded (it starts at byte 100 of 64-byte chunks).
        self.assertEqual(gw.gets, [f"sites/{SITE}/20261101/2dold001.{i:03d}" for i in (1, 2, 3)])

    def test_no_earlier_flight_with_a_dsm(self):
        gw = Bucket()
        self.assertIsNone(previous_dsm(gw, SITE, "20261201", self.target))
        self.publish(gw, "20261115", layers=("ortho",))
        self.publish(gw, "20261220", dsm_bytes=os.urandom(150))
        self.assertIsNone(previous_dsm(gw, SITE, "20261201", self.target))

    def test_only_the_head_of_a_large_dsm_is_fetched(self):
        gw = Bucket()
        body = os.urandom(1000)
        index = self.publish(gw, "20261101", dsm_bytes=body)
        fetch_head(gw, f"sites/{SITE}/20261101", index, index["files"]["dsm.cog.tif"], self.target, head=90)
        with open(self.target, "rb") as f:
            got = f.read()
        self.assertEqual(len(got), 1000)                  # as long as the file
        self.assertEqual(got[:90], body[:90])             # its head is real
        self.assertEqual(got[90:], bytes(910))            # the rest reads as zeros
        self.assertEqual(gw.gets, [f"sites/{SITE}/20261101/2dold001.{i:03d}" for i in (1, 2)])
        self.assertEqual(os.listdir(self.tmp.name).count("previous-dsm.tif.part"), 0)


PREVIOUS = {"dir": "20261101", "layers": ["ortho", "dsm"], "packs": ["2dold001"], "dsmDisplayFt": 1}


class CompareTest(unittest.TestCase):
    """compare_with_previous with crsinfo.coarse faked: a path maps to a grid."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = os.path.join(self.tmp.name, "previous-dsm.tif")
        with open(self.path, "wb") as f:
            f.write(b"x")
        self.warnings = []
        quiet = mock.patch("traceback.print_exc")
        quiet.start()
        self.addCleanup(quiet.stop)

    def compare(self, new, old, tagged=False, entry=PREVIOUS, factor=1.0):
        grids = {"display.tif": new, self.path: old}

        def coarse(path):
            g = dict(grids[path])
            del g["toFt"]  # the factor comes from the flight, not the file
            return g
        return compare_with_previous("display.tif", factor, tagged, lambda: ("20261101", entry, self.path), coarse,
                                     self.warnings.append)

    def test_the_offset_and_the_previous_flight_are_recorded(self):
        out = self.compare(grid(5203.26), grid(5200.0))
        self.assertEqual(out, {"offsetFromPreviousFt": 3.3, "previousDir": "20261101"})
        self.assertEqual(self.warnings, [])
        self.assertFalse(os.path.exists(self.path))  # the downloaded head is removed

    def test_a_unit_mix_up_fails_the_job(self):
        with self.assertRaises(JobFailed) as e:
            self.compare(grid(1600.0), grid(5249.3))
        self.assertEqual(str(e.exception), UNIT_MIX)
        self.assertIn("different unit", UNIT_MIX)

    def test_a_datum_sized_shift_is_a_warning_not_a_failure(self):
        out = self.compare(grid(5144.6), grid(5200.0))
        self.assertEqual(out, {"offsetFromPreviousFt": -55.4, "previousDir": "20261101", "suspect": True})
        self.assertEqual(len(self.warnings), 1)
        w = self.warnings[0]
        self.assertIn("differ from the previous flight (Nov 1, 2026) by about 55 ft across the whole site", w)
        self.assertIn("ellipsoid versus NAVD88", w)
        self.assertIn("Volumes and date comparisons against earlier flights may be wrong", w)

    def test_two_tagged_flights_are_not_flagged(self):
        entry = {**PREVIOUS, "heights": {"tagged": True, "displayFt": 1}}
        out = self.compare(grid(5144.6), grid(5200.0), tagged=True, entry=entry)
        self.assertEqual(out, {"offsetFromPreviousFt": -55.4, "previousDir": "20261101"})
        self.assertEqual(self.warnings, [])
        # A previous flight without `heights` (published before this) counts as untagged.
        self.assertIs(self.compare_again(tagged=True)["suspect"], True)

    def compare_again(self, **kw):
        with open(self.path, "wb") as f:
            f.write(b"x")
        return self.compare(grid(5144.6), grid(5200.0), **kw)

    def test_each_flights_own_factor_is_used(self):
        # This flight's display DSM is in meters; the previous flight's own factor says feet.
        entry = {**PREVIOUS, "dsmDisplayFt": 3.0, "heights": {"tagged": True, "displayFt": 1}}
        out = self.compare(grid(1600.0), grid(5249.0), tagged=True, entry=entry, factor=FT_PER_M)
        self.assertEqual(out["offsetFromPreviousFt"], round(1600 / 0.3048 - 5249.0, 1))

    def test_a_previous_flight_without_a_factor_gets_the_viewers_default(self):
        entry = {"dir": "20261101", "layers": ["ortho", "dsm"], "packs": ["2d"]}
        out = self.compare(grid(5249.0), grid(1600.0), entry=entry)
        self.assertEqual(out["offsetFromPreviousFt"], round(5249.0 - 1600 * 3937 / 1200, 1))

    def test_no_earlier_flight_adds_nothing(self):
        out = compare_with_previous("display.tif", 1.0, False, lambda: None, None, self.warnings.append)
        self.assertEqual((out, self.warnings), ({}, []))

    def test_a_previous_dsm_that_cant_be_found_is_a_warning(self):
        def broken():
            raise RuntimeError("GET failed after 5 tries")
        out = compare_with_previous("display.tif", 1.0, False, broken, None, self.warnings.append)
        self.assertEqual((out, self.warnings), ({"offsetFromPreviousFt": None}, [NO_COMPARE]))

    def test_a_previous_dsm_that_cant_be_read_is_a_warning(self):
        def coarse(path):
            raise RuntimeError("not a TIFF")
        out = compare_with_previous("display.tif", 1.0, False, lambda: ("20261101", PREVIOUS, self.path), coarse,
                                    self.warnings.append)
        self.assertEqual(out, {"offsetFromPreviousFt": None, "previousDir": "20261101"})
        self.assertEqual(self.warnings, [NO_COMPARE])
        self.assertFalse(os.path.exists(self.path))

    def test_flights_that_dont_overlap_are_a_warning(self):
        out = self.compare(grid(10.0), grid(4.0, bounds=(500, 500, 600, 600)))
        self.assertEqual(out, {"offsetFromPreviousFt": None, "previousDir": "20261101"})
        self.assertEqual(self.warnings, [NO_COMPARE])


# ---------- dsm(): what flight.json gets (crsinfo and gdal_translate faked)

H = {"code": "EPSG:6428", "name": "NAD83(2011) / Colorado Central (ftUS)", "wkt": "PROJCRS[]", "unit": "ftUS"}


class DsmStepTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        fake = types.ModuleType("crsinfo")
        fake.footprint_3857 = lambda path: [0.0, 0.0, 100.0, 100.0]
        fake.min_max = lambda path: (1606.0, 1618.0) if path.endswith("dsm.cog.tif") else (5270.0, 5310.0)
        self.grids = {}
        fake.coarse = lambda path: {k: v for k, v in self.grids[os.path.basename(path)].items() if k != "toFt"}
        for patcher in (mock.patch.dict(sys.modules, {"crsinfo": fake}),
                        mock.patch.object(convert, "sh", lambda *a, **k: None),
                        mock.patch("traceback.print_exc")):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.warnings = []
        self.st = types.SimpleNamespace(warn=self.warnings.append)
        self.reply = {"grid": [0.0, 0.0, 100.0, 100.0]}

    def previous(self, entry=PREVIOUS):
        path = os.path.join(self.tmp.name, "previous-dsm.tif")
        with open(path, "wb") as f:
            f.write(b"x")
        return lambda: ("20261101", entry, path)

    def test_heights_are_written_for_a_tagged_flight(self):
        found = types.SimpleNamespace(horizontal=H, vertical=NAVD88)
        self.grids = {"dsm.cog.tif": grid(1612.0), "previous-dsm.tif": grid(5287.0)}
        extra = convert.dsm("d.tif", self.tmp.name, self.reply, found, self.st, self.previous())
        self.assertEqual(extra["dsmRangeFt"], [5270.0, 5310.0])
        self.assertEqual(extra["dsmDisplayFt"], 3937 / 1200)
        self.assertEqual(extra["heights"], {"datum": "EPSG:6360", "tagged": True, "unit": "ftUS", "toFt": 1,
                                            "displayFt": 3937 / 1200, "previousDir": "20261101",
                                            "offsetFromPreviousFt": round(1612.0 * 3937 / 1200 - 5287.0, 1)})
        self.assertEqual(self.warnings, [])
        json.dumps(extra)  # goes into flight.json as it is

    def test_an_untagged_flight_55_ft_off_is_published_with_a_warning(self):
        found = types.SimpleNamespace(horizontal=H, vertical=None)
        self.grids = {"dsm.cog.tif": grid(5232.0), "previous-dsm.tif": grid(5287.0)}
        with mock.patch.object(sys.modules["crsinfo"], "min_max", lambda path: (5270.0, 5310.0)):
            extra = convert.dsm("d.tif", self.tmp.name, self.reply, found, self.st, self.previous())
        self.assertEqual(extra["heights"], {"datum": "none", "tagged": False, "unit": "ftUS", "toFt": 1, "displayFt": 1,
                                            "previousDir": "20261101", "offsetFromPreviousFt": -55.0, "suspect": True})
        self.assertEqual(len(self.warnings), 1)
        self.assertIn("about 55 ft", self.warnings[0])

    def test_an_untagged_flight_in_meters_on_a_feet_site_fails(self):
        found = types.SimpleNamespace(horizontal=H, vertical=None)
        self.grids = {"dsm.cog.tif": grid(1611.5), "previous-dsm.tif": grid(5287.0)}
        with mock.patch.object(sys.modules["crsinfo"], "min_max", lambda path: (1606.0, 1618.0)):
            with self.assertRaises(JobFailed) as e:
                convert.dsm("d.tif", self.tmp.name, self.reply, found, self.st, self.previous())
        self.assertEqual(str(e.exception), UNIT_MIX)

    def test_the_first_flight_on_a_site_has_its_facts_and_no_comparison(self):
        found = types.SimpleNamespace(horizontal=H, vertical=None)
        with mock.patch.object(sys.modules["crsinfo"], "min_max", lambda path: (5270.0, 5310.0)):
            extra = convert.dsm("d.tif", self.tmp.name, self.reply, found, self.st, lambda: None)
        self.assertEqual(extra["heights"], {"datum": "none", "tagged": False, "unit": "ftUS", "toFt": 1, "displayFt": 1})

    def test_a_height_unit_that_wasnt_read_is_never_guessed(self):
        found = types.SimpleNamespace(horizontal=H, vertical={"datum": "EPSG:6360", "name": "x", "unit": None})
        with self.assertRaises(JobFailed) as e:
            convert.dsm("d.tif", self.tmp.name, self.reply, found, self.st, lambda: None)
        self.assertIn("heights are in a unit SiteFlyte doesn't take", str(e.exception))

    def test_the_display_check_stays_a_warning(self):
        found = types.SimpleNamespace(horizontal=H, vertical=NAVD88)
        with mock.patch.object(sys.modules["crsinfo"], "min_max", lambda path: (5270.0, 5310.0)):
            extra = convert.dsm("d.tif", self.tmp.name, self.reply, found, self.st, lambda: None)
        self.assertEqual(self.warnings, [convert.DISPLAY_CHECK])
        self.assertIn("heights", extra)


if __name__ == "__main__":
    unittest.main()
