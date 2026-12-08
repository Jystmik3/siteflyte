import type { sites } from "@/db/schema";

// What `site.json` tells the viewer about the site's coordinate system.
// `crs` is the horizontal code plus "+<number>" for an EPSG vertical datum
// (DEMO: "EPSG:6428+6360"); the viewer splits it on "+". All null until the
// site has a system. `heightsWarning`: heights were uploaded with no datum.
export function siteCrsJson(site: typeof sites.$inferSelect): {
  crs: string | null;
  units: string | null;
  vUnits: string | null;
  crsName: string | null;
  vName: string | null;
  proj4: string | null;
  heightsWarning: boolean;
} {
  const vertical = /^EPSG:(\d+)$/.exec(site.vDatum ?? "");
  return {
    crs: site.crsCode ? site.crsCode + (vertical ? `+${vertical[1]}` : "") : null,
    units: site.crsUnit,
    vUnits: site.vUnit,
    crsName: site.crsName,
    vName: site.vName,
    proj4: site.crsProj4,
    heightsWarning: site.vDatum === "none",
  };
}
