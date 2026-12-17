// The "Markups and measurements" switch under Layers, the same one in 2D and 3D. Off takes them off
// the map in this browser only: nothing is deleted, and nobody else's view changes. The list in the
// sidebar stays, and the one open in the details panel still shows, so a hidden one can be looked up.
const KEY = (dataBase) => `siteflyte-markups-hidden:${dataBase}`;

/** Whether a finished markup is drawn: all of them when on, only the open one when off. */
export const markupShown = (on, isOpen) => on || isOpen;

/** The choice, remembered per site so it carries over between 2D, 3D and the dates. */
export function readMarkupsOn(dataBase, storage) {
  try { return storage().getItem(KEY(dataBase)) !== '1'; } catch { return true; }
}
export function writeMarkupsOn(dataBase, on, storage) {
  try { if (on) storage().removeItem(KEY(dataBase)); else storage().setItem(KEY(dataBase), '1'); } catch { /* private mode */ }
}

/** Wires the checkbox. `changed()` runs after each switch; `setCount(n)` writes "(n)" after the label. */
export function setupMarkupLayer({ dataBase, toggle, count, changed, storage = () => localStorage }) {
  let on = readMarkupsOn(dataBase, storage);
  toggle.checked = on;
  toggle.onchange = () => {
    on = toggle.checked;
    writeMarkupsOn(dataBase, on, storage);
    changed();
  };
  return {
    shows: (isOpen) => markupShown(on, isOpen),
    get on() { return on; },
    setCount: (n) => { count.textContent = n ? ` (${n})` : ''; },
  };
}

/** The list's note while they are off, so a new or saved one never looks lost. */
export const HIDDEN_NOTE = 'Hidden on the map. Click one to see it, or turn them on under Layers.';
