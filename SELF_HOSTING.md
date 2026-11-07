# Running Back Bar on your own computer

This tells you how to run the bar assistant from a computer you control, at a web
address you already own, so venues across the UK can open it and sign in.

Two parts of the app sit in different places:

| Part | Where it runs |
| - | - |
| The website itself (pages, recipes, prices, menus) | Your computer, once you follow the steps below |
| Accounts, sign-in, and the saved data | Lovable's hosted storage, as it does now |

You only move the website. Venues' browsers still reach the hosted storage
directly, so logins and the shared recipe list keep working exactly as they do
today, including the rule that only the admin account can make changes.

**Verified in this project:** the build step and the running server below were
tested here — the site built successfully and answered both `/` and `/auth` with
no errors. The domain and web-server steps depend on your machine, so they are
written for you to follow rather than confirmed.

---

## Before you start — the honest checklist

Self-hosting means you are the IT department. Check these first, because they are
the things that actually break a multi-venue rollout:

1. **The computer must stay switched on and awake.** If it restarts, loses power,
   or goes to sleep, every venue is locked out at once. A cheap always-on mini PC
   or a small cloud server is better than a laptop or the bar's office machine.
2. **You need an address the internet can find.** Either a fixed public IP from
   your broadband provider, or a free dynamic-DNS service if the address changes.
3. **Ports 80 and 443 must reach the machine.** Many business and most home
   broadband lines block incoming traffic or hand out shared addresses. Test this
   before promising venues an address.
4. **Your broadband contract may forbid running a server.** Worth a read.
5. **Backups are yours.** The website is easy to rebuild; the data is not, and it
   lives with Lovable Cloud — see the note at the end.
6. **The machine needs a few GB of free disk** and a normal internet connection.
7. **Linux (Ubuntu) is the easiest route.** Windows works, but the steps below
   assume Linux and note the one difference.

If any of those worries you, the lighter option is to publish from Lovable and
point your own domain at it — same web address for the venues, no machine to run.
Ask in the project chat and it can be set up in a couple of minutes.

---

## 1. Get the code onto the computer

Pick one:

- **Git sync (best for ongoing use).** In Lovable: **Project settings → Git**,
  connect a GitHub, GitLab or Bitbucket repository. The project and the repository
  stay in step both ways, and the computer pulls updates with one command.
- **Download codebase (one-off).** **Project settings → Git → Download codebase**,
  or the **Download codebase** button at the bottom of the code editor's file
  panel. Unzip it into a folder such as `/opt/backbar`. This is a snapshot: future
  changes have to be downloaded again.

## 2. Install Node.js 22

Node.js is the free program that runs the site.

```bash
# Ubuntu / Debian
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version   # should print v22.x
```

On Windows, download the Node.js 22 installer from nodejs.org instead.

## 3. Install the site's parts

Inside the project folder:

```bash
bun install --frozen-lockfile
```

Install Bun **1.4.4** from bun.sh alongside Node 22. The committed `bun.lock`
is the sole dependency lockfile; always use `bun install --frozen-lockfile`.
Do not use npm to install dependencies or generate a second lockfile.

## 4. Check the settings file

The project folder contains a hidden `.env` file with the addresses the site uses
to reach your accounts and data:

```
VITE_SUPABASE_URL=...
VITE_SUPABASE_PUBLISHABLE_KEY=...
SUPABASE_URL=...
SUPABASE_PUBLISHABLE_KEY=...
```

These came with the code. **They are private** — never post them, email them, or
put them on a public repository. `VITE_` ones are baked into the website during
the build; the others are read by the server when it runs. If a value is missing,
copy it from the `.env` file in Lovable's code editor.

`deploy/.env.example` shows the shape of the file with the values left out.

## 5. Build the website

The build has to be told to produce a version that runs as a server on your own
machine:

```bash
NITRO_PRESET=node-server bun run build
```

On Windows PowerShell, the same command is:

```powershell
$env:NITRO_PRESET="node-server"; bun run build
```

You can also use the shortcut added to this project: `bun run build:selfhost`.

The result lands in a folder called `.output`. It is self-contained — the server
only needs Node.js and that folder.

## 6. Try it before going public

```bash
PORT=3000 HOST=127.0.0.1 node .output/server/index.mjs
```

Open `http://127.0.0.1:3000` on that machine. You should see the sign-in page.
Stop it with `Ctrl`+`C`.

If it starts but the page looks broken or sign-in fails, see Troubleshooting at
the bottom.

## 7. Keep it running all day

Rather than leaving a terminal window open, register it as a service so it starts
at boot and restarts if it ever stops.

```bash
sudo mkdir -p /opt/backbar
# copy the built site and the settings file into /opt/backbar
sudo cp -r .output .env /opt/backbar/
sudo cp deploy/backbar.service /etc/systemd/system/
sudo nano /etc/systemd/system/backbar.service   # check the paths inside
sudo systemctl daemon-reload
sudo systemctl enable --now backbar
systemctl status backbar
```

`journalctl -u backbar -f` shows its log if you need to see what went wrong.

## 8. Put your domain in front, with a secure (https) address

Nobody should type `:3000`, and browsers only trust passwords over https. A small
web server in front of the site handles both. Pick **one** of these.

### Option A — Caddy (recommended: the certificate is automatic)

Install Caddy, then put your real address in `deploy/Caddyfile`:

```
bar.yourdomain.co.uk {
  reverse_proxy 127.0.0.1:3000
}
```

```bash
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

Caddy asks Let's Encrypt for a certificate itself and renews it forever. Nothing
else to configure.

### Option B — nginx plus certbot

```bash
sudo cp deploy/nginx.backbar.conf /etc/nginx/sites-available/backbar
sudo nano /etc/nginx/sites-available/backbar    # set your real address
sudo ln -s /etc/nginx/sites-available/backbar /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d bar.yourdomain.co.uk
```

The config deliberately has no `try_files` line: the site's own server answers
every address, and that fallback would break it.

## 9. Point your domain at the machine

At whoever sold you the domain, add:

- An **A record** for `@` and for `www` pointing at the machine's public IP.
- If you use dynamic DNS, point those records at the address that service gives
  you, and keep its updater running on the machine.

It can take up to 72 hours to spread, though it is often much quicker. Then
open `https://bar.yourdomain.co.uk` from another device — ideally a phone on
mobile data, which proves the address is reachable from outside your building.

## 10. Sign-in on the new address

Sign-in here is email and password, so it does not depend on a social login
setup. Two things to check:

- Tell me the address you settled on and I'll set the site address used for
  sign-in emails (password resets and the admin account's confirmation email), so
  those links land on your domain rather than a Lovable one.
- The admin / read-only rules live with the data, not the website, so venues keep
  the same permissions they have now: one admin who can change things, everyone
  else read-only.

## 11. Updating the site later

When you ask for changes here and they are in the repository:

```bash
cd /opt/backbar          # or wherever the project folder is
git pull
bun install --frozen-lockfile
NITRO_PRESET=node-server bun run build
sudo systemctl restart backbar
```

`deploy/update.sh` does those steps in one go, and rolls back to the previous
build if the new one fails to start.

## 12. Troubleshooting

| What you see | Usually means |
| - | - |
| Venue browsers can't reach the address at all | Ports 80/443 aren't reaching the machine, or the domain points at the wrong IP. Test from a phone on mobile data. |
| `404` when refreshing a page | Something is serving files instead of running the server — the site must be run with `node .output/server/index.mjs`. |
| Sign-in says the address isn't allowed | The new domain needs adding to the sign-in settings — ask me and I'll set it. |
| The site loads but data never appears | The `.env` values are wrong or were changed; rebuild after fixing them. |
| `EADDRINUSE` when starting | Port 3000 is taken. Change `PORT` in the service file and the web-server config together. |
| Certificate error in the browser | The domain doesn't point at this machine yet, or the certificate hasn't been issued. Wait, then re-run certbot or reload Caddy. |

## Appendix — Docker, if you'd rather

`deploy/Dockerfile` and `deploy/docker-compose.yml` are there if you prefer
containers. Build the image on the machine with the project folder as the context
(`docker compose -f deploy/docker-compose.yml up -d --build`). The Docker route
was **not** exercised in this environment, so test it before relying on it.

## One thing not to forget

The website is disposable — you can rebuild it in minutes. The accounts, recipes,
prices and shelf data are not, and they live in Lovable's hosted storage. Ask here
for an export before you depend on a self-hosted setup, and keep a copy somewhere
safe.

---

## Account emails

| How you add someone | Email sent? |
| - | - |
| "Email them an invite" ticked | Yes — an Invite email with a link to `/set-password`, where they choose a password |
| Unticked, you type a password | No — give them the password yourself |

The app only knows that the mail service *accepted* the invite. It can't tell
whether it reached the inbox; ask the person to check spam.

- **On Lovable Cloud:** invites go out from Lovable's default sender. To send from
  your own domain, set up an email domain in Lovable (More → Emails). Add
  `https://YOUR-DOMAIN/set-password` to the allowed redirect addresses in the auth
  settings, or invite links will open the wrong site.
- **On your own backend:** set the SMTP settings in the self-hosted Supabase `.env`
  (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_ADMIN_EMAIL`,
  `SMTP_SENDER_NAME`) using any mail provider (e.g. Postmark, Mailgun, Amazon SES).
  Verify your sending domain with that provider (SPF and DKIM records), and set
  `SITE_URL` / `ADDITIONAL_REDIRECT_URLS` to your domain.

## Moving the backend too (fully self-hosted)

The website uses Supabase for logins and data. To stop relying on Lovable Cloud:

1. Install self-hosted Supabase with Docker: https://supabase.com/docs/guides/self-hosting/docker
   (needs about 4 GB RAM, 2 CPUs, Docker and Docker Compose).
2. Run `deploy/schema.sql` in its SQL editor.
3. Copy `.env.example` to `.env` and fill in your Supabase URL, publishable/anon key
   and service-role key, then rebuild the site (step 5).
4. Ask Lovable for a data export (More → Database) and import the `bar_state` row
   and the inventory tables (organisations, ingredients, ingredient_costs,
   venue_ingredients, venue_ingredient_costs, stock_movements, stock_item_requests)
   and, once purchasing is live, its tables (suppliers, venue_suppliers,
   purchase_orders, purchase_order_lines, goods_receipts, goods_receipt_lines,
   venue_requests, venue_request_lines).
   If you only have an older `bar_state` that still holds ingredients and stock
   lists, import it and run `scripts/migrate-inventory.ts` to move them into the
   inventory tables (see README). Accounts can't be moved with their passwords;
   re-invite each venue.
5. Back up the Supabase `volumes/db` folder daily (e.g. `pg_dump` from cron) and
   keep a copy off the machine.

Not tested here: a fresh self-hosted Supabase install, and SMTP delivery.

## Venues and supply requests

`deploy/schema.sql` already includes the venue tables. If you set your database up before this feature, run only the section starting at `-- ===== Venues` once.

The server needs `SUPABASE_SERVICE_ROLE_KEY` in its `.env` (it already does for Accounts) — venue accounts get their menus through the server, which reads the full bar and hands each venue only its own menus.

`deploy/schema.sql` also includes the inventory tables (the section starting at `-- ===== Multi-venue inventory`). Every venue belongs to an organisation (brand), chosen when you add it; each venue keeps its own ingredients, stock, minimums and history, and staff change them only through the app, as their role allows.

**A fresh install has no organisations, and the app can't create them.** Until they exist, the Super Admin's ingredient library won't load (it is the organisation named exactly `Six by Nico`) and Add venue has no organisation to choose. Create them once in the Supabase SQL editor, which runs as the database owner, before adding venues or ingredients:

```sql
insert into public.organisations (name) values ('Six by Nico'), ('Somewhere'), ('Beat 6');
```

`Six by Nico` is required, spelled exactly like that. Add any other brands you run. Signed-in users have no write access to this table, so it can't be done from the app or with the publishable key.

`deploy/schema.sql` also includes the purchasing tables (the section starting at `-- ===== Purchasing`): suppliers per organisation, each venue's account details with them, par levels, supplier orders, deliveries and supply-request lines. Supervisors and above place and receive their own venue's orders; Bartenders and Viewers never see prices, spend or account details. On a database set up before purchasing, run only that section once, then `scripts/migrate-purchasing.ts` (see README) and, last, `drizzle/migrations/0026_drop_supplier_text.sql` by hand. On a fresh install, after `deploy/schema.sql` and `0018_inventory_switch.sql`, apply `0026_drop_supplier_text.sql` too: with no old supplier text it has nothing to check.

Setup order: 1) Accounts → invite staff with their role; 2) Venues → add a venue in its organisation, tick its menus, tick its staff; 3) staff sign in, fill the Basket, press Submit; 4) the venue's Venue Manager and Supervisors approve, amend or reject each line under Requests (you see every venue's, read-only), and approved lines feed their next order to that supplier. Deactivating a venue immediately stops its staff seeing menus or sending requests.

`deploy/schema.sql` also includes the notifications section (starting at `-- ===== Notifications`): an expected delivery date on supplier orders and a per-person list of the alerts already seen. The bell and the Notifications page need nothing else; alerts are worked out when read from checks, stock, orders and requests, and never include prices or supplier details. On a database set up before notifications, run only that section once.

## Customer QR menus, cocktail photos and venue deletion

- **QR codes** are made in the browser by the `qrcode` package (installed by `bun install --frozen-lockfile`, nothing else to set up). Each code links to `https://your-domain/m/<venue code>`. Build and print them *after* you move to your own domain, because the code contains the web address it was made on.
- **Customer menu** (`/m/...`) needs no login. It shows only that venue's menus, without prices, costs, stock or staff tools. It is loaded by the app server using the server key (`SUPABASE_SERVICE_ROLE_KEY`), so that key must be set in `.env` on your machine.
- **Cocktail photos** live in a private storage bucket called `cocktail-images` (2 MB limit per file). On a self-hosted backend create that bucket (private) before running the photo section of `deploy/schema.sql`. Photos are shrunk to at most 1200px WebP in the admin's browser before upload — no image-processing software is needed on the server. Venues and customers get temporary links (valid 24 hours) made by the server.
- **Deleting a venue**: if it holds any inventory or has ever sent a request it is *archived* (hidden, staff unlinked, QR code switched off, stock history and past requests kept); if not, it is removed permanently. Either way the old QR code stops working at once.

## Phase 1A operations

Basic liveness is `/api/public/health` (HTTP 200, `{"status":"ok"}`), with no
database access. It does not prove sign-in, email, image storage or data readiness.
Docker checks this endpoint. See [deploy/BACKUP.md](deploy/BACKUP.md) for the
self-hosted backup utility, its encryption requirements and isolated restore procedure.
Those utilities require your own backend credentials and local storage volume;
they cannot export the managed Lovable Cloud database from the preview sandbox.
For Lovable Cloud use **More → Database → Manage → Settings → Export data**.
