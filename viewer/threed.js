// Whether a flight's 3D view exists yet (no DOM, tested in threed.test.js).
// The converter publishes a new flight's 2D first, marked "partial" while its 3D builds, and
// "failed3d" when the 3D then fails; both leave the 2D live. The 3D page and the 2D page's 3D
// link say so instead of looking like a load that failed.

export const THREE_D_CONVERTING = "This date's 3D view is still converting.";
export const THREE_D_FAILED = 'This date has no 3D view: its conversion failed.';

/** 'converting', 'failed', or null for a flight whose 3D is as its layers say. */
export function threeDState(f) {
  if (f?.failed3d === true) return 'failed';
  if (f?.partial === true) return 'converting';
  return null;
}

/** The sentence to show in place of the 3D view, or null. */
export function threeDNote(f) {
  const s = threeDState(f);
  return s === 'failed' ? THREE_D_FAILED : s === 'converting' ? THREE_D_CONVERTING : null;
}

/** The 2D page's link to 3D: its text and hover title for this flight. */
export function threeDLink(f) {
  const s = threeDState(f);
  if (s === 'converting') return { text: '3D (converting)', title: THREE_D_CONVERTING };
  if (s === 'failed') return { text: '3D (none)', title: THREE_D_FAILED };
  return { text: '3D', title: '' };
}
