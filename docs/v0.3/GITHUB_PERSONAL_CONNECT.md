# Personal GitHub connection and repository import (v0.3 slice)

Branch: `aether-v0.3.0`. This document records what actually shipped for the
personal GitHub account connection in the Admin Center GitHub tab, covering
the FAZ 04 (personal GitHub connection) and FAZ 06 (visual repository import
wizard) slices. Zero npm dependencies were added.

## Scope shipped

- Personal GitHub account OAuth in the Admin Center GitHub tab.
- Server-side code exchange, encrypted personal token storage and public
  connection summary.
- Personal repository discovery, GitHub search-backed search, pagination and
  real branch listing.
- Four-step visual repository import wizard in the Admin Center GitHub tab.
- Audit and security event logging for connect, disconnect, denied OAuth and
  project creation snapshot auth mode.

## Configuration

Required environment variables:

- `GITHUB_OAUTH_CLIENT_ID`
- `GITHUB_OAUTH_CLIENT_SECRET`
- `GITHUB_OAUTH_REDIRECT_URI` (mandatory in production; in non-production the
  server can derive a callback URL from the request host when unset)

Optional environment variables:

- `GITHUB_OAUTH_AUTHORIZE_BASE` (default `https://github.com/login/oauth/authorize`)
- `GITHUB_OAUTH_TOKEN_BASE` (default `https://github.com/login/oauth/access_token`)
- `GITHUB_OAUTH_SCOPES` (default `read:user read:org repo`)
- `GITHUB_OAUTH_STATE_SECRET` (falls back to the OAuth client secret)
- `GITHUB_API_BASE` (default `https://api.github.com`)
- `GITHUB_CODELOAD_BASE` (used for repository snapshot/codeload downloads)
- `AETHER_ENCRYPTION_KEY` (required to encrypt the personal token)

When the client id, client secret or redirect URI is missing, the API reports
an honest unconfigured state and the UI shows an OAuth-not-configured notice
instead of a fake connect action.

## Token storage and encryption

- The personal token is encrypted with the existing `AETHER_ENCRYPTION_KEY`
  vault.
- Encryption/decryption uses the purpose/AAD context `github-personal-token`
  for domain separation. The secret vault `encrypt`/`decrypt` functions accept
  `{ purpose }`, so the secret vault key is reused without allowing ciphertext
  reuse across purposes.
- Encrypted records are stored in `DATA_DIR/github-connections.json` keyed by
  the Aether user id.
- The plaintext token is never returned by the API, UI or audit log. Public
  connection responses expose only `connected`, `githubUserId`, `login`,
  `avatarUrl`, `name`, `scopes`, `connectedAt` and `updatedAt`.

## API routes

Existing `GET /api/github/status` remains admin-only and unchanged.

- `GET /api/github/connection` (any authenticated user)
  - Returns `oauth` with `{ configured, authorizePath, missing }`, the public
    `connection`, `serverIntegration` configuration state and `capabilities`.
  - Returns an honest `connected: false` when no personal connection exists.
- `GET /api/github/oauth/start` (authenticated user)
  - Builds an HMAC-SHA256 signed state bound to the user id with a 10 minute
    TTL, sets an HttpOnly `SameSite=Lax` cookie path-scoped to
    `/api/github/oauth`, and redirects to GitHub.
  - Redirects to `/admin/github?github=not_configured` when OAuth env is
    incomplete.
  - Unauthenticated requests redirect to the login screen.
- `GET /api/github/oauth/callback` (authenticated user)
  - Verifies the signed state, cookie binding and user id match.
  - Exchanges the code server-side, fetches `/user`, and redirects to
    `/admin/github?github=connected|denied|invalid_state|error` with the
    state cookie cleared.
- `POST /api/github/oauth/disconnect`
  - Removes only the caller's own stored connection.
- `GET /api/github/repos?page=&perPage=&q=`
  - Requires a personal connection.
  - Without `q`, uses GitHub `/user/repos` with affiliation
    `owner,collaborator,organization_member`.
  - With `q`, uses GitHub `search/repositories` scoped to the connected login.
  - Returns normalized repository items including `imported`, plus `page`,
    `perPage`, `hasMore`, `total`, `query`, `source` and `rateLimit`.
  - Error mapping: `409 GITHUB_NOT_CONNECTED`, `409 GITHUB_TOKEN_INVALID`,
    `429 GITHUB_RATE_LIMIT` with `retryAt`, `502 GITHUB_FORBIDDEN`,
    `502 GITHUB_API_ERROR`, and `404 GITHUB_NOT_FOUND` where applicable.
- `GET /api/github/repos/:owner/:repo/branches`
  - Requires a personal connection and returns the real branch list with a
    `protected` flag per branch.

## Security properties

- A personal token never automatically grants admin rights, project
  membership or push permission.
- OAuth start and callback are accessible to authenticated users; repository
  listing is scoped to the caller's own token; disconnect removes only the
  caller's own connection.
- OAuth state is bound to the user id and the path-scoped cookie; rotated
  client secrets and access tokens are redacted from error messages.
- CSP `img-src` allows only `https://avatars.githubusercontent.com` for GitHub
  avatars, with no wildcard host.
- Personal token read-only fallback for project import snapshot happens ONLY
  when the server GitHub App or `GITHUB_TOKEN` integration is absent.
- Project creation remains admin-only. Push and sync still use the server
  GitHub App or token, not the personal token.
- Audit actions: `github.connect`, `github.disconnect`,
  `github.oauth.denied`, and `project.create` with `snapshotAuth` set to
  `personal-read`, `server` or `anonymous`.
- Security event: `github.oauth.denied` with reason details.

## Import wizard UI

The Admin Center GitHub tab includes:

- Connection card with connect, disconnected and OAuth-not-configured states,
  plus avatar rendering with a safe fallback and a disconnect action.
- Repository picker with client-side filtering over loaded pages, a
  "GitHub-da axtar" server search action, "Daha çox yüklə" pagination, and
  real visibility, imported, language and branch labels.
- Four-step visual wizard:
  1. Repository selection (marked completed when opened from a repository
     card).
  2. Configuration: project name and real branch select.
  3. Team selection (optional) with permission path patterns default `**`.
  4. Review with coarse real status labels only (`formatCommitProgress`),
     then project creation through the existing `POST /api/projects`.
- After creation, selected users receive `PUT /api/projects/:id/permissions`
  calls; permission failures are shown honestly and a link points to
  `/admin/projects/:id`.
- No fake connected state, percentages or counts are rendered.

Screenshots:

- `data/v03-screens/v03-github-connected-desktop.png`
- `data/v03-screens/v03-github-import-wizard-review.png`
- `data/v03-screens/v03-github-connected-mobile.png`

## Tests and how to run

- `tests/test-v03-github-oauth.mjs`: 13 checks (config, signed state, authorize
  URL, repository normalization, connection store, real vault purpose domain
  separation, user fetch and code exchange redaction).
- `tests/test-v03-github-picker.mjs`: 12 checks (picker normalization,
  filtering, sorting, summary counts, labels, branch options, wizard step
  gating and progress labels).
- `tests/test-v03-github-connect-ui.mjs`: 25 checks (integration suite covering
  real OAuth redirect through a local mock GitHub server, cookie and state
  rejection, `access_denied`, repository list/search/pagination, wizard
  creation, permission apply, rate limit 429 and invalid token 409 mapping,
  mobile 390px overflow check, disconnect and runtime error check).
- `tests/test-v03-github-oauth-unconfigured.mjs`: 6 checks (honest
  unconfigured connection state, start/callback redirects, repo refusal,
  disconnect response and existing status endpoint).

Run from the repository root:

```
node tests/test-v03-github-oauth.mjs
node tests/test-v03-github-picker.mjs
node tests/test-v03-github-connect-ui.mjs
node tests/test-v03-github-oauth-unconfigured.mjs
```

## Known gaps

- A real GitHub OAuth App must be registered by the operator and its client id,
  secret and redirect URI supplied through environment variables.
- No GitHub App installation flow.
- No per-repository webhook creation.
- No branch protection mutation.
- No OAuth token refresh or expiry tracking; GitHub OAuth tokens are generally
  long-lived and expiry is not tracked.
- No personal token usage for sync/push or change-request push.
- Private repository sync later still requires the server integration.
- Search with `q` uses GitHub search scoped to the connected user's own
  repositories, not all collaborator repositories.
- UI progress is coarse (single request stages), not streaming stage
  telemetry.
- The personal GitHub connection UI lives in the Admin Center GitHub tab;
  a separate developer-facing settings UI outside the Admin Center is not
  implemented yet, even though the connection and repo APIs are user-scoped.
- Teams, invitations and providers admin placeholder pages remain.
- No phase is marked PASS. v0.3 is deployed at
  https://aether.129.121.102.62.sslip.io/; personal OAuth becomes active only
  after the operator sets the OAuth env vars above and restarts the service.
