"""Units, the site's display-DSM grid, and a flight's heights against the previous flight's."""
import math
import statistics

# Heights to feet. "ft" on a ftUS site stays the US survey foot, as the portal does today.
TO_FT = {"ftUS": 1, "ft": 1, "m": 1 / 0.3048}

US_FT_PER_M = 3937 / 1200
FT_PER_M = 1 / 0.3048

# The display DSM's grid: EPSG:3857, zoom-19 pixels, whole 256-pixel tiles.
PIXEL_M = 0.29858214173897
TILE_M = 256 * PIXEL_M
SNAP_TOLERANCE = 0.005


def display_factor(vertical_unit, horizontal_unit):
    """The factor from display-DSM values to feet (flight entry `dsmDisplayFt`), from units.

    With a vertical system GDAL writes the EPSG:3857 display DSM in meters: feet per meter in
    the site's sense (3937/1200 for ftUS heights, 1/0.3048 for ft or m). Without one, the values
    stay in the DSM's own horizontal unit: 1 for ftUS and ft, 1/0.3048 for m.
    """
    if vertical_unit:
        return US_FT_PER_M if vertical_unit == "ftUS" else FT_PER_M
    return FT_PER_M if horizontal_unit == "m" else 1


def ratio_disagrees(native_max_ft, display_max, factor):
    """Sanity check: the measured max-height ratio is more than 0.5 % off the derived factor."""
    if not (native_max_ft > 0 and display_max > 0):
        return False
    return abs(native_max_ft / display_max / factor - 1) > SNAP_TOLERANCE


def _snap(x, outward_down):
    q = x / TILE_M
    r = round(q)
    if abs(q - r) < 1e-6:
        q = r
    return (math.floor(q) if outward_down else math.ceil(q)) * TILE_M


def site_grid(bounds_3857):
    """[minx, miny, maxx, maxy] in EPSG:3857, snapped outward to whole zoom-19 tiles."""
    minx, miny, maxx, maxy = bounds_3857
    return [_snap(minx, True), _snap(miny, True), _snap(maxx, False), _snap(maxy, False)]


def outside_grid(bounds_3857, grid, tolerance=PIXEL_M / 2):
    """True when the bounds reach past the grid by more than half a pixel."""
    minx, miny, maxx, maxy = bounds_3857
    return (minx < grid[0] - tolerance or miny < grid[1] - tolerance
            or maxx > grid[2] + tolerance or maxy > grid[3] + tolerance)


# ---------- heights against the previous flight (no GDAL: grids come from crsinfo.coarse)

SAMPLE_SIDE = 64          # 64 x 64 points across the shared footprint
MIN_SAMPLES = 50          # fewer shared points than this is no comparison
UNIT_TOLERANCE = 0.03     # the medians' ratio within 3 % of feet per meter, or meters per foot
UNIT_MIN_FT = 5           # near sea level a ratio of 3.28 can be a few feet of real change
DATUM_FT = 15             # a whole-site shift past this is rarely earthwork


def _value(grid, x, y):
    """The grid's height in feet at (x, y), or None where it has none."""
    minx, miny, maxx, maxy = grid["bounds"]
    w, h = grid["width"], grid["height"]
    col = min(w - 1, max(0, int((x - minx) / (maxx - minx) * w)))
    row = min(h - 1, max(0, int((maxy - y) / (maxy - miny) * h)))
    v = grid["values"][row * w + col]
    if v is None or v != v or abs(v) > 1e30 or v == grid.get("nodata"):
        return None
    return v * grid["toFt"]


def sample_offset(new, old, side=SAMPLE_SIDE):
    """Compares two coarse height grids on `side` x `side` points across the footprint they
    share. A grid: {"bounds": [minx, miny, maxx, maxy], "width", "height", "values" (rows from
    the top, left to right), "nodata", "toFt" (the factor from its values to feet)}; both in
    the same coordinates.

    Returns {"n", "newFt", "oldFt" (each grid's median over the shared points), "offsetFt" (the
    median of new - old)}, or None when they share fewer than MIN_SAMPLES points.
    """
    a, b = new["bounds"], old["bounds"]
    minx, miny, maxx, maxy = max(a[0], b[0]), max(a[1], b[1]), min(a[2], b[2]), min(a[3], b[3])
    if not (maxx > minx and maxy > miny):
        return None
    pairs = []
    for j in range(side):
        y = miny + (j + 0.5) * (maxy - miny) / side
        for i in range(side):
            x = minx + (i + 0.5) * (maxx - minx) / side
            n, o = _value(new, x, y), _value(old, x, y)
            if n is not None and o is not None:
                pairs.append((n, o))
    if len(pairs) < MIN_SAMPLES:
        return None
    return {"n": len(pairs), "newFt": statistics.median(n for n, _ in pairs),
            "oldFt": statistics.median(o for _, o in pairs),
            "offsetFt": statistics.median(n - o for n, o in pairs)}


def heights_verdict(compared, new_tagged, old_tagged):
    """What a comparison (sample_offset) says about the new flight's heights:
      "unit"     the medians are feet-per-meter apart: one flight is in meters, the other in feet
      "suspect"  more than DATUM_FT apart across the whole site, and at least one of the two
                 files named no height datum: most likely ellipsoid heights against NAVD88
      "ok"       anything else (two files that both name their datum are checked by the claim)
    """
    new, old, offset = compared["newFt"], compared["oldFt"], compared["offsetFt"]
    if new > 0 and old > 0 and abs(offset) > UNIT_MIN_FT:
        ratio = new / old
        if any(abs(ratio / r - 1) <= UNIT_TOLERANCE for r in (FT_PER_M, 1 / FT_PER_M)):
            return "unit"
    if abs(offset) > DATUM_FT and not (new_tagged and old_tagged):
        return "suspect"
    return "ok"
