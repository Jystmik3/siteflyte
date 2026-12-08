# SiteFlyte

A site-data portal for drone pilots: orthomosaics, elevation, 3D point clouds and meshes,
measurements and volumes, date compare, panoramas, video and plan overlays, by flight date.
Clients open a site with a share link; they never need an account.

**Status: private work in progress.** This repository is being prepared for an open-source
release. It is not ready to install yet: sign-in and the install script are still to come. The name "SiteFlyte" and its logo are not covered by the
code license.

## What is here

| Folder | What it is |
|---|---|
| `app/` | The portal: a Cloudflare Worker (TanStack Start, React) with a D1 database and an R2 bucket |
| `viewer/` | The map and 3D viewer, built with Vite into `app/public/viewer` |
| `converter/` | The flight converter: a Worker (`worker/`) that runs a container (`container/`) |

SiteFlyte runs on Cloudflare. A copy needs a Cloudflare account on the Workers Paid plan
plus storage.

## Working on it locally

Needs Node 22 or newer and pnpm.

```sh
# 1. Build the viewer into the app
cd viewer
npm ci
npm run build:portal

# 2. Run the app
cd ../app
pnpm install
cp .dev.vars.example .dev.vars      # set DEV_SIGN_IN_EMAIL
pnpm db:migrate:local
pnpm dev                            # http://127.0.0.1:3001
```

Local development uses local stand-ins for the database and file storage; it never touches
a real copy.

### Signing in

Real sign-in (a code sent by email, with owner and staff accounts) is not built yet. Until
it is, `DEV_SIGN_IN_EMAIL` in `app/.dev.vars` signs every local request in as that person.
It works only on the Vite dev server on localhost: a built or deployed copy ignores it
(`app/src/server/session.ts`, with tests). On a deployed copy today, share links are the
only way in.

### Checks

```sh
cd app && pnpm test && pnpm build
cd viewer && npm test
cd converter/worker && npm test && npx tsc --noEmit
cd converter/container/tests && python -m unittest test_packs test_publish test_units test_status_check
```

`test_crsinfo.py` needs GDAL and runs inside the converter's Docker image.

## Deploying a copy

Each copy has its own config file, `app/wrangler.<name>.jsonc` (not committed: it holds that
copy's database id and domain). Start from `app/wrangler.jsonc`, then:

```sh
cd app
pnpm deploy:copy wrangler.<name>.jsonc   # applies migrations, builds, deploys
```

## License

GNU Affero General Public License v3.0 only (see `LICENSE`). The name "SiteFlyte" and its
logo are not covered by the code license.

## Settings

| Where | Name | What it does |
|---|---|---|
| `app/wrangler.jsonc` vars | `ORG_NAME` | The name staff markups are signed with |
| `app/wrangler.jsonc` vars | `CONVERTER_URL` | The converter Worker's address |
| secret (app and converter) | `CONVERTER_KEY` | Signs the calls between the app and the converter |
| `viewer/.env` (build time) | `VITE_ESRI_KEY` | Optional Esri basemap key; without it the Esri basemaps are hidden |
| `viewer/.env` (build time) | `VITE_ORG_NAME`, `VITE_CONTACT_*` | Name and contact line on the handover sheet |

Basemaps: the sites map uses OpenStreetMap tiles, which have a usage policy every copy
must follow. Esri basemaps need your own key.
