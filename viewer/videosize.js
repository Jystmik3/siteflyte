// The size of the video player on the 2D map. Its bottom-right corner can be dragged, since the
// player is pinned to the map's top left. The video keeps its 16:9 shape, and the player stays
// inside the map. The browser remembers the size; a double-click goes back to the normal one.
export const NORMAL = 440; // px wide, as in style.css (.vid)
export const SMALLEST = 260;
const MARGIN = 24; // the player's 12 px margin, both sides
const RATIO = 16 / 9;
const KEY = 'wdd-portal-video-width';

// The width to show for a `wanted` one. map: its width and height, and `extra`, the height the
// player's header and hint add to the video's.
export function fitWidth(wanted, { width, height, extra }) {
  const tall = Math.max(SMALLEST, Math.floor((height - MARGIN - extra) * RATIO));
  return Math.min(Math.max(wanted, SMALLEST), tall, width - MARGIN);
}

// The width after the pointer moved by dx, dy: how far it went along the video's own diagonal.
export function dragWidth(start, dx, dy) {
  return start + (RATIO * (dx * RATIO + dy)) / (RATIO * RATIO + 1);
}

export function keyWidth(width, key) {
  const step = { ArrowRight: 20, ArrowDown: 20, ArrowLeft: -20, ArrowUp: -20 }[key];
  return step ? width + step : null;
}

export function readWidth(stored) {
  const n = Number(stored);
  return Number.isFinite(n) && n > 0 ? n : NORMAL;
}

// Returns fit(): call it when the player opens (hidden, it has no height to measure).
export function setupVideoSize({ box, player, grip, area }) {
  let wanted = NORMAL;
  try { wanted = readWidth(localStorage.getItem(KEY)); } catch { /* private mode */ }

  function fit() {
    if (box.hidden) return;
    const extra = box.offsetHeight - player.offsetHeight;
    // Not box.style.width: a plain px width would keep the map's grid column from shrinking.
    box.style.setProperty('--vid-width', `${fitWidth(wanted, { width: area.clientWidth, height: area.clientHeight, extra })}px`);
  }
  // What was asked for is kept as it was shown, so a drag past the limit has no slack to undo.
  function ask(width) {
    if (box.hidden) return; // closed in the middle of a drag: it measures 0
    wanted = width;
    fit();
    wanted = box.offsetWidth;
  }
  function remember() {
    try { localStorage.setItem(KEY, String(wanted)); } catch { /* private mode */ }
  }

  let from = null;
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    grip.setPointerCapture(e.pointerId);
    from = { x: e.clientX, y: e.clientY, width: box.offsetWidth, moved: false };
  });
  grip.addEventListener('pointermove', (e) => {
    if (!from || (!from.moved && e.clientX === from.x && e.clientY === from.y)) return;
    from.moved = true;
    ask(dragWidth(from.width, e.clientX - from.x, e.clientY - from.y));
  });
  // Also the end when the drag is cut off (pointercancel) or the player closes under it.
  grip.addEventListener('lostpointercapture', () => {
    if (from?.moved) remember();
    from = null;
  });
  grip.addEventListener('dblclick', () => {
    wanted = NORMAL;
    fit();
    try { localStorage.removeItem(KEY); } catch { /* private mode */ }
  });
  grip.addEventListener('keydown', (e) => {
    const width = keyWidth(box.offsetWidth, e.key);
    if (width === null) return;
    e.preventDefault();
    ask(width);
    remember();
  });
  new ResizeObserver(fit).observe(area);
  return fit;
}
