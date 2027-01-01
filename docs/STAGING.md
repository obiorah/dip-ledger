# Staging: from an empty server to a working Dip Ledger

For the person who sets up the server. You need no programming knowledge: each step says what to type or click, and then
how to **check** it. Do not go on while a check is not right.

Production is set up the same way on a second day, with the changes in [Production](#production).

Everything the steps use is in `infra/dokploy`: one Compose file for both, a template of the settings for each, and the
restore scripts.

## What you need first

| What                       | Note                                                                       |
| -------------------------- | -------------------------------------------------------------------------- |
| A server (VPS)             | Ubuntu 24.04, empty, with root access. Size: [below](#how-large-a-server). |
| The DNS of `dipledger.com` | The page at your domain seller where you add records.                      |
| A Backblaze account        | With B2 switched on. For the backups.                                      |
| GitHub                     | The account that can see `obiorah/dip-ledger`.                             |
| A PC with the repository   | Node is on it already.                                                     |
| A password manager         | The settings file goes in there, and nowhere else.                         |

Never send the settings file by email or chat, and never add it to the repository.

## How large a server

|             | Memory                                 | Processors | Disk       |
| ----------- | -------------------------------------- | ---------- | ---------- |
| Smallest    | 8 GB                                   | 2          | 80 GB SSD  |
| Recommended | 8 GB for staging, 16 GB for production | 4          | 160 GB SSD |

These come from a measurement on 1 Jan 2027: the whole stack on one machine with 4 processors, with the demo data.

| Part                              | Quiet      | Busy         |
| --------------------------------- | ---------- | ------------ |
| `api`                             | 101 MB     | 468 MB       |
| `minio`                           | 327 MB     | 327 MB       |
| `powersync`                       | 292 MB     | 293 MB       |
| `web`                             | 58 MB      | 258 MB       |
| `postgres`                        | 150 MB     | 175 MB       |
| `uptime-kuma`                     | 123 MB     | 130 MB       |
| `worker`                          | 72 MB      | 74 MB        |
| `admin`                           | 45 MB      | 46 MB        |
| `redis`, `backup`, `backup-files` | 9 MB       | 38 MB        |
| The proxy (Traefik)               | 23 MB      | 65 MB        |
| **Together**                      | **1.2 GB** | **1.9 GB**   |
| GlitchTip with its database       | 224 MB     | not measured |

"Busy" is 25 callers at once without a pause, about 1,400 requests a second, half of which took under 9 milliseconds.

- **Building decides the size, not running.** All four images built at once took 3 GB more, for 71 seconds; the whole
  machine then used 5 GB. So 4 GB would run the stack and fail at the first deployment.
- Postgres takes more as the data grows: up to 512 MB for its cache, plus its connections.
- Ubuntu and Dokploy itself come on top and were not measured. 8 GB leaves room for them, and for GlitchTip on staging.
- On the disk, the images take about 5 GB and the leftovers of builds grow with each deployment. Switch on Dokploy's daily
  Docker clean-up.

## 1. Addresses

At your domain seller, add six records of type **A**, each with the server's IP address as its value:

`staging-app` `staging-api` `staging-admin` `staging-sync` `staging-files` `staging-status`

**Check.** On your PC, this prints the server's IP address (wait up to an hour after adding the records):

```bash
nslookup staging-api.dipledger.com
```

Do it for all six. A certificate can only be made for an address that works.

## 2. Close the server's doors

At the server's provider, open the page of its **firewall** (some say "security group"). Let in only these, and refuse the
rest: **22** (your own sign-in), **80** and **443** (the web), and **3000** (Dokploy, until step 3 is done).

Use the provider's firewall, not one on the server: Docker goes around the server's own.

Then sign in to the server from your PC, with its IP address in place of `SERVER`:

```bash
ssh root@SERVER
```

**Check.** You see a line that ends in `#`. Commands that say "on the server" are typed there.

## 3. Dokploy

On the server:

```bash
curl -sSL https://dokploy.com/install.sh | sh
```

It takes a few minutes. Then open `http://SERVER:3000` in your browser **at once** and make your account, as the first person
who opens it becomes its administrator. Switch on two-step sign-in in your profile.

In Dokploy, under **Settings → Web Server**, give Dokploy an address of its own (such as `dokploy.dipledger.com`, with its own
A record), choose Let's Encrypt, and enter your email address. Then close port 3000 at the provider's firewall.

**Check.** `https://dokploy.dipledger.com` opens with a lock in the address bar, and `http://SERVER:3000` no longer opens.

## 4. Proxy

The API has to know which address Dokploy's proxy calls from, or it counts all customers as one and stops sign-ups after
20 in an hour. On the server:

```bash
docker network inspect dokploy-network --format '{{(index .IPAM.Config 0).Subnet}}'
```

**Check.** It prints something like `10.0.1.0/24`. Write it down: it is `TRUSTED_PROXIES` in step 6.

## 5. Backblaze

1. Create a **private** bucket, such as `dipledger-staging-backup`. Switch on encryption. Leave object lock off.
2. In its **Lifecycle settings**, choose to keep old versions of a file for 30 days.
3. Under **Application Keys**, add a new key for **this bucket only**, with read and write access. Its secret part is shown once.

**Check.** You have five values: the bucket's name, its endpoint (such as `s3.eu-central-003.backblazeb2.com`), the region
(the middle part, `eu-central-003`), the keyID and the applicationKey.

## 6. The settings

On your PC, in the repository's folder:

```bash
node infra/dokploy/make-env.mjs staging
```

It writes `infra/dokploy/.env.staging` with new random passwords, and lists what is still to be filled in. Open the file and
replace every `<ask …>` with the values from steps 4 and 5. Save the whole file in your password manager **now**.

Two of them can never be made again: without `BACKUP_PASSPHRASE` no backup can be opened, and without
`BILLING_ENCRYPTION_KEY` every customer has to add their card again.

**Check.** There is no `<` left, except in the line `MAIL_FROM` and in lines that start with `#`.

## 7. The stack

In Dokploy:

1. **Settings → Git**: connect GitHub and give it only the repository `dip-ledger`.
2. **Create project** "Dip Ledger", and in it **Create service → Compose**, named `staging`, type **Docker Compose** (not Stack).
3. **General**: provider GitHub, repository `dip-ledger`, branch `main`, Compose path `./infra/dokploy/docker-compose.yml`. Save.
   Add no domain in Dokploy: the Compose file has them.
4. **Environment**: paste the whole settings file. Save.
5. **Deploy**. The first time takes 10 to 20 minutes, as everything is built on the server.

**Check.** The deployment ends as done. On the server, this lists the parts:

```bash
docker ps -a --filter label=com.docker.compose.project --format 'table {{.Names}}\t{{.Status}}'
```

`migrate` and `minio-setup` say `Exited (0)`: they have done their work. All others say `healthy`. `backup` and `backup-files`
say `starting` until the first backup is done, within an hour.

If `api` restarts again and again, a setting is wrong. Dokploy's **Logs** of `api` name it: "Not starting, 1 setting(s) to put
right". Put it right under Environment, and deploy again.

## 8. From the outside

Open each of these in your browser:

| Address                                               | What you should see                                                     |
| ----------------------------------------------------- | ----------------------------------------------------------------------- |
| `https://staging-app.dipledger.com`                   | The sign-in page, with a lock                                           |
| `https://staging-admin.dipledger.com`                 | The console's sign-in page                                              |
| `https://staging-api.dipledger.com`                   | One line: "Hello from Dip Ledger api"                                   |
| `https://staging-sync.dipledger.com/probes/readiness` | `"ready":true`                                                          |
| `https://staging-files.dipledger.com`                 | "404 page not found". That is right: files open only with a signed link |
| `http://staging-app.dipledger.com`                    | It jumps to `https://` by itself                                        |

## 9. The console and email

Make your own console account. On the server:

```bash
docker exec -it $(docker ps -qf label=com.docker.compose.service=api) node dist/platform/cli.js add you@example.com "Your Name"
```

It prints a password once. Sign in at `https://staging-admin.dipledger.com`, set up your code app, and change the password.
Then, in the console's **Settings**, add the ZeptoMail token and Paystack's **test** key. Staging refuses a live key.

**Check.** In the console, send yourself the test email. Then sign up as a customer at
`https://staging-app.dipledger.com/sign-up`: the code arrives by email.

**Check the proxy** too, right after that sign-up:

```bash
docker exec $(docker ps -qf label=com.docker.compose.service=redis) redis-cli --scan --pattern 'dip-ledger:limit:address:signUp:*'
```

The end of the line must be **your own** internet address (search the web for "what is my IP"). If it is one that starts with
`10.` or `172.`, `TRUSTED_PROXIES` is not right: see step 4.

## 10. Backups

The first backup starts by itself. An hour after step 7, run a restore drill. It puts the newest backup back beside the real
database, checks it and throws it away; nothing stops. On the server:

```bash
cd "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' $(docker ps -qf label=com.docker.compose.service=postgres))"
```

```bash
./drill.sh
```

**Check.** It ends with `DRILL PASSED`. Do this once a month during Phase 1 (NFR-11), and note the date and the seconds.

## 11. Uptime Kuma

Its own pages are not on the internet. On your PC, leave this running:

```bash
ssh -L 3005:127.0.0.1:3005 root@SERVER
```

Open `http://localhost:3005` and make the account. Then:

1. **Settings → Notifications**: your email or phone.
2. **Add new monitor**, type HTTP(s), every 60 seconds, for the first four addresses of step 8.
3. **Add new monitor**, type **Push**, "Database backup", interval 93600 seconds (26 hours). It shows an address; copy the part
   from `/api/push/` up to the `?`, and set `BACKUP_PING_URL=http://staging-kuma:3001/api/push/…` under Environment in Dokploy.
   The same for "Files backup" and `FILES_BACKUP_PING_URL`. Deploy again.
4. **Status pages → New**: name "Dip Ledger", slug `dip-ledger`. Add the monitors, add `staging-status.dipledger.com` under
   **Domain names**, and save.

**Check.** `https://staging-status.dipledger.com/status/dip-ledger` shows the monitors from any phone.

Kuma is on the same server, so it cannot tell you that the whole server is down. For that, set up a free check of
`https://staging-api.dipledger.com` at UptimeRobot (NFR-13).

## New versions, and going back

- **New version:** merging to `main` deploys staging, if **Auto deploy** is on in Dokploy. The migrations run first, once, and only
  when they have ended well does the API start. It is away for about 5 seconds, or as long as the migrations take; the
  phones go on working and try again by themselves.
- **A migration fails:** the deployment ends as failed and the API stays away, so that it never works on a database that is not
  ready. Nothing of the migration is kept. Go back, as in the next line.
- **Going back:** make a branch from the older commit on GitHub, set it as the branch in Dokploy, and deploy. The older version
  leaves the newer database as it is. That works as long as the newer version only **added** to the database; a pull request
  that does more says "one-way" in its text.
- **If a one-way migration went wrong:** set the older branch first, without deploying, then put a backup back, as below, to the
  moment before the deployment.

## Putting a backup back

This is for a real loss. Everything recorded after the moment you choose is gone from the server, so first think about what else
could help. On the server, in the folder of step 10:

```bash
./restore.sh "2027-02-20 14:05:00+01"
```

Without a moment it goes to the last change that reached Backblaze, at most a few minutes old. It asks you to type `staging`, stops
the API, restores, and starts everything again. The database of before stays beside it, and the script says how to find it. Check
the figures in the back office before anybody works on.

- Phones keep what they had not sent yet and send it afterwards. What they had already sent after that moment is on the phone's
  own screen and no longer on the server: compare the last shifts by hand.
- **The whole server is gone:** do steps 1 to 7 on a new server with the **saved** settings file, not a new one. When it runs, run `./restore.sh`.
  The files come back with:

  ```bash
  docker exec $(docker ps -qf label=com.docker.compose.service=backup-files) sh -c 'rclone copy "$TO" "$FROM"'
  ```

## Production

The same steps, with these changes:

- A server of its own. Staging must be able to break without a customer noticing.
- The addresses are `app`, `api`, `admin`, `sync`, `files` and `status`, without `staging-`.
- `node infra/dokploy/make-env.mjs production`: its own passwords, never staging's. Its own Backblaze bucket.
- **Auto deploy off.** Production is deployed by hand, weekly, after you have accepted staging (NFR-21). Deploy from a branch
  or tag that staging has run.
- In step 11 the port is 3006 and the name is `production-kuma`.
- Paystack's **live** key goes in, in the console. Its webhook address is `https://api.dipledger.com/billing/paystack/webhook`.

## GlitchTip (errors)

`infra/dokploy/glitchtip.yml` is a second Compose service on the staging server. It takes the errors of staging and, later, of
production too; each says which one it is from. Dip Ledger works the same without it.

1. Set it up like step 7, with `glitchtip.env.example` and a DNS record for `staging-errors`.
2. Registration is closed, so make your own account in the terminal of its container: `./manage.py createsuperuser`.
3. Sign in, make the organisation "Dip Ledger" and in it **one** project with the same name. All four apps report to it; the tag
   `app` tells them apart, and the release is the commit they were built from.
4. In the project's settings switch **Scrub IP addresses** on.
5. Copy the project's **DSN** into `GLITCHTIP_DSN` of the Dip Ledger service and deploy again. The address is built into the pages,
   so the web and the console need a new build, not only a restart.
6. In the project, make an alert that emails you about a new error.

To see that it works, look for an error in GlitchTip after the first real one; nothing in Dip Ledger makes a false one.

## PostHog (how long a new business takes)

Dip Ledger sends five moments of each new business, with a random id: signed up, station set up, first phone registered, first
shift opened, first shift closed (ADR 0036). You make the account; it is free at our size.

1. Make it on **eu.posthog.com**: the region is the **EU** (Frankfurt). Choose it now, as it belongs to the account.
2. Make **two projects**, "Dip Ledger staging" and "Dip Ledger production", so that tests never count.
3. In each project's settings: **Discard client IP data on**, **autocapture off**, **session replay off**, **heatmaps off**,
   **web vitals and exception capture off**. Dip Ledger has none of PostHog's code in its apps, so this is a second lock.
4. Copy the **project API key** (it starts with `phc_`) into `POSTHOG_KEY` of that environment and deploy. Leave `POSTHOG_URL` empty.
   Never use a personal API key (`phx_`); it can read the account.
5. The figure: a new insight, Trends, event "first shift closed", **median of the property** `minutes_since_sign_up`. The target is
   under 120. For where people stop, make a funnel of the five events in their order, with a window of 30 days.

## What each part is

| Part                   | What it does                                                                                     | Open to the internet               |
| ---------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------- |
| `postgres`             | The database, and it sends each change to the backup                                             | no                                 |
| `migrate`              | Makes the database roles and applies the migrations, before each start                           | no                                 |
| `api`, `web`, `admin`  | The server, the back office and the console                                                      | through the proxy                  |
| `worker`               | Emails, billing and alerts in the background                                                     | no                                 |
| `redis`                | The queue of the worker, and the sign-up limits                                                  | no                                 |
| `minio`, `minio-setup` | Photos, licences and exports; makes the bucket                                                   | its bucket only, with signed links |
| `powersync`            | Sends the phones their data                                                                      | through the proxy                  |
| `powersync-compact`    | Each day, takes out of PowerSync's storage what was replaced or erased                           | no                                 |
| `backup`               | The database to Backblaze each night, full on Sundays; changes all day, at least every 2 minutes | no                                 |
| `backup-files`         | The files to Backblaze each day                                                                  | no                                 |
| `uptime-kuma`          | Watches the others                                                                               | its status page only               |

## Open points

- **MinIO gets no security fixes any more**: its makers stopped the free version, and this kit runs its last release. Only signed
  requests for our own bucket reach it. A replacement that speaks S3 should be chosen before customers' files are on it.
