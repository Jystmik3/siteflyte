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

/**
 * A markup's number as its own round badge, so it never reads as part of the measurement next to it
 * ("1" beside "30.94 ft" is not "130.94 ft"). `bg` and `fg` are the badge's fill and text colors.
 */
export function numberBadge(n, bg, fg, doc = document) {
  const b = doc.createElement('span');
  b.className = 'mnum';
  b.textContent = String(n);
  b.style.background = bg;
  b.style.color = fg;
  b.setAttribute('aria-label', `Number ${n}`);
  return b;
}

/** Fills a label or list button: the number badge, then the text. */
export function fillNumbered(el, n, text, bg, fg, doc = document) {
  el.replaceChildren(numberBadge(n, bg, fg, doc), doc.createTextNode(text));
}

// Notes (drawn with Circle, Rectangle or Polygon) mark an area that needs attention: they carry no
// measurement, only a number, a name and a description.
export const isNote = (kind) => kind === 'Note';
// A Point is a numbered pin at one spot. Its label is the spot's elevation ("El. 5,280.12 ft") and
// its detail the full readout (coordinates and elevation).
export const isPin = (kind) => kind === 'Point';

/** Point's label from the spot's elevation in ft (NaN when there is no surface there). */
export const pinLabel = (zFt, fmt) => (Number.isFinite(zFt) ? `El. ${fmt(zFt, 2)} ft` : 'No elevation');

/** The text after the number on the map (2D and 3D): a note or a pin shows only its name, if it has one. */
export function markupMapText(kind, name, label) {
  if (isNote(kind) || isPin(kind)) return name || '';
  return `${name ? `${name} · ` : ''}${label}`;
}

/** The text after the number in the sidebar list. */
export function markupRowText(kind, name, label) {
  if (isNote(kind)) return name || 'Note';
  return `${name || kind}: ${String(label).replace('Volume · ', '')}`;
}
