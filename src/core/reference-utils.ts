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
 * === Scanning raw text for reference syntax ===
 *
 * One combined pass over a text node's value. The wikilink alternative comes
 * first so `[[x]]` is consumed as a whole — otherwise the shorthand pattern
 * would match the inner `[x]` and leave the outer brackets behind, mangling
 * the output to `[[X][x]]`.
 */
// The shorthand alternative mirrors the handle grammar (docs/handle-standard.md):
// no underscore — a `[foo_bar]` could parse but never resolve, and dropping it
// also stops matching prose/code artifacts like [html_rebuild]. Uppercase stays
// accepted at parse time (legacy refs) and is lowercased at lookup.
const TEXT_REF_RE = /\[\[([^\][]*)\]\]|\[([A-Za-z0-9-]+)\]/g;

// Only the bare form is supported: no `[[x|alias]]`, no `[[x#section]]`, and —
// aligned with the handle grammar — no underscore (reported as malformed, so
// the failure is loud instead of a ref that can never resolve).
const BARE_HANDLE_RE = /^[A-Za-z0-9-]+$/;

interface TextRefToken {
  start: number;
  end: number;
  ref: string; // normalized lowercase
  kind: "wikilink" | "shorthand";
}

function scanTextRefs(raw: string): {
  tokens: TextRefToken[];
  malformed: string[];
} {
  const tokens: TextRefToken[] = [];
  const malformed: string[] = [];

  for (const m of raw.matchAll(TEXT_REF_RE)) {
    const [full, wikiInner, shorthand] = m;

    if (wikiInner !== undefined) {
      if (!BARE_HANDLE_RE.test(wikiInner)) {
        malformed.push(full);
        continue;
      }
      tokens.push({
        start: m.index!,
        end: m.index! + full.length,
        ref: wikiInner.toLowerCase(),
        kind: "wikilink",
      });
    } else if (shorthand !== undefined) {
      tokens.push({
        start: m.index!,
        end: m.index! + full.length,
        ref: shorthand.toLowerCase(),
        kind: "shorthand",
      });
    }
  }

  return { tokens, malformed };
}

/**
 * === Find all references in the AST ===
 */
export function findRefs(tree: Root): RefResult {
  const usages: RefUsage[] = [];
  const definitions: RefDefinition[] = [];
  const malformedWikilinks: string[] = [];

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
        kind: "linkReference",
      });
    }

    // === Shorthand [Example-ID] and wikilinks [[Example-ID]] inside text
    if (node.type === "text") {
      const textNode = node as Text;
      const { tokens, malformed } = scanTextRefs(textNode.value);
      malformedWikilinks.push(...malformed);

      for (const t of tokens) {
        usages.push({
          ref: t.ref, // already normalized
          title: null,
          node,
          kind: t.kind,
        });
      }
    }
  });

  return { usages, definitions, malformedWikilinks };
}

/**
 * === Update link usages: [id] → [ShortTitle][id] ===
 */
export function updateReferenceUsages(tree: Root, infoMap: RefInfoMap) {
  //
  // A) Update existing <linkReference> nodes
  //
  visit(
    tree,
    "linkReference",
    (node: LinkReference, index, parent: Parents | undefined) => {
      const ref = node.identifier.toLowerCase();
      const info = infoMap[ref];
      if (!info) return;

      const firstChild = node.children?.[0];

      // Rewrite empty or missing visible title
      if (!firstChild || firstChild.type !== "text" || !firstChild.value.trim()) {
        node.children = [{ type: "text", value: info.handle }];
      }

      // A file can contain `[[x]]` while a definition for x already exists
      // (wikilink re-added after an earlier update-links run). remark then
      // parses the inner [x] as a shortcut linkReference and leaves the outer
      // brackets as literal text — strip them, or the output reads [[X][x]].
      if (
        node.referenceType === "shortcut" &&
        parent &&
        typeof index === "number"
      ) {
        const prev = parent.children[index - 1];
        const next = parent.children[index + 1];
        if (
          prev?.type === "text" &&
          next?.type === "text" &&
          prev.value.endsWith("[") &&
          next.value.startsWith("]")
        ) {
          prev.value = prev.value.slice(0, -1);
          next.value = next.value.slice(1);
        }
      }
    }
  );

  //
  // B) Convert shorthand "[id]" and wikilinks "[[id]]" inside text nodes
  //
  visit(tree, "text", (node: Text, index, parent: Parents | undefined) => {
    if (!parent || typeof index !== "number") return;

    const raw = node.value;
    const { tokens } = scanTextRefs(raw);

    const pieces: RootContent[] = [];
    let lastIndex = 0;

    for (const t of tokens) {
      // Unknown refs stay literal text. For wikilinks the caller has already
      // failed loudly on unresolvable refs before we get here.
      const info = infoMap[t.ref];
      if (!info) continue;

      // Preserve text before the reference
      const before = raw.slice(lastIndex, t.start);
      if (before) pieces.push({ type: "text", value: before });

      // Insert <linkReference> AST node — for a wikilink this consumes BOTH
      // bracket pairs, so `[[x]]` normalizes to `[Handle][x]`.
      pieces.push({
        type: "linkReference",
        identifier: t.ref,
        referenceType: "full",
        children: [{ type: "text", value: info.handle }],
      });

      lastIndex = t.end;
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
 * Main entry: update all refs.
 * Accepts a pre-computed infoMap to avoid redundant AST traversal.
 */
export function updateRefs(
  tree: Root,
  infoMap: RefInfoMap
) {
  updateReferenceUsages(tree, infoMap);
  updateReferenceDefinitions(tree, infoMap);
}
