# SiteFlyte

SiteFlyte is a site-data portal for drone pilots. You upload the orthomosaic, elevation
model, point cloud and textured mesh of each flight. SiteFlyte converts them into web formats
and shows them by flight date. It has these functions:

- A 2D map and a 3D view, with measurements and volumes
- Date compare
- Photos, 360 panoramas and video
- Plan overlays

Your clients open a site with a share link. They never need an account.

SiteFlyte is open source under the AGPL-3.0 (see "License and trademarks"). Each pilot or
company runs their own copy, with their own data, in a Cloudflare account.

## Three ways to get it

| Route | What you get | Price |
|---|---|---|
| **Run it yourself** | You follow "Installing a copy" below, in your own Cloudflare account | Free. You pay Cloudflare directly |
| **We set it up for you** | We install a copy in your Cloudflare account and give you control of it. After that, you run the update command yourself | $250, one time |
| **Hosted** | You get your own copy at `yourname.siteflyte.app`. We run it for you | The 14-day free trial needs no credit card. After the trial, the first active site is $25 a month. Each additional site is $5 a month. Sales tax is included. We bill monthly from the day after the trial ends. We bill the first site for the month ahead, if a site is open. We bill each additional site for the month before. A site that was open at any time in a month is active for that month. The $5 price includes a maximum of 10 GB of new stored data a month for each additional site. This is an average for the life of the site. An additional site that is regularly above this limit is $25 a month. The limit does not apply to the first site |

The hosted route is open to any pilot. To sign up, use the form at
[siteflyte.com](https://siteflyte.com/#access). Your copy is ready within one business day.

## What it costs to run yourself

SiteFlyte runs only on Cloudflare. A copy needs these items:

- The **Workers Paid plan**, $5 a month. The flight converter runs in a container, and the
  free plan does not include containers.
- **Storage and conversion.** Cloudflare bills you for the quantity that you use. This
  includes R2 for the files, a small D1 database, and container time while a flight converts.
  A flight is typically a few GB. Look at the current Cloudflare prices for R2 and Containers.
- **A domain** in the same Cloudflare account, approximately $10 a year. The copy has an
  address on this domain. The copy also sends sign-in emails from this domain.

## What is here

| Folder | Contents |
|---|---|
| `app/` | The portal: a Cloudflare Worker (TanStack Start, React) with a D1 database and an R2 bucket |
| `viewer/` | The map and 3D viewer. Vite builds it into `app/public/viewer` |
| `converter/` | The flight converter: a Worker (`worker/`) that runs a container (`container/`) |

## Installing a copy

A copy has four parts in your Cloudflare account. One command makes all of them:

- The app (a Worker at your own address)
- A D1 database
- An R2 bucket
- A flight converter (a second Worker, which runs a container)

If a step does not work, or does not agree with what you see, open an issue. Use the "Install
or docs problem" template (see "Getting help").

### Installing with an AI agent

A coding agent (for example Claude Code, Codex or Cursor) can do most of this installation
with this README. Tell the agent to read this section first.

**To the agent:** Before you run a command, get the values and steps below from the person.
Wait until each step is complete. The steps need the person's own accounts, card or browser,
so you cannot do them. Without them, the install command stops before it is complete. Never
ask the person to paste a password, card number or API token into the chat. The person puts
the token into GitHub themselves (step 5).

Ask the person for these values:

- A short copy name (for example `acme`)
- The address (for example `sites.example.com`)
- The sign-in sender on that domain (for example `signin@example.com`)
- The company name
- The email address of the owner

These are the steps:

1. **Cloudflare account and domain.** The person makes the account. They turn on
   two-factor sign-in. They put their domain in the account. If they bought the domain from a
   company other than Cloudflare, they change to the Cloudflare nameservers at that registrar. Wait for the
   Cloudflare email that says the domain is active. This can take up to one day. The
   deployment fails if the domain is not active. See "Setting up Cloudflare (once)".
2. **Workers Paid plan and R2.** The person changes to the Workers Paid plan ($5 a month) and
   turns on R2. The two steps ask for a card.
3. **Their own repository on GitHub.** The person forks this repository, or pushes it to a
   repository of their own. On a fork, the person enables workflows on the Actions tab. Clone
   the person's repository, not this one. Make sure that `git remote get-url origin` shows
   the person's repository. GitHub builds and deploys the converter from it.
4. **Sign-ins on this computer.** You run `gh auth login` (GitHub). Then, in `app/`, you run
   `pnpm install` and `pnpm exec wrangler login` (Cloudflare). The person approves each
   sign-in in the browser that opens. As an alternative to the GitHub CLI, you can use the
   github.com sign-in of git, or a `GITHUB_TOKEN`.
5. **API token and GitHub secrets.** The person creates the Cloudflare token (see "Before you
   start"). Then the person adds two repository secrets to their GitHub repository: the token
   and the account id.
6. **Email sending.** The person sets up the domain of the sign-in sender to send email (see
   "Email"). The installation works without this step. In that condition, the owner signs in
   with a one-time code:
   `cd app && pnpm account code you@example.com --config wrangler.<name>.jsonc`.

When steps 1 to 5 are complete, do these steps:

1. Make sure that Node 22, pnpm and git are installed.
2. If you changed files, push them. GitHub builds the converter from the files on GitHub.
3. Run `pnpm install`.
4. Run the `pnpm copy:new` command (see "Install") with the person's values.
5. If the command stops, correct the problem that it shows. Then run the same command again.
   Add `--reuse` only if the command says that the database or bucket already exists.
6. Make sure that `https://<their address>/health` answers.

After the installation, the person turns off Real user monitoring for the domain in the
Cloudflare dashboard (see "After the install").

### Setting up Cloudflare (once)

Ignore this section if you have a Cloudflare account with your domain in it and the Workers
Paid plan. Cloudflare changes its dashboard frequently. Thus the steps tell you what to do,
and not always which button to click.

1. **Make a Cloudflare account** at [cloudflare.com](https://www.cloudflare.com). Confirm the
   email that Cloudflare sends. Turn on two-factor sign-in (My Profile, Authentication). This
   account will contain the flight data of your clients.
2. **Put your domain in the account.**
   - If you bought the domain from Cloudflare, it is already there.
   - If you bought it from another company (for example GoDaddy, Namecheap or
     Squarespace), do these steps:
     1. Add the domain as a site in Cloudflare.
     2. Select the Free plan for the domain. Cloudflare gives you two nameservers.
     3. Compare the DNS records in Cloudflare with the old records. Your current website and
        email continue to work if Cloudflare copied all the records.
     4. At the company that sold you the domain, replace its nameservers with those two.
     5. Wait for the Cloudflare email that says the domain is active. This usually takes less
        than one hour. Sometimes it takes up to one day.
3. **Change to the Workers Paid plan**, $5 a month (Workers & Pages, Plans). This step adds a
   payment card to the account.
4. **Turn on R2** (R2 Object Storage in the dashboard). Cloudflare asks you to confirm the
   card, although you have the paid plan. Cloudflare bills storage by use. There is no
   monthly charge for R2.

**For "We set it up for you":** Do steps 1 to 4. Then invite us to the account. Do not send us
a password. In Manage Account, Members, invite the email address that we give you. Give it a
role that can edit Workers, D1, R2 and DNS. The Administrator role is the easiest. After we
give you control of the copy, remove that member yourself. No part of the copy needs it.

### Before you start

On your computer, install Node 22 or newer, pnpm, and git. **You do not need Docker.** The
`converter` workflow in your repository builds the converter container on GitHub.

On GitHub, you need **your own repository with this code**. Fork this repository, or push it
to a repository of your own. Then clone your repository to your computer. GitHub turns off
workflows on a new fork. On a fork, open the Actions tab of the repository one time and enable
workflows.

In Cloudflare:

- Get the Workers Paid plan, and turn on R2 (dashboard, R2).
- Put a domain in the account. The copy has an address on this domain, for example
  `sites.example.com`. The install command makes the DNS record and the certificate.
- Sign in to Wrangler one time: `cd app && pnpm install && pnpm exec wrangler login`.

On GitHub, do these steps one time for each repository. They let the workflow deploy the
converter:

1. In Cloudflare, create an API token:
   1. Open [dash.cloudflare.com/profile/api-tokens](https://dash.cloudflare.com/profile/api-tokens).
      As an alternative, click the profile icon at the top right. Then open Settings, User
      settings, API credentials, API tokens.
   2. Create a token from the **"Edit Cloudflare Workers"** template.
   3. Add the account permission **"Containers: Edit"**.
   4. In Zone Resources, select **all zones in your account**.
   5. Limit the token to that one account.
2. In your GitHub repository, open Settings, Secrets and variables, Actions. Add two
   repository secrets:
   - `CLOUDFLARE_API_TOKEN`: the token
   - `CLOUDFLARE_ACCOUNT_ID`: the account id, which the Workers page of the Cloudflare
     dashboard shows

The install command starts that workflow for you. To sign in to GitHub, the command uses the
first of these that is available:

1. The GitHub CLI (`gh auth login`)
2. The sign-in that git already uses for github.com
3. A token in `GITHUB_TOKEN`

This sign-in must have permission to list the Actions secrets of the repository and to run its
workflows. The owner of the repository has this permission.

The workflow log shows the address, Worker and bucket of the copy that it deploys. If your
repository is public, the log is also public.

### Install

```sh
cd app
pnpm install
pnpm copy:new acme --domain sites.example.com --email-from signin@example.com --org "Example Drones" --owner you@example.com
```

`acme` is a short name that you select. The command uses it in all the names (`siteflyte-acme`,
`siteflyte-acme-files`, `siteflyte-converter-acme`). The command does these steps:

1. It makes sure that Wrangler and GitHub are signed in and that the two secrets are there.
2. It creates the database and the bucket.
3. It writes the config file of the copy, `app/wrangler.acme.jsonc`. Git ignores this file,
   because it contains the database id and your address. Keep the file. Updates need it.
4. It tells GitHub to build and deploy the converter (5 to 15 minutes). It also builds the
   viewer.
5. It applies the database migrations and deploys the app at your address.
6. It gives the app and the converter the same new random key (`CONVERTER_KEY`). The command
   never shows the key and never writes it to disk.
7. It creates the first owner account for the `--owner` address. Without `--owner`, it prints
   the command to run: `pnpm account owner you@example.com --config wrangler.acme.jsonc`.

The converter answers on a public `workers.dev` address. This is intentional, because the app
connects to it there. The converter refuses all calls that are not signed with
`CONVERTER_KEY`. The app answers only at your own address.

If the command stops before it is complete, correct the problem that it shows. Then run the
same command again. It continues from the config file. The command refuses to use a database or
bucket that already exists, unless you add `--reuse`.

These are the other options:

- `--skip-converter`: do not install a converter yet
- `--converter-url <address>`: use a converter that is already deployed
- `--ref <branch>`: the GitHub branch that GitHub builds the converter from
- `--location <hint>`: the location of the database
- `--email-provider resend`: use Resend to send email

GitHub builds the converter from the code that you pushed to your repository. Thus, push your
changes first. The top of `app/scripts/copy-new.mjs` describes all the options.

### After the install

- **Turn off Real user monitoring for the domain.** Cloudflare turns it on for each new domain.
  Then Cloudflare adds its own script to your pages, which include the viewer and share links.
  In the Cloudflare dashboard, open the domain. Then open Speed, Real user monitoring. Select
  "Disable completely" at the bottom.
- **Set up email.** Sign-in codes need a domain that can send email (see "Email" below). Until
  email works, an owner can sign in with a one-time code:
  `pnpm account code you@example.com --config wrangler.acme.jsonc`.
- **Set your settings.** Put your contact data for the handover sheet and an Esri basemap key
  in the config file of the copy (see "Settings" below). Then run
  `pnpm copy:update acme --no-pull`.

### First use

1. Open the address of your copy.
2. Sign in with the email address of the owner.
3. Add a site.
4. Open the Manage page of the site.
5. Upload a flight.

The app has a **Guide** page with links to the [help pages](https://siteflyte.com/help/).
Together they give you this information:

- What to export from your photogrammetry software (PIX4Dmatic, Metashape, DroneDeploy,
  OpenDroneMap and others)
- Which coordinate system and height datum a site needs
- How share links work

If the heights of a flight are on the incorrect datum, SiteFlyte refuses the flight. A message
tells you why.

### How big a site can be

The size of the files limits a flight. The area on the ground does not.

- **One flight can have a maximum of 7 GB in total** (orthomosaic, elevation model, point cloud
  and mesh together). SiteFlyte refuses a larger set before the upload starts. You can upload a
  mesh by itself later, with its own limit of 7 GB.
- **A conversion has a maximum of 60 minutes.** It runs in a container with 12 GB of memory and
  20 GB of disk. A flight that needs more fails at the step that used all the time, memory or
  disk.
- **SiteFlyte converts a large mesh in parts.** The parts keep all the triangles, and they show
  as one mesh. If a part needs too much memory, SiteFlyte builds the mesh again in smaller
  parts. The largest mesh tested had 11.3 million triangles and a 1.5 GB `.obj` file. If a
  mesh still fails, export a smaller area (a region of interest) of the site.
- The largest flight converted until now was 5.4 GB. It had a 2.6 GB orthomosaic, a 1.1 GB
  elevation model and a 1.8 GB `.laz` point cloud. The conversion took approximately 10
  minutes. We have not tested a flight near 7 GB.

A large site (100 acres or more) that you export at full resolution can be larger than 7 GB. To
make it smaller, use one or more of these methods:

- Export the orthomosaic and elevation model at a lower resolution. Approximately 1 in per
  pixel is sufficient for most site work.
- Decrease the density of the point cloud.
- Upload the mesh separately.
- Divide the site into areas, and make each area a different site.

Test a large flight before you promise it to a client.

### Updating

```sh
cd app
pnpm copy:update acme        # git pull, build, migrate, redeploy, check
pnpm copy:update --all       # every copy that has a config file here
```

The update pulls from your own repository. Thus, do these steps first:

1. Get the newest SiteFlyte code into your repository. On a fork, use "Sync fork" on GitHub.
2. Push your own commits. GitHub builds the converter from the code on GitHub.

Migrations only add to the database. The converter keeps its key.

First, the update looks for changes that you did not commit. If it finds changes, it stops. The
update builds from the files in your folder, not from the last commit. Without this check, an
edit that is not complete could go live. Commit your changes first. To deploy them without a
commit, add `--allow-changes`. The update ignores new files that are not in `app/`, `viewer/`
or `converter/`.

For each copy, an update does these steps:

1. It builds the app and does a type check. If this fails, the update stops and does not change
   the database.
2. It deploys the converter, if one of these conditions is true:
   - The converter code changed after the version that runs now.
   - The converter uses a different protocol (see below).
   - The converter is too old to give its version.
   - An earlier update did not complete the deployment of the converter.
   - You added `--converter`.

   If the protocol did not change, the update deploys the converter before the app. This is
   safe, because the app that runs now works with the new converter.
3. It applies the database migrations. Then it deploys the app.
4. If the protocol changes, it deploys the converter immediately after the app. There are a few
   minutes between the two deployments. Conversions that start in this time fail with a
   message. Try them again later.
5. It examines the result. The `/health` of the copy and the `/version` of the converter must
   show the commit that you deployed and the same protocol. The newest migration in the
   database must be the newest migration in your folder. If not, the update fails and tells you
   what is different.

The protocol is the version of the messages between the app and the converter. It is a number in
`app/src/server/version.ts` and `converter/worker/src/version.ts`. A converter on a different
protocol refuses new conversions. The job then tells you which side to update. Thus an update
that is not complete cannot convert flights incorrectly.

With `--no-converter`, the update does not change the converter. It gives a warning if the
converter needs a deployment. The warning is stronger if the protocols are different.
Conversions then fail until you update with `--converter`. If the converter needed a deployment, the next update
without `--no-converter` deploys it.

`https://<copy>/health` answers `{ ok, revision, protocol, migrations }`.
`https://<converter>/version` answers `{ revision, protocol }`. These addresses do not need a
sign-in. They give no information about sites or persons.

**If an update fails,** correct the problem that it shows and run the same command again. The
update keeps its progress in `app/wrangler.<name>.update.json` (git ignores this file). It
continues from that point:

- It builds again if the build failed.
- It does not deploy the app a second time if the app is already deployed.
- It tries the converter again if that deployment failed or did not occur. It does this
  even if the pull gets no new code.

These are the usual causes:

- *The build or type check failed.* The update deployed nothing. The usual cause is a local
  change. Undo or correct the change.
- *The converter workflow failed.* Open the link to the run that the update printed (the
  Actions tab of the repository). "Push your commits" means that the branch on GitHub is not at
  your commit. Push your commits, then run the update again.
- *The check failed.* The message lists the differences. An incorrect revision immediately
  after a deployment usually means that Cloudflare has not completed the change. Run the update
  again.

Copies made before December 2026 answer `/health` with only `{ ok: true }`, and their converter
has no `/version`. The first update of these copies always deploys the app and then the
converter.

You can examine a copy from the outside, as the browser of an unknown person sees it. You do
not need a sign-in:

```sh
cd app
node scripts/smoke.mjs https://portal.example.com
```

The command makes sure that these conditions are true:

- `/health` answers.
- The home page sends a visitor who is not signed in to the sign-in page.
- Pages have the security headers.
- A share link that does not exist answers 404. Search engines and caches do not keep it.
- The copy refuses to give a flight file without a session.

The command only reads. If a check fails, it lists the failures and exits with a non-zero code.
After an update, run it on a staging copy before you update the copies that your clients use.

One time each day, the app removes data that is no longer necessary:

- Flights, photos, videos, plans and markups that a person deleted more than 30 days ago
- Uploads that a person did not complete
- Files that nothing uses

A Cron Trigger starts this daily cleanup. The trigger is in the config file of each copy, and an update
does not change that file. If an `app/wrangler.<name>.jsonc` is from before 12 December 2026,
add this block one time, adjacent to `"vars"`. Then update the copy:

```jsonc
"triggers": { "crons": ["17 9 * * *"] },
```

### Closing a site, and counting sites

When the work on a site is complete, an owner can close the site. Open the Manage page of the
site. Then select "Close this site". A closed site stays online, and all its share links continue
to work. But it is read-only: you cannot add, change or delete a flight, photo, video, plan or
logo. Markups continue to work. An owner can open the site again at any time.

If you host copies for other persons and bill by the site, this command calculates one invoice:

```sh
cd app
pnpm copy:sites acme --date 2027-02-21  # one client, on their billing day
pnpm copy:sites acme --date 2027-01-21 --new   # the first invoice of a client
pnpm copy:sites acme --date 2027-03-21 --last  # the last invoice of a client who leaves
pnpm copy:sites --all --month 2026-12  # every copy, the invoice of December 1
pnpm copy:sites acme --date 2027-02-21 --snapshot --out ../../billing   # and keep the result on file
```

**What an invoice contains.** An invoice has a maximum of three parts:

- **The first site, for the month ahead.** This is `--first` (default 25). It applies if one or
  more sites are open when the billing day starts (midnight).
- **The additional sites, for the month before.** This is `--extra` (default 5) for each site after
  the first. The command counts each site that was open at any time in that month. One day is
  sufficient. If a client removes a site and uses its code again, that is a new site.
- **The first site, for the month before.** This applies only if no site was open when that month
  started, but a person opened a site later in the month. The invoice before did not include that
  first site, so this invoice does.

For example, a client has one site on January 21. In the next month the client adds two sites, and
closes one of them after a day. The invoice of January 21 is $25. The invoice of February 21 is
$25 for the month ahead and $10 for the two additional sites. Thus it is $35.

If a site is closed for all of a month, that month is free. If all the sites are closed for all of a
month, the invoice is $0.

**Billing days.** Each hosted client has their own billing day. It is the day after their 14-day
trial ends. There are no partial months. Give the billing day with `--date`.

- For the first invoice, add `--new`. The trial is free, so the command does not count the sites
  that were open before that day.
- When a client leaves, add `--last` and use their next billing day. The invoice then has no month
  ahead. Run the command after the client stops work, but before you delete the copy.
- If a client leaves during the trial, there is no invoice. Do not run the command.
- If the month is too short for the billing day, use the last day of the month and add `--day`. For
  a client with a billing day of the 31st, use `--date 2027-02-28 --day 31` in February.

`--month` is for clients who all pay on the 1st. `--tz` sets the time zone in which a day starts
(default `America/Denver`). The command only reads the databases.

The report shows how long each site was open. If a client opened a site by mistake and did not
use it, you can remove it from the invoice.

**Storage.** The command also shows two values for each site: the stored data, and the average
new data a month. The average is the stored data divided by the age of the site in months. A
site that is less than one month old counts as one month.

The command puts the mark `OVER` on an additional site with an average above 10 GB a month. The
oldest active site of the copy is its first site, and it never gets the mark. The mark does not
change the amount.

The app counts the storage again in its daily cleanup, for a maximum of 20 sites a day. The line
shows the time of the count. The command always shows the latest count, also when you count a
past month. The count includes data that is still in the 30-day trash. It also includes the raw
files of uploads that failed or are not complete.

**History.** The app keeps a record each time a person adds, closes, opens again or removes a
site. The command uses this history to count a month. Thus the count for a past month is always
the same. For example, a person closes a site in September and opens it again in the middle of
December. The command counts that site for September and December, but not for October or
November. You can open a
site again or remove it, and you do not have to run a command first. A removed site shows as
"(removed site)" for each month in which it was open.

A copy that did not get an update after 12 December 2026 has no history yet. The command then
uses the old method, which is based only on the latest close date, and tells you this. Update
the copy.

**Snapshots.** `--snapshot --out <folder>` also writes the result of each copy for the month to
`<folder>/sites-<name>-<month>.json`. This file is the record of what you billed. The command
never replaces a snapshot. If you run it again for the same month, it prints the count on file
and the count now. It also tells you if they are different.

### By hand

`pnpm deploy:copy wrangler.<name>.jsonc` uses the config file of one copy. It builds the app,
does a type check, applies the migrations and deploys the app. To do only one step, use
`--only build`, `--only migrate` or `--only deploy`. This command does not change or examine the
converter. `pnpm copy:update` does that.

To write the config file yourself:

1. Copy `app/wrangler.jsonc`.
2. Create the database and the bucket (`wrangler d1 create`, `wrangler r2 bucket create`).
3. Put their names and the database id in the file.
4. Add your address as a `routes` entry with `"custom_domain": true`.
5. Keep `workers_dev` and `preview_urls` set to false. The command refuses a config that also
   answers on a workers.dev address.

To deploy the converter from GitHub:

1. Open the Actions tab, select `converter`, then "Run workflow".
2. Give the address of the app, the name of the Worker and the bucket.
3. Give the two sides the same key. For the converter, run
   `wrangler secret put CONVERTER_KEY --name <converter name>`. For the app, in `app/`, run
   `wrangler secret put CONVERTER_KEY -c wrangler.<name>.jsonc`.
4. Put the address of the converter in the `CONVERTER_URL` of the copy.
5. Deploy the app again.

### Marking a copy as a trial

If you give clients a free trial, mark their copy as a trial:

```sh
cd app
pnpm copy:trial acme            # the copy is on a trial
pnpm copy:trial acme --status   # is it on a trial, when it started and ends, the billing day
pnpm copy:trial acme --end      # the client pays now: no more limit
```

The trial's 14 days start at the copy's first sign-in, not when you mark it. Until someone signs
in, `--status` says the trial has not started. The first sign-in with an emailed code starts it
and writes "Free trial's 14 days started" in the sign-in log. A support sign-in with a recovery
code does not. If someone has already signed in when you mark the copy, the trial starts at once.

During a trial, each new share link works for 30 days. The person who makes the link cannot
select a different time. Links that already exist do not change. After the trial, the client can
make new links with a longer life. Links from the trial continue to stop after 30 days.

A trial does not end automatically. The limit stays until you use `--end`. The app also does not
remove a copy when its trial ends. If the client does not continue, remove the copy yourself. The
hosted terms of SiteFlyte give those clients 30 days after the trial.

### Pausing a copy

If you host copies for other persons, you can turn off a copy and not delete any data. For
example, you can do this when a client did not pay an invoice:

```sh
cd app
pnpm copy:pause acme --note "unpaid invoice 2027-02"   # turn it off
pnpm copy:pause acme --status                          # is it paused, since when
pnpm copy:resume acme                                  # turn it back on
```

While a copy is paused, all pages, sign-ins, share links and data requests show a short
"paused" notice. The notice tells the visitor who to contact (`ORG_NAME` and the contact
settings). Only these parts continue to answer:

- `/health`
- The flight converter
- The static program files, which contain no data

The copy keeps all sites, accounts, files and share links. The daily cleanup does not run, so
the app does not remove data from the trash during a pause. When you resume the copy, all of it
is available again. A change has an effect within approximately 15 seconds. The copy records each
pause and resume in its sign-in log, with the mark "pause command".

### Removing a copy

**Warning: This procedure permanently deletes all the sites and files in the copy.**

There is no command to remove a copy. Do these steps:

1. In the Cloudflare dashboard, delete the two Workers (`siteflyte-<name>` and
   `siteflyte-converter-<name>`).
2. Delete the container application of the converter.
3. Delete the D1 database `siteflyte-<name>`.
4. Remove all the files from the R2 bucket `siteflyte-<name>-files`. Then delete the bucket.
5. On your computer, delete `app/wrangler.<name>.jsonc`.

### What a share link shows

A share link opens one site without a sign-in. The person who makes the link selects one of
three kinds:

| Kind | Shows | Can change |
| --- | --- | --- |
| Public | Flights (maps and 3D views), photos, panoramas, video and the client logo. No plans and no markups. | Nothing |
| View only | All that a public link shows, plus plans and saved markups. | Nothing |
| Can mark up | All that a view-only link shows. | Adds and changes markups |

A new link works for one year, unless the person who makes it selects 30 days, 90 days or "No
expiry". During a free trial, each new link works for 30 days, with no other selection. The list on the Manage page shows the day that each link stops. Links made before 12
December 2026 did not change. Most of them have no expiry. Examine the list and replace the
links that must have an end date.

### Share-link privacy and logs

A share URL is equivalent to a password. Obey these rules:

- Keep automatic invocation logs off in the Wrangler config of the portal
  (`observability.logs.invocation_logs: false`). The template has this setting.
- If you already have a copy, change its own `app/wrangler.<name>.jsonc` also. An update of the
  repository does not replace that file.
- Before you share private work, make a temporary link and open it. Then look for full URLs in
  the dashboard logs, the analytics and the external log exports.
- Limit the access to logs and the time that you keep them.
- If a log contains links that are still active, revoke those links and make new ones.

Browsers cannot cache share-link responses. When you revoke a link, new reads are not possible.
But this does not remove these items:

- Downloads
- Data that already shows in open tabs
- Old cached responses from before this policy

### Backups

There are two levels of protection. Only the second level protects you if you lose the
Cloudflare account, the database or the bucket.

1. **The trash of the app.** You can restore a deleted flight, photo, panorama, video, plan or
   markup for 30 days. An owner does this in "Recently deleted" on the Manage page of the site.
   This includes a markup that a person deleted through a "Can mark up" share link. After 30
   days, the daily cleanup permanently removes the item. The trash is in the same Cloudflare
   account as the copy.

   A removed site (Manage page, "Remove this site") does not go to the trash. SiteFlyte deletes
   it immediately. You can only remove an empty site. Thus you must first delete its flights,
   photos, videos and plans.
2. **Off-site backups.** `pnpm copy:backup` writes a backup to a folder that you select outside
   Cloudflare. `pnpm copy:restore` restores a backup. Backups do not start automatically. You
   must set up the schedule below. You must also do the restore drill one time before you rely
   on the backups.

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

A stamp is the start time of the run in UTC, for example `20261212T093000Z`. After each
successful run, the command removes exports and `changed` folders that are older than
`--keep-days` (default 90). It always keeps the 3 newest exports. Thus you can go back a maximum
of 90 days for the database. You can also get back a deleted or replaced file for 90 days.

**These items are not in the backup:**

- The config file of the copy, `app/wrangler.<name>.jsonc`. It contains your settings and the
  names of the database and bucket. Keep a duplicate in a safe location, separate from the
  backups.
- The secrets in Cloudflare (`CONVERTER_KEY`, `RESEND_API_KEY`). Make new secrets when you
  restore.
- The converter.
- The DNS and the domain.
- The Cloudflare account settings.
- The raw flight uploads (`sites/*/jobs/`), if you use `--skip-uploads`. These files are large,
  and the pilot still has them.

#### Setting it up

1. Install rclone:
   - On Windows, run `winget install Rclone.Rclone` (or `scoop install rclone`,
     `choco install rclone`).
   - On a Mac, run `brew install rclone`.
   - On Linux, run `sudo apt install rclone`.

   Then run `rclone version` to make sure that rclone works.
2. Make an R2 API token for backups:
   1. In the Cloudflare dashboard, open R2 Object Storage, "Manage API tokens", "Create API
      token".
   2. Select the permission **Object Read only**.
   3. Apply the token only to the bucket of the copy (`siteflyte-<name>-files`). If you back up
      with `--all`, apply it to the bucket of each copy.
   4. Record the Access Key ID and the Secret Access Key. Cloudflare shows the secret only one
      time.
   5. Record your account id (on the R2 overview page).
3. Set these environment variables for the user account that runs the backup:
   `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `CLOUDFLARE_ACCOUNT_ID`. On Windows, open
   Settings, System, About, "Advanced system settings", "Environment Variables". Add them in
   "User variables". The command gives them to rclone only through the rclone environment. They
   are never on a command line, in a log or in the backup folder.
4. Sign in to Wrangler for that user also (`pnpm exec wrangler login` in `app/`). As an
   alternative, set `CLOUDFLARE_API_TOKEN` to a token with the D1 Edit permission.
5. Select the folder. A problem with Cloudflare must not have an effect on it. Use a second
   disk, a NAS, or a drive that you keep at a different location. Do not use a disk that has the
   only copy of other data. Do not use a different bucket in the same Cloudflare account. A
   backup contains all the data that your clients can see. Thus, keep the folder private.

Then do a test:

```sh
cd app
pnpm copy:backup acme --to D:\SiteFlyte-backups --dry-run    # shows what would run
pnpm copy:backup acme --to D:\SiteFlyte-backups
pnpm copy:backup --all --to \\nas\backups\siteflyte          # every copy with a config here
```

The options are `--keep-days 30` (the time to keep exports and changed files) and
`--skip-uploads`. The first run copies the full bucket. Subsequent runs copy only the changes.

If a step fails, the command ends with an error code, and the manifest shows which step failed.
With `--all`, a failure in one copy does not stop the backup of the other copies. The database does not answer while D1
makes the export. This takes a few seconds on a small copy. Thus, select an hour when few people
use the copy.

#### Running it every day

On Windows, use Task Scheduler. This example runs each day at 2:30 AM, as the signed-in user:

```
schtasks /Create /TN "SiteFlyte backup" /SC DAILY /ST 02:30 /TR "cmd /c cd /d C:\path\to\siteflyte\app && node scripts\copy-backup.mjs --all --to \\nas\backups\siteflyte >> \\nas\backups\siteflyte\backup.log 2>&1"
```

If the folder is a network path (`\\nas\...`), run the script with `node`, not with
`pnpm copy:backup`. On Windows, pnpm doubles the backslashes that it passes on. Then `\\\\nas`
means a folder on the C: drive. A drive letter (`Y:\backups`) works with the two methods. If you
do not fly frequently, one backup a week is sufficient: `/SC WEEKLY /D SUN /ST 20:00`.

On Linux or Mac, use cron. Keep the three variables in a file that only you can read
(`chmod 600`):

```
30 2 * * * cd /path/to/siteflyte/app && . ~/.siteflyte-backup.env && pnpm copy:backup --all --to /mnt/nas/siteflyte >> /mnt/nas/siteflyte/backup.log 2>&1
```

Regularly examine the log or the newest `manifest-*.json`. If the backup fails for a month and
you do not see it, you have no protection.

#### Restoring

`pnpm copy:restore` puts a backup into **another** copy that contains no data yet. It never
restores a copy into itself. It refuses a target if the database has a site or the bucket has a
file. Thus it cannot overwrite live data.

- To get back one lost flight or file, restore into a spare copy. Then move the necessary data
  by hand.
- To replace a lost copy, restore into a new copy. Then point your address at the new copy.

Do these steps:

1. If you do not have a target copy, make one: `pnpm copy:new restore1 --domain
   restore1.example.com --skip-converter`. Its code must be the same as the code of the backup,
   or newer (`pnpm copy:update restore1`). The restore command checks this.
2. Make a second R2 token with **Object Read & Write**. Apply it only to the bucket of the
   target. In the terminal that you restore from, set `R2_ACCESS_KEY_ID` and
   `R2_SECRET_ACCESS_KEY` to this token. The backup token cannot write.
3. Run one of these commands. The second one uses an older database export:

```sh
cd app
pnpm copy:restore acme --from D:\SiteFlyte-backups --into restore1
pnpm copy:restore acme --from D:\SiteFlyte-backups --into restore1 --at 20261201T023000Z
```

The command does these steps:

1. It shows the plan (tables and row counts, files and size).
2. It asks you to type the name of the target. With `--yes`, it does not ask.
3. It loads the database export.
4. It copies `r2/current` into the bucket of the target.
5. It makes sure that the row count of each table agrees with the backup. It does the same for
   the file count and the size of the bucket.

`--at` selects an older database export. The files are always from the newest mirror. Older
versions of changed files are in `r2/changed/<stamp>/`.

The export contains the schema and the rows of the source. The target already has the schema
from its own migrations. Thus the restore command loads the database in this sequence:

1. It ignores the schema and the migration record of the source.
2. It empties each table. This removes the first owner of the target. After the restore, sign in
   with an account from the backup.
3. It inserts the rows.

Cloudflare runs the file as one unit. If the load fails, the database does not change.

The restored copy contains live client data and share links that work. When you no longer need
it, empty it or remove it (see "Removing a copy").

#### The restore drill: do this once before you rely on it

1. Run a backup of a real copy. Make sure that its manifest shows `"ok": true`.
2. Make a spare copy (step 1 of "Restoring"), or empty a spare copy from an earlier drill. To empty a
   copy, use one of these methods:
   - Remove the copy and make it again.
   - Delete its sites with
     `pnpm exec wrangler d1 execute DB --remote -c wrangler.restore1.jsonc --command "DELETE FROM sites"`.
     Then empty its bucket in the Cloudflare dashboard.
3. Restore into the spare copy. Read the end of the output. It must say "Restored." and show no
   problems.
4. Open the address of the spare copy. Sign in with an account from the backup. Look at a few
   sites, their flights in the viewer, photos, panoramas, plans, markups, and a share link.
   Make sure that they are correct.
5. Empty or remove the spare copy.

Do the drill again after a large change to SiteFlyte or to the location of the backups.

## Accounts and sign-in

Accounts are for the owner and their staff. Clients never get an account. They use share links.

- **To sign in:** Enter your email address. You get a 6-digit code by email. Enter the code.
  There are no passwords.
  - A code works one time, for 10 minutes. It stops after 5 tries.
  - Enter the code in the same browser that you used to ask for it. It does not work in a
    different browser. You can read the email on your phone and type the code on your computer.
  - A sign-in on a device ends after 30 days without use. It always ends 90 days after you
    signed in. Then you need a new code.
- **If a different person continues to ask for codes for your address,** that person cannot sign
  in. They also cannot prevent your sign-in on a browser that you signed in from before. On a new browser,
  you can get the message "too many code requests" for some time. If this occurs, do one of
  these:
  - Wait 15 minutes.
  - Use a browser that you signed in from before.
  - Ask the person who runs the copy for a one-time code.
- **There are two levels.** An owner can do all tasks, and can use the Accounts page. Staff can
  do all site work, but cannot change accounts.
- **Staff see all sites.** Each person with an account, owner or staff, can open and manage all
  the sites in the copy. You cannot limit staff to some sites. If some persons must not see
  the sites of other persons, give them separate copies. Examples are two companies, or a
  contractor who must see only one client.
- **The Accounts page** is for the owner. There, you can do these tasks:
  - Add a person.
  - Set the level of a person.
  - Turn off a person. This signs them out immediately.
  - Sign out a person on all devices.
  - Remove a person.
  - Read the sign-in log.
- **Your mailbox is the key.** A person who can read the email of an owner can sign in as that
  owner. Turn on two-step sign-in for each mailbox that has an account.

### The first owner, and getting back in

You cannot create an owner on the website. Use the account command. It needs control of the
Cloudflare account of the copy, because it writes to the database with Wrangler:

```sh
cd app
pnpm account owner you@example.com --config wrangler.<name>.jsonc    # create the first owner
pnpm account code you@example.com --config wrangler.<name>.jsonc     # a one-time code, if email is down or for support
pnpm account email old@example.com new@example.com --config wrangler.<name>.jsonc
```

The one-time code has 12 digits. It works one time, for 10 minutes. To use it:

1. On the sign-in page, enter the email address.
2. Select "I already have a code".
3. Type the code.

To use the local development database, add `--local`. The copy records each use of the command
in its sign-in log. A copy that has no owner refuses all sign-ins.

### Email

SiteFlyte sends sign-in codes and invitations by email. Thus a copy needs an email service. You
select one of two services with `EMAIL_PROVIDER`:

| `EMAIL_PROVIDER` | Needs |
|---|---|
| `cloudflare` (default) | Cloudflare Email Service. It needs the `send_email` binding with the name `EMAIL` (already in `wrangler.jsonc`) and the Workers Paid plan. The domain of `EMAIL_FROM` must be set up for Email Sending in the same Cloudflare account. The service is in beta. |
| `resend` | A [Resend](https://resend.com) account in which the domain of `EMAIL_FROM` is verified. Store the key as a secret: `wrangler secret put RESEND_API_KEY`. The free plan of Resend (100 emails a day) is sufficient for a self-hosted copy. |

**You need a domain that you control.** The two services send only from a domain whose DNS you
can edit. They cannot send sign-in codes to other persons from a shared address. Without a
domain, you can only sign in with the one-time code from `pnpm account code`.

At first, email from a new domain can go to the spam folder. If you do not get a code, look in
the spam folder. The sign-in log on the Accounts page shows if the email failed.

## Settings

| Where | Name | Function |
|---|---|---|
| vars | `ORG_NAME` | Your name. It shows on staff markups, on sign-in emails, and at the top of the handover sheet |
| vars | `CONTACT_NAME`, `CONTACT_PHONE`, `CONTACT_EMAIL` | The "Questions:" line at the bottom of the handover sheet. Each part is optional |
| vars | `ESRI_KEY` | Optional Esri basemap key. Without it, the Esri basemaps are not available |
| vars | `CONVERTER_URL` | The address of the converter Worker |
| vars | `EMAIL_PROVIDER` | The service that sends sign-in emails: `cloudflare` (default) or `resend` |
| vars | `EMAIL_FROM` | The address that sends the sign-in emails |
| vars | `SOURCE_URL` | The target of the "Source code" link at the bottom of each page. If it is empty, the link goes to this repository. Set it if you run changed code (see "License and trademarks") |
| secret (app and converter) | `CONVERTER_KEY` | Signs the calls between the app and the converter |
| secret (app) | `RESEND_API_KEY` | Only for `EMAIL_PROVIDER` `resend` |

"vars" is the `vars` block in the config file of the copy, `app/wrangler.<name>.jsonc`. The
viewer build does not contain these settings. The app sends them to the viewer when a person
opens a site. Thus, after you change a setting, deploy the app
(`pnpm copy:update <name> --no-pull`). You do not have to build the viewer again.

### Basemaps

- **OpenStreetMap.** The sites map on the home page uses the tile servers of OpenStreetMap. Each
  copy must obey their [usage policy](https://operations.osmfoundation.org/policies/tiles/).
  These servers are satisfactory for a small copy. For a copy with many users, use your own tile
  provider.
- **Esri.** Esri basemaps need your own key from your own Esri account. The terms of Esri apply.
  Browsers get the map tiles directly. Thus each browser that opens a site, also through a share
  link, gets the key.
  - Make a key that is only for basemaps.
  - Limit the key to the address of your copy. This is a referrer restriction, and you set it
    where you create the key. With these two limits, a person who copies the key cannot use
    your Esri credits for other things.
  - An Esri key works for a maximum of one year. Before it stops, make a new key. Put it in the
    config file. Then update the copy.
- **USGS.** The United States basemaps from The National Map do not need a key.

## Working on it locally

You need Node 22 or newer and pnpm.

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

Local development uses a local database and local file storage. It never changes a real copy.

### Signing in locally

You sign in locally the same way as on a real copy, but SiteFlyte does not send an email. The
message with the 6-digit code shows in the `pnpm dev` terminal. A built or deployed copy never
prints codes.

To work without a sign-in, set `DEV_SIGN_IN_EMAIL` in `app/.dev.vars`. Each local request is then
signed in as that fictional owner. This works only on the Vite dev server on localhost. A built
or deployed copy ignores it (`app/src/server/session.ts`, with tests).

### Checks

```sh
cd app && pnpm test && pnpm build
cd viewer && npm test
cd converter/worker && npm ci && npm test && npx tsc --noEmit
cd converter/container/tests && python -m unittest test_packs test_publish test_units test_status_check
```

The other container tests need GDAL and PDAL. They run in the Docker image of the converter. The
`converter` workflow runs them on GitHub.

On GitHub, the `checks` workflow (`.github/workflows/checks.yml`) runs the same checks on each
push and pull request. It has four jobs:

- `app`: tests and type check
- `viewer`: tests, build and the bundle budgets
- `converter-worker`
- `converter-python`

A newer push cancels the run that it replaces. To keep a defective change out of `main`, the
owner of the repository makes these four jobs required status checks. The setting is in the
`main` ruleset (Settings, Rules, Rulesets). It is a GitHub setting. No file in the repository can
turn it on.

### The converter image

The `converter` workflow does these steps:

1. It builds the container image one time for each run.
2. It runs all the container tests in the image.
3. It scans the image with Trivy. The run fails if there is a critical vulnerability that has a
   fixed version. The log lists the high vulnerabilities.
4. For a deployment, it pushes that same image to the Cloudflare registry of the account. Then it
   deploys the Worker with the image, by digest. Thus the image that runs is the image that the
   workflow tested.

The digest pins the base image. `converter/container/env/pins.txt` pins the versions of GDAL,
PDAL, untwine and Python. `converter/container/env/conda-linux-64.lock` locks all the packages
that conda installs, by URL and checksum. Trivy sees the Python packages, but not the native
libraries (PDAL, PROJ and others). Thus the lock file is the record of the contents of the image.

The lock file changes only when a person refreshes it. Refresh it after you change `pins.txt`, or
to get security updates. Use one of these methods:

- Run the `converter lock` workflow from the Actions tab. Then commit the file that it uploads.
- Run this command from the root of the repository, with Docker. Use the digest on the `FROM` line
  of the Dockerfile:

```sh
docker run --rm --platform linux/amd64 -v "$PWD/converter/container/env:/env" condaforge/miniforge3@sha256:006e761a6dcdb6e19e885c54616cad054c960a1191ce92fdf6fbbb9b34e9a279 sh /env/lock.sh
```

The build stops if there is no lock file, or if the lock file is from different pins. To get a
newer Python, change its version in `pins.txt` and refresh the lock file. The three system
packages (`curl`, `unzip`, `libicu-dev`) come from the Ubuntu archive on the day of the build.
They are not pinned. The scan monitors them.

## Getting help

- **If something does not work:** Open an issue on GitHub. Tell us what you did, what you
  expected and what occurred. Do not include keys, share links or client data.
- **If an installation step does not work, or the README is out of date:** Use the "Install or
  docs problem" issue template. AI agents that do the installation can also use it. Open one
  issue for each problem. Complete all the sections. Do not paste secret data.
- **If you find a security problem:** Do not open a public issue. Report it privately (see
  `SECURITY.md`).
- The community gives help here. We do not promise a response time. The setup and hosted routes
  include one-to-one help.

## License and trademarks

The license of the SiteFlyte code is the **GNU Affero General Public License v3.0 only**
(`LICENSE`). This is a summary. Only the license text has legal effect.

- You may use, change and share the code.
- If you run a changed version for other people over a network, you must offer them the source code
  of your version. Each page has a "Source code" link for this purpose. Point it at your own
  repository with `SOURCE_URL`.

`THIRD-PARTY-NOTICES.md` lists the software that SiteFlyte uses.

**The code license does not include the name "SiteFlyte" and the SiteFlyte logo.** You may say
that your service runs on SiteFlyte or is based on SiteFlyte. Do not use the name or logo in a way
that suggests one of these:

- Your copy or your changed version is the official one.
- We run your copy or your changed version.

SiteFlyte has no warranty. The accuracy of measurements and volumes can only be as good as the
flight data that you upload.
