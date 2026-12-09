# SiteFlyte

A site-data portal for drone pilots: orthomosaics, elevation, 3D point clouds and meshes,
measurements and volumes, date compare, panoramas, video and plan overlays, by flight date.
Clients open a site with a share link; they never need an account.

**Status: private work in progress.** This repository is being prepared for an open-source
release. It is not ready to install yet: the install script is still to come, and the sign-in
code has not had its independent security review. The name "SiteFlyte" and its logo are not covered by the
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
cp .dev.vars.example .dev.vars
pnpm db:migrate:local
pnpm account owner you@example.com --local   # your local owner account
pnpm dev                            # http://127.0.0.1:3001
```

Local development uses local stand-ins for the database and file storage; it never touches
a real copy.

### Signing in locally

Sign-in works locally as it does on a real copy, except that no email is sent: the message
with the 6-digit code is printed in the `pnpm dev` terminal. A built or deployed copy never
prints codes.

To skip sign-in while working, set `DEV_SIGN_IN_EMAIL` in `app/.dev.vars`: every local
request is then signed in as that made-up owner. It works only on the Vite dev server on
localhost; a built or deployed copy ignores it (`app/src/server/session.ts`, with tests).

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

### The converter

Flights are converted in a container on Cloudflare, never on your own computer. The
container is built and deployed by the `converter` workflow on GitHub, so you do not need
Docker installed. Once per repository:

1. In Cloudflare, create an API token from the "Edit Cloudflare Workers" template and add
   the account permission "Containers: Edit". Limit it to your one account.
2. In the GitHub repository, under Settings, Secrets and variables, Actions, add two
   repository secrets: `CLOUDFLARE_API_TOKEN` (the token) and `CLOUDFLARE_ACCOUNT_ID`.

Then, for each copy:

1. On GitHub, open Actions, `converter`, "Run workflow". Enter the app's address. For a
   second copy (a staging one, say) also enter its own Worker name and its R2 bucket.
2. Give the converter and the app the same long random key:
   `wrangler secret put CONVERTER_KEY --name <converter name>` and, in `app/`,
   `wrangler secret put CONVERTER_KEY -c wrangler.<name>.jsonc`.
3. Put the converter's address in the copy's `CONVERTER_URL` and deploy the app again.

## Accounts and sign-in

Accounts are for the owner and their staff. Clients never get one: they use share links.

- **Signing in:** enter your email address, get a 6-digit code by email, enter it. No
  passwords. A code works once, for 10 minutes, and stops after 5 tries. Enter it in the
  browser you asked from: it does not work anywhere else. (Reading the email on your phone
  and typing the code on your computer is fine.) A sign-in lasts 30 days per device (90 days
  at most before a new code is needed).
- **If someone else keeps asking for codes for your address,** they cannot get in, and they
  cannot stop you on a browser you have signed in from before. On a browser that is new to
  you, you may be told "too many code requests" for a while; wait 15 minutes, use a browser
  you have used before, or ask whoever runs the copy for a one-time code.
- **Two levels:** an owner does everything, including the Accounts page. Staff do all site
  work but cannot change accounts.
- **The Accounts page** (owner): add a person, set their level, switch them off (which signs
  them out at once), sign them out everywhere, remove them, and read the sign-in log.
- **Your mailbox is the key.** Anyone who can read an owner's email can sign in as them.
  Turn on two-step sign-in for every mailbox that has an account.

### The first owner, and getting back in

Nothing on the website can create an owner. The account command does, and it needs control
of the copy's Cloudflare account (it writes to the copy's database with Wrangler):

```sh
cd app
pnpm account owner you@example.com --config wrangler.<name>.jsonc    # create the first owner
pnpm account code you@example.com --config wrangler.<name>.jsonc     # a one-time code, if email is down or for support
pnpm account email old@example.com new@example.com --config wrangler.<name>.jsonc
```

The one-time code is 12 digits and works once, for 10 minutes. On the sign-in page, enter the
email address, choose "I already have a code", and type it in.

Add `--local` to work on the local development database instead. Every use is written to
the copy's sign-in log. A copy with no owner refuses every sign-in.

### Email

Sign-in codes and invites are sent by email, so a copy needs a way to send. Two are built
in, chosen with `EMAIL_PROVIDER`:

| `EMAIL_PROVIDER` | Needs |
|---|---|
| `cloudflare` (default) | Cloudflare Email Service: the `send_email` binding named `EMAIL` (already in `wrangler.jsonc`), the Workers Paid plan, and the domain of `EMAIL_FROM` set up for Email Sending in the same Cloudflare account. The service is in beta. |
| `resend` | A [Resend](https://resend.com) account with the domain of `EMAIL_FROM` verified, and the key stored as a secret: `wrangler secret put RESEND_API_KEY`. Resend's free plan (100 emails a day) is enough for a self-hosted copy. |

**You need a domain you control.** Both services only send from a domain whose DNS you can
edit; neither can send sign-in codes to other people from a shared address. Without a
domain, the only way in is the one-time code from `pnpm account code`. A domain costs about
$10 a year.

Mail from a newly set up domain can land in spam at first. If a code doesn't arrive, check
the spam folder; the sign-in log on the Accounts page shows whether sending failed.

## License

GNU Affero General Public License v3.0 only (see `LICENSE`). The name "SiteFlyte" and its
logo are not covered by the code license.

## Settings

| Where | Name | What it does |
|---|---|---|
| `app/wrangler.jsonc` vars | `ORG_NAME` | Your name: signs staff markups and sign-in emails, and heads the handover sheet |
| `app/wrangler.jsonc` vars | `CONTACT_NAME`, `CONTACT_PHONE`, `CONTACT_EMAIL` | The "Questions:" line at the foot of the handover sheet; each part is optional |
| `app/wrangler.jsonc` vars | `ESRI_KEY` | Optional Esri basemap key; without it the Esri basemaps are not offered |
| `app/wrangler.jsonc` vars | `CONVERTER_URL` | The converter Worker's address |
| secret (app and converter) | `CONVERTER_KEY` | Signs the calls between the app and the converter |
| `app/wrangler.jsonc` vars | `EMAIL_PROVIDER` | Who sends sign-in emails: `cloudflare` (default) or `resend` |
| `app/wrangler.jsonc` vars | `EMAIL_FROM` | The address sign-in emails come from |
| secret (app) | `RESEND_API_KEY` | Only for `EMAIL_PROVIDER` `resend` |

"vars" means the copy's own config file, `app/wrangler.<name>.jsonc`. Nothing is set when
the viewer is built: the app sends these to the viewer when a site is opened, so changing one
takes a deploy of the app and no rebuild.

Basemaps: the sites map uses OpenStreetMap tiles, which have a usage policy every copy
must follow. Esri basemaps need your own key. The key reaches every browser that opens a
site, share links included, because browsers fetch the map tiles themselves; make it a
basemap-only key limited to your copy's address in your Esri account.
