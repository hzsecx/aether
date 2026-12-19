# Deploying Aether on a Linux VPS

Target: Ubuntu 22.04/24.04, Node.js 20+, Jcode installed, Nginx + Let's Encrypt in front, systemd service, multi-user mode enabled.

## 1. Base packages

```bash
sudo apt update
sudo apt install -y nginx git curl unzip ca-certificates
# Install Node.js 20 LTS (NodeSource example)
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs
node --version
```

Install Jcode and make sure `jcode --version` works for the `aether` service user. Put the binary at `/usr/local/bin/jcode` or set `JCODE_BINARY` in `/etc/aether/aether.env`. Jcode needs its own provider login/config; point `JCODE_HOME` at a persistent directory (default below: `/var/lib/aether/jcode`).

## 2. Service user and directories

```bash
sudo useradd --system --create-home --home-dir /home/aether --shell /usr/sbin/nologin aether
sudo mkdir -p /opt/aether /etc/aether /var/lib/aether/{data,repos,workspaces,user-workspaces,jcode,default-workspace}
sudo chown -R aether:aether /opt/aether /var/lib/aether
sudo chmod 750 /var/lib/aether
```

## 3. Application files

The GitHub repository is private. Use a deploy key or a fine-grained token:

```bash
sudo -u aether git clone https://github.com/hzsecx/aether.git /opt/aether
```

There are no npm dependencies; `server.mjs` runs with Node built-ins only.

Password hashing uses Node's built-in Argon2id (`crypto.argon2Sync`, verified on Node 24.18) when available. Node 20/22 fall back to scrypt automatically with a production warning; set `AETHER_PASSWORD_HASHING=argon2id` to fail boot instead, or `scrypt` to force legacy hashing. Existing scrypt hashes remain valid and are upgraded on the next successful login.

## 4. Configuration

```bash
sudo cp /opt/aether/deploy/aether.env.example /etc/aether/aether.env
sudo chown root:aether /etc/aether/aether.env
sudo chmod 640 /etc/aether/aether.env
sudo nano /etc/aether/aether.env
```

Required values:

- `AETHER_MULTI_USER=1`
- `AETHER_ADMIN_USER` / `AETHER_ADMIN_PASSWORD` (first admin; change the password immediately after first login, or remove the password line after the account exists)
- `GITHUB_TOKEN` (fine-grained PAT or GitHub App token with Contents + Pull requests read/write on the repos Aether will manage)
- `AETHER_COOKIE_SECURE=1`
- `AETHER_DATA_DIR`, `AETHER_REPOS_DIR`, `AETHER_WORKSPACES_DIR`, `AETHER_USER_WORKSPACES_DIR`, `AETHER_CWD`, `JCODE_HOME` as in the example

Optional additions:

- **GitHub App auth:** set `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY_PATH` (or `GITHUB_APP_PRIVATE_KEY`) and optionally `GITHUB_APP_INSTALLATION_ID`. Aether signs short-lived RS256 installation tokens; `GITHUB_TOKEN` remains the fallback. Set `GITHUB_WEBHOOK_SECRET` and point the GitHub App webhook at `https://your-host/api/github/webhook` to receive PR merges/close events.
- **Usage cost estimates:** set `AETHER_MODEL_PRICES` JSON in USD per 1M tokens; no prices are invented when unset. Token budgets are always enforced from actual recorded token usage.
- **Sandboxed terminal console:** install Docker or Podman, then set `AETHER_TERMINAL_RUNTIME=auto` (or `docker`/`podman`). Commands run in a one-off container with only the user workspace mounted, no network by default, dropped capabilities and resource limits. The workspace is mounted read-only by default; `AETHER_TERMINAL_WRITABLE=1` opts into writes and bypasses per-path write ACL inside the container (change requests still reject unauthorized paths). This is a command console, not an interactive PTY.

Users can enable TOTP MFA from Settings. Admins can reset a user's MFA and manage token/cost budgets, tasks, security events, active sessions, GitHub status and system metrics in the Admin panel.

Check that Jcode runs as the service user before starting the unit:

```bash
sudo -u aether env $(grep -v '^#' /etc/aether/aether.env | xargs) jcode --version
```

## 5. systemd

```bash
sudo cp /opt/aether/deploy/aether.service /etc/systemd/system/aether.service
sudo systemctl daemon-reload
sudo systemctl enable --now aether
sudo systemctl status aether
sudo journalctl -u aether -f
```

The server listens on `127.0.0.1:8787` by default.

## 6. Nginx + HTTPS

```bash
sudo cp /opt/aether/deploy/nginx-aether.conf /etc/nginx/sites-available/aether
sudo ln -s /etc/nginx/sites-available/aether /etc/nginx/sites-enabled/aether
# Edit server_name and certificate paths first.
sudo nginx -t && sudo systemctl reload nginx
```

Use certbot to obtain certificates:

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d aether.example.com
```

The `/api/events` location must keep `proxy_buffering off`; otherwise SSE streaming will stall.

## 7. Firewall

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Nginx Full'
sudo ufw enable
```

Do not expose port 8787 publicly. Postgres/Redis are not used by this version.

## 8. First login

Open `https://aether.example.com`:

- If `AETHER_ADMIN_PASSWORD` was set, log in as `AETHER_ADMIN_USER` with that password.
- Otherwise the setup screen asks you to create the first admin account.
- Create developer accounts in the Admin panel, add a GitHub project (`owner/repo` or full URL), and grant each developer folder globs such as `src/auth/**` or `docs/**`.

## 9. Updates

```bash
sudo -u aether git -C /opt/aether pull --ff-only
sudo systemctl restart aether
```

If `git` is unavailable on the server, download the repository zip from GitHub and extract over `/opt/aether`, then restart the service.

## 10. Backup

All mutable state lives under `/var/lib/aether`:

- `data/` (users, web sessions, settings, projects, permissions, workspaces metadata, change requests, tasks, notifications, security events, usage records, audit log)
- `repos/` (base snapshots; can be re-downloaded, but keeps approvals fast)
- `user-workspaces/` (developer working copies)

Example nightly backup with restic or tar:

```bash
sudo tar -C /var/lib -czf /root/aether-$(date +%F).tar.gz aether
```

Store backups outside the VPS and test a restore before relying on them. Keep `/etc/aether/aether.env` in a secret manager, not in the tarball.

## Security notes

- Aether launches `jcode` with `--no-selfdev` and sets `JCODE_NO_TELEMETRY=1` by default. Opt back in with `AETHER_ALLOW_SELFDEV=1` or `AETHER_JCODE_TELEMETRY=1` only if you really need them. See `docs/jcode-notes.md` for verified Jcode 1.10 flags and isolation guidance.
- Jcode runs as the `aether` service user. Path ACL and change review are enforced by Aether's API, but the agent's `bash` tool still runs with that user's filesystem permissions. For hard multi-tenant isolation, run one Aether/Jcode instance per container or OS user later; do not give the `aether` user access to unrelated host data.
- The optional terminal console is the exception for interactive commands: it runs one-off container commands, never a host shell. Keep `AETHER_TERMINAL_RUNTIME` disabled unless Docker/Podman is available and keep `AETHER_TERMINAL_WRITABLE=0` unless you accept that container commands can write anywhere in that user's workspace.
- TOTP secrets are stored server-side in `users.json` (mode should stay `600`); protect `/var/lib/aether` and backups accordingly. Use a dedicated GitHub App over a long-lived PAT where possible, and keep webhook secrets/private keys out of the repository.
- Keep `.env`, tokens and private keys outside `/opt/aether`; the repository `.gitignore` excludes them.
- `AETHER_COOKIE_SECURE=1` requires HTTPS; make sure Nginx sends `X-Forwarded-Proto: https`.
- GitHub pushes only happen after an admin approves a change request and clicks Push. Use branch protection on `main` so the bot token cannot bypass review.
