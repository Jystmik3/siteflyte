"""Needs GDAL (runs in the image; locally through the QGIS Python)."""
import unittest

import _path  # noqa: F401
from osgeo import osr

from crsinfo import describe_mismatch, horizontal_of, same_horizontal, unit_of, vertical_of


def wkt(code, fmt="WKT2_2019"):
    s = osr.SpatialReference()
    s.SetFromUserInput(code)
    return s.ExportToWkt([f"FORMAT={fmt}"])


class SameHorizontalTest(unittest.TestCase):
    def test_same_system(self):
        self.assertTrue(same_horizontal(wkt("EPSG:6428"), wkt("EPSG:6428", "WKT1")))
        self.assertTrue(same_horizontal(wkt("EPSG:6428"), wkt("EPSG:6428+6360")))
        self.assertTrue(same_horizontal(wkt("EPSG:6428+6360", "WKT1"), wkt("EPSG:6428")))

    def test_other_systems(self):
        self.assertFalse(same_horizontal(wkt("EPSG:6428"), wkt("EPSG:2232")))  # NAD83, not 2011
        self.assertFalse(same_horizontal(wkt("EPSG:6428"), wkt("EPSG:6427")))  # meters
        self.assertFalse(same_horizontal(wkt("EPSG:6428"), wkt("EPSG:6342")))  # UTM 13N

    def test_bad_wkt_is_not_the_same(self):
        self.assertFalse(same_horizontal(wkt("EPSG:6428"), "not a system"))


class UnitTest(unittest.TestCase):
    def test_units(self):
        self.assertEqual(unit_of(wkt("EPSG:6428")), "ftUS")
        self.assertEqual(unit_of(wkt("EPSG:6342")), "m")
        # The brief named EPSG:2876 for "ft", but it is NAD83(HARN) / Colorado North (ftUS).
        self.assertEqual(unit_of(wkt("EPSG:2876")), "ftUS")
        self.assertEqual(unit_of(wkt("EPSG:2222")), "ft")  # NAD83 / Arizona East (ft)


class ClaimPartsTest(unittest.TestCase):
    def srs(self, code):
        s = osr.SpatialReference()
        s.SetFromUserInput(code)
        return s

    def test_compound_epsg_6428_6360(self):
        h = horizontal_of(self.srs("EPSG:6428+6360"))
        self.assertEqual((h["code"], h["name"], h["unit"]), ("EPSG:6428", "NAD83(2011) / Colorado Central (ftUS)", "ftUS"))
        self.assertIn("+proj=lcc", h["proj4"])
        self.assertTrue(h["wkt"].startswith('PROJCRS["NAD83(2011) / Colorado Central (ftUS)",\n'))
        self.assertEqual(vertical_of(self.srs("EPSG:6428+6360")),
                         {"datum": "EPSG:6360", "name": "NAVD88 height (ftUS)", "unit": "ftUS"})

    def test_no_heights(self):
        self.assertIsNone(vertical_of(self.srs("EPSG:6342")))


class MismatchTest(unittest.TestCase):
    def test_names_both_systems(self):
        found = {"code": "EPSG:6342", "name": "NAD83(2011) / UTM zone 13N"}
        site = {"code": "EPSG:6428", "name": "NAD83(2011) / Colorado Central (ftUS)"}
        msg = describe_mismatch(found, site, "horizontal")
        self.assertEqual(msg, "This flight is in NAD83(2011) / UTM zone 13N, but the site uses "
                              "NAD83(2011) / Colorado Central (ftUS). Export it again in the site's system.")
        msg = describe_mismatch({"datum": "EPSG:5703", "name": "NAVD88 height"},
                                {"datum": "EPSG:6360", "name": "NAVD88 height (ftUS)"}, "vertical")
        self.assertIn("NAVD88 height,", msg)
        self.assertIn("NAVD88 height (ftUS)", msg)


if __name__ == "__main__":
    unittest.main()


class TiffOnlyTest(unittest.TestCase):
    """Uploads are read as GeoTIFF and nothing else, whatever the file is called."""

    def setUp(self):
        import tempfile
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)

    def _raster(self, name, driver):
        import os
        from osgeo import gdal
        path = os.path.join(self.dir.name, name)
        mem = gdal.GetDriverByName("MEM").Create("", 4, 3, 1, gdal.GDT_Byte)
        gdal.GetDriverByName(driver).CreateCopy(path, mem)
        return path

    def test_a_geotiff_opens(self):
        from crsinfo import size_of
        self.assertEqual(size_of(self._raster("a.tif", "GTiff")), ("pixels", 4, 3))

    def test_another_format_named_tif_is_refused(self):
        from crsinfo import detect, min_max, size_of
        path = self._raster("b.tif", "PNG")
        for read in (size_of, detect, min_max):
            with self.assertRaises(RuntimeError):
                read(path)
