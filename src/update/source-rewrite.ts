// src/update/source-rewrite.ts
//
// update-links edits the SOURCE TEXT, never a re-serialised AST.
//
// Until 2026-09-22 the file went parse → mutate → remark-stringify, and the
// stringifier rewrote everything it had not been asked to touch: `_` and `*`
// escaped, `---` turned into `***`, hard breaks folded, tight lists loosened,
// code spans with backticks mangled, the YAML block re-emitted. The `\[`
// patch of 2026-09-06 fixed one symptom; two notes in ~/work were found
// re-damaged on 2026-09-22 (navigation-workflow.md, zsh-autocomplete.md).
//
// The AST is still the reader: every node carries its byte span in the
// original, so a reference is replaced at exactly that span and every byte
// outside the edits survives untouched. Three kinds of edit exist, nothing
// else is ours:
//   1. a reference usage  — `[[x]]`, `[x]`, `[][x]`  →  `[handle][x]`
//      (an already written-out `[label][x]` is NOT one: it is the author's
//      text, whether or not its definition exists yet — 2026-09-28)
//   2. a definition line  — `[x]: url "title"` rewritten or appended
//   3. the References block — regenerated in place, or appended
//
// Note that a text node's VALUE is not its source: micromark strips list
// indentation and resolves escapes (`\_` → `_`), so offsets inside the value
// do not map back. Scanning the raw slice of the node's span does.

import type { Definition, LinkReference, Root, Text } from "mdast";
import type { Node } from "unist";
import { SKIP, visit } from "unist-util-visit";
import type { RefInfo, RefInfoMap } from "../core/types.js";
import { scanTextRefs } from "../core/reference-utils.js";

export const REFERENCES_HEADING = "References";

interface Span {
  start: number;
  end: number;
}

interface Edit extends Span {
  text: string;
}

function spanOf(node: Node): Span {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  if (start === undefined || end === undefined) {
    throw new Error(`${node.type} node has no source position — was the tree parsed with positions?`);
  }
  return { start, end };
}

/**
 * A link destination that CommonMark accepts verbatim; anything with
 * whitespace or parentheses goes into angle brackets.
 */
export function formatDestination(url: string): string {
  return /[\s()<>]/.test(url) ? `<${url}>` : url;
}

export function formatDefinition(ref: string, info: RefInfo): string {
  const title = info.title ? ` "${info.title.replace(/"/g, '\\"')}"` : "";
  return `[${ref}]: ${formatDestination(info.url)}${title}`;
}

/**
 * The region update-links owns: from the `## References` heading up to
 * (excluding) the next heading of depth <= 2, or end of file.
 *
 * Not to end-of-file: that ate every section an author appended after the
 * generated block (2026-09-06, dupecheck-compare-dirs.md lost its
 * verified-deletion notes).
 */
export function findReferencesSpan(source: string, tree: Root): Span | null {
  const idx = tree.children.findIndex(
    (node) =>
      node.type === "heading" &&
      node.depth === 2 &&
      node.children.length === 1 &&
      node.children[0]?.type === "text" &&
      (node.children[0] as Text).value === REFERENCES_HEADING
  );
  if (idx === -1) return null;
  const start = spanOf(tree.children[idx]!).start;
  let end = source.length;
  for (let i = idx + 1; i < tree.children.length; i++) {
    const node = tree.children[i]!;
    if (node.type === "heading" && node.depth <= 2) {
      end = spanOf(node).start;
      break;
    }
  }
  return { start, end };
}

function applyEdits(source: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const e of sorted) {
    if (e.start < cursor) {
      throw new Error(
        `overlapping edits at offset ${e.start} (previous edit ended at ${cursor}) — refusing to write`
      );
    }
    out += source.slice(cursor, e.start) + e.text;
    cursor = e.end;
  }
  return out + source.slice(cursor);
}

/**
 * Rewrite every resolvable reference in `source` and install `referencesBlock`
 * (the generated `## References …` text, ending in a newline, or "" for none).
 *
 * `tree` must be `source` parsed with positions. Only refs present in
 * `infoMap` are touched; unknown `[[x]]` / `[x]` stay literal (the caller
 * decides whether that is an error). New definitions land directly before
 * the References block, or at the end of the file when there is none.
 */
export function rewriteReferences(
  source: string,
  tree: Root,
  infoMap: RefInfoMap,
  referencesBlock: string
): string {
  const owned = findReferencesSpan(source, tree);
  const inOwned = (offset: number) =>
    owned !== null && offset >= owned.start && offset < owned.end;
  const fullRef = (ref: string, info: RefInfo) => `[${info.handle}][${ref}]`;

  const edits: Edit[] = [];

  // --- 1. usages ---------------------------------------------------------
  visit(tree, (node, index, parent) => {
    if (
      node.type === "code" ||
      node.type === "inlineCode" ||
      node.type === "html" ||
      node.type === "link"
    ) {
      return SKIP;
    }

    if (node.type === "text") {
      const { start } = spanOf(node);
      if (inOwned(start)) return;
      const raw = source.slice(start, spanOf(node).end);
      for (const t of scanTextRefs(raw).tokens) {
        const info = infoMap[t.ref];
        if (!info) continue;
        // A written-out `[label][ref]` stays as it is — the same rule the
        // linkReference branch below applies to a titled reference. In text it
        // means the definition has not been written yet, which is exactly when
        // rewriting it doubled the pair (see scanTextRefs on `kind: "full"`).
        if (t.kind === "full") continue;
        // `\[[x]]` is the author asking for literal brackets.
        if (t.start > 0 && raw[t.start - 1] === "\\") continue;
        edits.push({ start: start + t.start, end: start + t.end, text: fullRef(t.ref, info) });
      }
      return;
    }

    if (node.type === "linkReference") {
      const lr = node as LinkReference;
      const ref = lr.identifier.toLowerCase();
      const info = infoMap[ref];
      if (!info) return SKIP;
      let { start, end } = spanOf(lr);
      if (inOwned(start)) return SKIP;

      // `\[[x]]` is the author's literal — once a definition exists remark
      // reads it as an escaped `[` plus a shortcut reference; keep skipping it.
      if (source[start - 1] === "[" && source[start - 2] === "\\") return SKIP;

      const first = lr.children?.[0];
      const titled = first?.type === "text" && first.value.trim() !== "";

      // `[[x]]` while a definition for x exists: remark parses the inner [x]
      // as a shortcut reference and leaves the outer brackets as text —
      // consume them too, or the output reads `[[handle][x]]`.
      const wrapped =
        lr.referenceType === "shortcut" &&
        parent !== undefined &&
        typeof index === "number" &&
        parent.children[index - 1]?.type === "text" &&
        parent.children[index + 1]?.type === "text" &&
        source[start - 1] === "[" &&
        source[end] === "]";

      // Anything that already renders as a link with visible text —
      // `[title][x]`, `[x]`, `[x][]` — is the author's text and stays.
      // Only an empty title (`[][x]`) is filled in.
      if (titled && !wrapped) return SKIP;

      if (wrapped) {
        start -= 1;
        end += 1;
      }
      edits.push({ start, end, text: fullRef(ref, info) });
      return SKIP;
    }
    return;
  });

  // --- 2. definitions ----------------------------------------------------
  const rewritten = new Set<string>();
  visit(tree, "definition", (d: Definition) => {
    const ref = d.identifier.toLowerCase();
    const info = infoMap[ref];
    if (!info) return;
    const { start, end } = spanOf(d);
    if (inOwned(start)) return;
    rewritten.add(ref);
    edits.push({ start, end, text: formatDefinition(ref, info) });
  });
  const newDefinitions = Object.keys(infoMap)
    .filter((ref) => !rewritten.has(ref))
    .map((ref) => formatDefinition(ref, infoMap[ref]!));

  // --- 3. tail: new definitions, then the References block ---------------
  const tail = [newDefinitions.join("\n"), referencesBlock.trimEnd()]
    .filter((part) => part !== "")
    .join("\n\n");

  let out: string;
  if (owned) {
    const followedByMore = owned.end < source.length;
    const text = tail === "" ? "" : tail + "\n" + (followedByMore ? "\n" : "");
    edits.push({ start: owned.start, end: owned.end, text });
    out = applyEdits(source, edits);
  } else {
    out = applyEdits(source, edits);
    if (tail !== "") {
      if (!out.endsWith("\n")) out += "\n";
      out += "\n" + tail + "\n";
    }
  }
  // The file end is ours to tidy: exactly one trailing newline.
  return out.replace(/\n+$/, "\n");
}
