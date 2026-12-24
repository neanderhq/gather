# Development

The React client lives in `src/`, the application API and authorization in
`server/`, and committed production migrations in `drizzle/`. `server/migrations/`
retains the idempotent local PGlite migrations. The existing Notion-style design
pack is versioned under `.neander/design-packs/` and `src/neander-design-pack/`;
preserve its notices and component APIs.

Use Node24.22.3 and pnpm11.18.0. Install with `pnpm install --frozen-lockfile`.
Repository-policy checks also require Python3 and `PyYAML==6.0.3`. Follow the
PostgreSQL setup in the README. The direct dev/start/seed/migration commands load
an optional ignored `.env.local` using Node's literal env-file parser.

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Loopback Vite client and application API |
| `pnpm check` | TypeScript |
| `pnpm test` | Existing application tests with isolated PGlite |
| `pnpm test:editor-browser` | Actual native editor browser regressions |
| `pnpm test:policy` | Repository and workflow conventions |
| `pnpm build` | Production client output |
| `pnpm start` | Built client and Node API |
| `pnpm db:migrate` | Committed PostgreSQL schema migrations |
| `pnpm db:seed` | Explicit fictional template initialization |
| `pnpm test:production` | Real built image/database/browser verification |

Development may use file-backed PGlite when `DATABASE_URL` is empty. A local
auth secret is then generated under ignored `.data/` if none was supplied. Keep
this directory and console-mail output private. Tests use their own temporary
databases and must never attach a real workspace database.

## Rebuild backlinks

To index links in pages saved before same-origin URLs were supported, run
`node --env-file-if-exists=.env.local server/rebuild-backlinks.ts` with
`APP_URL` set to the application's public origin. For PostgreSQL, use the
already migrated app database and set `NODE_ENV=production`. In the published
image, run `sh .neander/entrypoint.sh server/rebuild-backlinks.ts` with the
normal runtime bindings.

The command can be repeated and only replaces derived backlink rows. It leaves
page content, revisions and permissions intact.

With no mail provider, local development prints links to the server terminal.
Production delivery uses [the managed email binding](MANAGED_EMAIL.md). A missing binding makes production mail unavailable. Development console links stay local.

The application owns its authorization decisions. See [the role matrix](ROLE_MATRIX.md)
before changing page inheritance, archived-tree access, memberships, uploads or
public snapshot behavior. See [backup and restore](BACKUP_RESTORE.md) before
handling real data. Tests and image checks are not a backup/recovery drill.

## Interface framework

Gather keeps its recorded design pack: the Notion-inspired document workspace
framework `notion@0.1.0` (`reference-pilot`) on the `shadcn@1.0.0` foundation.
Its main job is writing and organizing team documents in nested pages, which
is what the pack covers. Settings, members, groups, spaces and the audit log
are not covered by the pack and are built from the foundation's shadcn
components inside the pack's shell.

- The Neander template family spec sets the look: stock shadcn neutral
  tokens with a black `#171717` primary, Inter, a 10px base radius, 36px
  controls and a 56px header. `src/family.css` loads last and maps the
  foundation and pack tokens to it, so primary buttons, links and focus rings
  stay neutral. Do not add other accent or status colors; show status with
  text.
- Use the pack's type scale: nothing smaller than 12px, sentence case, and no
  decorative uppercase or letter spacing. Buttons in one view share a size.
- On screens narrower than 768px, controls have a 44px touch target. Small
  text controls get a 44px hit area that does not overlap a neighbor. Wide
  tables scroll inside a focusable, labeled region.
- Do not edit `src/neander-design-pack/`, `.neander/design-packs/` or the
  foundation's `src/components/ui/` files to change the look.
