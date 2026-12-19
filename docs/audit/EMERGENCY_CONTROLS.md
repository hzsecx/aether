# Emergency Control System

## Purpose

Admin emergency controls provide real, persisted, idempotent actions for containment and recovery. Every action is admin-only, recorded in the audit hash chain with a matching security event, and gated by step-up re-authentication when the admin has MFA enabled. State is stored in `<AETHER_DATA_DIR>/emergency.json`.

## State

```json
{
  "version": 1,
  "lockdown": false,
  "workspaceFrozen": false,
  "githubPushDisabled": false,
  "aiAccessDisabled": false,
  "updatedAt": null,
  "updatedBy": null,
  "lastLockdownAt": null,
  "lastStopAgentsAt": null,
  "lastStopRuntimesAt": null,
  "lastRecoveryAt": null
}
```

`GET /api/emergency/status` adds live fields: `acp` (manager runtime counts), `activeSessions`, `suspendedUsers`.

## Endpoints

All are admin-only and POST except status; non-GET emergency routes require step-up when the admin has MFA (`403 STEP_UP_REQUIRED`) and are covered by admin MFA policy.

- `GET /api/emergency/status`: current flags, timestamps and live ACP/session/user counts.
- `POST /api/emergency/stop-agents`: terminates all ACP runtimes (`acpManager.stopAll({ permanent: false })`), so new sessions can start later; container cleanup is best-effort inside `stopAll`. Returns real `stopped` count.
- `POST /api/emergency/stop-runtimes`: same runtime termination path, returns real `stopped` count and `changed: stopped > 0` (idempotent: second call returns `stopped: 0, changed: false`).
- `POST /api/emergency/freeze-workspace`: sets `workspaceFrozen`; subsequent workspace creation/copy, file writes/deletes/reverts, submits, clone/reveal and terminal exec return `423 WORKSPACE_FROZEN`.
- `POST /api/emergency/disable-github-push`: sets `githubPushDisabled`; `POST /api/change-requests/:id/push` returns `423 GITHUB_PUSH_DISABLED`.
- `POST /api/emergency/disable-ai`: sets `aiAccessDisabled`; `POST /api/sessions` and `POST /api/sessions/:id/prompt` return `423 AI_ACCESS_DISABLED`.
- `POST /api/emergency/suspend-user` body `{ userId }`: deactivates the user, revokes their sessions/SSE/challenges, refuses self-suspend (`400 You cannot suspend your own account`) and last-active-admin demotion (`409`). Idempotent (`changed: false`).
- `POST /api/emergency/revoke-sessions` optional body `{ userId }`: revokes one user's sessions or all sessions except the current admin session; clears MFA challenges. Idempotent when nothing to revoke.
- `POST /api/emergency/lockdown`: sets `lockdown`, `workspaceFrozen`, `githubPushDisabled`, `aiAccessDisabled`; terminates ACP runtimes; revokes all sessions except the current admin session and clears MFA challenges. Non-admin API writes are blocked with `423 LOCKDOWN_ACTIVE`; admin access is preserved for recovery. Security event severity is `critical`.
- `POST /api/emergency/recover` body `{ confirmation: "RECOVER" }`: clears `lockdown`, `workspaceFrozen`, `githubPushDisabled`, `aiAccessDisabled` and records `lastRecoveryAt`; does not reactivate suspended users or restore revoked sessions. Wrong/missing confirmation returns `400 Invalid confirmation`. Idempotent when already recovered.

## Audit and localization

- Audit actions: `emergency.stop_agents`, `emergency.stop_runtimes`, `emergency.freeze_workspace`, `emergency.disable_github_push`, `emergency.disable_ai`, `emergency.suspend_user`, `emergency.revoke_sessions`, `emergency.lockdown`, `emergency.recover`.
- Security events: `emergency.agents_stopped`, `emergency.runtimes_stopped`, `emergency.workspace_frozen`, `emergency.github_push_disabled`, `emergency.ai_disabled`, `emergency.user_suspended`, `emergency.sessions_revoked`, `emergency.lockdown` (critical), `emergency.recovered`.
- Admin modal adds the "Fövqəladə" tab (`#admin-panel-emergency`) with status text, action buttons and a RECOVER confirmation field; all labels and error messages are Azerbaijani.

## Tests

- `tests/test-v02-emergency.mjs`: 6/6 (neutral status/admin role guard; idempotent freeze/push/AI gates; real stop counts and idempotent second stop; suspend/revoke effects; lockdown non-admin block and RECOVER recovery; persistence and audit/security event evidence).
- `tests/test-v02-step-up.mjs` adds a check that emergency actions return `403 STEP_UP_REQUIRED` for MFA-enabled admins before step-up.
- `tests/test-v02-admin-mfa.mjs` adds `/api/emergency/status` and `/api/emergency/lockdown` to the admin MFA guarded path matrix.
- Browser `tests/test-v02-emergency-ui.mjs`: 1/1 (Fövqəladə tab loads status, freeze via UI confirms persisted flag, RECOVER clears it, no browser errors).
- Regressions: `data/test-optionc-ui.mjs` 50/50 (admin tab count updated to 10 locally), `tests/test-localization-az.mjs` 7/7, `data/test-optionc-api.mjs` 28/28, `tests/test-v02-acp-manager.mjs` 9/9.

## Limits / recovery notes

- Recovery requires the currently authenticated admin session; if that session is lost, an operator must restore admin access via host-level data/recovery procedures (`AETHER_ADMIN_PASSWORD`/setup is not re-opened automatically). There is no separate break-glass recovery token or multi-admin quorum.
- Lockdown blocks non-admin API mutations but does not block non-admin reads (GET), does not kill existing SSE clients for kept admin sessions, and does not disable terminal access except through workspace frozen/terminal gate.
- `stop-agents` and `stop-runtimes` share the same ACP runtime termination path; terminal runtime processes are per-command and not persistent.
- Disabling AI does not cancel already in-flight prompt streams; new prompts/sessions are rejected.
- No UI confirm dialog for every action (only lockdown asks for confirmation in the browser); destructive actions rely on step-up/MFA and audit logging.
- Emergency state is a single global flag set; per-project or per-user freeze granularity is not implemented (suspend-user is per-user).
