"""What coordinate system a flight's files are in (GDAL for rasters, PDAL for point clouds).

A file's system becomes the claim's Horizontal / Vertical (shared contracts):
  Horizontal  {code: "EPSG:6428" | "custom", name, wkt, proj4, unit}
  Vertical    {datum: "EPSG:6360" | VERTCRS name | "none", name, unit}
A horizontal system that is exactly an EPSG one is sent as that EPSG definition (WKT2, as
`gdalsrsinfo -o wkt2` prints it), so the same system always gives the same text.
"""
import array
import json
import subprocess
from dataclasses import dataclass
from typing import Optional

from osgeo import gdal, osr

gdal.UseExceptions()
osr.UseExceptions()
# pdal info reads only the header; a minute is far more than it needs (audit E-06).
PDAL_INFO_TIMEOUT = 120

US_FOOT = 1200 / 3937
FOOT = 0.3048
WKT2 = ["FORMAT=WKT2_2019", "MULTILINE=YES"]


class UnsupportedUnit(ValueError):
    """A linear unit other than meters, feet or US survey feet, or one that can't be read.
    `unit`: its name as the file gives it; `heights`: it is the unit of the file's heights."""

    def __init__(self, unit, heights=False):
        super().__init__(f"unsupported unit: {unit}")
        self.unit = unit
        self.heights = heights


@dataclass
class Detected:
    path: str
    wkt: str                      # the file's full system (compound if it has heights), "" if none
    horizontal: Optional[dict]    # Horizontal, None if the file has no system
    vertical: Optional[dict]      # Vertical, None if the file has no vertical system
    geographic: bool = False      # latitude/longitude
    projected: bool = False


def _srs(wkt):
    s = osr.SpatialReference()
    s.ImportFromWkt(wkt)
    s.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return s


def _horizontal_part(srs):
    h = srs.Clone()
    if h.IsCompound():
        h.StripVertical()
    return h


def unit_of_factor(meters, name=""):
    for unit, factor in (("ftUS", US_FOOT), ("ft", FOOT), ("m", 1.0)):
        if abs(meters - factor) < 1e-7:
            return unit
    raise UnsupportedUnit(name or f"{meters:g} m to the unit")


def unit_of(srs):
    """The horizontal linear unit: "ftUS", "ft" or "m". srs: an osr.SpatialReference or WKT."""
    if isinstance(srs, str):
        srs = _srs(srs)
    return unit_of_factor(srs.GetLinearUnits(), srs.GetLinearUnitsName() or "")


def epsg_match(srs):
    """The EPSG code the horizontal system is exactly (confidence 100), or None."""
    try:
        matches = _horizontal_part(srs).FindMatches()
    except RuntimeError:
        return None
    for match, confidence in matches:
        if confidence == 100 and match.GetAuthorityName(None) == "EPSG":
            return int(match.GetAuthorityCode(None))
    return None


def horizontal_of(srs):
    """The claim's Horizontal for a projected system."""
    code = epsg_match(srs)
    if code is not None:
        h = osr.SpatialReference()
        h.ImportFromEPSG(code)
        label = f"EPSG:{code}"
    else:
        h = _horizontal_part(srs)
        label = "custom"
    return {"code": label, "name": h.GetName() or "", "wkt": h.ExportToWkt(WKT2),
            "proj4": h.ExportToProj4().strip(), "unit": unit_of(h)}


def vertical_of(srs):
    """The claim's Vertical for a compound system, None if the system has no heights' datum.
    UnsupportedUnit when the heights' unit isn't meters, feet or US survey feet or can't be
    read: a unit is never guessed from the horizontal one."""
    if not srs.IsCompound() and not srs.IsVertical():
        return None
    name = srs.GetAttrValue("VERT_CS") or ""
    code = srs.GetAuthorityCode("VERT_CS")
    auth = srs.GetAuthorityName("VERT_CS")
    datum = f"{auth}:{code}" if auth == "EPSG" and code else (name or "none")
    try:
        meters = srs.GetTargetLinearUnits("VERT_CS")
        unit = unit_of_factor(meters, srs.GetAttrValue("VERT_CS|UNIT") or "")
    except UnsupportedUnit as e:
        raise UnsupportedUnit(e.unit, heights=True) from None
    except RuntimeError:
        raise UnsupportedUnit("", heights=True) from None
    return {"datum": datum, "name": name, "unit": unit}


def _from_wkt(path, wkt):
    if not wkt:
        return Detected(path, "", None, None)
    srs = _srs(wkt)
    h = _horizontal_part(srs)
    if h.IsGeographic():
        return Detected(path, wkt, None, None, geographic=True)
    if not h.IsProjected():
        return Detected(path, wkt, None, None)
    return Detected(path, wkt, horizontal_of(srs), vertical_of(srs), projected=True)


def laz_wkt(path):
    return _srs_of(_laz_metadata(path))


def _laz_metadata(path):
    out = subprocess.run(["pdal", "info", "--metadata", path], check=True, capture_output=True, text=True,
                         timeout=PDAL_INFO_TIMEOUT).stdout
    return json.loads(out).get("metadata", {}) or {}


def _srs_of(metadata):
    srs = metadata.get("srs", {}) or {}
    return srs.get("compoundwkt") or srs.get("wkt") or ""


# Uploaded rasters are opened as GeoTIFF and nothing else. Left to itself GDAL tries every reader
# in the image (HDF5, Parquet, PostgreSQL, TileDB...) on a file, whatever its name says, so a
# crafted upload could reach code the converter never needs. A COG is read by the GTiff reader.
TIFF_ONLY = ["GTiff"]


def open_tif(path):
    """The raster at `path`, read as GeoTIFF only; raises if it is anything else."""
    return gdal.OpenEx(path, gdal.OF_RASTER, allowed_drivers=TIFF_ONLY)


def size_of(path):
    """("pixels", width, height) for a raster, ("points", count) for a point cloud: read from the
    header only, before any conversion (audit E-04)."""
    if path.lower().endswith(".laz"):
        return ("points", int(_laz_metadata(path).get("count") or 0))
    ds = open_tif(path)
    return ("pixels", ds.RasterXSize, ds.RasterYSize)


def detect(path):
    """The system of a .tif/.tiff (GDAL) or .laz (pdal info --metadata) file."""
    lower = path.lower()
    if lower.endswith(".laz"):
        return _from_wkt(path, laz_wkt(path))
    if lower.endswith((".tif", ".tiff")):
        ds = open_tif(path)
        srs = ds.GetSpatialRef()
        return _from_wkt(path, srs.ExportToWkt(["FORMAT=WKT2_2019"]) if srs else "")
    raise ValueError(f"not a raster or point cloud: {path}")


def same_horizontal(a_wkt, b_wkt):
    """The two systems' horizontal parts are the same system (osr IsSame)."""
    try:
        a, b = _horizontal_part(_srs(a_wkt)), _horizontal_part(_srs(b_wkt))
    except RuntimeError:
        return False
    return bool(a.IsSame(b))


def _label(system):
    if not system:
        return "no height system"
    return system.get("name") or system.get("code") or system.get("datum") or "an unnamed system"


def describe_mismatch(found, site, kind):
    """Plain message for a flight in another system than the site. kind: "horizontal" or "vertical"."""
    if kind == "vertical":
        return (f"This flight's heights are in {_label(found)}, but the site's heights are in "
                f"{_label(site)}. Export it again in the site's system.")
    return (f"This flight is in {_label(found)}, but the site uses {_label(site)}. "
            "Export it again in the site's system.")


def footprint_3857(path):
    """A raster's bounds in EPSG:3857: [minx, miny, maxx, maxy]."""
    ds = open_tif(path)
    gt = ds.GetGeoTransform()
    xs = (gt[0], gt[0] + gt[1] * ds.RasterXSize + gt[2] * ds.RasterYSize)
    ys = (gt[3], gt[3] + gt[4] * ds.RasterXSize + gt[5] * ds.RasterYSize)
    src = _horizontal_part(ds.GetSpatialRef())
    src.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    dst = osr.SpatialReference()
    dst.ImportFromEPSG(3857)
    dst.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    ct = osr.CoordinateTransformation(src, dst)
    return list(ct.TransformBounds(min(xs), min(ys), max(xs), max(ys), 21))


def min_max(path):
    """Exact min and max of band 1 (nodata ignored)."""
    ds = open_tif(path)
    lo, hi = ds.GetRasterBand(1).ComputeRasterMinMax(False)
    return lo, hi


def coarse(path, side=128):
    """Band 1 shrunk to at most `side` pixels a side, for units.sample_offset. GDAL reads a
    request this small from the file's overviews, which a COG keeps at its start: it works on
    the head of a display DSM too (convert.fetch_head). A north-up raster; bounds in its own
    coordinates."""
    ds = open_tif(path)
    band = ds.GetRasterBand(1)
    scale = max(1.0, max(ds.RasterXSize, ds.RasterYSize) / side)
    w, h = max(1, round(ds.RasterXSize / scale)), max(1, round(ds.RasterYSize / scale))
    values = array.array("f")
    values.frombytes(band.ReadRaster(0, 0, ds.RasterXSize, ds.RasterYSize, w, h, gdal.GDT_Float32))
    gt = ds.GetGeoTransform()
    return {"bounds": [gt[0], gt[3] + gt[5] * ds.RasterYSize, gt[0] + gt[1] * ds.RasterXSize, gt[3]],
            "width": w, "height": h, "values": values, "nodata": band.GetNoDataValue()}
