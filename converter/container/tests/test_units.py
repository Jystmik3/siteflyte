import unittest

import _path  # noqa: F401
from units import TILE_M, TO_FT, display_factor, ratio_disagrees, site_grid

# A made-up display-DSM grid on whole zoom-19 tiles: 7 tiles wide, 6 tall.
TILE = 76.43702828517632
SITE_TE = [-140000 * TILE, 60000 * TILE, -139993 * TILE, 60006 * TILE]


def is_multiple(x, step):
    q = x / step
    return abs(q - round(q)) < 1e-6


class UnitsTest(unittest.TestCase):
    def test_to_ft(self):
        self.assertEqual(TO_FT["ftUS"], 1)
        self.assertEqual(TO_FT["ft"], 1)
        self.assertAlmostEqual(TO_FT["m"], 3.280839895013123)

    def test_display_factor_with_heights_system(self):
        # GDAL writes the 3857 display DSM in meters: feet per meter in the site's sense.
        self.assertEqual(display_factor("ftUS", "ftUS"), 3937 / 1200)
        self.assertEqual(display_factor("ftUS", "m"), 3937 / 1200)
        self.assertEqual(display_factor("ft", "ft"), 1 / 0.3048)
        self.assertEqual(display_factor("m", "m"), 1 / 0.3048)
        self.assertEqual(display_factor("m", "ftUS"), 1 / 0.3048)

    def test_display_factor_without_heights_system(self):
        # Values stay in the DSM's own horizontal unit.
        self.assertEqual(display_factor(None, "ftUS"), 1)
        self.assertEqual(display_factor(None, "ft"), 1)
        self.assertEqual(display_factor(None, "m"), 1 / 0.3048)

    def test_ratio_sanity_check(self):
        f = 3937 / 1200
        self.assertFalse(ratio_disagrees(6101.33, 6101.33 / 3.2809, f))   # within 0.5 %
        self.assertTrue(ratio_disagrees(6101.33, 6101.33, f))             # heights not converted
        self.assertFalse(ratio_disagrees(6101.33, 0, f))                  # no maximum: no check
        self.assertFalse(ratio_disagrees(0, 1859.0, f))

    def test_tile_size(self):
        self.assertAlmostEqual(TILE_M, 76.43702828517632, places=9)

    def test_site_grid_on_tile_edges_contains_it(self):
        grid = site_grid(SITE_TE)
        self.assertLessEqual(grid[0], SITE_TE[0] + 1e-6)
        self.assertLessEqual(grid[1], SITE_TE[1] + 1e-6)
        self.assertGreaterEqual(grid[2], SITE_TE[2] - 1e-6)
        self.assertGreaterEqual(grid[3], SITE_TE[3] - 1e-6)
        for edge in grid:
            self.assertTrue(is_multiple(edge, 76.43702828517632), edge)
        # Already on tile edges: the same box, not one tile wider.
        for a, b in zip(grid, SITE_TE):
            self.assertAlmostEqual(a, b, places=6)

    def test_site_grid_snaps_outward(self):
        grid = site_grid([SITE_TE[0] + 1, SITE_TE[1] + 1, SITE_TE[2] - 1, SITE_TE[3] - 1])
        for a, b in zip(grid, SITE_TE):
            self.assertAlmostEqual(a, b, places=6)
        grid = site_grid([SITE_TE[0] - 1, SITE_TE[1], SITE_TE[2] + 1, SITE_TE[3]])
        self.assertAlmostEqual(grid[0], SITE_TE[0] - TILE_M, places=6)
        self.assertAlmostEqual(grid[2], SITE_TE[2] + TILE_M, places=6)


if __name__ == "__main__":
    unittest.main()
