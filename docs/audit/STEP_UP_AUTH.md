# Step-up Authentication (FAZ 04)

## Purpose

Sensitive admin actions now require a recent re-authentication (step-up) when the acting admin has MFA enabled. A stolen admin session cookie alone can no longer demote users, reset MFA or passwords, change system settings, or approve/reject/push change requests.

## Behavior

- Each web session entry has an optional `stepUpAt` timestamp.
- `POST /api/auth/step-up` with `{ password, code }` verifies the current admin password and either:
  - a replay-protected TOTP code for the current step window, or
  - a single-use recovery code (the code is consumed).
- On success the session's `stepUpAt` is set and saved; other sessions and devices are unaffected. The step-up is valid for 300 seconds (`STEP_UP_TTL_MS`).
- Failure responses use `401 Invalid password or code` and count toward the existing per-user throttle (10 failures per 5 minutes, key `step-up|<userId>`). Rate-limited attempts return `429 Too many failed login attempts` with `retryAfter`.
- Audit entry: `auth.step_up` (`{ expiresInSeconds, recoveryCode? }`). Security events: `auth.step_up.success` and `auth.step_up_failed` (reason `password`, `code`, or `rate_limited`).
- When the admin has MFA enabled and no fresh step-up, protected actions return `403 { error: "Step-up authentication required", code: "STEP_UP_REQUIRED" }`.

## Protected actions

Step-up is enforced for authenticated admins with MFA enabled on:

- `PATCH /api/users/:id` and `DELETE /api/users/:id` (role/active changes, password reset, MFA reset, delete)
- `PUT /api/admin/settings`
- `POST /api/change-requests/:id/approve`, `reject`, `push`

Not gated by step-up:

- `GET` requests and `POST /api/users` (user creation)
- MFA enable, disable and recovery-code regeneration, which already require password and TOTP inline
- Developer routes (role checks return `admin required` as before)
- Admins without MFA; production admin MFA policy (`AETHER_REQUIRE_ADMIN_MFA` / production default) blocks privileged routes until MFA is enabled.

## Frontend

- `public/index.html` adds `#stepup-modal` with password and authenticator/recovery code fields.
- `public/app.js` wraps `api()` so any `403 STEP_UP_REQUIRED` opens the modal, submits to `/api/auth/step-up`, and retries the original request once after success. Cancelling or failing keeps the original error path. Modal supports Escape/cancel, focus restoration, and the existing Tab focus trap.
- Labels: audit action and security event prefixes are localized (`Təkrar doğrulama`); error text `Step-up authentication required` is translated in `SERVER_ERROR_AZ`.

## Tests

- `tests/test-v02-step-up.mjs`: 3/3
  1. Sensitive admin actions return `403 STEP_UP_REQUIRED` when admin MFA is enabled; GETs remain open.
  2. Wrong password and wrong code fail without unlocking; password + next valid TOTP unlocks `PATCH /api/users/:id`; audit `auth.step_up` and security events `auth.step_up.success`/`auth.step_up_failed` are recorded.
  3. A recovery code can complete step-up once and is rejected on reuse.

## Limits / remaining work

- Step-up is bound to the web session entry (`stepUpAt` is stored in `web-sessions.json` with the session and survives a server restart until its TTL or session expiry); it is not shared across sessions.
- No WebAuthn/passkey or hardware-key step-up.
- No per-action TTL matrix; all gated actions share 300 seconds.
- `POST /api/users` is not gated by step-up; admin MFA guard and role checks still apply.
- No step-up prompt inside legacy single-user mode (MFA is unavailable there).
- No UI countdown of remaining step-up validity; expired state simply triggers the modal on the next protected action.
