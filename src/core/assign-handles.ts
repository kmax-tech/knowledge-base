// Mass handle assignment for notes that carry none (docs/handle-standard.md).
//
// Repeatable, not a one-off: scrinium keeps creating handle-less notes, so
// this runs again after every batch of new material (until the producers
// mint handles themselves). Writes frontmatter only, through the shared
// editor — the DB stays sync's exclusive property.
//
// Two-tier derivation (decided by measurement, 2026-09-05: 338 of 1032
// handle-less stems exceed 40 chars, almost all of them cite-key shaped):
//   citekey  stem matches ^[a-z]+\d\d(-|$)  → authorYY (+ -chNN for chapter
//            files, + first non-stopword rest token on collision, + numeric
//            suffix as last resort)
//   slug     otherwise → slug of the stem; on collision parentdir prefix,
//            then numeric suffix
// Generic stems (readme, index, …) always carry the parentdir. Processing is
// path-sorted so two dry-runs propose identically.

import fs from "fs/promises";
import path from "path";
import { walkMarkdownFiles, readFrontmatterHeader, setFrontmatterField } from "./markdown-utils.js";
import { isValidHandle, slugifyHandle } from "./handle.js";

/** One token straight before the year digits — `sprint-05-planning` or
 * `week-12-review` must NOT read as cite-keys. */
const CITEKEY_RE = /^([a-z]+\d{2})(?:-|$)/;
const CHAPTER_RE = /-ch(\d+)(?:-|$)/;

/** Mirrors the escalation stopwords of accessio/handle_naming.py. */
const STOPWORDS = new Set([
  "a", "an", "the", "of", "on", "in", "and", "for", "to", "with", "from",
  "der", "die", "das", "und", "fuer", "fur", "von", "im", "ein", "eine",
  "mit", "zu", "des", "den", "am",
]);

/** Stems too generic to be a namespace-wide handle on their own; the value
 * is what survives after the parentdir prefix. */
const GENERIC_STEMS = new Map([
  ["readme", "readme"],
  ["00-index", "index"],
  ["index", "index"],
  ["notes", "notes"],
  ["todo", "todo"],
  ["log", "log"],
]);

export type AssignRule =
  | "citekey"
  | "citekey-chapter"
  | "citekey-escalated"
  | "slug"
  | "parentdir"
  | "numeric-suffix";

export interface AssignProposal {
  path: string;
  handle: string;
  rule: AssignRule;
}

export interface AssignReport {
  proposals: AssignProposal[];
  /** Files whose stem yielded no resolvable handle (report + skip). */
  unresolved: string[];
}

/**
 * Compute handle proposals for every note without one under `roots`.
 * Read-only; `applyProposals` performs the writes.
 */
export async function planAssignHandles(
  roots: string[],
  ignorePatterns: string[]
): Promise<AssignReport> {
  const files: string[] = [];
  const taken = new Set<string>();

  for (const root of roots) {
    for await (const filePath of walkMarkdownFiles(root, { ignorePatterns })) {
      const header = await readFrontmatterHeader(filePath);
      if (header === null) continue; // corrupt YAML: not ours to touch
      const existing =
        (typeof header.handle === "string" && header.handle.trim()) ||
        (typeof header.title_short === "string" && header.title_short.trim()) ||
        "";
      if (existing) {
        taken.add(existing.toLowerCase());
      } else {
        files.push(path.resolve(filePath));
      }
    }
  }

  files.sort();
  const proposals: AssignProposal[] = [];
  const unresolved: string[] = [];

  const claim = (p: string, handle: string, rule: AssignRule): void => {
    taken.add(handle);
    proposals.push({ path: p, handle, rule });
  };

  for (const filePath of files) {
    const stem = path.basename(filePath).replace(/\.(md|qmd)$/, "");
    const parentdir = path.basename(path.dirname(filePath));
    // Shape analysis runs on the UNCAPPED slug — the 40-char cap would cut
    // a chapter marker off a long stem before the chapter rule can see it.
    const sstemFull = slugifyHandle(stem, Infinity);
    const sstem = slugifyHandle(stem);

    const generic = GENERIC_STEMS.get(sstem);
    if (generic !== undefined) {
      const withParent = slugifyHandle(`${parentdir}-${generic}`);
      const resolved = firstFree(withParent, taken);
      if (resolved) claim(filePath, resolved, "parentdir");
      else unresolved.push(filePath);
      continue;
    }

    const citekey = sstemFull.match(CITEKEY_RE);
    if (citekey) {
      const base = citekey[1]!;
      const chapter = sstemFull.match(CHAPTER_RE);
      if (chapter) {
        const h = firstFree(`${base}-ch${chapter[1]}`, taken);
        if (h) { claim(filePath, h, "citekey-chapter"); continue; }
      } else if (!taken.has(base)) {
        claim(filePath, base, "citekey");
        continue;
      }
      // Escalate: first non-stopword token of the rest-stem, then suffix.
      const rest = sstemFull.slice(base.length).replace(/^-/, "");
      const token = rest
        .split("-")
        .find((t) => t.length > 1 && !STOPWORDS.has(t));
      const escalated = token && firstFree(`${base}-${token}`, taken);
      if (escalated) { claim(filePath, escalated, "citekey-escalated"); continue; }
      const suffixed = numericSuffix(base, taken);
      if (suffixed) claim(filePath, suffixed, "numeric-suffix");
      else unresolved.push(filePath);
      continue;
    }

    if (isValidHandle(sstem) && !taken.has(sstem)) {
      claim(filePath, sstem, "slug");
      continue;
    }
    const withParent = slugifyHandle(`${parentdir}-${sstem}`);
    if (isValidHandle(withParent) && !taken.has(withParent)) {
      claim(filePath, withParent, "parentdir");
      continue;
    }
    const suffixed =
      numericSuffix(sstem, taken) ?? numericSuffix(withParent, taken);
    if (suffixed) claim(filePath, suffixed, "numeric-suffix");
    else unresolved.push(filePath);
  }

  return { proposals, unresolved };
}

function firstFree(handle: string, taken: Set<string>): string | null {
  if (isValidHandle(handle) && !taken.has(handle)) return handle;
  return numericSuffix(handle, taken);
}

function numericSuffix(base: string, taken: Set<string>): string | null {
  if (!isValidHandle(base)) return null;
  for (let n = 2; n <= 99; n += 1) {
    const candidate = slugifyHandle(`${base}-${n}`);
    if (isValidHandle(candidate) && !taken.has(candidate)) return candidate;
  }
  return null;
}

/** Write the proposed handles into the frontmatter (the isolated side effect). */
export async function applyProposals(proposals: AssignProposal[]): Promise<number> {
  let written = 0;
  for (const p of proposals) {
    await setFrontmatterField(p.path, "handle", p.handle);
    written += 1;
  }
  return written;
}

/** Group proposals per rule and print counts + capped examples. */
export function printReport(report: AssignReport, verbose: boolean): void {
  const byRule = new Map<AssignRule, AssignProposal[]>();
  for (const p of report.proposals) {
    if (!byRule.has(p.rule)) byRule.set(p.rule, []);
    byRule.get(p.rule)!.push(p);
  }
  console.log(`\nProposals: ${report.proposals.length} note(s) without a handle`);
  for (const [rule, list] of [...byRule.entries()].sort()) {
    console.log(`\n  ${rule}: ${list.length}`);
    const shown = verbose ? list : list.slice(0, 15);
    for (const p of shown) console.log(`    ${p.handle}  <-  ${p.path}`);
    if (!verbose && list.length > 15) {
      console.log(`    ... ${list.length - 15} more (--verbose)`);
    }
  }
  if (report.unresolved.length > 0) {
    console.log(`\n  UNRESOLVED (pick by hand): ${report.unresolved.length}`);
    for (const f of report.unresolved) console.log(`    ${f}`);
  }
}
