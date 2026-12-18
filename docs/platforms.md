# Reference platforms and what Aether borrows

Aether stays a small Node gateway + custom UI around Jcode. We do not fork or reimplement these platforms; we borrow specific mechanics.

| Platform | Repo | Main strength | What we borrow |
|---|---|---|---|
| Coder | https://github.com/coder/coder (AGPL-3.0) | Self-hosted workspaces, templates, per-user isolation, audit | Workspace lifecycle, per-user workspace ownership, admin visibility |
| OpenHands Enterprise | https://github.com/OpenHands/enterprise | AI development platform with RBAC, sandboxes, GitHub integration | RBAC model, project access checks, GitHub API integration patterns |
| Tencent LoopForge | https://github.com/Tencent/LoopForge | Human-approved agent workflows | Approval gate before integration, review state machine |
| Ona (formerly Gitpod) | https://ona.com | OS-level isolation, parallel agents | Future direction for hard isolation |
| GitHub Codespaces | https://github.com/features/codespaces | Managed browser VS Code + PR flow | PR-first integration flow |

## Aether differentiators

- Path-level write ACL enforced by the Aether API before a change can be submitted.
- Per-user workspace copy from a base snapshot; the developer never edits the shared base.
- Admin approval is required before any GitHub push; developers cannot push directly.
- Push creates an isolated branch `aether/<user>/<cr-id>` and a PR, never a direct commit to the protected branch.
- Every auth, permission, workspace, review and push action is audited.

## Current isolation boundary

The logic layer enforces path ACL and workspace separation at the Aether API level. Jcode's `bash` tool still runs as the Aether service user, so it is not an OS sandbox. Hard isolation (one container or OS user per developer) is a separate infrastructure step; the JSON storage and project/workspace IDs are designed so it can be added without changing the API contract.
