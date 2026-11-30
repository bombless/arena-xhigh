# Deployment Guide

Harmonic Mean Arena separates static frontend hosting (**GitHub Pages**) from the persistent API + SQLite + MP4 server (**single VPS**).

---

## 1. Frontend Deployment (GitHub Pages)

The included workflow [`.github/workflows/deploy-web.yml`](../.github/workflows/deploy-web.yml) builds only `apps/web` (plus workspace types from `packages/shared`) and publishes `apps/web/dist` to GitHub Pages.

### Required Repository Variables (GitHub Settings -> Secrets and variables -> Actions -> Variables)

- `VITE_API_BASE_URL`: Public HTTPS origin of your VPS API, e.g. `https://api.yourdomain.com`
- `VITE_DEMO_ENABLED`: Set to `false` in production (so visitors only see official verified renders)
- `VITE_APP_BASE_PATH` (automatically derived as `/<repo-name>/` by the workflow unless using a custom Pages domain, in which case set `/`).

> **Security check:** Never store `ADMIN_TOKEN`, `VOTER_HASH_SALT`, `OPENROUTER_API_KEY`, `KAGGLE_API_TOKEN`, or `HF_TOKEN` in `VITE_*` variables or GitHub Pages artifacts.

---

## 2. Backend & Media Deployment (Single VPS)

### Prerequisites

- Node.js `>= 22.19` and `pnpm >= 10`
- Persistent local disk (required for SQLite WAL `-wal`/`-shm` files — **do not** store SQLite on NFS or ephemeral containers)
- Reverse proxy (`Caddy` or `Nginx`) with HTTPS

### Build & Run

```bash
pnpm install --frozen-lockfile
pnpm build
```

Configure `/etc/harmonic-mean-arena/.env` (never commit):

```env
NODE_ENV=production
HOST=127.0.0.1
PORT=3001
DATABASE_PATH=/var/lib/harmonic-mean-arena/arena.sqlite
MEDIA_DIR=/var/lib/harmonic-mean-arena/videos
VIDEO_BASE_URL=https://api.yourdomain.com/media
CORS_ORIGINS=https://yourusername.github.io
VOTER_HASH_SALT=<64-char-random-hex>
ADMIN_TOKEN=<64-char-random-hex>
ALLOW_DEMO_MODE=false
REVEAL_AFTER_VOTE=true
REVEAL_HISTORY_MODELS=true
RATE_LIMIT_MAX=120
VOTE_RATE_LIMIT_MAX=30
WORKER_ENABLED=true
INITIAL_POOL_SIZE=10
TARGET_POOL_SIZE=20
SOFT_POOL_CAP=30
DAILY_JOB_LIMIT=30
DAILY_BUDGET_USD=5.0
OPENROUTER_API_KEY=<server-only-openrouter-key>
KAGGLE_API_TOKEN=<optional-server-only-kaggle-token>
```

### Example systemd Unit (`/etc/systemd/system/harmonic-mean-arena.service`)

```ini
[Unit]
Description=Harmonic Mean Arena Fastify API
After=network.target

[Service]
Type=simple
User=arena
WorkingDirectory=/opt/harmonic-mean-arena
EnvironmentFile=/etc/harmonic-mean-arena/.env
ExecStart=/usr/bin/node /opt/harmonic-mean-arena/apps/api/dist/server.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

### Example Caddy Reverse Proxy (`/etc/caddy/Caddyfile`)

```caddy
api.yourdomain.com {
    reverse_proxy 127.0.0.1:3001
}
```

### Safe SQLite Backups (WAL-Aware)

Never copy `arena.sqlite` directly with `cp` while the API is running without checkpointing/locking. Use SQLite's online backup command instead:

```bash
sqlite3 /var/lib/harmonic-mean-arena/arena.sqlite ".backup '/var/backups/arena-$(date +%F-%H%M).sqlite'"
```

Also schedule periodic backups of `/var/lib/harmonic-mean-arena/videos` and monitor disk usage (`df -h`) so rendered MP4 files do not fill the VPS volume.

---

## 3. Optional Hugging Face Dataset Archival

Use `pnpm cli:export -- --scope real` to produce de-identified `votes.csv` and `export.json` snapshots. If archiving to Hugging Face Datasets, keep `HF_TOKEN` strictly in VPS/CI secrets and deduplicate appended rows by stable `vote_id`. SQLite remains the sole source of truth for live voting.
