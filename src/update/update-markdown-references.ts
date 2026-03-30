// src/update/update-markdown.ts
import fs from "fs/promises";
import path from "path";

import { findRefs, updateRefs } from "../core/reference-utils.js";
import { getInfoForRefs } from "../core/reference-db.js";

import {
  generateAstTree,
  stringifyAstTree,
  walkMarkdownFiles
} from "../core/markdown-utils.js";

/**
 * Updates internal reference-style links in a single Markdown file.
 *
 * Steps:
 *  1. Read file
 *  2. Build AST
 *  3. Extract reference usages (`findRefs`)
 *  4. Bulk-fetch info from database
 *  5. Update AST (`updateRefs`)
 *  6. Write final markdown back to disk
 */
export async function updateMarkdownFile(
  filePath: string,
  dbPath: string,
  { debug = false }: { debug?: boolean } = {}
): Promise<void> {
  console.log(`🔍 Processing file: ${filePath}`);

  // --- 1. Read markdown ---
  const markdownText = await fs.readFile(filePath, "utf8");

  // --- 2. Parse into AST ---
  const tree = await generateAstTree(markdownText);

  // --- 3. Extract reference usages from AST ---
  const { usages } = findRefs(tree);
  const refIds = [...new Set(usages.map((u) => u.ref))];

  if (refIds.length === 0) {
    console.log(`ℹ️ No reference-style links found in ${filePath}, skipping.`);
    return;
  }

  // --- 4. Resolve all ref info in one DB query ---
  const currentFileDir = path.dirname(filePath);
  const infoMap = await getInfoForRefs(dbPath, refIds, currentFileDir);

  if (Object.keys(infoMap).length === 0) {
    console.warn(`⚠️ No matching DB entries for any refs in ${filePath}`);
    return;
  }

  // --- 5. Apply AST transformations ---
  await updateRefs(tree, async () => infoMap);

  // --- 6. Convert AST → markdown ---
  const updatedMarkdown = await stringifyAstTree(tree);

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
 */
export async function updateMarkdownTarget(
  targetPath: string,
  dbPath: string,
  { debug = false }: { debug?: boolean } = {}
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

    for await (const filePath of walkMarkdownFiles(targetPath)) {
      await updateMarkdownFile(filePath, dbPath, { debug });
      count++;
    }

    console.log(
      `\n✅ Completed updates for ${count} Markdown files in: ${targetPath}`
    );
  }

  else if (stats.isFile() && targetPath.endsWith(".md")) {
    await updateMarkdownFile(targetPath, dbPath, { debug });
  }

  else {
    console.warn(`⚠️ Skipping unsupported path: ${targetPath}`);
  }
}
