// A copy's own settings that the viewer needs, read from configuration when a page asks for
// site.json. Nothing here is built into the viewer's files, so one built viewer serves any copy
// and a key never sits in a repository or a build.
//
//   ORG_NAME        who delivers the data: the handover sheet's heading (default "SiteFlyte")
//   CONTACT_NAME    } the "Questions:" line at the foot of the handover sheet; each part is
//   CONTACT_PHONE   } optional, and with none set the line is left off
//   CONTACT_EMAIL   }
//   ESRI_KEY        optional Esri basemap key. Without it the Esri basemaps are not offered.
//   SOURCE_URL      where this copy's source code can be had: the "Source code" link at the foot
//                   of every page, share links included. The license (AGPL-3.0, section 13) asks
//                   that everyone who uses a copy over the network can get the code it runs, so
//                   a copy that runs changed code must point this at its own repository.
//
// The Esri key is sent to every browser that opens a site, share links included: map tiles are
// fetched by the browser, so the key cannot be kept from it. Use a basemap-only key limited to
// this copy's address (a referrer restriction) in your Esri account.
export type ViewerSettings = {
  org: string;
  contact: { name: string; phone: string; email: string };
  esriKey: string | null;
  sourceUrl: string;
};

/** The project's own repository: right for a copy that runs the code unchanged. */
export const DEFAULT_SOURCE_URL = "https://github.com/Jystmik3/siteflyte";

type Env = {
  ORG_NAME?: string;
  CONTACT_NAME?: string;
  CONTACT_PHONE?: string;
  CONTACT_EMAIL?: string;
  ESRI_KEY?: string;
  SOURCE_URL?: string;
};

const MAX = 200;
const text = (v: unknown): string =>
  typeof v === "string" ? v.trim().slice(0, MAX) : "";
// What an Esri key may hold: it goes into tile addresses.
const KEY = /^[A-Za-z0-9_\-.]{10,600}$/;

/** The address the "Source code" link opens: the copy's SOURCE_URL if it is a plain https address. */
export function sourceUrl(env: Pick<Env, "SOURCE_URL">): string {
  const v = typeof env.SOURCE_URL === "string" ? env.SOURCE_URL.trim() : "";
  if (!v || v.length > 300 || /[\s"'<>`\\]/.test(v)) return DEFAULT_SOURCE_URL;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password ? u.href : DEFAULT_SOURCE_URL;
  } catch {
    return DEFAULT_SOURCE_URL;
  }
}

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
    sourceUrl: sourceUrl(env),
  };
}
