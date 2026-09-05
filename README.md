# noteweave

A CLI tool for managing cross-references between Markdown notes. Each note gets a unique ID in its YAML frontmatter (`note_id`), and the tool automatically resolves `[id]` references into proper Markdown links with correct relative paths.

Built on [remark](https://github.com/remarkjs/remark) for safe AST-based Markdown transformations and SQLite for tracking file IDs.

## How it works

1. **Every note gets a `note_id`** — stored in YAML frontmatter:

   ```markdown
   ---
   title: Slip Box
   handle: slip-box
   note_id: YqUqZeJT
   created_at: '2025-11-11T16:52:10.806Z'
   ---
   ```

   > The field is `note_id`, not `id`, on purpose: other tools (e.g. scrinium)
   > write their own `id` into the same notes. noteweave owns `note_id`
   > exclusively and never touches a foreign `id`. See "Migration" below.

2. **Reference other notes by ID** — use standard Markdown reference-style links:

   ```markdown
   See also [slip-box] for the original method.
   ```

   Obsidian-style wikilinks are accepted as an **input dialect** and normalized
   to the same standard output:

   ```markdown
   See also [[slip-box]] for the original method.
   ```

   Only the bare `[[handle]]` form is supported. Because `[[…]]` carries
   unambiguous link intent (unlike `[x]`, which may be prose), the rules are
   stricter: an alias/section form (`[[x|alias]]`, `[[x#section]]`) or a
   `[[handle]]` that resolves to no indexed note makes `update-links` fail
   loudly instead of skipping it.

3. **`sync`** indexes all notes and their IDs into a SQLite database.

4. **`update-links`** resolves references — looks up each `[id]` in the database and appends the correct definition:

   ```markdown
   See also [Slip Box][slip-box] for the original method.

   [slip-box]: ../notes/slip-box.md "Slip Box"
   ```

   Paths are computed relative to the file containing the reference.

5. **`handle` must be unique and conform to the handle standard**
   (`docs/handle-standard.md`: lowercase kebab, 2-40 chars; `create` derives
   it from the title, `sync` reports shape violations and treats them as
   absent). References also resolve against the `handle` frontmatter alias
   (named `title_short` before 2026-07; the old field is still read as a
   fallback), so two notes sharing one alias would make `[alias]` ambiguous.
   `sync` warns loudly when it finds duplicates, and `update-links` refuses
   to resolve an ambiguous alias (the error lists the conflicting files)
   instead of silently picking one. Producers are expected to enforce
   uniqueness at creation (accessio's library admission does, with
   deterministic escalation like `walton15` → `walton15-classification`).

6. **Renames keep resolving** — a retired handle moves into the frontmatter
   `aliases:` list; sync mirrors it into `handle_aliases`, and refs resolve
   via id OR handle OR alias (an alias renders as the note's current handle).

## Usage

```bash
# Create a new note (registers ID + path in DB)
npm run create -- "My New Note"

# Create a note with only ID registration (path filled on next sync)
npm run create-id -- "Quick Draft"

# Scan all Markdown files, assign note_ids where missing, update the database
npm run sync

# Plan + validate only — report what sync would do, write nothing
npm run sync -- --dry-run

# Resolve [id] references in a file or directory
npm run update-links -- ./notes/example.md

# Dry run — writes output to <file>-debug.md instead of overwriting
npm run update-links -- ./notes/ --debug

# Propose handles for notes that have none (frontmatter only; sync updates the DB)
npm run assign-handles            # dry-run report, grouped by derivation rule
npm run assign-handles -- --apply

# Fuzzy-pick a handle: [[handle]] to stdout + clipboard (fzf + bat preview)
npm run pick
npm run pick -- --list            # raw candidates, for editor integrations
```

## Daily workflow (der Ablauf)

1. Write `[[handle]]` where you want the link. Find the handle via
   `note-link` (zsh), `npm run pick`, or `my/insert-note-link` in Emacs —
   all three read the same candidate query (see `docs/handle-standard.md`).
   A ref to a note you have not written yet is fine: it stays a loud finding
   until the note exists.
2. After a writing session run **`lib weave`** (= `assign-handles` + `sync`
   + `update-links` over `~/work`): new notes get their handle and note_id,
   refs become relative links plus a References section. Producers write
   neither id nor handle — weave canonicalizes.
3. `lib doctor` (accessio) guards the rest: DB freshness, handle grammar,
   dangling wikilinks.

Renaming a handle: set the new `handle:`, move the old value into
`aliases:` — old `[[refs]]` keep resolving and display the new name.

## Configuration

Settings are defined in `config.yml`:

```yaml
ROOT_DIRS:
  - /Users/max/work
DB_PATH: "/path/to/markdown_ids.db"
ignore:
  - node_modules
  - .git
  - drafts/
  - "**/private/**"
  - "*.tmp.md"
```

## Migration (`id` → `note_id`)

Earlier versions stored the handle under `id`, which collided with the `id`
other tools write into the same notes. The handle now lives in its own
`note_id` field. To migrate existing noteweave notes — copying each tracked
note's `id` into `note_id`, value unchanged, so existing `[handle]` links keep
resolving:

```bash
npm run migrate-note-id            # dry-run: report what would change
npm run migrate-note-id -- --apply # write the changes
```

Run this **before** the first `sync` after upgrading. Only notes already tracked
in the DB are touched; foreign notes are left alone. The old `id` field is left
in place (it may belong to another tool).

## Tests

```bash
npx vitest
```
