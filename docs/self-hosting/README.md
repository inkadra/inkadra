# Self-hosting

Run Inkadra with Docker Compose on an amd64 or arm64 machine. The default setup runs the app, PostgreSQL and Valkey.

This guide follows `main`. The latest release is **0.10.0 (19 November 2026)**. Changes after that
release are marked below and in [Upgrades](upgrades.md).

| Page                                  | What it covers                                       |
| ------------------------------------- | ---------------------------------------------------- |
| This page                             | Installing, the image variants, backups, what leaves |
| [Configuration](configuration.md)     | Every setting in `.env`                              |
| [Sign-in](sign-in.md)                 | Google, OIDC, email, invitations, two-factor         |
| [Reverse proxy](reverse-proxy.md)     | Caddy, Traefik, Nginx, Nginx Proxy Manager, Pangolin |
| [Storage](storage.md)                 | Volumes, data on different disks, S3, bundled RustFS |
| [Upgrades](upgrades.md)               | Versions, updating, verifying images                 |
| [Troubleshooting](troubleshooting.md) | What to check when something does not work           |
| [Office previews](office.md)          | The optional LibreOffice worker                      |
| [Capacity](capacity.md)               | Load test presets, how to run it, measured numbers   |

## What you need

- A Linux machine, amd64 or arm64, with 2 GB of RAM and disk space for your files. Windows and
  macOS work through Docker Desktop, for trying Inkadra out.
- **Docker Engine 24 or newer with Compose 2.24.4 or newer.** Install it from
  [Docker's guide](https://docs.docker.com/engine/install/) or install [Docker Desktop](https://docs.docker.com/desktop/). On Linux,
  to run `docker` without `sudo`, add yourself to its group and sign in again:
  `sudo usermod -aG docker $USER`. Check that it works:

  ```sh
  docker compose version     # Docker Compose version v2.24.4 or newer
  docker run --rm hello-world
  ```

- `curl` and `openssl`, which most systems already have.
- For real work, a (sub)domain such as `inkadra.example.com` pointing at the machine, and a
  reverse proxy that serves it over HTTPS. The repository has
  [proxy examples](#with-a-proxy-in-the-same-stack). For local testing, use `http://localhost:3000`.

## Install

Compose starts three containers from one file, `compose.yaml`, and reads your settings from a
second one, `.env`, in the same folder. Run every `docker compose` command from that folder.

1. **Make a folder and download the two files.**

   ```sh
   mkdir inkadra && cd inkadra
   curl -fsSLO https://raw.githubusercontent.com/inkadra/inkadra/main/compose.yaml
   curl -fsSL -o .env https://raw.githubusercontent.com/inkadra/inkadra/main/.env.example
   ```

2. **Fill in the three secrets.** This writes random values into `.env` (on macOS, use
   `sed -i ''`). Keep the file private: anyone who reads it can get into the database.

   ```sh
   sed -i "s/^AUTH_SECRET=.*/AUTH_SECRET=$(openssl rand -hex 32)/; s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 16)/; s/^VALKEY_PASSWORD=.*/VALKEY_PASSWORD=$(openssl rand -hex 32)/" .env
   ```

3. **Set the address** people will use, in `PUBLIC_URL`, with any text editor. To try Inkadra on
   this computer, use `http://localhost:3000`:

   ```sh
   sed -i "s#^PUBLIC_URL=.*#PUBLIC_URL=http://localhost:3000#" .env
   ```

   For a server, use its HTTPS address, such as `https://inkadra.example.com`, without a path or
   a trailing slash.

   For real work, also pin a version: put the number of the latest
   [release](https://github.com/inkadra/inkadra/releases) in `INKADRA_TAG`, such as
   `INKADRA_TAG=0.10.0`. Without it, the image is `latest`, and any `docker compose pull` (or an
   automatic updater) moves you to a new version whose database migrations cannot be undone.

4. **Start it.** The first start downloads the images. The `--wait`
   option returns when everything is ready.

   ```sh
   docker compose up -d --wait
   docker compose ps          # inkadra, postgres and valkey should say "healthy"
   curl -s http://127.0.0.1:3000/api/v1/health     # {"status":"ok",…}
   ```

5. **Point your reverse proxy at port 3000** of this machine, unless you are only trying it out.
   See [Reverse proxy](reverse-proxy.md), or use a [bundled one](#with-a-proxy-in-the-same-stack).

6. **Create the administrator.** Open `PUBLIC_URL` in a browser. The first visit asks for a name,
   an email and a password of at least 10 characters: that account administers the instance.
   Without [email configured](sign-in.md) no message is sent, so the address does not have to
   work yet. After that, sign-up is closed:
   other people join through an invitation (see [Sign-in](sign-in.md)), or anyone can sign up if
   you set `REGISTRATION=open`.

   <picture>
     <source media="(prefers-color-scheme: dark)" srcset="../screenshots/guide/first-run-dark.png">
     <img src="../screenshots/guide/first-run-light.png" alt="The first visit: a form to create the administrator account, with name, email and password" width="640">
   </picture>

Open **Settings → General** to review setup and **Settings → Server status** to check services.

> [!IMPORTANT]
> **Reports go to the Inkadra developers by default.** People can report a problem from inside
> the app, and unless you choose otherwise the report goes to the developers. Nothing leaves
> until someone writes a report, sees its preview and sends it. Read
> [What leaves your server](#what-leaves-your-server) and decide before you invite anyone.

To stop Inkadra, run `docker compose stop`; to start it again, `docker compose up -d`.
Stopping waits up to 30 seconds (`stop_grace_period` in `compose.yaml`) so open boards are
saved; a board the database cannot take in time is kept in the data folder
(`unsaved-boards/`) and stored at the next start. Jobs still running after 10 seconds, such as
a long video copy, start again after the restart. Keep that grace period if you write your own
compose file.
`docker compose down` also removes the containers, and keeps your data. Only
`docker compose down -v` deletes the data, so do not use that one.

The downloaded Compose file defaults to `latest`, the stable image, not `edge`. For a stable
install, use the deployment files attached to the
[release](https://github.com/inkadra/inkadra/releases); they pin `INKADRA_TAG` and match that
version. Use `INKADRA_TAG=edge` only to try current `main`.

### Updating

Read the [release notes](https://github.com/inkadra/inkadra/releases) and [back up](#backups), set
the new version in `INKADRA_TAG` in `.env` if you pinned one, then follow [Upgrades](upgrades.md#updating), including any steps for older versions.

### With a proxy in the same stack

If nothing else uses ports 80 and 443 on the machine, let Compose run the proxy too. The domain
must already point at the machine. Download the repository files (or the release archive), fill in
`.env` as in steps 2 and 3, with the HTTPS address in `PUBLIC_URL`, add its host as `INKADRA_DOMAIN`,
and add the proxy's file:

```sh
git clone --depth 1 https://github.com/inkadra/inkadra.git && cd inkadra
cp .env.example .env     # then steps 2 and 3 above
echo INKADRA_DOMAIN=inkadra.example.com >> .env
docker compose -f compose.yaml -f deploy/proxy/caddy/compose.yaml up -d --wait
```

Caddy gets the certificate by itself. Traefik and Nginx are there too; see
[Reverse proxy](reverse-proxy.md).

### Portainer, Dockhand, TrueNAS and other stack managers

Stack managers take a single compose file. To use a variant, let Compose merge the files and
paste the result:

```sh
docker compose -f compose.yaml -f deploy/compose.split.yaml config > stack.yaml
```

`config` writes the values of `.env` into `stack.yaml`, secrets included: keep that file private,
or run it with an `.env` that has placeholders and fill them in the manager's environment
editor. Pasting `compose.yaml` itself needs a `.env` file next to it, or `INKADRA_ENV_FILE`
naming the file where the manager keeps the variables (`stack.env` in Portainer). On TrueNAS, keep the data on a dataset: see [Storage](storage.md#a-folder-on-the-host).

## Installing as an app

People can install Inkadra from the browser as an app with its own window and icon: in Chrome
and Edge with the install button in the address bar, on Android with _Add to home screen_, in
Safari on iPhone and iPad with _Share → Add to Home Screen_, in Safari on the Mac with
_File → Add to Dock_. There is nothing to configure on the server, but the browser only offers it
over **HTTPS** with a valid certificate (or on `localhost`): on plain HTTP the app keeps working
in the browser, without the install option, the offline page and the update prompt.

The app is the same web app, so it needs the server: without a connection it shows an offline
page and reloads by itself when the network is back. After you upgrade Inkadra, open apps and
tabs show _New version available — Update_; until someone presses it they keep running the
version they started with. If a board is still saving or an upload is running, the update
waits for them. The service worker that does this never stores API responses,
files, sign-in pages or anything tied to an account: see
[decision 0015](../decisions/0015-installable-web-app.md). A proxy in front of Inkadra must
serve `/sw.js` and `/manifest.webmanifest` as it receives them (the examples in `deploy/proxy`
do). Inkadra sends its own `Content-Security-Policy` (see
[Browser security headers](configuration.md#browser-security-headers)); a proxy that adds another
one needs `worker-src 'self'`, `manifest-src 'self'`
and must allow the inline `<script>` and `<style>` of `offline.html` and the inline theme script
of `index.html` (with `'unsafe-inline'` or their hashes).

## The image

`ghcr.io/inkadra/inkadra`, built for `linux/amd64` and `linux/arm64`, in two variants:

| Variant  | Tag example   | Contents                                                                                                                                   |
| -------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Standard | `edge`        | ffmpeg, exiftool, poppler and hardware encoding drivers: video posters and playable copies, audio waveforms, camera RAW and PDF thumbnails |
| Office   | `edge-office` | Standard plus LibreOffice, for the **worker role only**: [Office previews](office.md), optional and experimental                           |

### Tags

| Tag           | What it is                                                  |
| ------------- | ----------------------------------------------------------- |
| `0.10.0`      | One release. Recommended: pin it in `INKADRA_TAG`           |
| `0.10`        | The latest patch release of 0.10                            |
| `latest`      | The latest stable release                                   |
| `next`        | The latest release, stable or release candidate (`-rc.N`)   |
| `edge`        | The latest commit of `main`: for testing, not for real work |
| `sha-1a2b3c4` | One commit                                                  |

`latest`, `next` and `edge` are the three channels: stable releases; stable releases and release
candidates; every commit of `main`. To try release candidates before they become stable, set
`INKADRA_TAG=next`; it moves back to the stable release when that comes out.

Every tag also exists with the suffix `-office` (`0.10.0-office`, `latest-office`, `next-office`,
`edge-office`…).
**In 0.9.0**, media tools still require `0.9.0-media`; `0.9.0` does not include them: pin
`INKADRA_TAG=0.9.0-media` for video, PDF and RAW previews.
**From 0.10.0**, standard includes media tools and `-media` is no longer published.
Remove the suffix only when moving to one of those builds. Keep `INKADRA_TAG` without
`-office` when using the [Office worker overlay](office.md#turn-it-on), which adds it.

### Media tools included in standard

Videos get a poster thumbnail on the board, their duration and codecs, and a playable H.264 copy
for unsupported or heavy originals. Current `main` stores several resolutions and can encode
while someone watches; see [Media previews](configuration.md#media-previews). Camera RAW files get
thumbnails from the JPEG the camera embedded, and PDFs a thumbnail of page 1 and their page
count.

The server reports what it can do in `GET /api/v1/instance` (`media.videoPosters`,
`media.videoProxies`, `media.rawPreviews`, `media.pdfPreviews`).
[Media previews](configuration.md#media-previews) lists the settings, and
[decision 0048](../decisions/0048-media-worker-previews.md) the limits.

The standard image includes Debian's `ffmpeg`, `libimage-exiftool-perl` and `poppler-utils` packages and the
libraries they depend on, and the free VAAPI and Quick Sync drivers (`mesa-va-drivers`,
`vainfo`, plus `intel-media-va-driver`, `libmfx-gen1.2` and `libvpl2` on amd64) for
[hardware video encoding](configuration.md#hardware-video-encoding). Licences: Debian builds
ffmpeg with GPL components, so that package is under the GPL (version 2 or later) and some of
its libraries under the LGPL; poppler is under the GPL too, and exiftool under the Perl licence
(GPL or Artistic). Their texts are in the image under `/usr/share/doc/<package>/copyright`. The
GPL is compatible with distributing Inkadra under the AGPL-3.0, and the server only runs the
`ffmpeg`, `ffprobe`, `exiftool`, `pdftoppm` and `pdfinfo` programs, without linking to them.

The office variant is the standard image plus LibreOffice, for the worker role only, when you
enable [Office document previews](office.md).

Every role runs the same image, media tools included, although only `worker` and `all` use them
(the `web` role reads which tools the image has). A slimmer image for `web` and `collab`, without
them, is not published yet. Base images are pinned by digest and moved weekly, and the build
installs Debian's security updates of the day.

### Roles

The image's command selects the role. Each role has its own health check.

| Command                       | Role                                                                   |
| ----------------------------- | ---------------------------------------------------------------------- |
| `all` (default)               | Web app, API, collaboration and background jobs in one container       |
| `web`                         | Web app and API on port 3000                                           |
| `collab`                      | Real-time collaboration (WebSocket) on port 3001                       |
| `worker`                      | Background jobs (thumbnails, email, maintenance)                       |
| `migrate`                     | Apply database migrations and exit (`web` and `all` do it on start)    |
| `unlock-auth`                 | Clear the sign-in counters of one account, then exit                   |
| `admin-2fa off`               | Turn off the "require 2FA for administrators" setting, then exit       |
| `backup create`               | Write a backup to the backup folder (`/data/backups`), then exit       |
| `backup list`                 | List the backups in the backup folder and the backup bucket            |
| `backup restore <file>`       | Restore a backup into an empty database, then exit                     |
| `backup restore-files <file>` | Put the files of a backup with files back into storage only, then exit |

### Requirements and security

- **PostgreSQL 16 or newer**, with the `pg_trgm` extension available (it is in the standard
  `contrib` package and in the official images); a migration creates it as the database owner.
  `compose.yaml` runs PostgreSQL 19; to move an install from 16 or 18, see
  [Upgrades](upgrades.md#upgrading-to-postgresql-19).
- **Valkey 8 or newer, or Redis 7**, required in production by every role. `compose.yaml` runs
  Valkey 9. If you bring your own or a managed one, set `maxmemory-policy noeviction`: with an
  eviction policy it may drop the queues and the schedules of recurring jobs.
- The server runs as user `node` (uid 1000) with a read-only root filesystem and no Linux
  capabilities, and writes only to `/data`. `compose.yaml` starts the container as root with
  four capabilities, only so that it can give `/data` to uid 1000 when a host folder belongs to
  someone else; it then switches to uid 1000, which drops them.

## Compose variants

`compose.yaml` is the all-in-one setup. Other files in `deploy/` change it when added with `-f`
after it; they combine, in this order. The files for S3, RustFS and backups change the `inkadra`
container only: with the split layout or the Office worker, set the bucket in `.env` too
([what to add](storage.md#a-bucket-with-the-split-layout-or-the-office-worker)), and give the
split `worker` the [backup folder](#backups):

| File                                | Changes                                                       |
| ----------------------------------- | ------------------------------------------------------------- |
| `deploy/compose.split.yaml`         | `web`, `collab` and `worker` in separate containers           |
| `deploy/compose.s3.yaml`            | Files in an S3-compatible bucket you already have             |
| `deploy/compose.rustfs.yaml`        | Files in a bundled S3-compatible store (RustFS)               |
| `deploy/compose.backups.yaml`       | Backups on a disk of their own, optionally in a bucket too    |
| `deploy/compose.vaapi.yaml`         | Hardware video encoding on Intel or AMD GPUs (standard image) |
| `deploy/compose.nvidia.yaml`        | Hardware video encoding on NVIDIA GPUs (standard image)       |
| `deploy/compose.office.yaml`        | Office document previews: a worker on the `-office` image     |
| `deploy/proxy/<proxy>/compose.yaml` | A reverse proxy in the stack: `caddy`, `traefik` or `nginx`   |

Split mode is for larger teams: you can restart the parts on their own, and a busy worker does
not slow down the web app. The proxy must send `/collab` to the `collab` container on port 3001:
with the bundled proxies, add `deploy/proxy/<proxy>/compose.split.yaml` after the proxy's
`compose.yaml`, which also keeps `collab` off the host's ports.

Run **one replica per role** of `inkadra` (web) and `collab`, in either mode: collab keeps each
open board in memory, and the web role runs migrations, keeps upload parts on its own data
volume and live video sessions in memory, so two of either would lose edits or uploads
([#790](https://github.com/inkadra/inkadra/issues/790),
[#819](https://github.com/inkadra/inkadra/issues/819)). Each of these processes holds a lease
in Valkey while it runs, and a second one with the same role refuses to start with
"Another inkadra process with the … role is running" after waiting 35 seconds. A clean stop
releases the lease, and so does a start that fails. After a crash, or a start that was stopped
before it ended, the lease ends by itself within 30 seconds, and the next process,
the same container restarting included, waits for it: web or collab start up to 30 seconds
later. A collab process that lost its lease without noticing (cut off from Valkey, or paused)
can no longer write boards once a newer one started: the database refuses its writes, it stops
and its people reconnect to the newer one. What it still held goes to its data volume's
`unsaved-boards` folder, which the collab process serving that volume merges within a minute;
on another volume, at the next collab start there
([decision 0138](../decisions/0138-collab-fencing-epoch.md)). On an orchestrator,
update by recreating (stop the old process, then start the new one), not by a rolling update.
Only `worker` can run as several replicas.

```sh
docker compose -f compose.yaml -f deploy/compose.split.yaml \
  -f deploy/proxy/caddy/compose.yaml -f deploy/proxy/caddy/compose.split.yaml up -d
```

## Backups

Inkadra backs up its database every night, by default at 03:00 in the server's time zone (`TZ`),
and keeps the last 7 successful backups. Administrators change the schedule and retention, start a backup
and see the history in **Settings → Backups**. Backups need the `worker` role (in `all` it is
always there); without Valkey they run only when started from Settings.

A backup is one zip, `inkadra-backup-<date>-<id>.zip`, in the backup folder: `/data/backups` (the
`inkadra-data` volume or your `INKADRA_DATA` folder) unless you set `BACKUP_DIR`. When files are in
S3 it is also copied to `backups/` in the bucket, or to the [bucket for backups](#a-bucket-for-backups)
when you set one. It holds database rows and a file inventory, with
[exclusions](../formats/instance-backup.md) for derived data and job bookkeeping. By default it
does not contain the files: files never change once written, so **back up the
data volume or the bucket too**, with your usual tool (restic, Borg, a snapshot of the volume,
bucket versioning or replication), or turn on **Include files** (below). The format is described in
[instance-backup.md](../formats/instance-backup.md).

### Including the files

**Settings → Backups → Include files** puts the uploaded files and their thumbnails in every
backup too, so one zip brings back a whole server. It is off by default. Settings shows about how
much it adds, which is every backup's size from then on, times the number kept (each kept backup
holds its own copy of every file), and how much the kept backups take now: count the free space
before turning it on. Each backup checks the free space of the backup folder first and
fails as _not enough free space_ instead of filling the disk. The files are copied one at a time
after the database (streamed, never held in memory); an interrupted backup leaves only a
`.partial` file, removed later, and never counts. The verification reads every file back against
its SHA-256, and `backup restore` writes the files back into storage (the data volume or the
bucket), each one hashed on the way and kept only when it matches, before it checks them. Moving thumbnails of animated pictures are included. Playable copies of
videos and ladder rungs are not: make them again after a restore (Settings → Video). Office page
previews are not included either, and a restore does not make them again: a document keeps the
thumbnail of its first page and its original, and its pages come back only by uploading it again.
The backup before an upgrade always holds the database only.

Every backup is **read back once written**: each table is counted and hashed against the
manifest, and the files it lists are looked up in storage (all of them up to 20,000 files, an
even sample of 20,000 above that). An archive that does not read back fails as `corrupt`; files
the backup lists but storage lacks are shown in the history and on **Settings → Server** (a
restore of that backup would miss them). A file storage answers with an error for, twice, is
counted as not checked rather than missing. The tables and the file list are checked within 30
minutes; the files inside a backup with files come last, with 30 minutes plus the time to read
them at 25 MiB/s. A part that runs out of time, or 5 minutes without progress, stops: the backup
is then kept, marked _verification incomplete_, and the server log names the parts that were
not finished.

Files of deleted projects, accounts and exports are **kept while a kept backup may list them**:
they are removed once every kept backup started at least an hour after the deletion, but never
kept longer than 91 days. Restoring a backup from the last 91 days therefore finds its files, as
long as the volume or bucket itself survives; an older backup, kept with a long retention, may
miss files deleted since. A copy of the files taken at any time after the backup is therefore consistent with
it.

By default these backups stay on the same disk as your files, so they do not protect you from
losing that disk. To keep them elsewhere, set `BACKUP_DIR` to a folder on another disk or a
network share. With compose, add `deploy/compose.backups.yaml` and set the host folder in `.env`:

```sh
INKADRA_BACKUPS=/mnt/backup-disk/inkadra     # the backups: another disk or a NAS mount
```

```sh
docker compose -f compose.yaml -f deploy/compose.backups.yaml up -d
```

It mounts that folder at `/backups` (a second volume next to `/data`) and sets
`BACKUP_DIR=/backups`; at startup the folder is given to uid 1000, and the server does not start
when it cannot write there. In split mode, give `worker` the same `environment` and `volumes`
lines, in an override file of your own added last: it writes the nightly backups. Setting
`BACKUP_DIR` in `.env` is not enough, as the folder would not be mounted there. The `office-worker` of
`deploy/compose.office.yaml` writes no backups and needs neither. The server never changes the owner of what is inside that
folder: if uid 1000 cannot write to it, it gives the folder itself to uid 1000 when it can, and
otherwise stops with the folder's name (on a NAS share, set the owner or the share's user there).

Backups already written stay where they were when `BACKUP_DIR` changes: the history still lists
them, but retention can no longer remove them and `backup restore <name>` no longer finds them by
name. Move them from `/data/backups` to the new folder yourself, or remove them there by hand.

#### A bucket for backups

Archives can also go to a bucket of their own, whether files are on the data volume or in S3. Set
in `.env` (with `deploy/compose.backups.yaml`, or in the `environment` of your compose file):

```sh
BACKUP_S3_ENDPOINT=https://s3.example.com   # empty for AWS
BACKUP_S3_REGION=us-east-1
BACKUP_S3_BUCKET=inkadra-backups
BACKUP_S3_ACCESS_KEY_ID=…
BACKUP_S3_SECRET_ACCESS_KEY=…
BACKUP_S3_PREFIX=backups/                   # folder in the bucket
BACKUP_S3_FORCE_PATH_STYLE=false            # true for self-hosted stores
```

Each archive is uploaded once it was written and verified in the backup folder; the history
says _copied to the bucket_, or that the copy failed (the local archive is kept either way).
Retention removes old archives from the bucket too, only from the bucket each one went to. The last
copy in a bucket stays, past its retention, until a newer one is uploaded there: if uploads fail
for days, or you change bucket, you can still restore from it. The history then lists that backup
as removed and _copied to the bucket_: the archive on the server is gone, the copy is not. When a
copy that should go cannot be removed, the history says so and Inkadra tries again after the next
backup. The keys are read from the environment only: they are never stored in the database or
written to the log. Set, this bucket replaces the copy to `backups/` of the files bucket; after a
change of bucket the copies in the earlier one stay until you remove them there, or set it again.
The key needs to read, write, list and delete objects under the prefix.

#### Encrypted copies in the bucket

By default the copy in the bucket (this one or `backups/` of the files bucket) is the same zip
as in the backup folder, the whole database in clear, and the server warns about it at start.
To encrypt it, make an [age](https://age-encryption.org) key pair on a machine you trust and give
the server only the public key:

```sh
age-keygen -o inkadra-backup-key.txt   # prints "Public key: age1…"
```

```sh
BACKUP_AGE_RECIPIENT=age1…
```

Each copy is then encrypted while it is uploaded and named `….zip.age`; the archives in the
backup folder stay plain, and retention treats copies alike, encrypted or not. A malformed
key stops the server at start. Keep `inkadra-backup-key.txt` **away from the server** (a password
manager, an offline copy): without it the copies cannot be read, by anyone, and with it they can.
Copies uploaded before you set the key stay plain until retention removes them.

**A complete backup, copied to another machine, is:**

1. the data: the `inkadra-data` volume or your `INKADRA_DATA` folder, which holds the nightly
   zips too, or the bucket;
2. your `.env`, because `AUTH_SECRET` is needed to read two-factor secrets and sealed tokens;
3. if you copy whole folders, `POSTGRES_DATA` and `VALKEY_DATA` too, with the containers stopped:
   see [Data on different disks](storage.md#backing-up-the-folders).

To copy the default data volume to the current folder:

```sh
docker run --rm -v inkadra_inkadra-data:/from -v "$PWD":/to alpine tar czf /to/inkadra-data.tgz -C /from .
```

Take the copy of the files **after** the nightly backup (for example at 04:00 with the default
03:00): files are never changed once written and stay while a kept backup lists them, so that
copy has every file of every kept backup.

The nightly backup is a point of recovery once a day. If you need less, run PostgreSQL with
continuous archiving (WAL archiving with pgBackRest or WAL-G, or the point-in-time recovery of a
managed database) next to it; Inkadra does not configure it for you.

Backups contain password hashes, sessions and sealed tokens: keep them as safe as the database,
and never make the `backups/` prefix of a bucket public. They are not downloadable from the
browser; copy them from the server:

```sh
docker compose cp inkadra:/data/backups ./inkadra-backups
```

To take one from the command line, for example before an upgrade:

```sh
docker compose exec -u node inkadra node /app/dist/main.js backup create
```

Projects can also be exported one by one (**⋯ → Export project…**) and imported on any Inkadra
server; that is for moving work, not for restoring a server.

### Restoring

In split mode, use the same `-f` files for every command and stop `inkadra`, `collab` and
`worker` before restoring.

A backup restores into an **empty** database, with the same or a newer version of Inkadra
(migrations added since the backup are applied after the data). A backup made by a newer
version is refused. Keep the same `AUTH_SECRET`: sealed tokens and two-factor secrets need it.

```sh
docker compose stop inkadra
# Bring back the files first if they were lost: the data volume or the bucket.
docker compose exec postgres dropdb -U inkadra inkadra
docker compose exec postgres createdb -U inkadra inkadra
docker compose run --rm inkadra backup restore /data/backups/inkadra-backup-20261102-030000-0193f0a4.zip
docker compose up -d
```

`backup list` prints the backups of the backup folder and of the bucket for backups. Given only a
name, `backup restore` looks for it in the backup folder, then downloads it from the bucket:

```sh
docker compose run --rm inkadra backup list
docker compose run --rm inkadra backup restore inkadra-backup-20261102-030000-0193f0a4.zip
```

An encrypted copy (`….zip.age`) needs the private key: give its file to the command only, readable
by uid 1000, the user Inkadra runs as. The archive is decrypted while it is downloaded:

```sh
docker compose run --rm -v "$PWD/inkadra-backup-key.txt:/run/age-key.txt:ro" \
  -e BACKUP_AGE_IDENTITY_FILE=/run/age-key.txt \
  inkadra backup restore inkadra-backup-20261102-030000-0193f0a4.zip.age
```

To decrypt a copy by hand instead, for example one downloaded with your bucket's tools, use
[age](https://age-encryption.org) and restore the zip it writes:
`age -d -i inkadra-backup-key.txt -o inkadra-backup-….zip inkadra-backup-….zip.age`.

An archive downloaded from the bucket goes to the backup folder first, when it has room for it,
and is removed once the restore succeeded (the bucket keeps it). Every archive is read back whole
before anything is restored, so a damaged one never touches the database.

A backup with files puts them back into storage after the database; files storage already has
with the same size (and on the data volume, the same SHA-256) are left as they are. Each file is
tried again a few times when storage fails for a moment. If some still could not be written, for
example when the bucket went away mid-way, the restore ends with exit code 1 and names them; the
database is restored, and the downloaded archive is kept. Then put the remaining files back, as
often as needed (it only writes what storage still lacks):

```sh
docker compose run --rm inkadra backup restore-files inkadra-backup-20261102-030000-0193f0a4.zip
```

Archives with files hold one zip entry per file, and the server keeps the list of entries in
memory while it writes or reads one, about 1 KiB a file: 100,000 files take about 100 MB. A
backup with files holds at most 499,000 files (originals, thumbnails and attachments together);
above that it fails with a message saying so, and the data volume or the bucket has to be
backed up on its own instead.

The restore loads the tables in order, rebuilds the search index on the next start, records a
`backup.restored` event in the audit log, and lists any file named by the backup that storage
does not have (a warning, not an error: restore the
volume or the bucket, or use a backup with files, and they come back). To restore a backup copied elsewhere, put it in the
data folder first, for example with `docker compose cp`.

## The activity log (audit log)

Administrators see in **Settings → Activity log** who changed roles and members, sharing, share
links, tokens, settings and backups, and which sign-ins failed. It is kept for **365 days**, then
removed by the daily maintenance job, and it holds personal data:

- the **name** of the person who acted, as it was at the time, and the **IP address** of the
  request;
- for failed sign-ins and lockouts, only of **existing accounts**: the account, the email
  address **masked** (`m…@example.com`) and the IP address. Attempts from the same address
  within 15 minutes are one entry with a count, and past 200 entries an hour the rest only add
  to one summary entry, so guessing addresses cannot grow the log;
- for email invitations, the invited address, masked the same way;
- names of people whose role or membership changed.

**Export CSV** downloads every event of the chosen filter, not only the loaded page
(`GET /api/v1/instance/audit.csv`, administrators only). The file is UTF-8 with a byte order
mark, so Excel reads accents correctly. Its columns keep the same English names whatever the
interface language, so scripts and spreadsheets that read it keep working: `at` (ISO 8601, UTC),
`action`, `actor_id`, `actor_name`, `target_type`, `target_id`, `project_id`, `ip`, `details`
(JSON). A cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return gets a `'` in front,
so a spreadsheet never runs it as a formula. The export holds the same personal data as the log:
keep it as carefully.

When an account is **deleted**, its entries are pseudonymized: its name, email addresses and
the IP addresses of its actions and sign-in attempts are removed; the action, the time and one
opaque id (the same on all of that person's entries) stay. Backups taken before the deletion
still hold the earlier entries until they age out of the backup retention.

## Automatic clean-up

The worker removes expired and aged-out records on a schedule in bounded batches:

| What                                                                                             | When it is removed                                | Schedule |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------- | -------- |
| Verification rows (sign-in links, password resets, pending app authorizations)                   | **1 day** after expiry                            | Daily    |
| Expired sessions (each account's newest session is kept for "Last active")                       | **7 days** after expiry                           | Daily    |
| Revoked token notices (used to tell a client why a token stopped working)                        | **30 days** after revocation                      | Hourly   |
| In-app notifications                                                                             | **90 days** after creation                        | Daily    |
| Ended invitations (expired, revoked, or used up after expiry; the activity log keeps its events) | **90 days** after they ended                      | Daily    |
| Guest names on ended share links                                                                 | **90 days** after the link expired or was revoked | Hourly   |
| Activity log (audit log)                                                                         | **365 days** after creation                       | Daily    |

Each account's newest session is kept until the person signs in again or returns with it (Better Auth removes an expired session then), so **Last active** stays populated; that session keeps its IP address and browser details with the account. Personal and app tokens remain listed in **Settings** until removed so users can see expired tokens and clients can receive an expiry reason. In-app reports remain in the database until an administrator removes them (their attached files follow the attachment retention setting).

## What leaves your server

Inkadra sends no telemetry. It talks to other servers only for what is listed here.

| What                                                                        | Goes to                                                               | When                                                                   | To turn it off                                             |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------- | ---------------------------------------------------------- |
| **Reports**: the text, screenshots, videos, files and logs someone selected | The Inkadra developers, through a relay on Cloudflare (details below) | Only when someone sends a report, after its preview. **On by default** | **Settings → Reports**, or `FEEDBACK_RELAY_URL=` empty     |
| Map tile requests, with this instance's address in the user agent           | `tile.openstreetmap.org`, or your `MAP_TILE_URL`                      | When someone adds or explores a map or a GPX file                      | `MAPS=false`, or your own tile server                      |
| Requests for the pages behind pasted links, and their preview images        | That site; YouTube and Vimeo for their videos                         | When someone pastes a link or clips a page                             | No setting                                                 |
| Address lookups                                                             | Your `MAP_GEOCODER_URL`                                               | When someone types an address in a map card                            | Off unless you set it                                      |
| A request for the list of Inkadra releases, with no data about this server  | `api.github.com`                                                      | Every 6 hours, and on **Check now**. **On by default**                 | **Settings → Updates** → Tell me when a new version is out |
| Sign-in, email and files                                                    | Your Google or OIDC provider, your mail server, your S3 bucket        | Only if you configure them                                             | Leave them empty                                           |

When the update check finds a new version of the chosen channel (stable, or also previews),
every active administrator gets a notice in the Inbox, once per version. With email configured
(`SMTP_URL`) it also arrives by email, through your own mail server and following each
administrator's notification email settings: the version, whether it is a preview, a short summary
of its notes and links to **Settings → Updates** and to the release on GitHub.

People's browsers load YouTube (from `youtube-nocookie.com`), Vimeo or Instagram players only when
someone plays a link card, and Google profile pictures for accounts that sign in with Google.

### Reports to the developers

Open **Report a problem** from the icon next to notifications,
`Ctrl/⌘+Shift+B`, or **Settings → Help and tutorials**. On every instance where no administrator has saved a
choice, new or upgraded, those reports go to the Inkadra developers.

**What leaves:** the title and description someone wrote and, if they kept them selected,
a screenshot, a recording, attached files, and diagnostics (version, browser and system, screen,
theme and language, the current page without identifiers, recent console errors, sync state and
active features). The person sees all of it in a preview, and can untick or blur what they want,
before anything is sent.

**What does not leave:** no name, email or instance address is added. Logs and text files lose
secrets, this server's host name and internal addresses; images and videos lose their metadata,
GPS included. PDFs leave whole, with their metadata, and the dialog says so. The automatic screenshot
leaves out the sidebar, the account, the breadcrumbs, tasks, and project and people names in
activity. What people write, or what is visible in the rest of a screenshot or in a file, can still
be personal or a client's: that is what the preview is for.

**Where it goes:** through a relay on Cloudflare, which sees this server's IP address, to the
private GitHub repository `inkadra/inkadra-feedback`, where the Inkadra developers read it.
Attachments stay in that repository until the developers remove them, whatever retention you set
here. Guests cannot report unless you allow them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../screenshots/guide/report-preview-dark.png">
  <img src="../screenshots/guide/report-preview-light.png" alt="The preview of a report: the title, the screenshot, and each group of diagnostics exactly as it leaves, each with its own checkbox">
</picture>

**To turn it off,** use either of these:

- In **Settings → Reports**, switch off _Send to the Inkadra developers_ (reports stay in
  the administrators' Inbox), or choose another destination: your own private GitHub repository,
  Inbox only, or Off. A saved choice always wins.
- Set an empty value in `.env`, then run `docker compose up -d`. The relay route is gone from this
  server and, without a saved choice, reports are off and the icon is hidden. On an existing
  instance, do this **before** upgrading to a version that has the relay.

  ```sh
  FEEDBACK_RELAY_URL=
  ```

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../screenshots/guide/reports-settings-dark.png">
  <img src="../screenshots/guide/reports-settings-light.png" alt="Settings, Reports: a switch for sending to the Inkadra developers, with what it means, and the destination: developers, own GitHub repository, administrators' Inbox only, or off">
</picture>

Limits, the direct GitHub route and how delivery retries work are in
[Configuration](configuration.md#in-app-reports).

### HTTP compression

The server negotiates gzip for JSON API responses of at least 1 KiB and for JavaScript and CSS
under `/assets/`, using Node's built-in zlib. No proxy compression setting is required. The static
plugin can serve precompressed files, but the web build does not produce those files.
Already encoded responses, media, ranged requests, downloadable files and API streams keep their
original encoding. On `/collab`, the collaboration WebSocket negotiates stateless
`permessage-deflate` for messages of at least 1 KiB; proxies pass it through without extra
configuration. A proxy may compress other text responses; it should preserve `Vary: Accept-Encoding`
and existing `Content-Encoding`.

Inkadra is free and developed in the open; if it is useful to you, a donation on
[Ko-fi](https://ko-fi.com/teovader) helps keep it going. Tell us how your installation went and
what was unclear in this guide in [GitHub Discussions](https://github.com/inkadra/inkadra/discussions)
or an [issue](https://github.com/inkadra/inkadra/issues/new/choose).
