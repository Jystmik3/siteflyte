import "leaflet/dist/leaflet.css";
import type { CircleMarker, Map as LeafletMap } from "leaflet";
import { MapPinned, Search, Settings2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";

export type MapSite = {
  code: string;
  name: string;
  client: string | null;
  flights: number;
  latest: string | null;
  manage: boolean;
  location: {
    center: [number, number];
    bounds: [[number, number], [number, number]];
  } | null;
};

// SiteFlyte blue and signal red (the logo's colors).
const PIN = {
  color: "#ffffff",
  weight: 2,
  fillColor: "#1E5BD8",
  fillOpacity: 1,
  radius: 8,
};
const PIN_ON = { ...PIN, fillColor: "#C62828", radius: 11 };
// Contiguous US, for a portal with no located sites yet.
const US: [[number, number], [number, number]] = [
  [24.5, -125],
  [49.5, -66.9],
];

/**
 * Every site the user can open, as pins on a map with a searchable list beside it (the home
 * page's Map view). A row or a pin selects the site; a site with no flight yet has no
 * location and shows in the list only.
 */
export function SitesMap({ sites }: { sites: MapSite[] }) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const pins = useRef(new Map<string, CircleMarker>());
  const rows = useRef(new Map<string, HTMLLIElement>());

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sites;
    return sites.filter((s) =>
      [s.name, s.code, s.client ?? ""].some((v) => v.toLowerCase().includes(q)),
    );
  }, [sites, query]);

  // The map is built after Leaflet loads, which can be later than the effects below first run,
  // so the current search and selection are kept in refs and applied by one function.
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const syncPins = () => {
    const m = map.current;
    if (!m) return;
    const keep = new Set(shownRef.current.map((s) => s.code));
    for (const [code, pin] of pins.current) {
      if (!keep.has(code)) {
        pin.remove();
        continue;
      }
      if (!m.hasLayer(pin)) pin.addTo(m);
      const on = code === selectedRef.current;
      pin.setStyle(on ? PIN_ON : PIN);
      pin.setRadius(on ? PIN_ON.radius : PIN.radius);
      if (on) pin.bringToFront();
    }
  };

  // Leaflet needs the browser: load it after the first render.
  useEffect(() => {
    let cancelled = false;
    void import("leaflet").then((L) => {
      if (cancelled || !mapEl.current || map.current) return;
      const m = L.map(mapEl.current, {
        zoomControl: true,
        attributionControl: true,
      });
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution:
          '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      }).addTo(m);
      for (const s of sites) {
        if (!s.location) continue;
        const [lon, lat] = s.location.center;
        // Leaflet writes a string tooltip as HTML; a text node keeps a site name as text.
        const tip = document.createElement("span");
        tip.textContent = `${s.name} · ${s.code}`;
        const pin = L.circleMarker([lat, lon], PIN)
          .bindTooltip(tip, {
            direction: "top",
            offset: [0, -8],
          })
          .on("click", () => setSelected(s.code))
          .addTo(m);
        pins.current.set(s.code, pin);
      }
      const located = sites.filter((s) => s.location);
      if (located.length === 0) m.fitBounds(US);
      else if (located.length === 1)
        m.fitBounds(located[0].location!.bounds, { maxZoom: 16 });
      else
        m.fitBounds(
          L.latLngBounds(located.flatMap((s) => s.location!.bounds)),
          { padding: [40, 40], maxZoom: 14 },
        );
      map.current = m;
      syncPins();
    });
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
      pins.current.clear();
    };
  }, [sites]);

  // Selecting a site: its pin turns red and the map goes to it; its row scrolls into view.
  useEffect(() => {
    syncPins();
    const site = sites.find((s) => s.code === selected);
    if (site?.location && map.current)
      map.current.flyToBounds(site.location.bounds, {
        maxZoom: 17,
        duration: 0.8,
      });
    rows.current
      .get(selected ?? "")
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected, sites]);

  // Pins follow the search: a site filtered out of the list leaves the map too.
  useEffect(() => {
    syncPins();
  }, [shown]);

  return (
    <div className="sites-map">
      <aside className="sites-map-panel" aria-label="Sites">
        <div className="sites-map-search">
          <TextInput
            label="Search sites"
            isLabelHidden
            placeholder="Search by name, code or client"
            value={query}
            onChange={setQuery}
            startIcon={Search}
            hasClear
          />
        </div>
        <ul className="sites-map-list">
          {shown.length === 0 && (
            <li className="sites-map-empty">
              <Text color="secondary">No sites match “{query.trim()}”.</Text>
            </li>
          )}
          {shown.map((s) => (
            <li
              key={s.code}
              ref={(el) => {
                if (el) rows.current.set(s.code, el);
                else rows.current.delete(s.code);
              }}
              className={s.code === selected ? "on" : undefined}
            >
              <button
                type="button"
                className="sites-map-row"
                aria-pressed={s.code === selected}
                onClick={() => setSelected(s.code)}
              >
                <span className="sites-map-name">
                  <Text weight="medium" maxLines={1}>
                    {s.name}
                  </Text>
                  <Text type="code" color="secondary">
                    {s.code}
                  </Text>
                </span>
                <Text type="supporting" color="secondary" maxLines={1}>
                  {(s.client ? `${s.client} · ` : "") +
                    (s.flights === 0
                      ? "No flights yet"
                      : `${s.flights} flight${s.flights === 1 ? "" : "s"} · latest ${s.latest}`)}
                  {!s.location && s.flights > 0 ? " · not on the map" : ""}
                </Text>
              </button>
              <div className="sites-map-actions">
                <Button
                  label="Open map"
                  href={`/sites/${s.code.toLowerCase()}`}
                  size="sm"
                  variant="primary"
                  icon={<Icon icon={MapPinned} />}
                />
                {s.manage && (
                  <Button
                    label="Manage"
                    href={`/manage/${s.code.toLowerCase()}`}
                    size="sm"
                    icon={<Icon icon={Settings2} />}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      </aside>
      <div
        ref={mapEl}
        className="sites-map-canvas"
        role="region"
        aria-label="Map of sites"
      />
    </div>
  );
}
