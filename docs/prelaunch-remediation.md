# SiteFlyte pre-launch review: status of each finding

Status on December 30, 2026, checked against the code on `main` at `0c25949`.

In December 2026 a pre-launch review of commit `633d43d` listed 29 findings, F01 to F29. This page says what was done about each one and what is still open. All 29 have changes in the code. Some follow-up checks and smaller recommendations are not done; they are listed under [Still open](#still-open).

This is the project's own status list. It is not a pentest, an independent audit or a statement of measurement accuracy.

## What was done

### Measurements and coordinates

| Finding | Problem | What changed | Commit |
| --- | --- | --- | --- |
| F01 | A partial or empty elevation raster could look like a valid volume or zero change. | The viewers show sampled versus requested area, tell coverage outside the raster from gaps inside it, reject a calculation with no valid samples, and do not show a stockpile difference on partial coverage. | `522a4d5` |
| F02 | Height datum and unit were not checked. | A flight with an elevation model records its height datum and unit, and an unknown height unit fails the conversion. It is compared with the site's previous elevation model: a likely mix of meters and feet fails, and a shift of more than 15 ft with no named datum gives a warning. | `95d953d` |
| F13 | Large areas could use too much browser memory. | Elevation data is read in strips with a pixel limit, old rasters are dropped from memory, and a running calculation can be canceled. | `1d566e6` |
| F14 | The first upload locked a site's coordinate system, even if it failed. | The first claim is provisional until the flight publishes. An owner can reset the system on an otherwise empty site. | `05511ad` |
| F29 | The 2D and 3D viewers each had their own copy of the measurement code. | Both use one shared measurement runner. | `fd35f62` |

### Publishing and uploads

| Finding | Problem | What changed | Commit |
| --- | --- | --- | --- |
| F03 | An old conversion attempt could publish over a newer one. | The converter asks the portal for permission right before each publish and before it deletes replaced files. An old or canceled attempt is refused. | `2bee913`, `1af4142`, `6efdd92` |
| F04 | A failed replacement could damage the live flight. | A replacement goes live all at once, after every part is ready. If any part fails, the live flight is not touched. | `55e103f` |
| F08 | A viewer could mix data from two versions of a flight. | A request for a replaced version gets a `409`, and an open viewer shows a banner that asks the user to reload. | `522a4d5`, `d4fab64` |
| F09 | An interrupted "finish upload" step could leave a file stuck. | The step is safe to repeat, and it checks the stored file. | `f21c1b4` |
| F10 | A resumed upload could join two different files. | Each file has a fingerprint made from its size, date, start and end. If the fingerprint differs, the file must start over. Each part also has a checksum for the transfer. | `0948d23` |
| F11 | Deleting a flight or closing a site could collide with a running conversion. | The same permission check covers deleted flights and closed sites. A site cannot close while a flight is uploading or converting. | `2bee913`, `1af4142`, `6efdd92` |
| F18 | Files of a finished photo, video or plan could be written again. | They are locked once ready. | `69087ae` |

### Data protection and sharing

| Finding | Problem | What changed | Commit |
| --- | --- | --- | --- |
| F05 | Request logs could record share links, which work like passwords. | Automatic request logging is off in the portal's configuration template. | `522a4d5` |
| F06 | There was no independent backup and no way to undo a delete. | Deleted flights, photos, videos, plans and markups can be restored for 30 days, unless the site itself is removed. Backup and restore commands copy the database and files outside Cloudflare. A full restore into a separate copy was tested on December 15, 2026. | `fe1d606`, `387144f`, `f880221` |
| F07 | A browser could reuse saved files after a share link was turned off. | The link is checked on every request. Browsers may keep large files but must ask before each reuse, so a link that is turned off or expired stops on its next request. Files already downloaded or on the screen cannot be recalled. Checked on a staging copy. | `522a4d5`, `213bb11` |
| F15 | Share links never expired by default. | A new link lasts one year unless its maker chooses otherwise. The README says what each kind of link shows, and that staff can manage every site in a copy. | `228392e` |
| F21 | Large requests could use too much memory. | The portal and converter limit the size of a request while they read it. | `522a4d5` |
| F23 | Abandoned uploads and unused files stayed in storage. | A daily clean-up removes them and settles stalled jobs. | `ccd7104` |

### Releases, usability and upkeep

| Finding | Problem | What changed | Commit |
| --- | --- | --- | --- |
| F12 | Sites with many flights could load an incomplete list. | The flight list reads every page of results and limits how many files it reads at once. | `522a4d5` |
| F16 | Checks did not run on every change. | Portal, viewer and converter checks run on every push, and `main` requires them. A separate script checks a deployed copy from outside. | `2752ef2` |
| F17 | The app and converter could be released out of step. | They share a protocol number and refuse a mismatch. An update resumes after a failure, and it checks the versions that answer. | `4092bc9` |
| F19 | Monthly site counts changed when a site was closed later. | Counts come from a history of closing and reopening, and a month's result can be saved. | `77ded20` |
| F20 | A large plan could crash the browser on a small device. | The size of a PNG or JPG is read from its header where possible, before the full image is opened, with a lower limit on small devices. PDF pages are drawn at a size that fits the device. | `1d1acd2` |
| F22 | Keyboard users could leave the panorama window by accident and lose their place. | The panorama is a native dialog that keeps the focus and returns it to the map. | `522a4d5` |
| F24 | The Manage page asked for job status all the time. | It polls often only while a job runs, and it stops in a hidden tab. | `3836082` |
| F25 | Recording that a share link was used could slow down the page. | The record is written after the response, at most once a minute. | `522a4d5` |
| F26 | Usage totals were counted again on each view and lost deleted jobs. | Conversion attempts are kept, and storage counts are saved and refreshed for a limited number of sites each day. | `daced2d` |
| F27 | Nothing limited the size of the viewer's code. | The 2D map and 3D viewer pages have size budgets, and a change that goes over one fails the checks. | `38d00e5` |
| F28 | The converter's software was not locked or scanned. | The geospatial packages are locked. The image is built once, tested, scanned and deployed as that same image. A critical vulnerability with a fix stops the release. | `9fdf09c` |

## Still open

| Finding | What is not done |
| --- | --- |
| F01, F02 | Measurements have not been checked against surveyed control points as part of this work. The height check compares flights with each other, not with the ground. Check against your own control before you use a volume or elevation for a decision. |
| F02 | Mesh heights are not checked, and the meters-against-feet check is an estimate that can miss a case. |
| F03 | The permission check and the publish are two steps. A cancel in the instant between them is not caught. |
| F04 | After a successful replacement, the earlier version is deleted. It is not kept for rollback. |
| F05 | A copy set up before this change needs the logging setting added to its own configuration. Its owner should also look for full share links in old or exported logs, and replace any that are found. |
| F06 | Backups do not start on their own. Whoever runs a copy must schedule them and test a restore. |
| F08 | Older versions of a flight's file list are not kept, so an open viewer must reload after a replacement. Reading a flight during a real replacement has not been recorded as a test. |
| F12 | There is no separate index of flights. It may help a copy with a very large history. |
| F13 | Calculations run in short steps on the page's main thread, not in a separate worker. |
| F15 | Share links made before December 12, 2026 keep their old expiry, often none. Review and replace them. |
| F15 | Staff access cannot be limited to certain sites. Use a separate copy where people must not see each other's sites. |
| F16, F17 | No automatic browser test runs against a staging copy, and an update does not run a sample conversion. |
| F20, F27 | Plan uploads and page loading have not been measured across a range of low-memory devices and slow networks. |
| F21 | Request limits have not been tested at Cloudflare's edge as part of this work. |
| F22 | The panorama has not been tested with a screen reader or across browsers. |
| F23 | A copy set up before December 12, 2026 needs the daily schedule added to its own configuration. |
| F27 | Portal pages and the handover page have no size budget. |
| F28 | System (apt) packages in the converter image are not locked. High-severity scan results are reported but do not stop a release. |
