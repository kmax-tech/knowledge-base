// src/update/update-markdown.ts
import fs from "fs/promises";
import path from "path";
import yaml from "js-yaml";
import type { Root } from "mdast";

import { findRefs } from "../core/reference-utils.js";
import { getInfoForRefs } from "../core/reference-db.js";
import { getDbConnection } from "../core/db.js";
import { generateAstTree, walkMarkdownFiles } from "../core/markdown-utils.js";
import {
  REFERENCES_HEADING,
  formatDestination,
  rewriteReferences,
} from "./source-rewrite.js";

/**
 * The generated "## References" text (outgoing and incoming links), or ""
 * when this note is linked to nothing. Formatted by hand: the block is ours,
 * and hand formatting is what makes a re-run byte-identical.
 */
async function buildReferencesSection(
  filePath: string,
  dbPath: string,
  tree: Root
): Promise<string> {
  const db = await getDbConnection(dbPath);

  // Extract this file's ID from its own frontmatter in the AST
  const yamlNode = tree.children.find((n) => n.type === "yaml") as
    | { type: "yaml"; value: string }
    | undefined;
  if (!yamlNode) return "";

  const frontmatter = yaml.load(yamlNode.value) as Record<string, unknown>;
  // Prefer note_id; fall back to a legacy `id` (the DB lookup below gates it, so
  // a foreign id that isn't ours simply finds no row and no-ops).
  const rawId =
    typeof frontmatter?.note_id === "string"
      ? frontmatter.note_id
      : typeof frontmatter?.id === "string"
        ? frontmatter.id
        : null;
  const fileId = rawId ? rawId.toLowerCase() : null;
  if (!fileId) return "";

  // Verify this ID exists in DB
  const row = await db.get<{ id: string }>(
    "SELECT id FROM markdown_files WHERE id = ?",
    fileId
  );
  if (!row) return "";

  const currentFileDir = path.dirname(filePath);

  // Outgoing: files this note references
  const outgoing = await db.all<{ target_id: string }[]>(
    "SELECT target_id FROM file_links WHERE source_id = ?",
    fileId
  );

  // Incoming: files that reference this note
  const incoming = await db.all<{ source_id: string }[]>(
    "SELECT source_id FROM file_links WHERE target_id = ?",
    fileId
  );

  // Look up metadata for all linked IDs
  const allIds = [
    ...outgoing.map((r) => r.target_id),
    ...incoming.map((r) => r.source_id),
  ];
  if (allIds.length === 0) return "";

  const infoMap = await getInfoForRefs(dbPath, allIds, currentFileDir);

  const lines = [`## ${REFERENCES_HEADING}`];
  const list = (heading: string, ids: string[]) => {
    lines.push("", `### ${heading}`, "");
    for (const id of ids) {
      const info = infoMap[id];
      const title = info?.handle ?? id;
      const url = info?.url ?? "";
      lines.push(`- [${title}](${formatDestination(url)})`);
    }
  };
  if (outgoing.length > 0) list("Links to", outgoing.map((r) => r.target_id));
  if (incoming.length > 0) list("Referenced by", incoming.map((r) => r.source_id));
  return lines.join("\n") + "\n";
}

/**
 * Updates internal reference-style links in a single Markdown file.
 *
 * Steps:
 *  1. Read file
 *  2. Build AST (positions only — the AST is never written back)
 *  3. Extract reference usages (`findRefs`)
 *  4. Bulk-fetch info from database
 *  5. Build the References block text
 *  6. Rewrite the source at the reference spans (`rewriteReferences`)
 *  7. Write back to disk
 */
export async function updateMarkdownFile(
  filePath: string,
  dbPath: string,
  { debug = false }: { debug?: boolean } = {}
): Promise<void> {
  // .qmd participate in the note_id ref *graph* (sync indexes them), but
  // update-links never rewrites them: Quarto syntax ({python} cells, ::: divs,
  // {{< shortcodes >}}) is not what the reference scanner was checked against.
  // Guard centrally so the directory walk (which yields .qmd) can't touch them.
  if (!filePath.endsWith(".md")) {
    console.log(`ℹ️ Skipping ${filePath} — update-links only rewrites .md (Quarto left intact).`);
    return;
  }

  console.log(`🔍 Processing file: ${filePath}`);

  // --- 1. Read markdown ---
  const markdownText = await fs.readFile(filePath, "utf8");

  // --- 2. Parse into AST ---
  const tree = await generateAstTree(markdownText);

  // --- 3. Extract reference usages from AST ---
  // (The generated References block holds only inline links, which findRefs
  // skips, so it needs no special casing here; rewriteReferences owns it.)
  const { usages, malformedWikilinks } = findRefs(tree);

  // Wikilinks carry unambiguous link intent, so anything but the bare
  // [[handle]] form is an authoring error — refuse instead of half-resolving.
  if (malformedWikilinks.length > 0) {
    throw new Error(
      `Malformed wikilink(s) in ${filePath} — only the bare [[handle]] form ` +
        `is supported (no |alias, no #section):\n  ` +
        malformedWikilinks.join("\n  ")
    );
  }

  const refIds = [...new Set(usages.map((u) => u.ref))];

  if (refIds.length === 0) {
    console.log(`ℹ️ No reference-style links found in ${filePath}, skipping.`);
    return;
  }

  // --- 4. Resolve all ref info in one DB query ---
  const currentFileDir = path.dirname(filePath);
  const infoMap = await getInfoForRefs(dbPath, refIds, currentFileDir);

  // Same reasoning: an unresolvable [[x]] is a typo or an unsynced note, never
  // prose. Shorthand [x] may legitimately be plain text, so only wikilinks
  // fail here.
  const unresolvedWikilinks = [
    ...new Set(
      usages
        .filter((u) => u.kind === "wikilink" && !infoMap[u.ref])
        .map((u) => u.ref)
    ),
  ];
  if (unresolvedWikilinks.length > 0) {
    throw new Error(
      `Unresolved wikilink(s) in ${filePath} — no indexed note has this ` +
        `handle or id:\n  ` +
        unresolvedWikilinks.map((r) => `[[${r}]]`).join("\n  ") +
        `\nRun sync first, or fix the handle.`
    );
  }

  if (Object.keys(infoMap).length === 0) {
    console.warn(`⚠️ No matching DB entries for any refs in ${filePath}`);
    return;
  }

  // getInfoForRefs keys every note by id AND handle; writing definitions for
  // the unused twin key would litter every linked file with an
  // `[abc12xyz]: ...` line nobody references.
  const usedInfo = Object.fromEntries(
    Object.entries(infoMap).filter(([key]) => refIds.includes(key))
  );

  // --- 6. The References block, then the source edits ---
  const refSection = await buildReferencesSection(filePath, dbPath, tree);
  const updatedMarkdown = rewriteReferences(markdownText, tree, usedInfo, refSection);

  // --- 7. Write back to file (or debug file) ---
  const outputPath = debug
    ? filePath.replace(/\.md$/, "-debug.md")
    : filePath;

  await fs.writeFile(outputPath, updatedMarkdown, "utf8");

  console.log(
    debug
      ? `🧩 Debug: wrote updated AST markdown to ${outputPath}`
      : `✅ Updated: ${filePath}`
  );
}

/**
 * Updates one file or all markdown files under a directory.
 *
 * Directory mode is per-file fault-tolerant: one malformed or unresolved
 * wikilink must not abort a corpus run — failures are collected, reported
 * at the end, and reflected in a non-zero exit. Single-file mode keeps
 * throwing (the caller asked about exactly this file).
 */
export async function updateMarkdownTarget(
  targetPath: string,
  dbPath: string,
  { debug = false, ignorePatterns = [] }: { debug?: boolean; ignorePatterns?: string[] } = {}
): Promise<void> {
  let stats;
  try {
    stats = await fs.stat(targetPath);
  } catch {
    console.error(`❌ Target path not found: ${targetPath}`);
    process.exit(1);
  }

  if (stats.isDirectory()) {
    console.log(`📁 Updating all Markdown files under: ${targetPath}`);
    let count = 0;
    const failures: Array<{ file: string; message: string }> = [];

    for await (const filePath of walkMarkdownFiles(targetPath, { ignorePatterns })) {
      try {
        await updateMarkdownFile(filePath, dbPath, { debug });
      } catch (err) {
        failures.push({
          file: filePath,
          message: err instanceof Error ? err.message : String(err),
        });
      }
      count++;
    }

    console.log(
      `\n✅ Completed updates for ${count} Markdown files in: ${targetPath}`
    );
    if (failures.length > 0) {
      console.error(`\n❌ ${failures.length} file(s) failed:`);
      for (const f of failures) {
        console.error(`\n  ${f.file}\n  ${f.message.split("\n").join("\n  ")}`);
      }
      process.exitCode = 1;
    }
  }

  else if (stats.isFile() && targetPath.endsWith(".md")) {
    await updateMarkdownFile(targetPath, dbPath, { debug });
  }

  else {
    console.warn(`⚠️ Skipping unsupported path: ${targetPath}`);
  }
}
