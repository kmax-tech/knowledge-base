# remark-update-refs

A CLI tool for managing cross-references between Markdown notes. Each note gets a unique ID in its YAML frontmatter, and the tool automatically resolves `[id]` references into proper Markdown links with correct relative paths.

Built on [remark](https://github.com/remarkjs/remark) for safe AST-based Markdown transformations and SQLite for tracking file IDs.

## How it works

1. **Every note gets an ID** — stored in YAML frontmatter:

   ```markdown
   ---
   title: Slip Box
   title_short: slip box
   id: YqUqZeJT
   created_at: '2025-11-11T16:52:10.806Z'
   ---
   ```

2. **Reference other notes by ID** — use standard Markdown reference-style links:

   ```markdown
   See also [slip-box] for the original method.
   ```

3. **`sync`** indexes all notes and their IDs into a SQLite database.

4. **`update-links`** resolves references — looks up each `[id]` in the database and appends the correct definition:

   ```markdown
   See also [Slip Box][slip-box] for the original method.

   [slip-box]: ../notes/slip-box.md "Slip Box"
   ```

   Paths are computed relative to the file containing the reference.

## Usage

```bash
# Create a new note (registers ID + path in DB)
npm run create -- "My New Note"

# Create a note with only ID registration (path filled on next sync)
npm run create-id -- "Quick Draft"

# Scan all Markdown files, assign IDs where missing, update the database
npm run sync

# Resolve [id] references in a file or directory
npm run update-links -- ./notes/example.md

# Dry run — writes output to <file>-debug.md instead of overwriting
npm run update-links -- ./notes/ --debug
```

## Configuration

Settings are defined in `config.yml`:

```yaml
ROOT_DIR: "/path/to/your/notes"
DB_PATH: "/path/to/markdown_ids.db"
ignore:
  - node_modules
  - .git
  - drafts/
  - "**/private/**"
  - "*.tmp.md"
```

## Tests

```bash
npx vitest
```
