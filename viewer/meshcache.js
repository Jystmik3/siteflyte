// How much memory the 3D view's mesh tiles may hold.
//
// The tile library keeps loaded tiles in a cache that stops taking new ones at 0.4 GB. A
// PIX4D mesh with its full-size textures needs more than that before it can leave its coarsest
// tile: the whole middle level has to be in (about 1.5 GB for a 5.6-million-face mesh), and
// each finest tile in view adds about 80 MB. With the default the mesh stayed on the coarse
// tile, with smeared 256 px textures, however long the page was left open.
const GB = 2 ** 30;

/**
 * { min, max } bytes for the tile cache: the library frees unused tiles down to `min` once it
 * passes `max`. A phone or tablet (coarse pointer), or a device that reports 4 GB of memory
 * or less, gets a smaller cache so the tab isn't closed for using too much.
 */
export function meshCacheBytes({ deviceMemory, coarsePointer } = {}) {
  const small = coarsePointer || (typeof deviceMemory === 'number' && deviceMemory <= 4);
  return small ? { min: 0.75 * GB, max: 1 * GB } : { min: 2.5 * GB, max: 3 * GB };
}

/** Sets the limits on a tile cache from this device (the cache is shared by every mesh in the view). */
export function sizeMeshCache(cache, env = globalThis) {
  const { min, max } = meshCacheBytes({
    deviceMemory: env.navigator?.deviceMemory,
    coarsePointer: !!env.matchMedia?.('(pointer: coarse)').matches,
  });
  cache.minBytesSize = min;
  cache.maxBytesSize = max;
}
