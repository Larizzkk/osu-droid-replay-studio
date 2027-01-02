# osu!droid Replay Studio

[![Discord server](https://img.shields.io/badge/Discord-server-5865F2?logo=discord&logoColor=white)](https://discord.gg/NeKQmXAme6)
[![Telegram bot](https://img.shields.io/badge/Telegram-@odrendererBot-26A5E4?logo=telegram&logoColor=white)](https://t.me/odrendererBot)
[![Discord bot](https://img.shields.io/badge/Discord%20Bot-Add%20bot-5865F2?logo=discord&logoColor=white)](https://discord.com/oauth2/authorize?client_id=1522871667754536960)
[![YouTube](https://img.shields.io/badge/YouTube-@AltPippiBot-FF0000?logo=youtube&logoColor=white)](https://www.youtube.com/@AltPippiBot)

A web app that plays back osu!droid replays and exports them as video. It parses the replay, resolves the beatmap behind it, draws the play the way the osu!droid client does, and encodes the result to MP4 or WebM. Rendering runs on a canvas in the browser; the bundled Express server handles beatmap search, osu!droid API proxies, and asset downloads.

Live demo: https://larizzkk.github.io/osu-droid-replay-studio/

## Features

**Replays.** Reads osu!droid `.odr` and `.edr` files (Replay.java v0 through v10+) and osu!standard `.osr` files, including multi-touch cursor tracks, per-object hit offsets, and K1/K2 tap counts. A Score ID fetch tries the official osu!droid hosts first and then the relax server (v4rx.me); the player card shows which server served the score. With no replay loaded, Auto mode plays the map with the danser-go dance movers (Spline, Flower, Bezier, Circular, ExGon, Pippi, and the others ported in `danserMovers.ts`).

**Beatmaps.** Searches the osudirect, catboy, and nerinyan mirrors, finds the map behind a replay by MD5 or beatmap ID, and accepts manual `.osz` / `.osu` uploads when lookup misses. A built-in demo map keeps the renderer usable offline.

**Rendering.** A port of the osu!droid `GameScene`: approach circles, sliders with snaking bodies, spinners, combo and health counters, hit error bar, Kiai flashes, break screens, the loader intro, and the ranking screen. Mods cover the extended osu!droid set (HD, FL, Approach Different, Wind Up/Down, Barrel Roll, Random, ScoreV2, and the rest) with per-mod settings. Skins load from the official osudroid/osu-droid assets on GitHub or from a local `.osk` / `.zip`, parsed through both `skin.ini` and `skin.json`.

**Battle mode.** A danser-go style knockout overlay. Pull the beatmap leaderboard or add players by name and file, then watch eliminations under combo-break, max-combo, SS-or-quit, or 1v1 rules, with live sorting and an optional danser auto-cursor.

**Video export.** MP4 through WebCodecs (frame-accurate, AAC or Opus audio) or WebM through MediaRecorder, with quality presets, resolution, frame rate, aspect ratio, bitrate mode, and optional intro/outro cards.

**Bot automation.** The `/api/bot/*` endpoints let a Telegram or Discord bot upload replays, resolve beatmaps, start render jobs, poll progress, and download the finished video. `BOT_API_TOKEN` guards the group.

## Supported files

`.odr` `.edr` (osu!droid replays), `.osr` (osu!standard replays), `.osz` `.zip` (beatmaps), `.osu` (single difficulty), `.osk` (skins)

## Run locally

Requires Node.js 22.18 or newer, or Bun.

```bash
git clone https://github.com/Larizzkk/osu-droid-replay-studio.git
cd osu-droid-replay-studio
npm install
npm run dev
```

Open http://localhost:3000. `npm run dev` runs Express with the Vite dev server attached. For a production build:

```bash
npm run build
NODE_ENV=production npm start
```

On PowerShell set the variable first: `$env:NODE_ENV='production'; npm start`.

`npm run lint` type-checks the project with `tsc --noEmit`.

## Configuration

Copy `.env.example` to `.env` and adjust:

| Variable | Purpose |
| --- | --- |
| `BOT_API_TOKEN` | Bearer token for `/api/bot/*`. Leave empty to keep the endpoints open on a local instance. |
| `BOT_MAX_STAGED_MB` | Disk budget in MB for staged bot uploads (default 120). |
| `BOT_MAX_RESULTS_MB` | Disk budget in MB for stored render results (default 180). |

## GitHub Pages

`.github/workflows/pages.yml` installs dependencies with Bun, snapshots the o!rdr skin catalog, type-checks, builds the frontend, and deploys `dist/` to GitHub Pages on every push to `main`. The deployed site is the client half of the app: local replays, beatmaps, skins, preview, and video export all work without a server, and beatmap search, .osz downloads, the official osu!droid skin, and the o!rdr catalog fall back to the mirrors, GitHub, and the CDN directly when `/api/health` does not answer. osu!droid profiles, leaderboards, replay fetching, battle, custom o!rdr skin lookup, and the bot API need the Express server.

The workflow sets `BASE_PATH=/osu-droid-replay-studio/` so Vite emits correct asset URLs for the project page. Update it if the repository is renamed.

## GitHub Actions render worker

`.github/workflows/render-worker.yml` turns GitHub-hosted `ubuntu-latest` runners into extra workers for the render hub at https://replay.148.116.66.138.nip.io/render-hub. The workflow only runs on manual `workflow_dispatch`. Each run downloads the current `worker-bundle.tar.gz` from the hub (`worker.py` plus `droid-dist`, so workers get the latest DroidRender), installs Python 3.12, `aiohttp`, Playwright Chromium and `ffmpeg`, and starts `python worker.py`.

### Secrets

Create both repository secrets in GitHub under **Settings > Secrets and variables > Actions > New repository secret**:

| Secret | Value |
| --- | --- |
| `RENDER_HUB_URL` | `https://replay.148.116.66.138.nip.io/render-hub` |
| `RENDER_HUB_TOKEN` | The same token the existing hub workers use (stored on the hub VM). |

The workflow only reads these secrets at run time. Never commit the token to the repository.

### Running the workflow

1. Open the repository on GitHub, go to **Actions** and select **Render hub worker** in the left sidebar.
2. Click **Run workflow** and choose the inputs:
   - `workers` (1-4, default `1`): number of separate runners. Each runner is its own matrix job with id `gh-<run_id>-<worker>`; with `workers=1` exactly one runner starts.
   - `slots` (1-4, default `2`): parallel render slots per runner. The hub shows the slots as `gh-<run_id>-<worker>-s1`, `-s2`, and so on.
   - `max_minutes` (5-340, default `330`): how long the worker runs before stopping gracefully. The job timeout is 355 minutes, safely below the GitHub-hosted runner limit of 6 hours.
3. Check the hub health endpoint to see the connected workers: https://replay.148.116.66.138.nip.io/render-hub/health.

Runs are serialized by a `concurrency` group (`cancel-in-progress: false`), so a second manual run queues until the current one finishes. To change the pool size, stop the running workflow and start one run with the desired `workers` and `slots`.

### Limits

- Public repository: standard GitHub-hosted runners are free and have no minutes quota, but every job is killed after 6 hours. One run starts `workers` jobs (at most 4), each with up to 4 slots, so at most 16 renders in parallel.
- Private repository: GitHub Free includes about 2000 minutes per month on `ubuntu-latest`, and `workers` jobs running for hours use that quota quickly. Free also allows at most 20 concurrent jobs.
- Every run downloads a fresh worker bundle from the hub, so updates to DroidRender or `worker.py` reach GitHub Actions workers automatically.

Do not commit the hub token, and keep the repository public unless you really need it private: a private repository turns the free runner hours into a limited monthly quota.

## DroidRender auto-update

The bots and the render hub use DroidRender from https://github.com/Shenac10/Droid-Render. On the hub VM, `scripts/update-droidrender.py` runs from the `droid-render-update.timer` systemd timer every 15 minutes:

- it checks the latest commit on `Shenac10/Droid-Render` `main`;
- on a new commit it downloads the source tarball, runs `npm ci` and `npm run build`, and swaps `/home/opc/droid-render/dist` (served to the local bots by `droid-render-web` on `127.0.0.1:3100`), keeping the previous build as `dist.bak-*`;
- it rebuilds `/home/opc/render-hub/bundle/droid-dist.tar.gz` and `worker-bundle.tar.gz`, which every new worker downloads from the hub;
- when the hub has no running jobs it pushes the fresh bundle to the InstaBox DC worker, restarts its `render-worker` service, and stores the bundle hash so the sync is not repeated;
- if the build fails, the current dist and bundles stay untouched and the timer retries on the next run.

Check the latest upstream commit with `python3 /home/opc/droid-render/update-droidrender.py --check`, trigger an update by hand with `sudo systemctl start droid-render-update.service`, and follow the log with `journalctl -u droid-render-update.service -n 50 --no-pager`.

## Project layout

```
server.ts          Express API: mirror proxy, osu!droid API v2 proxy, asset proxy, bot endpoints
shared/            beatmap mirror search and normalization used by the server and the client
src/engine/        replay and beatmap parsers, canvas renderer, audio, skins, video export
src/lib/           backend detection and direct-to-mirror fallbacks for the static build
src/components/    left panel (maps, replay, skins, settings, export), battle panel, timeline
src/App.tsx        application state and the preview canvas
public/            bundled osu!droid ranking textures and mod icons
```

## Credits

- [osudroid/osu-droid](https://github.com/osudroid/osu-droid) - the client whose rendering behavior this project reproduces
- [wieku/danser-go](https://github.com/wieku/danser-go) - auto cursor movers and the knockout overlay layout
- [Larizzkk/osu-droid-plus](https://github.com/Larizzkk/osu-droid-plus) - extra mods and cursor effects
