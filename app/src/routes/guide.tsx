import { createFileRoute } from "@tanstack/react-router";
import { Printer } from "lucide-react";
import type { ReactNode } from "react";
import { AppShell } from "@/client/components/AppShell";
import { Button } from "@/client/components/ui/button";

/*
 * The guide for people who run sites. Written against what is built: if a Manage-page
 * label, limit or message changes, change it here too. Printable, so it can be saved as a
 * PDF and sent with an invite.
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
          there is nothing to install.
        </p>
      </div>

      <div className="space-y-10 text-sm leading-relaxed">
        <Section>
          <H2 n={1}>Getting in</H2>
          <p>
            Accounts are for the owner and staff of this copy. To sign in,
            enter your email address and you are sent a 6-digit code; there
            is no password. The code works once, for 10 minutes, in the
            browser you asked from. A sign-in lasts 30 days on that device.
          </p>
          <p>
            Your mailbox is the key to your account, so turn on two-step
            sign-in for your email. The owner adds and removes people on the
            Accounts page and can read the sign-in log there.
          </p>
          <p>
            Clients never need an account: they open their site with the
            share link you send them.
          </p>
        </Section>

        <Section>
          <H2 n={2}>Exporting from your photogrammetry software</H2>
          <p>
            The portal reads the standard exports of photogrammetry software
            (PIX4Dmatic, Metashape, DroneDeploy, OpenDroneMap and others).
            Before you export, set:
          </p>
          <ul className={list}>
            <li>
              <UI>A projected coordinate system</UI> with a horizontal and
              vertical datum, such as your State Plane zone or UTM.
              Latitude/longitude (for example WGS 84 with no projection) is
              refused. Units can be meters, feet or US survey feet.
            </li>
            <li>
              <UI>Heights on NAVD88</UI> (with a geoid, such as GEOID18) where
              you can. Ellipsoidal heights are accepted only if the site's first
              flight was ellipsoidal too, and the site then shows a standing
              note that its heights are ellipsoidal.
            </li>
            <li>
              <UI>The same system for every output</UI> of a flight, and for
              every flight on a site.
            </li>
          </ul>
          <p>Export these (only the orthomosaic is required):</p>
          <ul className={list}>
            <li>
              Orthomosaic, GeoTIFF, with <code>ortho</code> or{" "}
              <code>mosaic</code> in its name (<code>…-orthomosaic.tiff</code>,{" "}
              <code>…-orthophoto.tif</code>), as one whole file, not tiles
            </li>
            <li>
              DSM, GeoTIFF, with <code>dsm</code>, <code>dem</code> or{" "}
              <code>elevation</code> in its name: elevation coloring and volumes
            </li>
            <li>
              Dense point cloud, LAZ (not LAS), with <code>dense</code> or{" "}
              <code>point cloud</code> in its name, or the only{" "}
              <code>.laz</code> file you pick: the 3D view
            </li>
            <li>
              3D mesh, OBJ, with its textures and an <code>offset.xyz</code>{" "}
              file in the same folder: the 3D textured model. PIX4Dmatic writes
              that file; without it the mesh is left out and the flight goes live
              without it
            </li>
          </ul>
          <Note>
            <UI>
              The site's first flight sets its coordinate system and height
              datum.
            </UI>{" "}
            Every later flight must match exactly. A flight in a different
            horizontal system, or with NAVD88 heights on an ellipsoidal site (or
            the other way around), is refused with a message naming both
            systems. Nothing on the site changes; export again in the site's
            system and upload again. The drone's flying height is never checked.
            If the very first upload was in the wrong system and it failed, was
            canceled or was deleted for good, the site forgets that system and
            the next flight sets it. An owner can also use{" "}
            <UI>Reset coordinate system</UI> on the Manage page, which is
            offered while the site has no flights.
          </Note>
          <ul className={list}>
            <li>
              Keep the software's file names. If they start with the date (
              <code>20261201…</code>), the portal fills in the flight date for
              you.
            </li>
            <li>
              Pick one flight's files only. Two files that both look like the
              orthomosaic, DSM or point cloud (for example a DSM and a DEM) stop
              the upload; pick a narrower folder, or use <UI>Pick files</UI>.
            </li>
            <li>
              File names may use letters, numbers, spaces and{" "}
              <code>- _ . + ( )</code> only.
            </li>
            <li>
              <UI>One flight can be up to 7 GB in total.</UI> The portal refuses
              a bigger set before uploading anything. Leave out the mesh, or
              lower the point cloud density, to fit.
            </li>
            <li>
              <UI>Large sites.</UI> What counts is the size of the files, not
              the acres. A site of 100 acres or more, exported at full
              resolution, can go past 7 GB. See{" "}
              <a href="#big-flights" className="text-primary hover:underline">
                Fitting a big flight under 7 GB
              </a>{" "}
              below.
            </li>
            <li>
              <UI>Finished sites.</UI> When a site&apos;s work is done, an owner
              can close it at the bottom of its Manage page. A closed site
              stays online and its share links keep working, but nothing can be
              added or changed until an owner reopens it. Markups still work.
            </li>
            <li>
              <UI>Sites added by mistake.</UI> An owner can remove a site for good
              at the bottom of its Manage page, once it has no flights, photos,
              videos or plans. This can&apos;t be undone.
            </li>
          </ul>
        </Section>

        <Section>
          <H2 n={3}>Adding a site</H2>
          <p>
            On <UI>Your sites</UI>, fill in <UI>Add a site</UI>:
          </p>
          <ul className={list}>
            <li>
              <UI>Code</UI>: 4 letters or digits, such as <code>DEMO</code>.
              Codes are shared across the whole portal, so if yours is taken
              you'll see "already exists": pick another. The code is part of the
              site's address and can't be changed later.
            </li>
            <li>
              <UI>Site name</UI>, and <UI>Client</UI> (optional).
            </li>
          </ul>
          <p>
            The site appears in your list with a <UI>Manage</UI> button. Manage
            is where everything below happens; clicking the site's name opens
            its map.
          </p>
          <p>
            The Manage page lists the site's <UI>Dates</UI>. Each date has its
            own page for that day's flight, photos, 360° panoramas and videos,
            and everything uploaded there is filed under that date. To start a
            new one, pick the day under <UI>Add a date</UI> and click{" "}
            <UI>Open this date</UI>. Share links, plan overlays and the client
            logo belong to the whole site and stay on the Manage page.
          </p>
        </Section>

        <Section>
          <H2 n={4}>Uploading a flight</H2>
          <ol className={steps}>
            <li>
              Open the flight's date from the Manage page. Under{" "}
              <UI>Flight data</UI>, click <UI>Pick the export folder</UI> and choose the flight's{" "}
              <code>exports</code> folder (or <UI>Pick files</UI> to choose
              files yourself).
            </li>
            <li>
              Check what it found and the <UI>Label (optional)</UI>, such as
              "Biweekly flight". If the file names carry a different date than
              the page you are on, it warns you. A date can hold several
              flights, such as an RGB and a thermal flight of the same day: if
              the date already has one, you choose to add this upload as
              another flight (the default) or to replace one of them. The map
              names them "Dec 23, 2026 (1)", "(2)" and so on.
            </li>
            <li>
              To add or replace only the 3D mesh of a flight that is already
              there, pick the mesh folder by itself (the folder with the{" "}
              <code>.obj</code> file and <code>offset.xyz</code>). The
              orthomosaic, elevation model and point cloud stay as they are.
            </li>
            <li>
              Click <UI>Upload and convert</UI>. A progress bar shows how much
              is sent. <UI>Keep the tab open while it uploads.</UI> If the
              connection drops or you close the tab, open the date's page again:
              the flight shows <UI>Upload not finished</UI>. Click{" "}
              <UI>Pick the same files to continue</UI> and choose the same
              export folder: it carries on where it stopped. If a file was
              exported again in the meantime, the portal says so and offers to
              start that file over, so two versions are never mixed.
            </li>
            <li>
              When the files are in, the portal converts them for the web in the
              cloud. You can close the tab now. The steps are:{" "}
              <UI>Check the files</UI> (coordinate systems and heights),{" "}
              <UI>Orthomosaic</UI>, <UI>Elevation model</UI>,{" "}
              <UI>Point cloud</UI>, <UI>3D mesh</UI>, <UI>Publish</UI>. Most
              flights take 10 to 20 minutes.
            </li>
            <li>
              The flight goes live for clients in two stages:{" "}
              <UI>Live in 2D</UI> (map and elevations) first, then 3D when the
              point cloud and mesh are done.
            </li>
          </ol>
          <p>
            To remove a flight, use the trash icon next to it under{" "}
            <UI>Flight data</UI> on its date's page. Clients stop seeing it at
            once. For 30 days it is listed under <UI>Recently deleted</UI> on
            the site's Manage page, where an owner can <UI>Restore</UI> it or{" "}
            <UI>Delete permanently</UI>; after 30 days it is removed for good.
            A new upload for that date meanwhile is added as another flight.
          </p>
          <p>
            A photo, panorama, video, plan or markup you delete works the same
            way: it disappears for everyone at once, and for 30 days an owner
            can <UI>Restore</UI> it or <UI>Delete permanently</UI> under{" "}
            <UI>Recently deleted</UI>. That includes a markup deleted by
            someone with a "Can mark up" link.
          </p>
        </Section>

        <section id="big-flights" className="space-y-3">
          <H2 n={5}>Fitting a big flight under 7 GB</H2>
          <p>
            The 7 GB limit is for one upload, not for the site. It comes from
            the conversion: each upload is converted in the cloud in one go,
            with a fixed amount of memory, disk and time, and 7 GB is the limit
            we set to stay inside that. A 5.4 GB flight took about 10 minutes.
            Flights near the limit have not been tried much, so test one
            before you promise it to a client.
          </p>
          <p>
            Look at the file sizes in your exports folder first: the point
            cloud and the mesh are often the biggest. Then work down this list
            until it fits:
          </p>
          <ol className={steps}>
            <li>
              <UI>Upload the mesh by itself.</UI> Move the mesh folder out of
              the exports folder (or use <UI>Pick files</UI> for the
              orthomosaic, DSM and point cloud) and upload the rest first.
              Once that flight has finished converting, pick the mesh folder
              alone (with its <code>offset.xyz</code>) on the same date&apos;s
              page. Each upload gets its own 7 GB.
            </li>
            <li>
              <UI>Export the point cloud at a lower density</UI> (a larger
              point spacing). For site work you rarely need every point.
            </li>
            <li>
              <UI>Export the orthomosaic and DSM coarser.</UI> Doubling the
              pixel size (for example from 0.4 in to 0.8 in) makes the file
              about a quarter of the size. About 1 in per pixel is plenty for most site work.
            </li>
            <li>
              <UI>Fly higher where you can.</UI> Pixel size grows with height,
              so the whole export shrinks. If one part needs more detail, such
              as a roof, fly the site higher (say 150 ft) and fly that part
              lower (say 100 ft, covering a little past its edges), as another
              flight on the same date.
            </li>
            <li>
              <UI>Split the site.</UI> As a last step, add each area as its own
              site.
            </li>
          </ol>
          <Note>
            An example: a store remodel flown at about 0.4 in per pixel came
            to 17 GB. The plan to bring it under: 150 ft over the lot, 100 ft
            over the roof, and the mesh uploaded by itself.
          </Note>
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
            Clients don't sign in. You send them a <UI>share link</UI>. Under{" "}
            <UI>Share links</UI>:
          </p>
          <ol className={steps}>
            <li>Type a label for who it's for, such as "GC superintendent".</li>
            <li>
              Choose <UI>View only</UI>, <UI>Can mark up</UI> or{" "}
              <UI>Public</UI>. "Can mark up"
              links save measurements and notes that everyone on the site sees
              (good for the superintendent's team). "View only" links see those
              and can measure in their own browser, without saving (good for
              subcontractors). "Public" links show only the maps, 3D views,
              photos and videos for every date: no markups, no plans and no
              measuring. Use one when the link may be passed around, and
              remember that anyone who gets it can see the site.
            </li>
            <li>
              Choose how long the link works: <UI>30 days</UI>,{" "}
              <UI>90 days</UI>, <UI>1 year</UI> (the default) or{" "}
              <UI>No expiry</UI>. Then <UI>Create link</UI>. The list shows the
              day each link stops working. Links made before this choice
              existed keep whatever they had.
            </li>
            <li>
              <UI>Copy the link right away: it's shown only once.</UI> Send it
              by email or text.
            </li>
          </ol>
          <p>What each kind of link shows:</p>
          <ul className={list}>
            <li>
              <UI>Public</UI>: the flights (maps and 3D views), photos,
              panoramas, videos and the client logo. No plans and no markups.
            </li>
            <li>
              <UI>View only</UI>: all of that, plus the plans and the saved
              markups, to look at but not change.
            </li>
            <li>
              <UI>Can mark up</UI>: all of that, and it can add and change
              markups.
            </li>
          </ul>
          <ul className={list}>
            <li>
              Make one link per client or company. Each shows when it was last
              used, and you can switch one <UI>Off</UI> (it stops working at
              once; switch it <UI>On</UI> again any time) or delete it, without
              affecting anyone else.
            </li>
            <li>
              Anyone with a link can open the site, so treat links like keys.
            </li>
          </ul>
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
              <UI>Circle</UI> and <UI>Rectangle</UI> tools (2D) and a{' '}
              <UI>Shape</UI> tool (2D and 3D, any outline) to mark an area that
              needs attention. They show the name you give them, not a measurement.
              <UI>Markup report (PDF)</UI>: a page for each markup with a picture of
              the map around it, its measurement (Circle, Rectangle and Shape have
              none) and its description.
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
          <ul className={list}>
            <li>
              <UI>A conversion fails:</UI> the date's page shows the reason in
              plain words and a <UI>Retry</UI> button. The files stay uploaded,
              so retrying doesn't upload them again. If the reason is a
              coordinate system or height mismatch, retrying won't help: export
              again in the site's system and upload again.
            </li>
            <li>
              <UI>An upload stopped:</UI> while the page is still open, click{" "}
              <UI>Retry</UI>. After closing the tab, the flight shows{" "}
              <UI>Upload not finished</UI>: click{" "}
              <UI>Pick the same files to continue</UI>. To start over, click{" "}
              <UI>Cancel</UI> there.
            </li>
            <li>
              <UI>Nothing seems to happen</UI> after you click a button: look
              for a red message near it, or at the top of that section.
            </li>
            <li>
              <UI>A part is missing</UI> (for example no 3D mesh): the flight
              still goes live with what worked, and the page says what was
              skipped and why.
            </li>
            <li>
              Still stuck? Contact whoever runs this copy with the site code, the flight
              date and the message you saw.
            </li>
          </ul>
        </Section>
      </div>
    </AppShell>
  );
}
