// src/update/update-links.ts

import type {
  Root,
  Definition,
  LinkReference,
  Text,
  PhrasingContent,
  Parents,
  RootContent,
} from "mdast";
import { visit, SKIP } from "unist-util-visit";
import type {
  RefInfoMap,
  RefDefinition,
  RefResult,
  RefUsage,
} from "./types.js";

// Extract the visible title from a linkReference node
function extractReferenceTitle(lr: LinkReference): string | null {
  const child = lr.children?.[0];
  return child && child.type === "text" ? child.value : null;
}

/**
 * === Find all references in the AST ===
 */
export function findRefs(tree: Root): RefResult {
  const usages: RefUsage[] = [];
  const definitions: RefDefinition[] = [];

  visit(tree, (node) => {
    // Skip code, inlineCode, html, and <link>
    if (
      node.type === "code" ||
      node.type === "inlineCode" ||
      node.type === "html" ||
      node.type === "link"
    ) {
      return SKIP;
    }

    // === Full definitions: [id]: url "title"
    if (node.type === "definition") {
      const d = node as Definition;
      const ref = d.identifier.toLowerCase();

      definitions.push({
        ref,
        url: d.url,
        title: d.title ?? null,
        node: d,
      });
    }

    // === Explicit <linkReference> nodes ===
    if (node.type === "linkReference") {
      const lr = node as LinkReference;
      usages.push({
        ref: lr.identifier.toLowerCase(),
        title: extractReferenceTitle(lr),
        node,
      });
    }

    // === Shorthand references inside text: [Example-ID]
    if (node.type === "text") {
      const textNode = node as Text;
      const regex = /\[([A-Za-z0-9_-]+)\]/g;

      for (const m of textNode.value.matchAll(regex)) {
        const rawId = m[1];
        if (!rawId) continue;

        usages.push({
          ref: rawId.toLowerCase(), // normalize
          title: null,
          node,
        });
      }
    }
  });

  return { usages, definitions };
}

/**
 * === Update link usages: [id] → [ShortTitle][id] ===
 */
export function updateReferenceUsages(tree: Root, infoMap: RefInfoMap) {
  //
  // A) Update existing <linkReference> nodes
  //
  visit(tree, "linkReference", (node: LinkReference) => {
    const ref = node.identifier.toLowerCase();
    const info = infoMap[ref];
    if (!info) return;

    const firstChild = node.children?.[0];

    // Rewrite empty or missing visible title
    if (!firstChild || firstChild.type !== "text" || !firstChild.value.trim()) {
      node.children = [{ type: "text", value: info.title_short }];
    }
  });

  //
  // B) Convert shorthand "[id]" inside text nodes
  //
  visit(tree, "text", (node: Text, index, parent: Parents | undefined) => {
    if (!parent || typeof index !== "number") return;

    const raw = node.value;
    const regex = /\[([A-Za-z0-9_-]+)\]/g;

    const pieces: RootContent[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(raw)) !== null) {
      const full = match[0];

      const idRaw = match[1];
      if (!idRaw) continue; // ← FIX: satisfies TypeScript

      const id = idRaw.toLowerCase();

      const info = infoMap[id];
      if (!info) continue;

      // Preserve text before the reference
      const before = raw.slice(lastIndex, match.index);
      if (before) pieces.push({ type: "text", value: before });

      // Insert <linkReference> AST node
      pieces.push({
        type: "linkReference",
        identifier: id,
        referenceType: "full",
        children: [{ type: "text", value: info.title_short }],
      });

      lastIndex = match.index + full.length;
    }

    // Nothing replaced → leave original node
    if (pieces.length === 0) return;

    // Append trailing text
    const after = raw.slice(lastIndex);
    if (after) pieces.push({ type: "text", value: after });

    // Replace original text node with new sequence
    parent.children.splice(index, 1, ...pieces);
  });
}

/**
 * === Update or Create definitions ===
 */
export function updateReferenceDefinitions(tree: Root, infoMap: RefInfoMap) {
  const defs = new Map<string, Definition>();

  // Collect existing definitions (normalized)
  visit(tree, "definition", (node: Definition) => {
    defs.set(node.identifier.toLowerCase(), node);
  });

  // Update or append definitions
  for (const ref of Object.keys(infoMap)) {
    const info = infoMap[ref];
    if (info === undefined) return;

    let def = defs.get(ref);
    if (def) {
      def.url = info.url;
      def.title = info.title;
    } else {
      def = {
        type: "definition",
        identifier: ref, // already lowercase
        label: ref,
        url: info.url,
        title: info.title,
      };
      appendDefinition(tree, def);
    }
  }
}

/**
 * Append a new definition at the end
 */
function appendDefinition(tree: Root, def: Definition) {
  tree.children ??= [];
  tree.children.push(def);
}

/**
 * Main entry: update all refs
 */
export async function updateRefs(
  tree: Root,
  getInfoForRefs: (refs: string[]) => Promise<RefInfoMap>
) {
  const { usages } = findRefs(tree);

  // Normalize IDs before DB lookup
  const refIds = [...new Set(usages.map((u) => u.ref.toLowerCase()))];

  const infoMap = await getInfoForRefs(refIds);

  updateReferenceUsages(tree, infoMap);
  updateReferenceDefinitions(tree, infoMap);
}
