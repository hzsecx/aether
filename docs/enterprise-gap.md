# Enterprise plan vs current Aether implementation

The shared "Aether Enterprise" plan contains 24 sections describing a full company platform. Aether currently implements the multi-user logic layer that runs on the existing Jcode runtime, not the entire target platform. This page maps the plan to reality.

Legend: **Yes** = implemented and tested, **Partial** = logic exists with limits, **No** = not implemented.

## Section map

| Plan section | Status | What exists now | What is missing |
|---|---|---|---|
| 1. System architecture | Partial | One Node gateway (`server.mjs`), static UI, one `jcode acp` child, SSE, JSON state | Separate control/execution/validation/integration services, job queue |
| 2. Technologies | Partial | Node 24 built-ins, JSON files, SSE, ACP; no npm dependencies | TypeScript backend, PostgreSQL, Redis, container runtime |
| 3. User management | Partial | Admin/developer roles, admin-created users, active/disabled, password reset, last-admin protection, login rate limit, first-run setup | 5-role RBAC, email/invites, MFA/WebAuthn/TOTP, IP allow-lists, account expiry, resource/AI limits, active-session UI |
| 4. Projects and repositories | Partial | Multiple projects, GitHub `owner/repo` or URL, default branch, snapshots, sync, delete | Per-project policies, env, test commands, images, quotas, branch rules |
| 4.2 Path-based authorization | Partial | Server-side glob write ACL (default deny, `**`, `*`, `?`), unauthorized-path diff warning and submit rejection | Separate READ/LIST/DELETE/RENAME/MOVE/EXECUTE/UPLOAD/DOWNLOAD permissions, explicit deny priority, per-task narrowing |
| 5. Per-user workspaces | Partial | Private workspace directory copied from project snapshot, baseline manifest, per-user diffs | Container isolation, lifecycle states, read-only rootfs, capabilities/seccomp/AppArmor, PID/network namespaces, CPU/RAM/disk limits, read-only mounts, symlink/hardlink policy |
| 6. Jcode agent management | Partial | ACP sessions, per-user session ownership, admin cancel/close, SSE filtering, `--no-selfdev`, telemetry off, `GITHUB_TOKEN` stripped from child env | One Jcode instance per workspace, per-tool permission gate, prompt-injection checks, secret scanning, token/cost tracking, AI budgets |
| 7. Git and branch management | Partial | Branch `aether/<user>/<cr-id>` created only during approved push via GitHub REST; base SHA conflict check | Local trusted Git service/bare repo, task branches before push, merge/force-push policy, hooks, commit signing |
| 8. Change requests and approval | Partial | Immutable snapshot, `diffHash`, pending/approved/rejected/pushed/push_failed, review comment, approve/reject, push conflict 409 | `CHANGES_REQUESTED`, `CANCELLED`, `EXPIRED`, stored `CONFLICT` status, automated checks, policy version, approval bound to validation report |
| 9. GitHub integration | Partial | `GITHUB_TOKEN` (PAT/fine-grained or app token) via REST API, branch + PR creation, PR lookup on duplicate | GitHub App installation/rotation, webhooks + HMAC, configuring branch protection/rulesets from Aether |
| 10. Task management | No | Nothing | Tasks, kanban, assignments, per-task permissions and acceptance criteria |
| 11. Admin panel | Partial | Tabs: Users, Projects (+permissions), Changes review, Audit | Overview dashboard, roles, tasks, containers, AI management, security center, GitHub page, monitoring, backup, emergency control, settings |
| 12. Developer panel | Partial | Jcode chat/workspace via ACP, project list, changes modal with diff and submit | Dedicated file explorer/editor/terminal UI, task info, tests, CR history, notifications |
| 13. Database | Partial (different) | Atomic JSON files under `AETHER_DATA_DIR` | PostgreSQL schema/migrations, Argon2id (uses scrypt), MFA/recovery tables, audit writer role |
| 14. API architecture | Partial | `/api/*` for auth, users, projects, permissions, workspaces, diff, submit, change requests, audit, sessions, events | `/api/v1` versioning, tasks, webhooks, security events, metrics, backups, suspend/resume/start/stop |
| 15. Security system | Partial | scrypt, HttpOnly/SameSite/Secure cookies, 30 min idle/12 h absolute sessions, Origin/CSRF check, login rate limit, default deny ACL, ownership checks, atomic writes, path normalization, secrets stripped from Jcode env | MFA, 15-char minimum (currently 10), Argon2id, CSP/security headers, egress policy, container hardening, secret scanning, dependency/upload protection |
| 16. Audit log and security center | Partial | JSON audit log capped at 5000 entries (newest first), auth/user/project/permission/workspace/session/change actions, admin-only view | Append-only external sink, correlation IDs, result/role/workspace fields, security event stream UI |
| 17. Server file layout | Partial | `/opt/aether`, `/var/lib/aether/{data,repos,workspaces,user-workspaces,jcode,default-workspace}` via `deploy/` | Full per-service directory layout and separate service users |
| 18. VPS resource planning | No | Deployment notes only | Capacity calculator, monitoring, per-workspace quotas |
| 19. Backup and disaster recovery | Partial | Backup directories listed and tar example in `deploy/README.md` | Scheduled offsite backups, WAL/snapshots, restore drills, RPO/RTO automation |
| 20. Emergency management | No | Nothing | Lockdown mode, emergency control center, remote token revocation |
| 21. Development phases | No | Not tracked as 12 gated phases | Phase gates and acceptance records |
| 22. Pre-production tests | Partial | Automated API 41/41, browser E2E 23/23 + 24/24, deploy-mode 11/11, legacy mode checks | Penetration tests, container escape tests, load tests, restore tests |
| 23. Final feature list | Partial | Multi-user accounts, projects, path ACL, per-user workspaces, diff review, approval, PR creation, audit, SSE ownership | Tasks, GitHub App, AI cost limits, resource quotas, monitoring, backups, emergency controls, scalable services |
| 24. Immutable rules | Partial | Default deny ACL, server-side authorization, no direct developer push, immutable change snapshot, audit, no GitHub token in Jcode env, self-dev and telemetry off | No host shell access, container isolation, network egress control, strict filesystem enforcement, MFA re-verification |

## Highest-impact gaps next

1. **Runtime isolation**: one rootless container or OS user per developer, with its own `JCODE_HOME` and `--socket`, read-only mounts and resource quotas. This closes the biggest gap (Jcode `bash` currently runs as the `aether` service user).
2. **GitHub App**: replace long-lived PAT usage with an installation token, webhooks and branch protection automation.
3. **Task management and per-tool AI permissions**: tasks narrow path permissions; tool allow-lists and usage/cost tracking.
4. **PostgreSQL + Redis**: move JSON state to a real database and queue when the number of concurrent users grows.
5. **Security center**: MFA, append-only audit export, monitoring, automated backups and emergency lockdown.

## Independent source review follow-up (Dec 18)

A later review of the pushed repository rated the project 66/100 and described it as a multi-user MVP, not yet a hardened multi-tenant platform. The valid points and their current status:

- **Runtime isolation (P0, open)**: all users still share one `jcode acp` process; `bash` runs as the `aether` service user. Per-user container/OS isolation, quotas and network policy are still the top priority.
- **Path ACL scope (open)**: ACL is enforced on submit and in diffs, not on filesystem writes while Jcode runs. Same root cause as runtime isolation.
- **Secret isolation (partial)**: `GITHUB_TOKEN` and `AETHER_ADMIN_PASSWORD` are removed from the Jcode child environment, but same-uid processes can still read server data and environment on Linux. Needs OS isolation or a secret broker.
- **SSE hardening (improved)**: now re-checks the live user on every broadcast, closes streams on deactivation and logout, caps 5 connections per user, disconnects slow clients over 2 MB buffered, and hides the server workspace path from non-admins. Permission-version channels and event queueing remain open.
- **Change request integrity (fixed two findings)**: a change request now keeps `workspace.baseSha` instead of the newer synced `project.baseSha`, and push recomputes the snapshot `diffHash` and checks the snapshot ID before pushing. Immutable external storage and validation-report binding remain open.
- **Zip extraction (improved)**: per-entry 128 MB cap and bounded `inflateRawSync` output. Streaming/ratio limits and a worker remain open.
- **JSON storage, modular monolith, GitHub App, MFA, validation service and quotas (open)**: documented above as later phases.
