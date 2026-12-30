// The camera button in the top bar: saves a picture of what the viewer shows (2D map or 3D view)
// as a PNG, named after the site, the date and the view. creditCanvas puts the basemap's credit
// line on a 2D picture, as Esri's and OpenStreetMap's terms ask for anything shown or shared. Each page hands in how to draw its view
// into a canvas; overlays drawn as page elements (open panels, 3D labels) are not in it.

/** "Main St Lot 2026-11-17 2D.png": site and date as shown, characters files can't hold removed. */
export function snapshotName(site, date, mode) {
  const clean = (s) => String(s ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const parts = [clean(site) || 'SiteFlyte', clean(date), mode].filter(Boolean);
  return `${parts.join(' ').slice(0, 140).trim()}.png`;
}

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Wires the button. `draw()` resolves to a canvas of the view, or null; `say(text)` shows a
 * message (the page's status line).
 */
export function setupSnapshot({ button, mode, draw, say }) {
  if (!button) return;
  button.hidden = false;
  button.onclick = async () => {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const canvas = await draw().catch(() => null);
      const blob = canvas && (await new Promise((r) => {
        try { canvas.toBlob(r, 'image/png'); } catch { r(null); } // a basemap without CORS taints it
      }));
      if (!blob) { say("Couldn't make a picture of this view."); return; }
      const site = document.getElementById('site-name')?.textContent;
      const date = document.getElementById('flight')?.textContent;
      save(blob, snapshotName(site, date, mode));
      say('Picture saved to your downloads.');
    } finally {
      button.disabled = false;
    }
  };
}

/** Writes `text` (the map's credit line) in a small band along the bottom of `canvas`. */
export function creditCanvas(canvas, text) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  const ctx = t && canvas.getContext('2d');
  if (!ctx) return canvas;
  const size = Math.max(11, Math.round(canvas.width / 110));
  ctx.font = `${size}px system-ui, sans-serif`;
  const pad = Math.round(size / 2);
  const w = Math.min(canvas.width, ctx.measureText(t).width + pad * 2);
  ctx.fillStyle = 'rgba(255,255,255,.8)';
  ctx.fillRect(canvas.width - w, canvas.height - size - pad * 2, w, size + pad * 2);
  ctx.fillStyle = '#222';
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'right';
  ctx.fillText(t, canvas.width - pad, canvas.height - pad, canvas.width - pad * 2);
  return canvas;
}
