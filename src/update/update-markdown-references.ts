// src/update/update-markdown.ts
import fs from "fs/promises";
import path from "path";
import yaml from "js-yaml";
import type { Root, RootContent } from "mdast";

import { findRefs, updateRefs } from "../core/reference-utils.js";
import { getInfoForRefs } from "../core/reference-db.js";
import { getDbConnection } from "../core/db.js";

import {
  generateAstTree,
  stringifyAstTree,
  walkMarkdownFiles
} from "../core/markdown-utils.js";

const REFERENCES_HEADING = "References";

/**
 * Remove an existing "## References" section so we can regenerate it cleanly.
 *
 * Owned region: from the "## References" heading up to (excluding) the next
 * heading of depth <= 2. Splicing to end-of-file instead ate every section an
 * author appended after the generated block (2026-09-06,
 * dupecheck-compare-dirs.md lost its verified-deletion notes) — the generated
 * section is ours, the rest of the file never is.
 */
function removeReferencesSection(tree: Root): void {
  const idx = tree.children.findIndex(
    (node) =>
      node.type === "heading" &&
      node.depth === 2 &&
      node.children.length === 1 &&
      node.children[0]?.type === "text" &&
      (node.children[0] as { value: string }).value === REFERENCES_HEADING
  );
  if (idx === -1) return;
  let end = tree.children.length;
  for (let i = idx + 1; i < tree.children.length; i++) {
    const node = tree.children[i];
    if (node?.type === "heading" && node.depth <= 2) {
      end = i;
      break;
    }
  }
  tree.children.splice(idx, end - idx);
}

/**
 * Build a visible "## References" section with outgoing and incoming links.
 */
async function buildReferencesSection(
  filePath: string,
  dbPath: string,
  tree: Root
): Promise<RootContent[]> {
  const db = await getDbConnection(dbPath);

  // Extract this file's ID from its own frontmatter in the AST
  const yamlNode = tree.children.find((n) => n.type === "yaml") as
    | { type: "yaml"; value: string }
    | undefined;
  if (!yamlNode) return [];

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
  if (!fileId) return [];

  // Verify this ID exists in DB
  const row = await db.get<{ id: string }>(
    "SELECT id FROM markdown_files WHERE id = ?",
    fileId
  );
  if (!row) return [];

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
  if (allIds.length === 0) return [];

  const infoMap = await getInfoForRefs(dbPath, allIds, currentFileDir);

  const nodes: RootContent[] = [];

  // --- Heading ---
  nodes.push({
    type: "heading",
    depth: 2,
    children: [{ type: "text", value: REFERENCES_HEADING }],
  });

  // --- Outgoing links ---
  if (outgoing.length > 0) {
    nodes.push({
      type: "heading",
      depth: 3,
      children: [{ type: "text", value: "Links to" }],
    });
    nodes.push({
      type: "list",
      ordered: false,
      spread: false,
      children: outgoing.map((r) => {
        const info = infoMap[r.target_id];
        const title = info?.handle ?? r.target_id;
        const url = info?.url ?? "";
        return {
          type: "listItem" as const,
          spread: false,
          children: [
            {
              type: "paragraph" as const,
              children: [
                {
                  type: "link" as const,
                  url,
                  children: [{ type: "text" as const, value: title }],
                },
              ],
            },
          ],
        };
      }),
    });
  }

  // --- Incoming links ---
  if (incoming.length > 0) {
    nodes.push({
      type: "heading",
      depth: 3,
      children: [{ type: "text", value: "Referenced by" }],
    });
    nodes.push({
      type: "list",
      ordered: false,
      spread: false,
      children: incoming.map((r) => {
        const info = infoMap[r.source_id];
        const title = info?.handle ?? r.source_id;
        const url = info?.url ?? "";
        return {
          type: "listItem" as const,
          spread: false,
          children: [
            {
              type: "paragraph" as const,
              children: [
                {
                  type: "link" as const,
                  url,
                  children: [{ type: "text" as const, value: title }],
                },
              ],
            },
          ],
        };
      }),
    });
  }

  return nodes;
}

/**
 * Updates internal reference-style links in a single Markdown file.
 *
 * Steps:
 *  1. Read file
 *  2. Build AST
 *  3. Extract reference usages (`findRefs`)
 *  4. Bulk-fetch info from database
 *  5. Update AST (`updateRefs`)
 *  6. Append visible References section
 *  7. Write final markdown back to disk
 */
export async function updateMarkdownFile(
  filePath: string,
  dbPath: string,
  { debug = false }: { debug?: boolean } = {}
): Promise<void> {
  // update-links rewrites the whole file via a markdown AST round-trip, which
  // would reflow the body and can break Quarto-specific syntax ({python} cells,
  // ::: divs, {{< shortcodes >}}). .qmd participate in the note_id ref *graph*
  // (sync indexes them), but we never rewrite them here. Guard centrally so the
  // directory walk (which yields .qmd) can't touch them.
  if (!filePath.endsWith(".md")) {
    console.log(`ℹ️ Skipping ${filePath} — update-links only rewrites .md (Quarto left intact).`);
    return;
  }

  console.log(`🔍 Processing file: ${filePath}`);

  // --- 1. Read markdown ---
  const markdownText = await fs.readFile(filePath, "utf8");

  // --- 2. Parse into AST ---
  const tree = await generateAstTree(markdownText);

  // --- 3. Remove existing References section (idempotent) ---
  removeReferencesSection(tree);

  // --- 4. Extract reference usages from AST ---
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

  // --- 5. Resolve all ref info in one DB query ---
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

  // --- 6. Apply AST transformations ---
  updateRefs(tree, usedInfo);

  // --- 7. Append visible References section ---
  const refSection = await buildReferencesSection(filePath, dbPath, tree);
  if (refSection.length > 0) {
    tree.children.push(...refSection);
  }

  // --- 8. Convert AST → markdown ---
  const updatedMarkdown = await stringifyAstTree(tree);

  // --- 9. Write back to file (or debug file) ---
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
