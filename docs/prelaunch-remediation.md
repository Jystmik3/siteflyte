# SiteFlyte pre-launch remediation handoff

This PR is the first batch from a pre-launch review of `633d43d`. It changes or mitigates eight findings. It is not a pentest or a sign-off for production use. Finding IDs below are included so the work can be picked up independently of the original review.

## What changed and why

| Finding | Change | Why |
| --- | --- | --- |
| F01 | The viewers show sampled versus requested area, distinguish coverage outside the raster footprint from NoData inside it, reject calculations with no valid samples, and suppress stockpile differences on partial coverage. | A partial or empty elevation raster previously could look like a valid full-area volume or zero change. |
| F05 | Automatic portal invocation logging is off in the Wrangler template; explicit application logging remains on. The README covers existing configs, downstream logging, and link rotation. | Share URLs act as passwords; full URLs should not be recorded in invocation logs. |
| F07 | Responses to bearer share links use `private, no-store`, including redirects and media ranges. Signed-in asset caching is unchanged. | New reads should reach the authorization check rather than reuse fresh responses cached by the browser. Revocation cannot recall prior downloads or previously cached responses. |
| F08 | The portal returns a non-cacheable `409` when it cannot serve the generation named in a flight file URL, and does not cache unversioned reads. | Readers must not mix byte ranges from different generations. For now a stale viewer needs a reload. |
| F12 | Flight discovery follows R2 pagination, skips unrelated directories and malformed manifests, and caps the number of concurrent manifest reads. | The first page was not necessarily the whole history, and unbounded requests could overload larger copies. |
| F21 | The portal and converter cap request bytes while reading the stream and preserve UTF-8 decoding for signed bodies. | Checking text length after reading the body did not bound memory or enforce the intended byte limit. |
| F22 | The panorama uses a native modal dialog with focus restoration and scoped keyboard handling. | `aria-modal` alone did not keep keyboard users in the modal or return them to the map afterward. |
| F25 | Share-usage tracking runs outside the response path, with a conditional database update at most once per minute. | Telemetry should not block authorized reads or repeatedly write the same timestamp under concurrent requests. |

## Validation on this branch

- **424 JavaScript tests:** portal 324, viewer 70, converter Worker 30. Portal and viewer builds passed; portal and converter Worker TypeScript checks passed.
- **35 Python tests:** packs, publish, units, and status checks. The full native GDAL/PDAL/Docker suite was not run locally.
- **Chrome smoke check:** local home, Guide, and Accounts pages rendered; the site form responded to input and navigation worked; the unpopulated viewer showed the expected guidance. No uncaught JavaScript errors were observed. No populated 2D/3D or screen-reader run, Cloudflare staging run, or production verification was performed.

## Remaining work, in suggested order

### Before using these workflows with client data

| Finding | Recommended follow-up |
| --- | --- |
| F02 | Validate each input's datum and effective vertical unit, normalize or reject ambiguous metadata, persist per-flight native and display scales, and compare against surveyed control points before using volumes or elevation differences for decisions. |
| F03 | Fence publishing by conversion attempt: stage assets under generation-specific keys and atomically promote only the current attempt. Reconcile uncertain dispatches and ensure superseded attempts cannot publish or clean up live files. |
| F04 | Keep the prior complete flight live until a replacement is complete. Make partial publishing explicit and retain the previous generation for rollback. |
| F06 | Back up D1 and R2 to an independent recovery location; test a restore to a separate copy, including media and markups. Define retention and add a recovery window for deletes. |
| F11 | Coordinate flight deletion and site closure with conversion acceptance and publishing. Use tombstones and either drain or fence active jobs when closing. |
| F14 | Make first-flight CRS claims provisional until publish, or require explicit owner confirmation with a guarded reset for an empty site. |
| F15 | Confirm that staff may manage all sites and document what each share mode exposes. Default to finite share expiry; add scoped access or use separate copies if users require isolation. |
| F16 | Make app/viewer checks required in CI and add staging browser-to-Worker smoke tests using non-client fixtures. |
| F17 | Track app and converter revisions as one release; resume partial rollouts, verify dependencies and synthetic conversion, and fail deployment checks when readiness fails. |

### Reliability, usability, and maintainability

| Finding | Recommended follow-up |
| --- | --- |
| F09 | Make multipart finalization idempotent and verify the finalized R2 object when recovering from an interrupted D1 update. |
| F10 | Verify source file identity on upload resume with fingerprints or per-part checksums, not just filename and byte count. |
| F13 | Enforce browser raster memory and window budgets, evict cached handles, support cancellation, and move expensive analysis off the UI thread. |
| F18 | Freeze media assets once ready; replace content with a new ID or immutable generation. |
| F19 | Store site open/close history and finalize billing snapshots instead of recalculating invoices from the latest closure timestamp. |
| F20 | Preflight plan image sizes and PDF pixel budgets, offer lower-resolution processing, and test on lower-memory devices. |
| F23 | Reconcile jobs and sweep abandoned uploads and unreferenced objects on a schedule, preserving live generations and retryable work. |
| F24 | Poll only active jobs, avoid overlapping requests, pause hidden tabs, and refresh the flight list when the published generation changes. |
| F26 | Cache usage inventory and keep durable attempt metrics if usage totals are used operationally or for billing. |
| F27 | Profile startup on representative devices and networks, then set per-route bundle budgets and split measured bottlenecks. |
| F28 | Lock native dependencies, scan the resulting image, and promote the same image tested in CI where supported. |
| F29 | Share measurement-run, raster lifecycle, and markup persistence policies between 2D and 3D while keeping rendering separate. |

### Verify or extend the changes in this PR

- **F01:** Validate both viewers with real survey fixtures, partial coverage, and empty coverage before relying on measurements.
- **F05/F07:** Update each existing deployment's Wrangler config, check dashboard and exported telemetry for full URLs, rotate any logged links, and verify revocation with a disposable staging link. Measure any extra asset reads from the share cache change.
- **F08/F12:** Retain immutable generation manifests and add a graceful stale-viewer reload; consider an indexed flight catalog once copy size warrants it. Test range reads during an actual replacement.
- **F21/F22:** Check edge body limits in staging and test panorama keyboard/focus behavior in a populated viewer across browsers and with assistive technology.
