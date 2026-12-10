"""The point cloud step: untwine builds the COPC file on disk.

The first two tests need no tools. The rest run the real untwine and PDAL, so they run in the
converter image (CI: "All container tests, inside the image") and are skipped elsewhere.
"""
import json
import os
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock

import _path  # noqa: F401
import convert
from convert import cloud_to_copc, copc_command

IN_IMAGE = os.environ.get("SITEFLYTE_IMAGE") == "1"
HAVE_TOOLS = bool(shutil.which("untwine") and shutil.which("pdal"))
POINTS = 50_000
# NAD83(2011) / Colorado Central (ftUS), the kind of system a site has.
EPSG = "EPSG:6428"


class CommandTest(unittest.TestCase):
    def test_no_system_is_assigned_unless_asked(self):
        self.assertEqual(copc_command("in.laz", "out.copc.laz", "tmp"),
                         ["untwine", "-i", "in.laz", "-o", "out.copc.laz", "--temp_dir", "tmp"])

    def test_the_sites_system_is_assigned_when_the_cloud_has_none(self):
        cmd = copc_command("in.laz", "out.copc.laz", "tmp", "PROJCRS[...]")
        self.assertEqual(cmd[-2:], ["--a_srs", "PROJCRS[...]"])

    def test_the_temporary_folder_is_removed_even_when_the_tool_fails(self):
        with tempfile.TemporaryDirectory() as d:
            temp = os.path.join(d, "tmp")
            with mock.patch.object(convert, "sh", side_effect=subprocess.CalledProcessError(-9, "untwine")):
                with self.assertRaises(subprocess.CalledProcessError):
                    cloud_to_copc("in.laz", os.path.join(d, "out.copc.laz"), temp)
            self.assertFalse(os.path.exists(temp))

    def test_a_run_that_writes_nothing_is_a_failure(self):
        with tempfile.TemporaryDirectory() as d:
            with mock.patch.object(convert, "sh"):
                with self.assertRaises(RuntimeError):
                    cloud_to_copc("in.laz", os.path.join(d, "out.copc.laz"), os.path.join(d, "tmp"))


class ImageHasTheToolTest(unittest.TestCase):
    @unittest.skipUnless(IN_IMAGE, "only the converter image must have untwine")
    def test_untwine_is_installed_in_the_image(self):
        self.assertTrue(HAVE_TOOLS, "untwine or pdal is missing from the converter image")


def make_las(path, srs=None):
    writer = {"type": "writers.las", "filename": path, "minor_version": 4, "dataformat_id": 7}
    if srs:
        writer["a_srs"] = srs
    pipeline = [{"type": "readers.faux", "count": POINTS, "mode": "uniform",
                 "bounds": "([3180000,3180500],[1613000,1613500],[6000,6100])"}, writer]
    subprocess.run(["pdal", "pipeline", "--stdin"], input=json.dumps(pipeline), text=True, check=True)


def metadata(path):
    out = subprocess.run(["pdal", "info", "--metadata", path], check=True, capture_output=True, text=True).stdout
    return json.loads(out)["metadata"]


def wkt_of(meta):
    srs = meta.get("srs") or {}
    return srs.get("compoundwkt") or srs.get("wkt") or ""


@unittest.skipUnless(HAVE_TOOLS, "needs untwine and pdal (the converter image has them)")
class RealConversionTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir, ignore_errors=True)
        self.source = os.path.join(self.dir, "cloud.las")
        self.target = os.path.join(self.dir, "pointcloud.copc.laz")
        self.temp = os.path.join(self.dir, "copc-tmp")

    def test_every_point_arrives_in_a_copc_file_and_keeps_its_system(self):
        make_las(self.source, EPSG)
        cloud_to_copc(self.source, self.target, self.temp)
        meta = metadata(self.target)
        self.assertEqual(int(meta["count"]), POINTS)
        self.assertTrue(meta.get("copc"), "the output is not a COPC file")
        self.assertIn("Colorado Central", wkt_of(meta))
        self.assertFalse(os.path.exists(self.temp))

    def test_a_cloud_with_no_system_gets_the_sites_as_wkt(self):
        from osgeo import osr
        srs = osr.SpatialReference()
        srs.SetFromUserInput(EPSG)
        make_las(self.source)
        self.assertEqual(wkt_of(metadata(self.source)), "")
        cloud_to_copc(self.source, self.target, self.temp, srs.ExportToWkt(["FORMAT=WKT2_2019"]))
        meta = metadata(self.target)
        self.assertEqual(int(meta["count"]), POINTS)
        self.assertIn("Colorado Central", wkt_of(meta))


if __name__ == "__main__":
    unittest.main()
