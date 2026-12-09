// A copy's own settings that the viewer needs, read from configuration when a page asks for
// site.json. Nothing here is built into the viewer's files, so one built viewer serves any copy
// and a key never sits in a repository or a build.
//
//   ORG_NAME        who delivers the data: the handover sheet's heading (default "SiteFlyte")
//   CONTACT_NAME    } the "Questions:" line at the foot of the handover sheet; each part is
//   CONTACT_PHONE   } optional, and with none set the line is left off
//   CONTACT_EMAIL   }
//   ESRI_KEY        optional Esri basemap key. Without it the Esri basemaps are not offered.
//
// The Esri key is sent to every browser that opens a site, share links included: map tiles are
// fetched by the browser, so the key cannot be kept from it. Use a basemap-only key limited to
// this copy's address (a referrer restriction) in your Esri account.
export type ViewerSettings = {
  org: string;
  contact: { name: string; phone: string; email: string };
  esriKey: string | null;
};

type Env = {
  ORG_NAME?: string;
  CONTACT_NAME?: string;
  CONTACT_PHONE?: string;
  CONTACT_EMAIL?: string;
  ESRI_KEY?: string;
};

const MAX = 200;
const text = (v: unknown): string =>
  typeof v === "string" ? v.trim().slice(0, MAX) : "";
// What an Esri key may hold: it goes into tile addresses.
const KEY = /^[A-Za-z0-9_\-.]{10,600}$/;

export function viewerSettings(env: Env): ViewerSettings {
  const key = typeof env.ESRI_KEY === "string" ? env.ESRI_KEY.trim() : "";
  return {
    org: text(env.ORG_NAME) || "SiteFlyte",
    contact: {
      name: text(env.CONTACT_NAME),
      phone: text(env.CONTACT_PHONE),
      email: text(env.CONTACT_EMAIL),
    },
    esriKey: KEY.test(key) ? key : null,
  };
}
