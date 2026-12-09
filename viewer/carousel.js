// Stepping through a date's photos (or its 360° panoramas) from the open one. Plain functions, no DOM.

/**
 * The stills to step through from `p`: the same flight's, of the same kind (photos with photos,
 * panoramas with panoramas), in the order they were taken; ones with no time go last, in list order.
 * Returns { list, index } with `index` the place of `p` in `list`.
 */
export function carouselOf(all, p) {
  const kind = (x) => (x.kind === 'photo' || x.kind === 'video' ? x.kind : 'pano');
  const list = all
    .filter((x) => x.flightDir === p.flightDir && kind(x) === kind(p))
    .map((x, i) => [x, i])
    .sort(([a, i], [b, j]) => {
      if (a.takenAt && b.takenAt && a.takenAt !== b.takenAt) return a.takenAt < b.takenAt ? -1 : 1;
      if (!a.takenAt !== !b.takenAt) return a.takenAt ? -1 : 1;
      return i - j;
    })
    .map(([x]) => x);
  return { list, index: Math.max(0, list.findIndex((x) => x.id === p.id)) };
}

/** The place `delta` steps on from `index`, going round at either end. */
export const stepIndex = (length, index, delta) => (length ? (((index + delta) % length) + length) % length : 0);
