# Aether Design System

## Token source of truth

All visual values live in `public/styles/tokens.css`. The legacy `public/style.css` is kept as the base component stylesheet (variables now resolve to the new tokens) and the new layers load after it:

1. `/style.css` - legacy component base (themed via variables)
2. `/styles/tokens.css` - colors, themes, accents, spacing, radii, typography, motion
3. `/styles/base.css` - resets, focus, utilities, tables, charts, skeletons, states
4. `/styles/layout.css` - app shell, top bar, sidebar, views, inspector, responsive
5. `/styles/components.css` - chat, tool cards, composer, inspector panels, modals, auth, diff, palette
6. `/styles/views.css` - overview, files/editor, changes view, tasks, usage, notifications, settings, terminal, admin views

## Color themes (7)

Selected via `<html data-theme="...">`; dark-first default `aether-dark`.

| Theme | Background | Panel/Sidebar | Text | Accent | Notes |
|---|---|---|---|---|---|
| `aether-dark` (default) | `#0A0A0C` | `#0E0E11` / `#121216` | `#EDEDF0` | `#818CF8` | Prompt palette, 4.5:1+ body text |
| `aether-light` | `#F5F5F7` | `#FFFFFF` | `#18181B` | `#4F46E5` | Light surfaces, darker accents for contrast |
| `midnight` | `#080B16` | `#0B0F1E` / `#0E1426` | `#E6ECFF` | `#7AA2FF` | Deep blue enterprise |
| `graphite` | `#111214` | `#151618` / `#181A1D` | `#E8E9EB` | `#A5B4FC` | Neutral gray dark |
| `emerald` | `#07110D` | `#0A1712` / `#0D1D16` | `#E7F5EE` | `#34D399` | Green-tinted dark |
| `nord` | `#242933` | `#2E3440` | `#ECEFF4` | `#88C0D0` | Nord-inspired |
| `high-contrast` | `#000000` | `#000000` / `#0A0A0A` | `#FFFFFF` | `#FFE066` | 3:1+ strong borders, no low-contrast decorative layers |

Accents (`data-accent`): `iris` (default), `emerald`, `amber`, `rose`, `violet`, `cyan`; legacy `aurora`, `mint`, `ember` remain accepted and map to iris/emerald/amber.

Semantic status tokens: `--ok`, `--warn`, `--err`, `--info` with soft/background variants derived using `color-mix()` so every theme stays coherent.

## Typography

- UI sans stack: Inter -> Segoe UI Variable -> system-ui (no external font requests; self-host files can be dropped in later without code changes).
- Mono stack: Geist Mono -> JetBrains Mono -> Cascadia Code -> Consolas.
- Scale: page title 20-24px, section title 15-17px, component title 13-15px, body 13-14px, metadata 11-12px, code 12-13px (driven by `--font-ui`, `--font-meta`, `--font-code`, `--editor-font-size`).
- Base `--font-ui` is adjustable in Settings 11-18px; density presets `comfortable|compact|spacious` modify base sizing.

## Spacing and shape

- 4px base scale: 4, 8, 12, 16, 20, 24, 32, 40, 48 (`--space-1` ... `--space-12`).
- Radii: button/input 6px, panel 8px, modal 12px, tooltip 6px, pills 999px. No oversized rounded cards.
- Borders are 1px `--line`/`--line-subtle`; elevation uses restrained shadows (`--shadow`, `--shadow-sm`).

## Motion

- Fast transitions 120ms, panel transitions 180ms, cubic-bezier(0.2, 0, 0, 1).
- Only opacity/transform/height for small bars; no bounce, parallax, glow or constant decoration.
- `prefers-reduced-motion` and the Settings toggle (`html[data-reduce-motion="1"]`) collapse animation/transition durations to ~0.
- Streaming avoids layout jump by keeping message geometry stable and only appending/updating content.

## Components

- **Buttons**: `.btn-primary`, `.btn-ghost`, `.icon-btn`, `.btn-ghost.btn-sm`, danger variants. Focus ring uses accent outline + offset.
- **Inputs**: `.input`, `.ws-input`, `.field` (label/hint/error). Native password-manager semantics preserved (`autocomplete` attributes).
- **Badges**: semantic `.badge-*` classes for statuses, priorities, roles, severities.
- **Tables**: `.data-table` sticky headers, `.num` tabular columns, `.table-toolbar`, `.pagination`.
- **KPI strip**: compact `.kpi-strip`/`.kpi` blocks (not oversized stat cards).
- **Charts**: DOM/CSS bars only (`.bar-chart`, `.hbar-list`, `.meter`) - no chart library.
- **States**: `.skeleton`, `.empty-state-sm`, `.unavailable-state`, `.error-state`, `.ws-status`, `.error-card`.
- **Dialogs**: `.modal-overlay` + `.modal-card`, focus trapped, Escape closes, focus restored.
- **Command palette**: `.palette-overlay`, `.palette-card`, keyboard navigable listbox.
- **Diff viewer**: `.diff-view` rows with two line-number gutters, explicit `+`/`−` markers, hunk/meta rows; truncation notice at 2500 rows; binary state shown separately.
- **Editor**: textarea-based with synchronized line-number gutter, tab insert, dirty indicator, read-only mode, wrap toggle, font-size control; no Monaco/CodeMirror dependency.
- **Icons**: single inline SVG set (stroke-based, 16px grid) plus text glyphs for small affordances; no icon font/CDN.

## Theme application coverage

Theme switching updates CSS variables only, so chat, tool cards, modals, admin tables, new views, forms, scrollbars and focus rings all update consistently. The server-persisted preference (`/api/settings`) is applied at startup after auth; localStorage mirrors the last choice for first paint.
