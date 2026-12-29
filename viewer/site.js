// Shared site/flight state for the 2D and 3D pages.
// The site manifest (data/<site>/site.json) lists flights; the selected flight lives in the URL hash
// (#20261103) so switching between 2D and 3D keeps the date.
// Where the site's data lives: the page's address names it, ?data=/data/<code> (signed-in staff) or
// ?data=/s/<token>/data (share links). Same-origin paths only. With none named there is no site to
// show; only the viewer's own dev server falls back to /demo (Vite serves ../data there).
import { hasHandover, handoverPanelHtml } from './handover.js';
import { flightFileUrl, pickFlight, nameSameDayFlights, addMediaDays, mapped, watchingFetch, markFlightUpdated, onFlightUpdated, flightsChanged, FLIGHT_UPDATED } from './flightfiles.js';
import { sourceUrl } from './settings.js';

const want = new URLSearchParams(location.search).get('data');
const named = want && /^\/[A-Za-z0-9_\-/]+$/.test(want) && !want.includes('//') ? want.replace(/\/$/, '') : null;
export const DATA_BASE = named ?? (import.meta.env.DEV ? '/demo' : null);
export const NO_SITE = 'No site is named in this address. Open the site from its link.';

export async function loadSite() {
  if (!DATA_BASE) {
    const el = document.getElementById('status') ?? document.getElementById('sheet');
    if (el) el.textContent = NO_SITE;
    await new Promise(() => {}); // nothing to load, and nothing further should run
  }
  const res = await fetch(`${DATA_BASE}/site.json`, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`site.json: HTTP ${res.status}`);
  const site = await res.json();
  site.flights = addMediaDays(site.flights, site.mediaDays);
  nameSameDayFlights(site.flights);
  // Public share links (markups: "none"): hide the measuring tools and markup panels on both
  // pages (style.css), also when the site has no flights yet.
  if (site.markups === 'none') document.body.classList.add('no-measure');
  return site;
}

// null when the site has nothing yet.
export function currentFlight(site) {
  return pickFlight(site.flights, location.hash.slice(1));
}

// A flight's file, versioned so a replaced flight isn't read from the browser cache.
export const flightFile = (f, name) => flightFileUrl(DATA_BASE, f, name);

// A flight replaced while the page is open (flightfiles.js): every fetch on the page (DSM and COG
// range reads, map tiles, point cloud, mesh) is watched for the portal's 409, and site.json is read
// again when the tab comes back (at most once a minute). Either shows one banner with a Reload button.
export function watchFlightUpdates(site) {
  globalThis.fetch = watchingFetch(globalThis.fetch.bind(globalThis), DATA_BASE, location.origin, markFlightUpdated);
  onFlightUpdated(showUpdatedBanner);
  const loaded = mapped(site.flights); // a photo-only date has no files to go out of date
  let last = Date.now();
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || Date.now() - last < 60e3) return;
    last = Date.now();
    try {
      const res = await fetch(`${DATA_BASE}/site.json`, { cache: 'no-cache' });
      if (res.ok && flightsChanged(loaded, (await res.json()).flights)) markFlightUpdated();
    } catch {} // offline or signed out: nothing to say here
  });
}

function showUpdatedBanner() {
  if (document.querySelector('.flight-updated')) return;
  const bar = document.createElement('div');
  bar.className = 'flight-updated';
  bar.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.textContent = FLIGHT_UPDATED;
  const btn = document.createElement('button');
  btn.textContent = 'Reload';
  btn.onclick = () => location.reload();
  bar.append(text, btn);
  document.body.append(bar);
}

// Sidebar "Handover" section for the shown flight (both pages). Hidden in compare and for flights
// without a handover sheet in site.json.
export function renderHandoverPanel(el, site, flight, compare) {
  if (!el) return;
  if (compare || !hasHandover(flight)) { el.hidden = true; el.innerHTML = ''; return; }
  el.innerHTML = handoverPanelHtml(site, flight, `./handover.html${location.search}#${flight.dir}`);
  el.hidden = false;
}

// "20261103" → Date (local), for spacing the dots on the timeline.
const dirDate = (f) => {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(f.dir);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
};
const longDate = (f) =>
  (dirDate(f)?.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) ?? f.short ?? f.dir) + (f.nth ? ` (${f.nth})` : '');

// Flight dates: a thin line across the top with a dot per flight, dates alternating above and below.
export function renderTimeline(el, site, current, onPick) {
  el.innerHTML = '';
  el.append(timelineRail(site.flights, current, onPick));
  // When the strip scrolls (many flights, narrow screen), start with the shown date in view.
  requestAnimationFrame(() => el.querySelector('.tl-dot.on')?.scrollIntoView({ block: 'nearest', inline: 'center' }));
}

function timelineRail(flights, current, onPick) {
  const rail = document.createElement('div');
  rail.className = 'tl-rail';
  // Room for a label every other dot; more flights than fit → the strip scrolls sideways.
  rail.style.minWidth = `${flights.length * 58}px`;
  const line = document.createElement('div');
  line.className = 'tl-line';
  rail.append(line);
  const t = flights.map((f) => dirDate(f)?.getTime() ?? 0);
  const t0 = Math.min(...t);
  const span = Math.max(...t) - t0;
  const n = flights.length;
  flights.forEach((f, i) => {
    // Partly by date, mostly evenly spaced: shows the longer gaps between flights, but close dates
    // keep enough room that labels on the same side never touch.
    const even = n === 1 ? 0.5 : i / (n - 1);
    const byDate = span ? (t[i] - t0) / span : even;
    const at = 6 + 88 * (0.3 * byDate + 0.7 * even);
    const b = document.createElement('button');
    b.className = 'tl-dot' + (f === current ? ' on' : '') + (i % 2 ? ' below' : '') +
      (n > 1 && i === 0 ? ' first' : '') + (n > 1 && i === n - 1 ? ' last' : '');
    b.style.left = `${at}%`;
    b.title = f.mediaOnly ? `${longDate(f)}: photos and videos, no map` : f.label ?? longDate(f);
    b.setAttribute('aria-current', f === current ? 'date' : 'false');
    b.innerHTML = `<span class="tl-date">${longDate(f)}</span>`;
    b.onclick = () => { if (f !== current) onPick(f); };
    rail.append(b);
  });
  return rail;
}

// The "Source code" link at the right end of the status bar, for everyone, share links included:
// the license (AGPL-3.0) asks that whoever uses a copy can get the code it runs.
function sourceLink(site) {
  const bar = document.querySelector('footer.statusbar');
  const href = sourceUrl(site);
  if (!bar || !href || bar.querySelector('.source-link')) return;
  const a = document.createElement('a');
  a.className = 'source-link';
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.textContent = 'Source code';
  a.title = 'SiteFlyte is open-source software (AGPL-3.0)';
  bar.append(a);
}

// Portal header: the site's client logo (if it has one) ahead of everything, for everyone, share
// links included. "SiteFlyte" goes home for signed-in users (not on share links), and the site's
// managers get a Manage link (site.json says `manage: true` only for them).
export function decorateHeader(site) {
  sourceLink(site);
  const brand = document.querySelector('header strong');
  if (!brand) return;
  if (typeof site.logo === 'string' && /^\d+$/.test(site.logo)) {
    const logo = document.createElement('img');
    logo.className = 'client-logo';
    logo.src = `${DATA_BASE}/logo?v=${site.logo}`;
    logo.alt = 'Client logo';
    const sep = document.createElement('span');
    sep.className = 'sep';
    sep.textContent = '|';
    logo.onerror = () => { logo.remove(); sep.remove(); };
    brand.before(logo, sep);
  }
  if (!DATA_BASE.startsWith('/data/')) return;
  const home = document.createElement('a');
  home.href = '/';
  home.textContent = brand.textContent;
  home.style.cssText = 'color:inherit;font-weight:600;text-decoration:none';
  brand.replaceWith(home);
  if (site.manage) {
    const m = document.createElement('a');
    m.href = `/manage/${String(site.site).toLowerCase()}`;
    m.textContent = 'Manage';
    m.style.cssText = 'color:var(--accent);margin-left:auto';
    document.querySelector('header').append(m);
  }
}

// Sidebar collapse handle (both pages). On phones it always starts collapsed, since open it covers most
// of the map; on wider screens the choice is remembered per browser. onResize lets the map/3D view refit.
export function setupSidebar(onResize) {
  const phone = matchMedia('(max-width: 700px)').matches;
  const KEY = 'wdd-portal-panel-collapsed';
  const btn = document.createElement('button');
  btn.className = 'panel-handle';
  document.body.append(btn);
  const apply = (collapsed) => {
    document.body.classList.toggle('panel-collapsed', collapsed);
    btn.textContent = collapsed ? '›' : '‹';
    btn.title = collapsed ? 'Show the sidebar' : 'Hide the sidebar';
    btn.setAttribute('aria-label', btn.title);
    btn.setAttribute('aria-expanded', String(!collapsed));
    requestAnimationFrame(() => { onResize?.(); window.dispatchEvent(new Event('resize')); });
  };
  let collapsed = phone;
  if (!phone) try { collapsed = localStorage.getItem(KEY) === '1'; } catch {}
  btn.onclick = () => {
    collapsed = !collapsed;
    if (!phone) try { localStorage.setItem(KEY, collapsed ? '1' : '0'); } catch {}
    apply(collapsed);
  };
  apply(collapsed);
}
