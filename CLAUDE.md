# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

A CLI tool for managing cross-references between Markdown notes. Notes get a unique handle in YAML frontmatter (`note_id`), and the tool resolves `[id]` references into proper Markdown links with correct relative paths. Built on remark (AST-based Markdown transforms) and SQLite.

The frontmatter key is **`note_id`, not `id`**, deliberately: other tools in the wider library stack (scrinium, accessio) write their own `id` into the same notes. noteweave owns `note_id` exclusively and never adopts or overwrites a foreign `id`. The SQLite column is still named `id` internally — only the on-disk frontmatter key differs.

## Commands

```bash
# Run CLI commands via npm scripts
npm run sync                              # Index all markdown files + IDs into SQLite
npm run update-links -- ./notes/foo.md    # Resolve [id] references in a file
npm run update-links -- ./notes/ --debug  # Dry run (writes to *-debug.md)
npm run create -- "Title"                 # Create note + register ID and path in DB
npm run create-id -- "Title"              # Create note + register ID only (path filled on sync)
npm run server                            # Start Unix socket server
npm run migrate-note-id                   # Migrate legacy frontmatter id → note_id (dry-run)
npm run migrate-note-id -- --apply        # ...write the changes

# Run tests
npx vitest           # Run all tests
npx vitest run       # Run once (no watch)
npx vitest <pattern> # Run tests matching pattern

# Run TypeScript directly (no build step needed)
tsx src/cli/main.ts <command> [args]
```

There is no build/compile step for development — everything runs via `tsx`. TypeScript compilation (`tsc`) is only for producing dist output.

## Architecture

### Two-phase pipeline

1. **Sync (indexing)** — `src/index/markdown-index.ts` runs two passes:
   - Pass 1: Walk all `.md` files, ensure each has a YAML frontmatter `note_id` (`ensureYamlId`), store metadata in `markdown_files` table. A `note_id` is regenerated only on a genuine collision — a *different* file already owning that handle (path-aware check) — so re-syncing the same file keeps its handle stable. A pre-rename `id` is adopted into `note_id` only if this exact file already owns it in the DB.
   - Pass 2: Parse each file's AST, extract reference-style links, resolve against known IDs, store edges in `file_links` table

2. **Update-links** — `src/update/update-markdown-references.ts` per file:
   - Parse to AST (positions are all it is used for), extract `[id]` usages
   - Bulk-resolve IDs via DB, build the References text (outgoing "Links to" + incoming "Referenced by")
   - Rewrite the **source text** at the reference spans (`src/update/source-rewrite.ts`): usages → `[handle][id]`, definition lines rewritten or appended, the owned `## References` region regenerated in place. Every byte outside those edits survives — the AST is never stringified back (that reflowed whole notes until 2026-09-22)

### Key modules

- **`src/core/markdown-utils.ts`** — AST parsing (remark-parse + remarkFrontmatter), file walking with minimatch ignore, YAML ID generation (nanoid)
- **`src/core/reference-utils.ts`** — AST visitors: `findRefs` extracts linkReference nodes and shorthand `[id]` / `[[id]]` from text nodes (`scanTextRefs` is the shared tokenizer)
- **`src/update/source-rewrite.ts`** — `rewriteReferences`: span-based source edits for usages, definitions and the References block; `findReferencesSpan` defines the owned region
- **`src/core/handle.ts`** — the handle standard: `HANDLE_RE`, `slugifyHandle` (spec: `docs/handle-standard.md`; Python twin in accessio, parity guarded by `tests/fixtures/slug-parity.json`)
- **`src/core/reference-db.ts`** — `getInfoForRefs`: bulk SQL lookup matching `id` OR `handle` OR `handle_aliases.alias`, returns `RefInfoMap` with relative paths; ambiguous refs throw
- **`src/core/db.ts`** — SQLite singleton connection; schema has `markdown_files(id, path, title, handle)`, `handle_aliases(alias, id)` (retired handles that keep resolving), and `file_links(source_id, target_id)`
- **`src/core/assign-handles.ts`** — mass handle derivation for handle-less notes (cite-key stems → authorYY, otherwise stem slug with parentdir/suffix collision resolution)
- **`src/cli/commands/server.ts`** — Unix socket server accepting JSON requests for `create`, `create-id`, `reserve-id`

### Configuration

`config.yml` at project root defines `ROOT_DIRS` (array; legacy `ROOT_DIR` read as fallback), `DB_PATH`, and `ignore` patterns (minimatch). Loaded by `src/core/config.ts`.

### Testing

Tests use vitest with fixtures in `tests/fixtures/indexing/`. Tests copy fixtures to `tests/tmp/`, create a fresh SQLite DB, run the indexing pipeline, then assert on link resolution. The DB singleton must be closed between tests via `closeDb()`.

## Conventions

- ESM throughout (`"type": "module"` in package.json, `"module": "nodenext"` in tsconfig)
- All imports use `.js` extensions (required by NodeNext module resolution)
- IDs are normalized to lowercase everywhere
- Frontmatter identity is `note_id` (owned exclusively); a foreign `id` is never read except for the guarded one-time migration in `ensureYamlId`. DB column stays `id`.
- Handles follow the grammar in `docs/handle-standard.md` (lowercase kebab, 2-40 chars); enforcement lives in `create` (derive + validate), the sync plan phase (findings), and accessio's admission
- Every frontmatter write goes through `setFrontmatterField` in `src/core/markdown-utils.ts` (block-preserving, minimal diff) — never reserialize a whole YAML block
- The `tools/` directory holds one-off migration scripts (run via `npx tsx`), not recurring commands
