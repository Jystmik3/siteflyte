/*
 * Which public help page (siteflyte.com/help, repo siteflyte-site) answers a flight message.
 * The messages come from the file check (flightFiles.ts), the server (src/server/flights.ts)
 * and the converter (converter/container/app), so they are matched by their wording;
 * helpLinks.test.ts reads those sources and fails when the wording there changes.
 */

const HELP_URL = "https://siteflyte.com/help/";

/** A help page's address: `to` is its name and section, such as "export#refused"; "" is the list. */
export const helpUrl = (to: string) => HELP_URL + to;

export type Help = { to: string; label: string };

const RULES: [RegExp, Help][] = [
  [
    /the limit is 7 GB|is larger than SiteFlyte takes/,
    { to: "upload-a-flight#big-flights", label: "How to fit a big flight" },
  ],
  [
    /Export it again in the site's system/,
    { to: "export#refused", label: "How to match the site's system" },
  ],
  [
    /heights look like they are in a different unit|heights differ from the previous flight|files are in latitude\/longitude|has no coordinate system|in different coordinate systems|have different height systems|in a unit SiteFlyte doesn't take|uses a unit other than/,
    { to: "export#settings", label: "What to set before you export" },
  ],
  [
    /isn't a file name the converter can use|^More than one .+ found/,
    { to: "export#names", label: "How to name and pick the files" },
  ],
  [
    /^No orthomosaic found|^A flight needs an orthomosaic|^The 3D mesh (folder )?needs its|^The 3D mesh couldn't be built|isn't a (GeoTIFF|LAZ)/,
    { to: "export#files", label: "What to export" },
  ],
  [
    /no flight on .+ to add the 3D mesh to/,
    { to: "upload-a-flight#more", label: "How to add only a mesh" },
  ],
  [
    /^This isn't the same file as before|changed since this upload started/,
    { to: "upload-a-flight#resume", label: "How to continue an upload" },
  ],
];

/** The help for a flight message, or null when no page answers it. */
export function helpFor(message: string): Help | null {
  return RULES.find(([re]) => re.test(message))?.[1] ?? null;
}

/** For a failed conversion, or an upload that stopped, whose message has no page of its own. */
export const FAILED_HELP: Help = {
  to: "troubleshooting#failed",
  label: "What to do when a conversion fails",
};
export const STOPPED_HELP: Help = {
  to: "troubleshooting#stopped",
  label: "What to do when an upload stops",
};
