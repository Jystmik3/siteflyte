import { createFileRoute } from "@tanstack/react-router";
import { Printer } from "lucide-react";
import type { ReactNode } from "react";
import { AppShell } from "@/client/components/AppShell";
import { Button } from "@/client/components/ui/button";

/*
 * The guide for people who run sites. Written against what is built: if a Manage-page
 * label, limit or message changes, change it here too. Printable, so it can be saved as a
 * PDF and sent with an invite.
 *
 * Signing in, exporting, adding a site, uploading, sharing and troubleshooting live on the
 * public help pages (siteflyte.com/help, repo siteflyte-site): here they are only a summary
 * and a link, so the instructions exist once. Change those steps there.
 */

export const Route = createFileRoute("/guide")({
  head: () => ({ meta: [{ title: "Guide · SiteFlyte" }] }),
  component: Guide,
});

// The app frame scrolls inside a fixed-height box; for printing, let the page run long,
// drop the top bar and the print button, and print dark text on white.
const PRINT_CSS = `
@media print {
  header, .no-print { display: none !important; }
  html, body, #root { height: auto !important; overflow: visible !important; }
  .h-dvh { height: auto !important; display: block !important; }
  .overflow-y-auto { overflow: visible !important; }
  html, body, main, section, div, p, li, td, th, h1, h2, h3, strong, code, span {
    background: #fff !important; color: #111 !important;
  }
  main { padding-top: 0 !important; padding-bottom: 0 !important; }
  section { break-inside: avoid-page; }
  a { color: #111 !important; text-decoration: none !important; }
  a.help-link::after { content: " (" attr(href) ")"; }
}`;

function H2({ n, children }: { n: number; children: ReactNode }) {
  return (
    <h2 className="text-lg font-semibold">
      <span className="mr-2 text-muted-foreground">{n}.</span>
      {children}
    </h2>
  );
}

function Section({ children }: { children: ReactNode }) {
  return <section className="space-y-3">{children}</section>;
}

function Note({ children }: { children: ReactNode }) {
  return (
    <p className="rounded-lg border border-border bg-card px-4 py-3 text-sm">
      {children}
    </p>
  );
}

/** A link to a public help page; printed with its address. */
function HelpLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a
      href={`https://siteflyte.com/help/${to}`}
      target="_blank"
      rel="noreferrer"
      className="help-link text-primary hover:underline"
    >
      {children}
    </a>
  );
}

/** A label exactly as it appears in the portal. */
function UI({ children }: { children: ReactNode }) {
  return <strong className="font-semibold">{children}</strong>;
}

const list = "list-disc space-y-1.5 pl-5";
const steps = "list-decimal space-y-1.5 pl-5";

function Guide() {
  return (
    <AppShell>
      <style>{PRINT_CSS}</style>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">Guide</h1>
          <Button
            size="sm"
            variant="outline"
            className="no-print ml-auto"
            onClick={() => window.print()}
          >
            <Printer /> Print or save as PDF
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          How to run your sites in SiteFlyte: set up
          a site, upload flights from your photogrammetry software, add photos, videos and plans,
          and give your clients a link. Everything happens in your web browser;
          there is nothing to install. Some steps are on the public{" "}
          <HelpLink to="">SiteFlyte help pages</HelpLink>, which open in a new
          tab.
        </p>
      </div>

      <div className="space-y-10 text-sm leading-relaxed">
        <Section>
          <H2 n={1}>Getting in</H2>
          <p>
            Accounts are for the owner and staff of this copy. You sign in with
            a 6-digit code sent to your email; there is no password. Clients
            never need an account: they open their site with the share link you
            send them.
          </p>
          <p>
            How to sign in, and what to do if the code doesn't arrive:{" "}
            <HelpLink to="sign-in">Signing in</HelpLink>.
          </p>
        </Section>

        <Section>
          <H2 n={2}>Exporting from your photogrammetry software</H2>
          <p>
            Export in a projected coordinate system, with heights on NAVD88
            where you can, and use the same system for every flight on a site.
            Only the orthomosaic is required; a DSM, point cloud and 3D mesh add
            elevations, volumes and the 3D view.
          </p>
          <p>
            Settings, file names, and what to change if a flight is refused:{" "}
            <HelpLink to="export">
              Exporting from your photogrammetry software
            </HelpLink>
            .
          </p>
        </Section>

        <Section>
          <H2 n={3}>Adding a site</H2>
          <p>
            Fill in <UI>Add a site</UI> on <UI>Your sites</UI>, then click the
            site's <UI>Manage</UI> button: most of what follows happens there.
            Each date on the Manage page has its own page for that day's flight,
            photos, 360° panoramas and videos.
          </p>
          <p>
            Site codes, dates, and closing or removing a site:{" "}
            <HelpLink to="add-a-site">Adding a site</HelpLink>.
          </p>
        </Section>

        <Section>
          <H2 n={4}>Uploading a flight</H2>
          <p>
            Open the flight's date from the Manage page, click{" "}
            <UI>Pick the export folder</UI> under <UI>Flight data</UI>, then{" "}
            <UI>Upload and convert</UI>.{" "}
            <UI>Keep the tab open while it uploads.</UI> Once the files are in
            you can close it. Most flights take 10 to 20 minutes to convert.
          </p>
          <p>
            All the steps, several flights on one date, adding only a mesh,
            picking up a stopped upload and removing a flight:{" "}
            <HelpLink to="upload-a-flight">Uploading a flight</HelpLink>.
          </p>
          <p>
            A flight, photo, panorama, video, plan or markup you delete
            disappears for everyone at once. For 30 days an owner can{" "}
            <UI>Restore</UI> it or <UI>Delete permanently</UI> under{" "}
            <UI>Recently deleted</UI> on the site's Manage page; after 30 days it
            is removed for good. That includes a markup deleted by someone with
            a "Can mark up" link. If you upload a flight for the same date
            meanwhile, it is added as another flight.
          </p>
        </Section>

        <section id="big-flights" className="space-y-3">
          <H2 n={5}>Fitting a big flight under 7 GB</H2>
          <p>
            One upload can be up to 7 GB. The limit is for each upload, not for
            the site, so the first thing to try is uploading the mesh by itself.
            Flights near the limit have not been tried much, so test one before
            you promise it to a client.
          </p>
          <p>
            What to try, in order:{" "}
            <HelpLink to="upload-a-flight#big-flights">
              Fitting a big flight under 7 GB
            </HelpLink>
            .
          </p>
        </section>

        <Section>
          <H2 n={6}>Photos, 360° panoramas and videos</H2>
          <p>
            Add these on a date's page. Each one is pinned on the map where it
            was taken and filed under that date, whatever day the camera
            recorded. A date can hold them before its flight is uploaded;
            clients see the date, and what is filed under it, once it has a
            flight. To move one to another date, use <UI>move to</UI> under its
            name.
          </p>
          <ul className={list}>
            <li>
              <UI>Add photos</UI>: JPGs straight from the drone (they carry the
              GPS position and camera direction). Stitched 360° panoramas from
              the drone are recognized and open in a 360° viewer. Give each one
              a name, such as "North elevation".
            </li>
            <li>
              <UI>Add a video</UI>: first pick the original from the drone,
              which is read for its flight path. Then, usually, the version to
              show: an H.264 MP4 of the same clip, not trimmed (for example a
              graded 1080p export). Only the version to show is uploaded. Leave
              it empty to upload the original itself, which works only if the
              drone recorded H.264. Many drones record HEVC (H.265) instead, even
              though the file is still an MP4; the portal tells you. The two
              must be the same length, or the path won't line up and the portal
              says so under the <UI>Upload video</UI> button.
            </li>
          </ul>
          <Note>
            Videos currently read the flight path from DJI Mini 5 Pro originals.
            If your drone isn't supported yet, tell whoever runs this copy.
          </Note>
        </Section>

        <Section>
          <H2 n={7}>Plans</H2>
          <ol className={steps}>
            <li>
              Under <UI>Plan overlays</UI>, click <UI>Add a plan</UI>: a PDF
              (pick the sheet from the set), PNG or JPG. A white background is
              made clear.
            </li>
            <li>
              Click <UI>Place on map</UI>. Line it up by matching points (click
              the same spot on the plan and on the map, a few times, spread out)
              or by dragging, scaling and rotating it.
            </li>
            <li>
              Clients see a plan only once it's placed (
              <UI>Not placed yet: clients don't see it</UI>). Everyone gets a
              show/hide switch and an opacity slider. A plan shows on every
              flight date.
            </li>
          </ol>
        </Section>

        <section id="dxf" className="space-y-3">
          <H2 n={8}>Design drawings (DXF) and project coordinates</H2>
          <p>
            Under <UI>Plan overlays</UI>, <UI>Add a plan</UI> also takes a
            DXF. The drawing is read in your browser and drawn on the map as
            sharp lines, with a show/hide box for each CAD layer. Before the
            upload you can switch off layers you don't need; they start hidden
            on the map.
          </p>
          <p>
            Engineers often draw in their own coordinates, so a drawing can
            land far from the site. Under <UI>Project coordinates</UI>, load
            the surveyor's control points (their CSV) and your shots of the
            same points (your CSV, in the site's state plane). SiteFlyte pairs
            them by name, shows how far off each one is in feet, and says in
            plain words whether the surveyor works in state plane, a modified
            state plane or a local grid. Click <UI>Use for this site</UI>, and
            every DXF from that surveyor lands in the right place. If a point
            is marked red, check it or switch it off.
          </p>
          <p>
            No control points? Upload the DXF anyway and click{" "}
            <UI>Line it up</UI>: click a sharp spot on the drawing (a building
            corner, a curb return), then the same spot on the map, at three or
            more places spread across the site. A drawing that needs a look
            shows <UI>Check on map</UI>, and clients don't see it until you
            click <UI>Looks right</UI>.
          </p>
          <Note>
            Have a DWG? SiteFlyte reads DXF only. If you have CAD software
            (BricsCAD, AutoCAD or whatever you use), open the DWG and Save As
            DXF. Without CAD software, a free online converter such as
            CloudConvert (cloudconvert.com) does it in your browser. It uploads
            the file to their service to convert it, so check that your client
            is fine with that first.
          </Note>
        </section>

        <Section>
          <H2 n={9}>Giving a client access</H2>
          <p>
            Clients don't sign in. You make them a link under{" "}
            <UI>Share links</UI> on the Manage page: <UI>Public</UI>,{" "}
            <UI>View only</UI> or <UI>Can mark up</UI>.{" "}
            <UI>Copy the link right away: it's shown only once.</UI> Anyone with
            a link can open the site, so treat links like keys.
          </p>
          <p>
            What each kind of link shows, how long it lasts and how to switch it
            off:{" "}
            <HelpLink to="share-with-a-client">
              Sharing a site with a client
            </HelpLink>
            .
          </p>
        </Section>

        <Section>
          <H2 n={10}>What your client sees</H2>
          <ul className={list}>
            <li>
              The site map with the orthomosaic over a satellite or topo
              basemap, with a date strip to move between flights.
            </li>
            <li>
              Elevation coloring from the DSM, and the change in elevation
              between two dates.
            </li>
            <li>
              Measuring: distance, area and volume (in ft, acres and yd³), and a
              side-by-side swipe comparing two dates.
            </li>
            <li>
              A <UI>Markups and measurements</UI> switch under Layers, in 2D and 3D.
              Turning it off clears them from your own screen; nothing is deleted
              and nobody else's view changes.
            </li>
            <li>
              A tool bar on the left edge of the map (and the 3D view): Pan, then
              the measure tools (Distance, Area, Volume), then the marking tools.{' '}
              <UI>Point</UI> drops a numbered pin that keeps the spot's coordinates
              and elevation. <UI>Circle</UI>, <UI>Rectangle</UI> (2D) and{' '}
              <UI>Polygon</UI> (any outline) mark an area that needs attention and show
              the name you give them, not a measurement. Hover a tool to see its name.{' '}
              <UI>Markup report (PDF)</UI>: a page for each markup with a picture of
              the map around it, its measurement or location (Circle, Rectangle and
              Polygon have none) and its description.
            </li>
            <li>A 3D view with the point cloud and textured mesh.</li>
            <li>
              Your photos, 360° panoramas, videos with their flight path, and
              placed plans.
            </li>
          </ul>
          <p>
            It works on phones too. Open your own share link once to see exactly
            what your client sees.
          </p>
        </Section>

        <Section>
          <H2 n={11}>When something goes wrong</H2>
          <p>
            Look for a message near the button you clicked, or on the date's
            page: it says what happened and what to do next. For a refused
            flight, a failed conversion, a stopped upload or a missing part, see{" "}
            <HelpLink to="troubleshooting">When something goes wrong</HelpLink>.
          </p>
          <p>
            Still stuck? Contact whoever runs this copy with the site code, the
            flight date and the message you saw.
          </p>
        </Section>
      </div>
    </AppShell>
  );
}
