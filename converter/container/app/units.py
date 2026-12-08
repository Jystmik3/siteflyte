"""Units and the site's display-DSM grid."""
import math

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
