// Printable handover sheet for one flight: handover.html?data=<base>#<yyyymmdd>
import { loadSite, currentFlight } from './site.js';
import { handoverSheetHtml, hasHandover, HANDOVER_CSS } from './handover.js';
import { orgName } from './settings.js';

const style = document.createElement('style');
style.textContent = HANDOVER_CSS;
document.head.append(style);

const sheet = document.getElementById('sheet');
document.getElementById('print').onclick = () => window.print();
document.getElementById('back').href = `./map.html${location.search}${location.hash}`;

try {
  const site = await loadSite();
  const flight = currentFlight(site);
  if (!hasHandover(flight)) {
    sheet.innerHTML = '<p class="ho-error">There is no handover sheet for this flight yet.</p>';
  } else {
    // The portal link only makes sense for signed-in members (/data/<code>), not share links.
    const m = /^\/data\/([a-z0-9]{4})$/.exec(new URLSearchParams(location.search).get('data') ?? '');
    const portalUrl = m ? `${location.origin}/sites/${m[1]}` : undefined;
    sheet.innerHTML = handoverSheetHtml(site, flight, { portalUrl });
    document.title = `${site.name ?? site.site} ${flight.date} handover · ${orgName(site)}`;
  }
} catch (e) {
  sheet.innerHTML = '<p class="ho-error">The handover sheet could not be loaded.</p>';
  console.error(e);
}
