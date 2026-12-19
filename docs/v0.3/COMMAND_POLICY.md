# Command policy (initial)

Files:

- `public/command-policy.js`
- `public/app.js` composer slash menu and global palette
- `tests/test-v03-command-policy.mjs`

## Dispositions

- `user-facing`: safe normal command.
- `visual-replacement`: command should be replaced by a visual UI feature.
- `advanced`: technical runtime command, shown to admins only for now.
- `admin-only`: diagnostics command, shown to admins only.
- `unsupported`: empty or unsupported name.
- `disabled-by-policy`: policy disabled command.

## Initial mapping

The initial visual replacement map follows the v0.3 plan: `/login`, `/model`,
`/help`, `/status`, `/compact`, `/clear`, `/quit` and `/skills` are hidden from
the standard slash menu and palette until their visual replacements exist.
Unknown runtime commands are treated as advanced, so developers do not see
them by default while admins can still inspect runtime diagnostics.

## Important boundary

Filtering UI entries is not authorization. Backend and runtime processes must
continue enforcing their own policies. The actual Jcode 1.11 command inventory
has not yet been verified for every command, and the visual screens for the
mapped commands are not implemented yet. This is not a phase PASS.
