# SiteFlyte

A site-data portal for drone pilots. You upload each flight's orthomosaic, elevation model,
point cloud and textured mesh; SiteFlyte turns them into web formats and shows them by
flight date: a 2D map and a 3D view with measurements and volumes, date compare, photos,
360 panoramas, video and plan overlays. Your clients open a site with a share link; they
never need an account.

SiteFlyte is open source under the AGPL-3.0 (see "License and trademarks"). Each pilot or
company runs their own copy, with their own data, in a Cloudflare account.

## Three ways to get it

| Route | What you get | Price |
|---|---|---|
| **Run it yourself** | Follow "Installing a copy" below, in your own Cloudflare account | Free. You pay Cloudflare directly |
| **We set it up for you** | We install a copy in your Cloudflare account and hand it over. After that you run the update command yourself | $250, one time |
| **Hosted** | Your own copy at `yourname.siteflyte.app`, run for you | 14-day free trial, no credit card; then $25 a month for the first active site and $5 for each additional site, sales tax included, billed monthly from the day after the trial ends. The $5 price covers up to 10 GB of new stored data a month for each additional site, averaged over the life of the site; an additional site that regularly runs over is $25 a month. The limit does not apply to the first site |

The hosted route is **invite-only**. Ask through the request form at
[siteflyte.com](https://siteflyte.com). Everyone else is welcome to the free route.

## What it costs to run yourself

SiteFlyte runs on Cloudflare and nowhere else. A copy needs:

- The **Workers Paid plan**, $5 a month. The flight converter runs in a container, which
  the free plan does not offer.
- **Storage and conversion**, billed by Cloudflare for what you use: R2 for the files, a
  small D1 database, and container time while a flight converts. A flight is typically a
  few GB. Check Cloudflare's current prices for R2 and Containers.
- **A domain** in the same Cloudflare account, about $10 a year. The copy lives at an
  address on it and sign-in emails are sent from it.

## What is here

| Folder | What it is |
|---|---|
| `app/` | The portal: a Cloudflare Worker (TanStack Start, React) with a D1 database and an R2 bucket |
| `viewer/` | The map and 3D viewer, built with Vite into `app/public/viewer` |
| `converter/` | The flight converter: a Worker (`worker/`) that runs a container (`container/`) |

## Installing a copy

A copy is four things in your Cloudflare account, all made by one command: the app (a
Worker at your own address), a D1 database, an R2 bucket, and a flight converter (a second
Worker that runs a container).

If a step below doesn't work or doesn't match what you see, open an issue with the
"Install or docs problem" template (see Getting help).

### Installing with an AI agent

A coding agent (Claude Code, Codex, Cursor and the like) can do most of this install by
following this README. Point it at this section first.

**To the agent:** before you run anything, get the values and steps below from the person,
and wait until each step is done. The steps need the person's own accounts, card or
browser, so you cannot do them, and the install command stops partway without them. Never
ask the person to paste a password, card number or API token into the chat; they put the
token into GitHub themselves (step 5).

Ask the person for: a short copy name (for example `acme`), the address (for example
`sites.example.com`), the sign-in sender on that domain (for example
`signin@example.com`), the company name, and the owner's email address.

1. **Cloudflare account and domain.** Make the account, turn on two-factor sign-in, and
   put their domain in it (if it was bought elsewhere, switch to Cloudflare's nameservers
   at the registrar). Wait for Cloudflare's email saying the domain is active, which can
   take up to a day; the deploy fails before then. See "Setting up Cloudflare (once)".
2. **Workers Paid plan and R2.** Upgrade to the Workers Paid plan ($5 a month) and switch
   on R2. Both ask for a card.
3. **Their own copy of this repository on GitHub.** The person forks it (or pushes it to
   a repository of theirs) and, on a fork, enables workflows on the Actions tab. Clone
   that repository, not this one, and check that `git remote get-url origin` points at
   theirs: the converter is built and deployed from it.
4. **Sign-ins on this computer.** You run `gh auth login` (GitHub) and, in `app/` after
   `pnpm install`, `pnpm exec wrangler login` (Cloudflare); the person approves each in
   the browser that opens. Instead of the GitHub CLI, git's own github.com sign-in or a
   `GITHUB_TOKEN` also works.
5. **API token and GitHub secrets.** The person creates the Cloudflare token described
   under "Before you start" and adds it and the account id as the two repository secrets
   in their GitHub repository.
6. **Email sending.** The domain of the sign-in sender must be set up for sending, see
   "Email". The install works without it; the owner then gets in with a one-time code:
   `cd app && pnpm account code you@example.com --config wrangler.<name>.jsonc`.

Once 1 to 5 are done, you can: check Node 22, pnpm and git; run `pnpm install` and the
`pnpm copy:new` command under "Install" with the person's values; if it stops, fix what it
names and run the same command again (add `--reuse` only if it says the database or bucket
already exists); and check that `https://<their address>/health` answers. If you changed
any files, push them first: the converter is built from what is on GitHub. After the
install, the person turns off Real user monitoring for the domain in the Cloudflare
dashboard (see "After the install").

### Setting up Cloudflare (once)

Skip this if you already have a Cloudflare account with your domain in it and the Workers
Paid plan. Cloudflare changes its dashboard often, so the steps say what to do rather than
which button to press.

1. **Make a Cloudflare account** at [cloudflare.com](https://www.cloudflare.com) and
   confirm the email it sends. Turn on two-factor sign-in (My Profile, Authentication):
   this account will hold your clients' flight data.
2. **Put your domain in the account.**
   - Bought from Cloudflare: it is there already.
   - Bought elsewhere (GoDaddy, Namecheap, Squarespace and so on): add it as a site in
     Cloudflare, choose the Free plan for the domain, and Cloudflare gives you two
     nameservers. At the company you bought the domain from, replace its nameservers with
     those two. Cloudflare emails you when the domain is active, usually within an hour,
     sometimes up to a day. Your current website and email keep working if Cloudflare
     copied all the existing DNS records; compare them against the old ones before you
     switch.
3. **Move to the Workers Paid plan**, $5 a month (Workers & Pages, Plans). This adds a
   payment card to the account.
4. **Turn on R2** (R2 Object Storage in the dashboard). It asks you to confirm the card
   even on the paid plan. Storage is billed by use; there is no monthly R2 charge.

**For "We set it up for you":** do steps 1 to 4, then invite us to the account instead of
sending a password. In Manage Account, Members, invite the email we give you with a role
that can edit Workers, D1, R2 and DNS (Administrator is simplest). After the hand-over,
remove that member yourself; nothing in the copy depends on it.

### Before you start

On your computer: Node 22 or newer, pnpm, and git. **You do not need Docker:** the
converter's container is built on GitHub, by the `converter` workflow in your repository.

On GitHub: **your own copy of this repository** (fork it, or push it to a repository of
yours), cloned to your computer. On a fork, open the repository's Actions tab once and
choose to enable workflows; GitHub leaves them off on a new fork.

In Cloudflare:

- The Workers Paid plan, and R2 switched on (dashboard, R2).
- A domain in the account. The copy lives at an address on it, for example
  `sites.example.com`; the DNS record and certificate are made for you.
- Sign Wrangler in once: `cd app && pnpm install && pnpm exec wrangler login`.

On GitHub, once per repository, so the workflow can deploy the converter:

1. In Cloudflare, open [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens)
   (or profile icon, top right, then Settings, User settings, API credentials, API tokens)
   and create a token from the **"Edit Cloudflare Workers"** template. Add the account permission **"Containers: Edit"**. Under Zone
   Resources choose **all zones in your account**, and limit the token to that one account.
2. In your GitHub repository, Settings, Secrets and variables, Actions, add two repository
   secrets: `CLOUDFLARE_API_TOKEN` (the token) and `CLOUDFLARE_ACCOUNT_ID` (the account id
   shown on the Cloudflare dashboard's Workers page).

The install command starts that workflow for you. It signs in to GitHub with the GitHub
CLI if you have it (`gh auth login`), else with the sign-in git already uses for
github.com, else with a token in `GITHUB_TOKEN`. Whichever it is must be allowed to list
the repository's Actions secrets and run its workflows (the repository's owner can).

Note that the workflow's log names the copy it deploys (its address, Worker and bucket).
If your repository is public, so is that log.

### Install

```sh
cd app
pnpm install
pnpm copy:new acme --domain sites.example.com --email-from signin@example.com --org "Example Drones" --owner you@example.com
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
7. creates the first owner account for the `--owner` address. Without `--owner` it prints
   the command to run: `pnpm account owner you@example.com --config wrangler.acme.jsonc`.

The converter answers on a public `workers.dev` address on purpose: the app reaches it
there. It refuses every call that is not signed with `CONVERTER_KEY`. The app itself
answers only at your own address.

If it stops partway, fix what it names and run the same command again: it carries on from
the config file. It refuses to build on a database or bucket that already exists unless
you add `--reuse`.

Other options: `--skip-converter` (no converter yet), `--converter-url <address>` (use one
already deployed), `--ref <branch>` (the GitHub branch the converter is built from),
`--location <hint>` (where the database lives), `--email-provider resend`. GitHub builds
the converter from what is pushed to your repository, so push your changes first. All
options are described at the top of `app/scripts/copy-new.mjs`.

### After the install

- **Turn off Real user monitoring for the domain.** Cloudflare switches it on for every
  new domain and then adds its own script to your pages, viewer and share links included.
  In the Cloudflare dashboard open the domain, then Speed, Real user monitoring, and choose
  "Disable completely" at the bottom.
- **Email.** Sign-in codes need a sending domain: see "Email" below. Until that works, an
  owner can still get in with a one-time code:
  `pnpm account code you@example.com --config wrangler.acme.jsonc`.
- **Settings.** Your contact line for the handover sheet and an Esri basemap key go in the
  copy's config file: see "Settings" below, then run `pnpm copy:update acme --no-pull`.

### First use

Open your copy's address and sign in with the owner's email address. Add a site, then open
its Manage page to upload a flight. The **Guide** page inside the app and the
[help pages](https://siteflyte.com/help/) it links to say what to export from your
photogrammetry software (PIX4Dmatic, Metashape, DroneDeploy, OpenDroneMap and others),
which coordinate system and height datum a site needs, and how share links work.
A flight whose heights are on the wrong datum is refused with a message that says why.

### How big a site can be

What limits a flight is the size of its files, not the acres on the ground:

- **One flight can be up to 7 GB in total** (orthomosaic, elevation model, point cloud and
  mesh together). A bigger set is refused before anything uploads. A mesh can be uploaded
  by itself afterward, with its own 7 GB.
- **A conversion has 60 minutes** and runs in a container with 12 GB of memory and 20 GB
  of disk. A flight that needs more fails at the step that ran out.
- The largest flight converted so far was 5.4 GB (a 2.6 GB orthomosaic, a 1.1 GB elevation
  model and a 1.8 GB `.laz` point cloud); it took about 10 minutes. Nothing near 7 GB has
  been tried.

A large site (100 acres and up) exported at full resolution can go past 7 GB. To fit one:
export the orthomosaic and elevation model at a coarser resolution (about 1 in per pixel
is plenty for most site work), lower the point cloud density, upload the mesh separately,
or split the site into areas and make each area its own site. Test a large flight before
you promise it to a client.

### Updating

```sh
cd app
pnpm copy:update acme        # git pull, build, migrate, redeploy, check
pnpm copy:update --all       # every copy that has a config file here
```

The update pulls from your own repository, so bring the newest SiteFlyte code into it
first (on a fork: "Sync fork" on GitHub), and push any commits of your own: GitHub builds
the converter from what is on GitHub. Migrations only ever add to the database. The
converter keeps its key.

Before anything else it checks for uncommitted changes, and stops if there are any. The
update builds from the files in your folder, not from the last commit, so an unfinished
edit would go live. Commit your changes first. To deploy them anyway, add `--allow-changes`.
New files outside `app/`, `viewer/` and `converter/` don't count.

What an update does, for each copy:

1. Builds and type checks the app. If that fails it stops, and the database is not touched.
2. Deploys the converter, when it needs it: its code changed since the version it is
   running, it is on another protocol (below), it is too old to say, an earlier update did
   not finish deploying it, or you added `--converter`. When the protocol is unchanged it
   goes first, since the running app works with the new converter.
3. Applies the database migrations, then deploys the app.
4. When the protocol changes, deploys the converter right after the app. Conversions
   started in the few minutes between the two fail with a message; retry them afterwards.
5. Checks the result: the copy's `/health` and the converter's `/version` must name the
   commit just deployed and the same protocol, and the database's newest migration must be
   the newest one here. If not, the update fails and says what differs.

The protocol is the version of what the app and the converter say to each other (a number
in `app/src/server/version.ts` and `converter/worker/src/version.ts`). A converter on
another protocol refuses new conversions, and the job says which side to update, so a
half-finished update can't convert flights the wrong way.

`--no-converter` leaves the converter alone. It warns when the converter should have been
deployed, and says so louder when the protocols differ (conversions then fail until you
update with `--converter`). The converter stays owed: the next update without the flag
deploys it.

`https://<copy>/health` answers `{ ok, revision, protocol, migrations }` and
`https://<converter>/version` answers `{ revision, protocol }`; neither needs a sign-in or
says anything about sites or people.

**If an update fails,** fix what it names and run the same command again. It keeps
`app/wrangler.<name>.update.json` (git-ignored) with how far it got, and picks up from there:
a build that failed is built again, an app already deployed is not deployed twice, and a
converter deploy that failed or was skipped is tried again even when the pull brings nothing
new. Common causes:

- *The build or type check failed:* nothing was deployed. Usually local changes; undo them
  or fix them.
- *The converter workflow failed:* open the run link it printed (the repository's Actions
  tab). "Push your commits" means the branch on GitHub is not at your commit: push, then run
  the update again.
- *The check failed:* the message lists what answered differently. A wrong revision right
  after a deploy is usually Cloudflare still switching over; run the update again.

Copies made before December 2026 answer `/health` with only `{ ok: true }` and have a
converter with no `/version`: their first update deploys the app and then the converter,
whatever changed.

To check a copy from the outside, as a stranger's browser sees it (no sign-in needed):

```sh
cd app
node scripts/smoke.mjs https://portal.example.com
```

It checks that `/health` answers, that the home page sends a signed-out visitor to the
sign-in page, that pages carry the security headers, that a made-up share link answers 404
and is kept out of search engines and caches, and that a flight file is refused without a
session. It only reads, and exits non-zero with a list of what failed. Run it on a staging
copy after an update, before updating the copies your clients use.

Once a day the app cleans up after itself (flights, photos, videos, plans and markups
deleted more than 30 days ago, abandoned uploads, files nothing uses any more). A Cron Trigger starts that, and it is set in each
copy's own config file, which an update does not change. Add this block once to every
`app/wrangler.<name>.jsonc` made before 12 December 2026, next to `"vars"`, then update:

```jsonc
"triggers": { "crons": ["17 9 * * *"] },
```

### Closing a site, and counting sites

When a site's work is finished, an owner can close it: the site's Manage page, "Close this
site". A closed site stays online and every share link keeps working, but it is read-only:
no flight, photo, video, plan or logo can be added, changed or deleted. Markups still work.
An owner can reopen it at any time.

If you host copies for other people and bill by the site, this counts them:

```sh
cd app
pnpm copy:sites acme                   # this month
pnpm copy:sites --all --month 2026-12  # every copy, one month
pnpm copy:sites --all --month 2026-11 --snapshot --out ../../billing   # and keep the result on file
pnpm copy:sites acme --date 2027-01-21  # one client's own billing period
```

Hosted clients are billed on their own billing day: the day after their 14-day trial ends,
with no partial months. `--date` counts the sites open when that client's billing period
began (midnight on their billing day) and runs to the same day the next month; a billing
day past the end of a shorter month (the 31st) ends on that month's last day. Always pass
the client's real billing day: a client billed on the 31st is counted with `--date 2027-03-31`
in March, not with the 28th the February period ended on. Everything below about months
works the same way for a billing period.

A month is billed at its start: a site is active in a month if it was open when the month
began (midnight on the 1st). A site added during the month is first counted the month
after, if it is still open then; a site closed during the month was counted for it and is
not counted the month after. Each copy pays `--first` for its first active site (default
25) and `--extra` for each additional one (default 5), so four sites are $40. `--tz` sets
the time zone the months begin in (default `America/Denver`). The command only reads the
databases.

Each site also shows how much it stores and its average new data a month: what it stores
divided by its age in months (a site under a month old counts as one month). An additional
site above 10 GB a month on that average is marked `OVER`; the copy's oldest active site is
its first site and is never marked. The amount is not changed for a marked site. The app
recounts storage in its daily sweep, up to 20 sites a day, and the line says when. It is always the latest count, even when
you count a past month, and it includes anything still in the 30-day trash and the raw files
of uploads that are unfinished or failed.

Every time a site is added, closed, reopened or removed is kept, and a month is counted from
that history. So the count for a past month is the same whenever you run it: a site closed in
September and reopened in mid-December is not counted for October, November or December, and you can
reopen or remove a site without running anything first. A removed site shows as "(removed
site)" for the months it was open at the start of. (A copy that has not been updated since
12 December 2026 has no history yet. It is counted the old way, from the latest closing
alone, and the command says so; update the copy.)

`--snapshot --out <folder>` also writes each copy's result for the month to
`<folder>/sites-<name>-<month>.json`: the record of what you billed. A snapshot that is
already there is never replaced. Run it again for the same month and the command prints
the count on file and the count now, and says whether they differ.

### By hand

`pnpm deploy:copy wrangler.<name>.jsonc` builds, type checks, applies migrations and deploys
one copy from its config file (`--only build`, `--only migrate` or `--only deploy` for one
step). It does not touch or check the converter: `pnpm copy:update` does. To write that file yourself, copy `app/wrangler.jsonc`, create the
database and bucket (`wrangler d1 create`, `wrangler r2 bucket create`), put their names
and the database id in it, add your address as a `routes` entry with
`"custom_domain": true`, and leave `workers_dev` and `preview_urls` false (the command
refuses a config that would also answer on a workers.dev address). The converter can be deployed
from GitHub's Actions tab: `converter`, "Run workflow", with the app's address, the Worker
name and the bucket. Then give both sides the same key
(`wrangler secret put CONVERTER_KEY --name <converter name>` and, in `app/`,
`wrangler secret put CONVERTER_KEY -c wrangler.<name>.jsonc`), put the converter's address
in the copy's `CONVERTER_URL`, and deploy the app again.

### Pausing a copy

If you host copies for other people, you can turn one off, for example when an invoice is
still unpaid, without deleting anything:

```sh
cd app
pnpm copy:pause acme --note "unpaid invoice 2027-02"   # turn it off
pnpm copy:pause acme --status                          # is it paused, since when
pnpm copy:resume acme                                  # turn it back on
```

While a copy is paused, every page, sign-in, share link and piece of data shows a short
"paused" notice naming who to contact (`ORG_NAME` and the contact settings). Only `/health`,
the flight converter and the static program files (which hold no data) still answer. Every
site, account, file and share link is kept, and the daily clean-up is skipped, so nothing
in the trash is purged during a pause. Resuming brings it all back. A change takes effect within about 15 seconds. Each pause and resume
is written to the copy's sign-in log, marked "pause command".

### Removing a copy

There is no remove command. In the Cloudflare dashboard, delete the two Workers
(`siteflyte-<name>` and `siteflyte-converter-<name>`), the converter's container
application, the D1 database `siteflyte-<name>`, and the R2 bucket `siteflyte-<name>-files`
(a bucket must be emptied before it can be deleted). Then delete
`app/wrangler.<name>.jsonc`. This deletes every site and file in the copy for good.

### What a share link shows

A share link opens one site with no sign-in. Whoever makes it picks one of three kinds:

| Kind | Shows | Can change |
| --- | --- | --- |
| Public | Flights (maps and 3D views), photos, panoramas, video and the client logo. No plans, no markups. | Nothing |
| View only | Everything a public link shows, plus plans and saved markups. | Nothing |
| Can mark up | Everything a view-only link shows. | Adds and changes markups |

A new link lasts one year unless its maker picks 30 days, 90 days or "No expiry"; the list
on the Manage page shows the day each link stops working. Links made before 12 December
2026 keep what they had, which for most is no expiry: check the list and replace any that
should not last.

### Share-link privacy and logs

Share URLs act like passwords. Keep automatic invocation logs off in the portal's
Wrangler config (`observability.logs.invocation_logs: false`, as set in the template).
If you already have a copy, update its own `app/wrangler.<name>.jsonc` too: updating the
repository does not replace that file. Check dashboard logs, analytics and external log
exports for full URLs using a disposable link before sharing private work. Restrict log
access and retention, and revoke and reissue any still-active links recorded in logs.
Share-link responses are not browser-cacheable. Revoking a link prevents new reads but
cannot recall downloads, assets already rendered in open tabs, or old cached responses
issued before this policy was in place.

### Backups

There are two layers. Only the second one protects you if the Cloudflare account, the
database or the bucket is lost.

1. **The app's own trash.** A flight, photo, panorama, video, plan or markup you delete
   can be brought back for 30 days (an owner does it under "Recently deleted" on the
   site's Manage page). That includes a markup deleted by someone using a "Can mark up"
   share link. After 30 days the daily clean-up removes it for good. A removed site (Manage
   page, "Remove this site") has no trash: it is gone at once. Only an empty site can be
   removed, so its flights, photos, videos and plans have to be deleted first. The trash lives in the same Cloudflare account as the copy.
2. **Off-site backups** with `pnpm copy:backup`, to a folder you choose outside Cloudflare,
   and `pnpm copy:restore` to bring one back. Nothing backs up by itself: you set up the
   schedule below, and you run the restore drill once before you rely on it.

#### What a backup holds

```
<folder>/<name>/d1/<stamp>.sql          the whole database (sites, accounts, share links,
                                        markups, jobs, the flight trash...), one per run
<folder>/<name>/r2/current/             a mirror of the copy's file bucket: flight packs,
                                        photos, panoramas, videos, plans, logos, uploads
<folder>/<name>/r2/changed/<stamp>/     files that were deleted or replaced in the bucket
                                        since the run before, moved here instead of lost
<folder>/<name>/manifest-<stamp>.json   what the run did: counts, sizes, errors, versions
```

A stamp is the run's start time in UTC, such as `20261212T093000Z`. After each run that
worked, exports and `changed` folders older than `--keep-days` (default 90) are removed,
but the 3 newest exports are always kept. So you can go back up to 90 days for the
database, and for 90 days you can get back any file that was deleted or replaced.

**Not in the backup:** the copy's config file `app/wrangler.<name>.jsonc` (keep a copy of
it somewhere safe, apart from the backups; it names the database and bucket and holds your
settings), the secrets set in Cloudflare (`CONVERTER_KEY`, `RESEND_API_KEY`: make new ones
on a restore), the converter, DNS and the domain, and Cloudflare account settings. With
`--skip-uploads` the raw flight uploads (`sites/*/jobs/`) are left out too: they are large,
and the pilot still has the files.

#### Setting it up

1. Install rclone: `winget install Rclone.Rclone` on Windows (or `scoop install rclone`,
   `choco install rclone`), `brew install rclone` on a Mac, `sudo apt install rclone` on
   Linux. Check with `rclone version`.
2. Make an R2 API token for backups. In the Cloudflare dashboard: R2 Object Storage,
   "Manage API tokens", "Create API token". Permission **Object Read only**, applied to
   the copy's bucket (`siteflyte-<name>-files`) only, or to every copy's bucket if you
   back up with `--all`. Note the Access Key ID and Secret Access Key (the secret is shown
   once) and your account id (on the R2 overview page).
3. Give them to the command as environment variables, for the user account that runs the
   backup: `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `CLOUDFLARE_ACCOUNT_ID`. On
   Windows: Settings, System, About, "Advanced system settings", "Environment Variables",
   under "User variables". The command hands them to rclone through rclone's environment
   only: they are never on a command line, in a log or in the backup folder.
4. Wrangler must be signed in for that user too (`pnpm exec wrangler login` in `app/`), or
   set `CLOUDFLARE_API_TOKEN` to a token with D1 Edit permission.
5. Pick the folder. It must be somewhere a problem with Cloudflare cannot reach: a second
   disk, a NAS, or a drive you take off site. Not the same disk as the only copy of
   anything else, and not another bucket in the same Cloudflare account. A backup holds
   everything your clients can see, so keep the folder private.

Then try it:

```sh
cd app
pnpm copy:backup acme --to D:\SiteFlyte-backups --dry-run    # shows what would run
pnpm copy:backup acme --to D:\SiteFlyte-backups
pnpm copy:backup --all --to \\nas\backups\siteflyte          # every copy with a config here
```

Options: `--keep-days 30` (how long exports and changed files are kept), `--skip-uploads`.
The first run copies the whole bucket; later runs copy only what changed. The command
ends with an error code if any step failed (with `--all` it backs up the other copies
first), and the manifest says which step. While D1 makes the export the database does
not answer, for a few seconds on a small copy, so pick a quiet hour.

#### Running it every day

Windows (Task Scheduler, every day at 2:30 AM, as the signed-in user):

```
schtasks /Create /TN "SiteFlyte backup" /SC DAILY /ST 02:30 /TR "cmd /c cd /d C:\path\to\siteflyte\app && node scripts\copy-backup.mjs --all --to \\nas\backups\siteflyte >> \\nas\backups\siteflyte\backup.log 2>&1"
```

Run the script with `node`, not `pnpm copy:backup`, when the folder is a network path
(`\\nas\...`): on Windows pnpm doubles the backslashes it passes on, and `\\\\nas` then
means a folder on the C: drive. A drive letter (`Y:\backups`) works either way. Weekly is
enough if you fly less often: `/SC WEEKLY /D SUN /ST 20:00`.

Linux or Mac (cron; keep the three variables in a file only you can read, `chmod 600`):

```
30 2 * * * cd /path/to/siteflyte/app && . ~/.siteflyte-backup.env && pnpm copy:backup --all --to /mnt/nas/siteflyte >> /mnt/nas/siteflyte/backup.log 2>&1
```

Look at the log or the newest `manifest-*.json` now and then: a backup that has quietly
failed for a month protects nothing.

#### Restoring

`pnpm copy:restore` puts a backup into **another** copy that holds nothing yet. It never
restores a copy into itself, and it refuses a target whose database has any site or
whose bucket has any file, so it cannot overwrite live data. To bring back one lost
flight or file, restore into a spare copy and move what you need by hand; to replace a
lost copy, restore into a new one and point your address at it.

1. Make the target copy if you do not have one: `pnpm copy:new restore1 --domain
   restore1.example.com --skip-converter`. It must be on the same code as the backup or
   newer (`pnpm copy:update restore1`); the restore checks this.
2. Make a second R2 token with **Object Read & Write**, applied to the target's bucket
   only, and set `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` to it in the terminal you
   restore from (the backup token cannot write).
3. Run:

```sh
cd app
pnpm copy:restore acme --from D:\SiteFlyte-backups --into restore1
pnpm copy:restore acme --from D:\SiteFlyte-backups --into restore1 --at 20261201T023000Z
```

It shows the plan (tables and row counts, files and size) and asks you to type the target's
name (`--yes` skips that). Then it loads the database export, copies `r2/current` into the
target's bucket, and checks that each table's row count and the bucket's file count and
size match the backup. `--at` picks an older database export; the files are always the
newest mirror, and older versions of changed files are in `r2/changed/<stamp>/`.

How the database is loaded: the export holds the source's schema and its rows. The target
already has the schema from its own migrations, so the restore leaves out the schema and
the source's migration record, empties every table first (this removes the target's own
first owner: afterwards you sign in with an account from the backup), and then inserts the
rows. Cloudflare runs the file as one piece: if it fails, the database is left as it was.

The restored copy holds live client data and working share links. When you are done with
it, empty it or remove it (see "Removing a copy").

#### The restore drill: do this once before you rely on it

1. Run a backup of a real copy and check its manifest says `"ok": true`.
2. Make a spare copy (step 1 above), or empty one you used for this before. To empty one:
   remove the copy and make it again, or delete its sites with
   `pnpm exec wrangler d1 execute DB --remote -c wrangler.restore1.jsonc --command "DELETE FROM sites"`
   and empty its bucket in the Cloudflare dashboard.
3. Restore into it and read the end of the output: it must say "Restored." with no problems.
4. Open its address, sign in with an account from the backup, and check by eye: a few
   sites, their flights in the viewer, photos, panoramas, plans, markups, and a share link.
5. Empty or remove the spare copy.

Do the drill again after a big change to SiteFlyte or to where the backups go.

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
- **Staff see every site.** Anyone with an account, owner or staff, can open and manage every
  site in the copy; there is no per-site access for staff. If some people must not see each
  other's sites (two companies, or a contractor who should see one client only), give them
  separate copies.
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
domain, the only way in is the one-time code from `pnpm account code`.

Mail from a newly set up domain can land in spam at first. If a code doesn't arrive, check
the spam folder; the sign-in log on the Accounts page shows whether sending failed.

## Settings

| Where | Name | What it does |
|---|---|---|
| vars | `ORG_NAME` | Your name: signs staff markups and sign-in emails, and heads the handover sheet |
| vars | `CONTACT_NAME`, `CONTACT_PHONE`, `CONTACT_EMAIL` | The "Questions:" line at the foot of the handover sheet; each part is optional |
| vars | `ESRI_KEY` | Optional Esri basemap key; without it the Esri basemaps are not offered |
| vars | `CONVERTER_URL` | The converter Worker's address |
| vars | `EMAIL_PROVIDER` | Who sends sign-in emails: `cloudflare` (default) or `resend` |
| vars | `EMAIL_FROM` | The address sign-in emails come from |
| vars | `SOURCE_URL` | Where the "Source code" link at the foot of every page goes. Empty: this repository. Set it if you run changed code (see "License and trademarks") |
| secret (app and converter) | `CONVERTER_KEY` | Signs the calls between the app and the converter |
| secret (app) | `RESEND_API_KEY` | Only for `EMAIL_PROVIDER` `resend` |

"vars" means the `vars` block of the copy's own config file, `app/wrangler.<name>.jsonc`.
Nothing is set when the viewer is built: the app sends these to the viewer when a site is
opened, so changing one takes a deploy of the app (`pnpm copy:update <name> --no-pull`) and
no rebuild.

### Basemaps

- **OpenStreetMap.** The sites map on the home page uses OpenStreetMap's own tile servers,
  which have a [usage policy](https://operations.osmfoundation.org/policies/tiles/) every
  copy must follow. It suits a small copy; a busy one should use its own tile provider.
- **Esri.** Esri basemaps need your own key from your own Esri account, under Esri's
  terms. The key reaches every browser that opens a site, share links included, because
  browsers fetch the map tiles themselves; make it a basemap-only key limited to your
  copy's address (a referrer restriction, set where you create the key), so a copied key
  cannot spend your Esri credits on anything else. Esri keys last one year at most:
  make a new one before it runs out, put it in the config file and update the copy.
- **USGS.** The United States basemaps from The National Map need no key.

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
cp .dev.vars.example .dev.vars      # Windows PowerShell: Copy-Item .dev.vars.example .dev.vars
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
cd converter/worker && npm ci && npm test && npx tsc --noEmit
cd converter/container/tests && python -m unittest test_packs test_publish test_units test_status_check
```

The other container tests need GDAL and PDAL and run inside the converter's Docker image;
the `converter` workflow runs them on GitHub.

On GitHub, the `checks` workflow (`.github/workflows/checks.yml`) runs the same checks on
every push and pull request: `app` (tests and type check), `viewer` (tests, build and the
bundle budgets), `converter-worker` and `converter-python`. A newer push cancels the run it
replaces. To keep a broken change out of `main`, the repository owner turns these four on as
required status checks in the `main` ruleset (Settings, Rules, Rulesets); that is a GitHub
setting and nothing in the repository can switch it on.

### The converter image

The `converter` workflow builds the container image once per run, runs every container
test inside it and scans it with Trivy: a critical vulnerability that has a fixed version
fails the run, and high ones are listed in its log. A deploy then pushes that same image to
the account's Cloudflare registry and deploys the Worker with it, by digest, so what runs is
exactly what was tested.

The base image is pinned by digest and GDAL, PDAL, untwine and Python by version
(`converter/container/env/pins.txt`). Everything conda installs is locked by
`converter/container/env/conda-linux-64.lock`: every package by URL and checksum. Trivy sees
the Python packages among them but not the native libraries (PDAL, PROJ and so on), so that
file is the record of what is in the image. It only changes when someone refreshes it. To refresh it (after changing `pins.txt`, or for security
updates), run the `converter lock` workflow from the Actions tab and commit the file it
uploads, or run this from the repository root with Docker:

```sh
docker run --rm --platform linux/amd64 -v "$PWD/converter/container/env:/env" condaforge/miniforge3@sha256:006e761a6dcdb6e19e885c54616cad054c960a1191ce92fdf6fbbb9b34e9a279 sh /env/lock.sh
```

(Use the digest on the Dockerfile's `FROM` line.) The build stops without a lock, or with
one made from other pins. For a newer Python, change its version in `pins.txt` and refresh the lock. The three
system packages (`curl`, `unzip`, `libicu-dev`) come from the Ubuntu archive of the day of the
build and are not pinned; the scan watches them.

## Getting help

- **Something is broken:** open an issue on GitHub. Say what you did, what you expected
  and what happened, and leave out keys, share links and client data.
- **An install step didn't work or the README is out of date:** use the "Install or docs
  problem" issue template. AI agents doing the install can file these too: one issue per
  problem, every section filled in, nothing secret pasted.
- **A security problem:** please do not open a public issue. Report it privately (see
  `SECURITY.md`).
- Help here is from the community, with no promised response time. One-to-one help is what
  the setup and hosted routes pay for.

## License and trademarks

SiteFlyte's code is licensed under the **GNU Affero General Public License v3.0 only**
(`LICENSE`). In short, and the license text is what counts: you may use, change and share
it, and if you run a changed version for other people over a network, you must offer them
your version's source code. Every page has a "Source code" link for that; point it at your
own repository with `SOURCE_URL`.

The software it builds on is listed in `THIRD-PARTY-NOTICES.md`.

**The name "SiteFlyte" and the SiteFlyte logo are not covered by the code license.** You
may say your service runs on or is based on SiteFlyte. Please do not use the name or logo
in a way that suggests your copy or your changed version is the official one or is run by
us.

SiteFlyte comes with no warranty. Measurements and volumes are only as accurate as the
flight data you upload.
