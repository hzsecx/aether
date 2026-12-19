# Aether Threat Model (Phase 00)

Date: 2026-12-19
Method: source-grounded threat modeling from `server.mjs`, `terminal-runtime.mjs`, `public/*`, `deploy/*`, and existing docs. No live penetration test was performed. Severity references map to `docs/audit/SECURITY_AUDIT.md`.

## 1. System context

Primary components and trust boundaries:

1. Browser client (`public/index.html`, `public/app.js`, local assets). Untrusted input, holds HttpOnly session cookie managed by browser; localStorage is non-sensitive UI state.
2. Reverse proxy / TLS boundary (`deploy/nginx-aether.conf`). Terminates TLS, forwards HTTP to `127.0.0.1:8787`, adds `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`.
3. Aether gateway (`server.mjs`, single Node process). Control plane: auth, RBAC (admin/developer), project/workspace management, path ACL, change requests, audit, settings, usage, notifications, GitHub integration, static serving, SSE.
4. Data plane (`AETHER_DATA_DIR`, default `./data`). JSON files: users (including TOTP secrets), web sessions, projects, permissions, user workspaces metadata, change requests and immutable snapshots, audit, security events, usage, tasks, notifications, settings, recent workspaces, session index.
5. Execution plane: single global `jcode acp` child process spawned by `startAcp` (`server.mjs:846-915`). Runs as the Aether OS user; has its own tools including `bash`, file read/write, web fetch.
6. Optional terminal container plane (`terminal-runtime.mjs`): one-shot Docker/Podman container per `POST /api/projects/:id/terminal/exec`; disabled by default; host currently lacks Docker/Podman.
7. Integration plane: GitHub REST API and codeload (`GITHUB_API_BASE`, `GITHUB_CODELOAD_BASE`) and inbound GitHub webhook `POST /api/github/webhook`.
8. Deployment plane: systemd unit `deploy/aether.service`, env file `/etc/aether/aether.env`, persistent dirs `/var/lib/aether/*`.

## 2. Assets

- User accounts, password hashes, MFA TOTP secrets, active web session tokens/hashes.
- GitHub token, GitHub App private key and installation tokens, webhook secret.
- Repository source snapshots, per-user workspace copies, change-request snapshots/diffs.
- Admin credentials and bootstrap password.
- Audit log and security events.
- AI token/cost usage and budget limits.
- Agent runtime and host operating system (service user filesystem, processes, env).
- Terminal containers and workspace mounts.
- Server availability and data integrity.

## 3. Actors and capabilities

| Actor | Capability | Trust |
|---|---|---|
| Unauthenticated network client | Can reach `/api/health`, `/api/auth/status`, `/api/auth/setup`, `/api/auth/login`, `/api/auth/login/mfa`, `/api/github/webhook`; static files | Untrusted |
| Authenticated developer | Own sessions, permitted projects, private workspace copy, write only ACL-allowed paths via API, submit change requests; can use agent tools unrestricted on host today | Semi-trusted, untrusted code execution via agent possible |
| Authenticated admin | Everything: users, projects, permissions, approvals, push, audit, security, metrics, admin settings, workspaces/reveal | Trusted but high-value target |
| Compromised browser / stolen cookie | Acts as its user until session expiry or revocation | Untrusted |
| Malicious repository content / prompt injection | Content consumed by Jcode agent; may attempt to instruct agent to read secrets or modify out-of-ACL paths | Untrusted |
| GitHub webhook sender | Must prove HMAC signature; otherwise untrusted | Untrusted unless signed |
| Local same-UID process (agent child, container? container is separate) | Can read data files and process env as Aether service user | Untrusted in multi-tenant sense |
| Container runtime / network attacker | Could attempt container escape or egress when terminal enabled | Untrusted if enabled |

## 4. Trust boundaries and key flows

- Browser to gateway: cookie auth, same-origin CSP, Origin check when present, SameSite=Lax cookie. Cross-site request risk is mostly mitigated by SameSite; missing strict CSRF for absent Origin (S-10).
- Gateway to data files: gateway controls writes with temp+rename `0600` for most stores; agent child shares OS user and can bypass API to read/write data (S-01, S-02, S-08).
- Gateway to Jcode ACP: stdio JSON-RPC trusted as agent output; server broadcasts events to browsers with session ownership filter; no per-user process isolation (S-01, S-13).
- Gateway to GitHub: outbound with PAT or App installation token; never sent to browser or Jcode child env for `GITHUB_TOKEN` only (App key leak gap S-02). Inbound webhook verifies raw-body HMAC (good) but no delivery replay store (S-11).
- Gateway to terminal container: CLI spawn with env allowlist and hardened flags; workspace mount; disabled by default (S-03, S-15, S-18). Container not verified on host.
- Gateway to filesystem via workspace API: path traversal and symlink checks on read/write; ACL only on writes, not reads; no denyPaths (S-04).

## 5. Threat scenarios and current handling

### T-01 Malicious developer reads other users' data or server secrets through Jcode

- Preconditions: multi-user mode, two developer accounts, agent tools available.
- Path: developer prompts agent to run `cat /var/lib/aether/data/users.json` or list another workspace; agent runs as same `aether` user; ACP `fs`/`terminal` capabilities are off but Jcode `bash` tool is not ACL-gated.
- Current controls: session ownership at API, SSE filtering, secret removal for `GITHUB_TOKEN`/admin password, `--no-selfdev`, telemetry off.
- Gaps: S-01 (shared process, host-user bash), S-02 (env/App secrets inherited), S-08 (files readable by same uid).
- Severity: P0. Residual risk: critical until per-user runtime isolation and secret broker exist.

### T-02 Prompt injection inserts secrets or malicious code into change request

- Preconditions: developer can submit change or prompt agent.
- Path: crafted repo file or user prompt instructs agent to add a token, backdoor, or modify out-of-ACL path; agent writes in workspace; developer submits.
- Current controls: path ACL on submit rejects unauthorized paths; snapshot hash binds approval to content; human admin review; optional terminal read-only.
- Gaps: S-01 (out-of-ACL writes by agent are only caught at submit if outside allowed paths for that user, but admin can submit any path), S-19 (no secret scan/static analysis/test validation before approval), S-16 (no validation report binding).
- Severity: P0/P1. Residual risk: high without validation pipeline and runtime isolation; admin review is the main control.

### T-03 First-run admin takeover

- Preconditions: multi-user enabled, zero users, endpoint reachable before owner setup.
- Path: attacker POSTs `/api/auth/setup` first with own credentials and gets admin cookie.
- Current controls: none beyond user count check; env bootstrap password optional.
- Gaps: S-05.
- Severity: P1. Residual risk: medium-high on fresh deployments without preseeded admin password.

### T-04 Stolen session cookie reuse or persistence after password reset

- Preconditions: attacker obtains cookie token (XSS, shared machine, network if TLS misconfigured).
- Path: cookie is HttpOnly so JS cannot read; if token stolen, reuse until 30 min idle / 12 h absolute; admin password reset does not revoke sessions (S-07); logout/revocation closes SSE for token hash.
- Current controls: HttpOnly, SameSite=Lax, Secure when configured, hashed token storage, idle/absolute expiry, admin session revoke, live user recheck in SSE.
- Gaps: S-07 password reset session revocation; S-10 CSRF conditional; no step-up for sensitive changes.
- Severity: P1. Residual risk: medium.

### T-05 Login brute force or credential stuffing

- Preconditions: attacker reaches login endpoint.
- Path: attempts passwords; per IP+username limit 10 per 5 min.
- Current controls: scrypt hashing, generic error, rate limit, security events.
- Gaps: S-06 X-Forwarded-For spoofing bypasses IP key; S-21 in-memory map resets on restart and only prunes active key; no per-account global lockout across IPs.
- Severity: P1. Residual risk: medium-high behind default Nginx until S-06 fixed.

### T-06 MFA bypass or MFA secret theft

- Preconditions: attacker knows password, targets TOTP.
- Path: steal `users.json` (same-uid agent or backup) to obtain base32 secret; or replay TOTP code.
- Current controls: TOTP replay protection via `mfaLastStep`, challenge TTL/attempt cap, passwords required to disable MFA.
- Gaps: S-08 plaintext TOTP secret at rest and same-uid readable; no WebAuthn/recovery; admin can reset MFA (expected but audited).
- Severity: P1. Residual risk: medium until secret encryption and runtime isolation.

### T-07 Path traversal, symlink, zip slip through workspace or clone flows

- Preconditions: attacker can call workspace file API or submit malicious repo archive.
- Path: attempt `../`, absolute path, `.git`, symlink escape, crafted zip entries.
- Current controls: `normalizeWorkspaceRelPath` rejects traversal/absolute/`.git`/ignored dirs; `resolveWorkspaceFsPath` rejects symlinks and realpath escapes; `extractZipBuffer` rejects zip-slip, absolute, NUL, encrypted, oversize entries; path root containment checks.
- Gaps: S-04 read ACL missing; TOCTOU possible because agent can mutate workspace between check and use; S-22 display heuristic.
- Severity: P1 for ACL scope, otherwise low. Residual risk: low for traversal, medium for policy bypass.

### T-08 Cross-user SSE data leakage

- Preconditions: two authenticated users.
- Path: user connects SSE; server broadcasts notifications, session events, change request updates.
- Current controls: per-user connection cap 5, buffer cap 2 MB, live-user recheck on broadcast, session ownership filter, notification lines targeted by `userId`.
- Gaps: S-12 unscoped events (`change_request_updated`) reach all users; no sequence IDs/replay; `ready` exposes workspace only to admin on SSE ready but `/api/state` exposes WORKSPACE to all in multi-user (`server.mjs:4482`) - note: state returns WORKSPACE path to authenticated users, which is server config info, low sensitivity.
- Severity: P2. Residual risk: low-to-medium.

### T-09 GitHub webhook spoofing, replay, duplicate delivery

- Preconditions: attacker can call webhook URL.
- Path: forge signature, replay captured signed delivery, resend same delivery.
- Current controls: HMAC-SHA256 raw body with constant-time compare; 503 if secret unset; only pull_request state updates and notifications; no code execution.
- Gaps: S-11 no `x-github-delivery` dedup/replay cache; secret handling in env partially exposed to Jcode child (S-02).
- Severity: P2. Residual risk: low for forgery, medium for duplicate/replay effects.

### T-10 Malicious change pushed or approval bypass

- Preconditions: developer submits CR; admin approves/pushes.
- Path: modify workspace after approval, swap snapshot, exploit push race, push out-of-ACL content by admin.
- Current controls: immutable snapshot file, `diffHash` stored and recomputed before push, snapshot id check, ACL check at submit for non-admin, admin-only push, branch pattern `aether/<user>/<cr-id>`, PR only, no direct main branch push, conflict compare with remote.
- Gaps: S-16 no concurrent push lock, no approval invalidation on new content (though push uses stored snapshot so new workspace content is not pushed), no validation binding, admin can submit/push anything by design.
- Severity: P2. Residual risk: medium.

### T-11 Denial of service via large body, SSE, shared ACP, or memory maps

- Preconditions: authenticated or unauthenticated request flood.
- Path: large POST body to `readBody` routes; many SSE clients; hung ACP prompt; many failed logins/MFA challenges growing Maps; unbounded `stdoutBuf`.
- Current controls: SSE per-user cap and buffer cap; login rate limit (bypassable per S-06); body cap only on raw webhook.
- Gaps: S-09 body limit, S-13 ACP timeouts/reconnect, S-21 map pruning; single Node process.
- Severity: P2. Residual risk: medium.

### T-12 Container escape or orphaned container when terminal runtime enabled

- Preconditions: `AETHER_TERMINAL_RUNTIME` enabled, commands accepted from authenticated project users.
- Path: run malicious command in container, attempt host mount escape, network egress, container persistence after timeout, exploit image supply chain.
- Current controls: `--network none` default, `--cap-drop ALL`, `no-new-privileges`, `--read-only` root, tmpfs options, memory/cpu/pid limits, non-root fallback, workspace-only mount, env allowlist, disabled by default.
- Gaps: S-15 lifecycle/orphan/image tag/custom LSM not verified; S-03 host lacks runtime; S-18 writable mount bypasses per-path ACL.
- Severity: P2 to P0 depending on enablement. Residual risk: unverified on this host; keep disabled until FAZ 01 verification.

### T-13 Internal legacy mode exposure

- Preconditions: deployed without `AETHER_MULTI_USER=1` or with `HOST` changed.
- Path: any network caller gets admin APIs and file operations without login.
- Current controls: default bind `127.0.0.1`; deploy docs instruct multi-user.
- Gaps: S-17 fail-open behavior.
- Severity: P2. Residual risk: high if misconfigured, low on loopback-only single-user host.

### T-14 Supply-chain compromise through Node, Jcode, container image, or npm (none)

- Preconditions: dependency or binary replaced.
- Path: compromised container image tag, Jcode binary, Node runtime; GitHub API endpoint override.
- Current controls: zero npm dependencies, self-hosted frontend, CSP self-only, env allowlist for container CLI.
- Gaps: mutable image tag, no startup Jcode version pin, no CI scanning, configurable GitHub base URL.
- Severity: P2. Residual risk: moderate, operational.

### T-15 Data loss or corruption from non-atomic writes and backups

- Preconditions: crash during state write or untested restore.
- Path: plain `fs.writeFileSync` for sessions/recent/model cache; JSON rewrite of whole files; backup/restore not tested/documented beyond tar example.
- Current controls: atomic writes for most JSON stores, `0600`; deploy README backup section.
- Gaps: S-08 non-atomic few stores; no scheduled offsite backup/drill automation; audit cap.
- Severity: P2/P3. Residual risk: medium for production operations.

## 6. Security objectives and current status

| Objective | Status | Notes |
|---|---|---|
| Authenticate users securely | Partial | scrypt, sessions, MFA, rate limit; gaps S-05, S-06, S-07, S-20 |
| Authorize every resource server-side | Partial | Role and ownership checks exist; path read ACL missing; no full RBAC/ABAC engine (S-04, S-16) |
| Isolate agent execution per user | Not met | Single global Jcode process on host user (S-01, S-02, S-03) |
| Protect secrets at rest and in process env | Not met | Plain TOTP, inherited App/webhook secrets (S-02, S-08) |
| Validate changes before approval/push | Not met | No validation pipeline (S-19) |
| Preserve auditability | Partial | Local JSON audit/security events, no external append-only sink (S-23) |
| Keep availability under abuse | Partial | SSE caps and some limits; unbounded body and shared RPC (S-09, S-13) |
| Fail closed | Not met in production multi-user | Legacy default open, container isolation absent (S-03, S-17) |
| Keep Azerbaijani UI and existing behavior | Met (source check) | `lang="az"`, localization tests present; not re-run here |

## 7. Assumptions and out of scope

- Production target is Linux VPS behind Nginx with TLS, `AETHER_MULTI_USER=1`, preseeded strong admin password, and `AETHER_COOKIE_SECURE=1`.
- Current audited host is Windows; Docker/Podman unavailable; PostgreSQL absent; container isolation cannot be verified here.
- Jcode 1.10 ACP behavior is trusted to match documented flags; runtime binary not re-verified in this audit.
- Denial-of-service from resource-exhaustion by a determined admin or local OS attacker with same UID is out of scope for full prevention until OS/container isolation and quotas exist.
- Physical access, host root compromise, and compromise of the GitHub account itself are out of scope.
- No claim of exploitability is made without a dedicated test; threat scenarios are model-based and source-grounded.

## 8. Priority mitigations

1. FAZ 01 P0: per-user container/OS runtime for Jcode, explicit env allowlist, fail-closed multi-user startup, secret broker/encryption, OS-level filesystem policy.
2. FAZ 04 P1: fix setup bootstrap, proxy IP trust, session revocation on password changes, body size caps, strict CSRF.
3. FAZ 02: central authorization engine with read/write/deny path policy, request validation, structured errors.
4. FAZ 05: validation pipeline, webhook dedup, approval binding and concurrency locks.
5. FAZ 09/10: observability, append-only audit export, CI security scanning, container image digest pinning/scans, load/penetration tests.

## First-slice mitigations (2026-12-19)

- Secret isolation: Jcode child env is now built from an explicit allowlist; Aether/GitHub/webhook/database/session/encryption secrets are stripped (S-02 partially mitigated). Filesystem access as the same OS user remains open until container isolation.
- Filesystem policy: one engine handles traversal/symlink checks, protected `.env`/private key paths, optional `denyPaths` with deny precedence, and API/workspace/diff enforcement (S-04 mitigated at the application layer; OS-level enforcement still required).
- Bootstrap, proxy trust and identity: setup bootstrap token gate, trusted-proxy IP/proto policy with Nginx overwrite, body size cap and session/SSE revocation close S-05, S-06, S-07, S-09. Remaining threats: shared Jcode process and container isolation (S-01/S-03), plaintext TOTP and JSON file permissions (S-08), CSRF strictness (S-10), webhook dedup (S-11), SSE sequence/replay (S-12), ACP timeout/reconnect (S-13), budget reservation (S-14), container lifecycle (S-15), approval binding (S-16), legacy exposure (S-17), mount ACL (S-18), validation pipeline (S-19), Argon2id migration (S-20), rate-limit pruning (S-21), append-only audit (S-23).
