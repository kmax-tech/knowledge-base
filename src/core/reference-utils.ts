// src/core/reference-utils.ts

import type { Root, Definition, LinkReference, Text } from "mdast";
import { visit, SKIP } from "unist-util-visit";
import type { RefDefinition, RefResult, RefUsage } from "./types.js";

// Extract the visible title from a linkReference node
function extractReferenceTitle(lr: LinkReference): string | null {
  const child = lr.children?.[0];
  return child && child.type === "text" ? child.value : null;
}

/**
 * === Scanning raw text for reference syntax ===
 *
 * One combined pass over a text node's value. Order inside the alternation is
 * the whole design: each pattern must consume the longer shape before a
 * shorter one can bite into it.
 *
 *   1. `[[x]]` first — otherwise the shorthand pattern matches the inner `[x]`
 *      and leaves the outer brackets behind, mangling the output to `[[X][x]]`.
 *   2. `[a][b]` next — a reference-style link that is already written out. In
 *      CommonMark it is only a linkReference once a DEFINITION for `b` exists;
 *      until then remark hands it over as plain text, and scanning it as two
 *      shorthand refs is what doubled a materialised `[h][h]` into
 *      `[h][h][h][h]` (found 2026-09-28 in
 *      ~/work/resources/dev-environment/macos/internet-ueber-usb-lan-adapter-teilen.md,
 *      where the pair had been copied into a new note and the definition only
 *      arrived in the same weave run that doubled it). The label is prose, not
 *      a handle (`[die Notiz dazu][x]` is the same shape), so it is matched as
 *      anything but a bracket; only the REF half follows the handle grammar.
 *      Consumed whole and
 *      reported as `kind: "full"`, so callers can apply the rule the AST path
 *      already applies to a titled linkReference: it is the author's text,
 *      leave it alone.
 *   3. `[x]` last — the bare shorthand.
 */
// The shorthand alternative mirrors the handle grammar (docs/handle-standard.md):
// no underscore — a `[foo_bar]` could parse but never resolve, and dropping it
// also stops matching prose/code artifacts like [html_rebuild]. Uppercase stays
// accepted at parse time (legacy refs) and is lowercased at lookup.
const TEXT_REF_RE =
  /\[\[([^\][]*)\]\]|\[([^\][]+)\]\[([A-Za-z0-9-]+)\]|\[([A-Za-z0-9-]+)\]/g;

// Only the bare form is supported: no `[[x|alias]]`, no `[[x#section]]`, and —
// aligned with the handle grammar — no underscore (reported as malformed, so
// the failure is loud instead of a ref that can never resolve).
const BARE_HANDLE_RE = /^[A-Za-z0-9-]+$/;

export interface TextRefToken {
  start: number;
  end: number;
  ref: string; // normalized lowercase
  kind: "wikilink" | "shorthand" | "full";
  /** For `kind: "full"` only: the visible label of `[label][ref]`. */
  label?: string;
}

export function scanTextRefs(raw: string): {
  tokens: TextRefToken[];
  malformed: string[];
} {
  const tokens: TextRefToken[] = [];
  const malformed: string[] = [];

  for (const m of raw.matchAll(TEXT_REF_RE)) {
    const [full, wikiInner, fullLabel, fullRef, shorthand] = m;

    if (fullRef !== undefined) {
      tokens.push({
        start: m.index!,
        end: m.index! + full.length,
        ref: fullRef.toLowerCase(),
        kind: "full",
        label: fullLabel,
      });
    } else if (wikiInner !== undefined) {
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
        // A written-out `[label][ref]` is the same thing remark calls a
        // linkReference the moment its definition exists — one usage with a
        // visible title, not two anonymous shorthand ones.
        usages.push(
          t.kind === "full"
            ? { ref: t.ref, title: t.label ?? null, node, kind: "linkReference" }
            : { ref: t.ref, title: null, node, kind: t.kind }
        );
      }
    }
  });

  return { usages, definitions, malformedWikilinks };
}
