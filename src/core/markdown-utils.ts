import fs from "fs/promises";
import path from "path";
import yaml from "js-yaml";
import minimatch from "minimatch";
import { nanoid } from "nanoid";
import type { Database } from "sqlite";
import { remark } from "remark";
import { visit } from "unist-util-visit";
import type { Root, Definition } from "mdast";
import { unified } from "unified";
import remarkStringify from "remark-stringify";
import remarkParse from "remark-parse";

import remarkFrontmatter from "remark-frontmatter";


/**
 * === Interfaces ===
 */
export interface MarkdownHeader {
  /** noteweave's own machine id. Distinct from any `id` another tool
   * (e.g. scrinium) may write into the same frontmatter — see ensureYamlId. */
  note_id?: string;
  /** Legacy / foreign id field. Read only for one-time migration; never owned. */
  id?: string;
  title?: string;
  /** Human-readable alias resolved by [handle] references (e.g. "bar-haim20"). */
  handle?: string;
  /** Legacy name of `handle` (renamed 2026-07). Read as fallback; never written. */
  title_short?: string;
  /** Retired handles that keep resolving (rename safety) — mirrored into the
   * handle_aliases table by sync. See docs/handle-standard.md. */
  aliases?: string[];
  tags?: string[];
  [key: string]: string | string[] | undefined;
}

/**
 * === Check if an ID already exists in DB ===
 */
export async function idExists(db: Database, id: string): Promise<boolean> {
  const row = await db.get<{ id: string }>(
    "SELECT id FROM markdown_files WHERE id = ?",
    id
  );
  return Boolean(row);
}

/**
 * Absolute path of the file currently registered under `id`, or null if the id
 * is unknown or its row has no path yet (a reserved-but-unsynced id).
 */
async function idOwnerPath(db: Database, id: string): Promise<string | null> {
  const row = await db.get<{ path: string | null }>(
    "SELECT path FROM markdown_files WHERE id = ?",
    String(id).toLowerCase()
  );
  return row?.path ?? null;
}

/**
 * === Generate a unique short ID ===
 */
export async function generateUniqueId(db: Database): Promise<string> {
  let id: string;
  do {
    id = nanoid(8);
  } while (await idExists(db, id));
  return id;
}

/**
 * Read a file's frontmatter header. Returns `{}` for a file without a
 * (mapping-shaped) frontmatter block and `null` for corrupt YAML —
 * "no header yet" is workable, "broken header" is not ours to touch.
 */
export async function readFrontmatterHeader(
  filePath: string
): Promise<MarkdownHeader | null> {
  const text = await fs.readFile(filePath, "utf8");
  try {
    return parseFrontmatter(text)?.header ?? {};
  } catch {
    return null;
  }
}

/** Result of the read-only id decision for one file (see decideNoteId). */
export interface NoteIdDecision {
  id: string;
  header: MarkdownHeader;
  /** True when the file does not yet carry this note_id and needs a write. */
  needsIdWrite: boolean;
  /** True when the file has no frontmatter block yet (one will be created). */
  needsBlockCreate: boolean;
}

/** A parsed frontmatter block: raw YAML text plus the header object. */
interface FrontmatterBlock {
  rawYaml: string;
  header: MarkdownHeader;
  /** Length of the full block (fences included) in the file text. */
  blockLength: number;
}

/**
 * Parse a file's frontmatter. Three outcomes:
 *   - a block that parses to a YAML mapping → the block
 *   - no block, or a leading `---` that is really a horizontal rule (the
 *     "block" parses to a string/array, not a mapping) → null
 *   - a block with corrupt YAML → throws (caller decides; sync skips the file)
 */
function parseFrontmatter(text: string): FrontmatterBlock | null {
  const match = text.match(/^---\n([\s\S]*?)\n---\n?/);
  if (!match) return null;
  const parsed = yaml.load(match[1]!);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    // Not a mapping — a horizontal rule or stray fences, not frontmatter.
    return null;
  }
  return {
    rawYaml: match[1]!,
    header: parsed as MarkdownHeader,
    blockLength: match[0].length,
  };
}

/**
 * Decide the note_id for a file — READ-ONLY, no side effects.
 *
 * Resolution: keep an existing note_id; adopt a legacy `id` only if this
 * exact file owns it in the DB; regenerate only for a genuine COPY (a
 * *different, still existing* file owns the id — a MOVED note keeps its id
 * so handle and incoming [refs] stay stable); mint a fresh id otherwise.
 *
 * `plannedIds` carries the normalized ids already claimed in the current
 * plan: a second file claiming the same id within one run is a copy that
 * has not been synced yet and gets a fresh identity; minted ids also avoid
 * this set so two new files cannot collide.
 *
 * A file WITHOUT frontmatter is indexed too (needsBlockCreate: a block is
 * created on apply) — structural notes (README, PROTOCOL, 00-index) are
 * addressable link targets by decision. Returns null only for corrupt YAML.
 */
export async function decideNoteId(
  filePath: string,
  db: Database,
  plannedIds?: Set<string>
): Promise<NoteIdDecision | null> {
  const text = await fs.readFile(filePath, "utf8");

  let block: FrontmatterBlock | null;
  try {
    block = parseFrontmatter(text);
  } catch (err) {
    console.warn(`⚠ Corrupt YAML in ${filePath}: ${err instanceof Error ? err.message : err}`);
    return null;
  }
  const header: MarkdownHeader = block?.header ?? {};

  const absPath = path.resolve(filePath);
  let noteId = typeof header.note_id === "string" ? header.note_id : undefined;

  // One-time, in-place migration from the pre-rename `id` field: adopt a legacy
  // `id` ONLY if this exact file already owns it in our DB (i.e. noteweave
  // minted it before the rename). A foreign `id` — e.g. scrinium's citation
  // key — is never adopted; that decoupling is the whole point of note_id.
  if (!noteId && typeof header.id === "string") {
    const owner = await idOwnerPath(db, header.id);
    if (owner && path.resolve(owner) === absPath) {
      noteId = header.id;
    }
  }

  if (noteId && plannedIds?.has(noteId.toLowerCase())) {
    // Another file in THIS plan already claims the id: an unsynced copy.
    noteId = undefined;
  }

  if (noteId) {
    // Regenerate only on a genuine collision: a *different, still existing*
    // file owns this note_id — then we are looking at a COPY that needs its
    // own identity. If the recorded owner is gone from disk, the note was
    // MOVED: keep the id so handle and incoming [refs] stay stable.
    const owner = await idOwnerPath(db, noteId);
    if (owner && path.resolve(owner) !== absPath) {
      let ownerStillExists = true;
      try {
        await fs.access(owner);
      } catch {
        ownerStillExists = false;
      }
      if (ownerStillExists) {
        noteId = undefined;
      }
    }
  }

  if (!noteId) {
    do {
      noteId = await generateUniqueId(db);
    } while (plannedIds?.has(noteId.toLowerCase()));
  }

  return {
    id: noteId,
    header,
    needsIdWrite: header.note_id !== noteId,
    needsBlockCreate: block === null,
  };
}

/**
 * Set ONE top-level frontmatter field — THE shared frontmatter editor.
 *
 * Every frontmatter mutation in the stack (note_id injection by sync,
 * handle fixes, alias appends, assign-handles) goes through here so all
 * writers serialize identically and diffs stay minimal.
 *
 * Block-preserving: injects/replaces ONLY the one line in the raw
 * frontmatter, leaving every other line byte-for-byte intact. This matters
 * for .qmd (Quarto) whose frontmatter is richer/order-sensitive (format:,
 * execute:, nested blocks) and would be mangled by a full yaml.dump reflow.
 * A file without frontmatter (including one that merely starts with a `---`
 * horizontal rule) gets a fresh block prepended.
 *
 * Side effects: rewrites the file at `filePath`.
 */
export async function setFrontmatterField(
  filePath: string,
  key: string,
  value: string | string[]
): Promise<void> {
  const text = await fs.readFile(filePath, "utf8");
  const block = parseFrontmatter(text);
  if (!block) {
    const fresh = upsertYamlField("", key, value).replace(/^\n/, "");
    await fs.writeFile(filePath, `---\n${fresh}\n---\n\n${text}`, "utf8");
    return;
  }
  const content = text.slice(block.blockLength);
  const patchedYaml = upsertYamlField(block.rawYaml, key, value);
  await fs.writeFile(filePath, `---\n${patchedYaml}\n---\n${content}`, "utf8");
}

/** Write `noteId` into the file's frontmatter (the isolated side effect). */
export async function writeNoteId(filePath: string, noteId: string): Promise<void> {
  await setFrontmatterField(filePath, "note_id", noteId);
}

/**
 * === Ensure YAML header and unique ID ===
 *
 * Composition of decideNoteId + writeNoteId for callers that want the
 * immediate read-decide-write behavior (tests, one-off tools). The sync
 * pipeline uses the two phases separately (plan first, write only after the
 * whole plan validated) — see planIndex/applyIndex in markdown-index.ts.
 */
export async function ensureYamlId(
  filePath: string,
  db: Database
): Promise<{ id: string; header: MarkdownHeader } | null> {
  const decision = await decideNoteId(filePath, db);
  if (!decision) return null;
  if (decision.needsIdWrite) {
    await writeNoteId(filePath, decision.id);
    decision.header.note_id = decision.id;
  }
  return { id: decision.id, header: decision.header };
}

/**
 * Insert or replace a single top-level field in a raw YAML frontmatter
 * block, preserving every other line verbatim. Scalar values are always
 * quoted so an all-digit id can't be re-read as a number (which would look
 * like a missing string note_id and trigger endless regeneration); list
 * values render flow-style on one line (`key: ["a", "b"]`).
 */
function upsertYamlField(
  rawYaml: string,
  key: string,
  value: string | string[]
): string {
  const rendered = Array.isArray(value)
    ? `[${value.map((v) => `"${v}"`).join(", ")}]`
    : `"${value}"`;
  const line = `${key}: ${rendered}`;
  const lines = rawYaml.split("\n");
  const idx = lines.findIndex((l) => new RegExp(`^${key}\\s*:`).test(l));
  if (idx >= 0) {
    lines[idx] = line;
  } else {
    lines.push(line);
  }
  return lines.join("\n");
}

/** Source note extensions noteweave indexes: Markdown and Quarto (both are
 * YAML-frontmatter markdown, so they share the note_id cross-reference graph). */
const NOTE_EXTENSIONS = [".md", ".qmd"];

/**
 * Walks a directory recursively, yielding source-note (.md / .qmd) file paths.
 * Supports optional ignore patterns (minimatch style).
 */
export async function* walkMarkdownFiles(
  dir: string,
  {
    rootDir = dir,
    ignorePatterns = [],
  }: { rootDir?: string; ignorePatterns?: string[] } = {}
): AsyncGenerator<string> {
  const entries = await fs.readdir(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(rootDir, fullPath);

    // Skip ignored paths
    if (ignorePatterns.some((p) => minimatch(relPath, p, { dot: true })))
      continue;

    if (entry.isDirectory()) {
      // An embedded git repo (submodule, vendored mirror) is foreign
      // territory, not note space — stamping frontmatter there dirties
      // someone else's working tree. The walk ROOT may be a repo itself;
      // only nested repos are skipped.
      if (relPath !== "") {
        try {
          await fs.stat(path.join(fullPath, ".git"));
          continue;
        } catch {
          /* no .git: an ordinary directory */
        }
      }
      yield* walkMarkdownFiles(fullPath, { rootDir, ignorePatterns });
    } else if (
      entry.isFile() &&
      NOTE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))
    ) {
      yield fullPath;
    }
  }
}

/**
 * Converts an MDAST tree back to Markdown text.
 */
export async function stringifyAstTree(tree: Root): Promise<string> {
  const processor = unified()
    .use(remarkFrontmatter, ["yaml"])   // 🔥 Preserve YAML
    .use(remarkStringify, {
      bullet: "-",
      fences: true,
      listItemIndent: "one",
    });

  // remark-stringify defensively escapes "[" (it COULD start a reference),
  // which mangles task lists to "- \[x]" and bracketed prose on every
  // update-links pass. Our ref syntax round-trips fine without the escape —
  // anything that parses as a ref was already handled as one — so undo it.
  return processor.stringify(tree).toString().replace(/\\\[/g, "[");
}

/**
 * Parses Markdown text into an MDAST (Markdown Abstract Syntax Tree).
 */
export async function generateAstTree(markdownText: string): Promise<Root> {
  const processor = unified()
    .use(remarkParse)
    .use(remarkFrontmatter, ["yaml"]); // 🔥 Parse YAML frontmatter properly

  const tree = processor.parse(markdownText);
  return tree as Root;
}

/**
 * Extracts and parses existing link definitions (e.g. `[id]: ./path "Title"`)
 * from the bottom of a Markdown file into a map of identifiers → { url, title }.
 */
export async function getExistingDefsFromAstTree(
  tree: Root
): Promise<Map<string, { url: string; title?: string }>> {
  const defs = new Map<string, { url: string; title?: string }>();

  visit(tree, "definition", (node: Definition) => {
    const id = node.identifier.toLowerCase(); // Normalize!
    
    const value: { url: string; title?: string } = { url: node.url };
    if (node.title != null) value.title = node.title;

    defs.set(id, value);
  });

  return defs;
}