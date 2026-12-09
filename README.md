# SiteFlyte

A site-data portal for drone pilots: orthomosaics, elevation, 3D point clouds and meshes,
measurements and volumes, date compare, panoramas, video and plan overlays, by flight date.
Clients open a site with a share link; they never need an account.

**Status: private work in progress.** This repository is being prepared for an open-source
release. The name "SiteFlyte" and its logo are not covered by the code license.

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

## Installing a copy

A copy is four things in your Cloudflare account, all made by one command: the app (a
Worker at your own address), a D1 database, an R2 bucket, and a flight converter (a second
Worker that runs a container).

### Before you start

On your computer: Node 22 or newer, pnpm, git, and this repository cloned from **your own
GitHub copy of it** (a fork, or a repository you pushed it to). **You do not need Docker:**
the converter's container is built on GitHub, by the `converter` workflow in your repository.

In Cloudflare:

- The Workers Paid plan, and R2 switched on (dashboard, R2).
- A domain in the account. The copy lives at an address on it, for example
  `sites.example.com`; the DNS record and certificate are made for you.
- Sign Wrangler in once: `cd app && pnpm install && pnpm exec wrangler login`.

On GitHub, once per repository, so the workflow can deploy the converter:

1. In Cloudflare, My Profile, API Tokens, create a token from the **"Edit Cloudflare
   Workers"** template. Add the account permission **"Containers: Edit"**. Under Zone
   Resources choose **all zones in your account**, and limit the token to that one account.
2. In your GitHub repository, Settings, Secrets and variables, Actions, add two repository
   secrets: `CLOUDFLARE_API_TOKEN` (the token) and `CLOUDFLARE_ACCOUNT_ID` (the account id
   shown on the Cloudflare dashboard's Workers page).

The install command starts that workflow for you. It signs in to GitHub with the GitHub
CLI if you have it (`gh auth login`), else with the sign-in git already uses for
github.com, else with a token in `GITHUB_TOKEN`.

### Install

```sh
cd app
pnpm install
pnpm copy:new acme --domain sites.example.com --email-from signin@example.com --org "Example Drones"
```

`acme` is a short name of your choosing; everything is named after it (`siteflyte-acme`,
`siteflyte-acme-files`, `siteflyte-converter-acme`). The command:

1. checks that Wrangler and GitHub are signed in and the two secrets are there;
2. creates the database and the bucket;
3. writes the copy's config file, `app/wrangler.acme.jsonc` (git-ignored: it holds the
   database id and your address; keep it, updates need it);
4. has GitHub build and deploy the converter (5 to 15 minutes), and builds the viewer;
5. applies the database migrations and deploys the app at your address;
6. gives the app and the converter the same new random key (`CONVERTER_KEY`). The key is
   never shown and never written to disk;
7. creates the first owner if you added `--owner you@example.com`. Otherwise it prints
   the command to run: `pnpm account owner you@example.com --config wrangler.acme.jsonc`.

If it stops partway, fix what it names and run the same command again: it carries on from
the config file. It refuses to build on a database or bucket that already exists unless
you add `--reuse`. Other options are listed at the top of `app/scripts/copy-new.mjs`.

### After the install

- **Turn off Real user monitoring for the domain.** Cloudflare switches it on for every
  new domain and then adds its own script to your pages, viewer and share links included.
  In the Cloudflare dashboard open the domain, then Speed, Real user monitoring, and choose
  "Disable completely" at the bottom.
- **Email.** Sign-in codes need a sending domain: see "Email" below. Until that works, an
  owner can still get in with `pnpm account code`.
- **Settings.** Your contact line for the handover sheet and an Esri basemap key go in the
  copy's config file: see "Settings" below, then run `pnpm copy:update acme --no-pull`.

### Updating

```sh
cd app
pnpm copy:update acme        # git pull, build, migrate, redeploy
pnpm copy:update --all       # every copy that has a config file here
```

Migrations only ever add to the database. The converter is rebuilt by itself when the
update brought changes to `converter/` (or add `--converter`); it keeps its key.

### By hand

`pnpm deploy:copy wrangler.<name>.jsonc` applies migrations, builds and deploys one copy
from its config file (start one from `app/wrangler.jsonc`). The converter can be deployed
from GitHub's Actions tab: `converter`, "Run workflow", with the app's address, the Worker
name and the bucket. Then give both sides the same key
(`wrangler secret put CONVERTER_KEY --name <converter name>` and, in `app/`,
`wrangler secret put CONVERTER_KEY -c wrangler.<name>.jsonc`), put the converter's address
in the copy's `CONVERTER_URL`, and deploy the app again.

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
