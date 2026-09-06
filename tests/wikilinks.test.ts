import fs from "fs/promises";
import path from "path";
import { beforeEach, test, expect } from "vitest";
import { getDbConnection, closeDb } from "../src/core/db.js";
import { scanAndStoreMarkdownIds } from "../src/index/markdown-index.js";
import { updateMarkdownFile } from "../src/update/update-markdown-references.js";
import { generateAstTree, stringifyAstTree } from "../src/core/markdown-utils.js";
import { findRefs, updateRefs } from "../src/core/reference-utils.js";
import type { RefInfoMap } from "../src/core/types.js";

// ---------------------------------------------------------------------------
// AST-level: findRefs
// ---------------------------------------------------------------------------

test("findRefs extracts [[wikilinks]] from text nodes", async () => {
  const md = `---
title: test
---

See [[token-logprob]] and also [[NLI-Pragmatik]] here.
`;
  const tree = await generateAstTree(md);
  const { usages, malformedWikilinks } = findRefs(tree);

  const wikilinks = usages.filter((u) => u.kind === "wikilink");
  expect(wikilinks.map((u) => u.ref)).toEqual([
    "token-logprob",
    "nli-pragmatik", // normalized to lowercase
  ]);
  expect(malformedWikilinks).toHaveLength(0);
});

test("findRefs distinguishes wikilink from shorthand kind", async () => {
  const md = `---
title: test
---

Shorthand [my-ref] and wikilink [[other-ref]].
`;
  const tree = await generateAstTree(md);
  const { usages } = findRefs(tree);

  const byRef = Object.fromEntries(usages.map((u) => [u.ref, u.kind]));
  expect(byRef["my-ref"]).toBe("shorthand");
  expect(byRef["other-ref"]).toBe("wikilink");
});

test("findRefs reports malformed wikilinks instead of half-parsing them", async () => {
  const md = `---
title: test
---

Alias form [[note|Display Text]], section form [[note#setup]], empty [[ ]].
`;
  const tree = await generateAstTree(md);
  const { usages, malformedWikilinks } = findRefs(tree);

  expect(malformedWikilinks).toEqual([
    "[[note|Display Text]]",
    "[[note#setup]]",
    "[[ ]]",
  ]);
  // None of the malformed inners leak into usages as refs
  expect(usages.filter((u) => u.kind === "wikilink")).toHaveLength(0);
});

test("findRefs ignores wikilinks in code blocks and inline code", async () => {
  const md = `---
title: test
---

\`\`\`
[[in-code-block]]
\`\`\`

\`[[in-inline-code]]\`

Real one: [[real-ref]]
`;
  const tree = await generateAstTree(md);
  const { usages } = findRefs(tree);

  const refs = usages.map((u) => u.ref);
  expect(refs).not.toContain("in-code-block");
  expect(refs).not.toContain("in-inline-code");
  expect(refs).toContain("real-ref");
});

// ---------------------------------------------------------------------------
// AST-level: updateRefs
// ---------------------------------------------------------------------------

test("updateRefs converts [[x]] into a full reference, consuming both bracket pairs", async () => {
  const md = `---
title: test
---

See [[my-note]] for details.
`;
  const tree = await generateAstTree(md);

  const infoMap: RefInfoMap = {
    "my-note": { title: "My Note Title", handle: "my-note", url: "./my-note.md" },
  };

  updateRefs(tree, infoMap);
  const output = await stringifyAstTree(tree);

  expect(output).toContain("[my-note][my-note]");
  expect(output).toContain('[my-note]: ./my-note.md "My Note Title"');
  // The critical part: no leftover outer brackets like [[my-note][my-note]]
  expect(output).not.toContain("[[");
  expect(output).not.toContain("]]");
});

test("updateRefs handles shorthand and wikilink in the same text node", async () => {
  const md = `---
title: test
---

Both [alpha] and [[beta]] on one line.
`;
  const tree = await generateAstTree(md);

  const infoMap: RefInfoMap = {
    alpha: { title: "Alpha", handle: "alpha", url: "./alpha.md" },
    beta: { title: "Beta", handle: "beta", url: "./beta.md" },
  };

  updateRefs(tree, infoMap);
  const output = await stringifyAstTree(tree);

  expect(output).toContain("[alpha][alpha]");
  expect(output).toContain("[beta][beta]");
  expect(output).not.toContain("[[");
});

test("updateRefs leaves unknown [[wikilinks]] as literal text", async () => {
  const md = `---
title: test
---

Known [[known-id]] and unknown [[unknown-id]].
`;
  const tree = await generateAstTree(md);

  const infoMap: RefInfoMap = {
    "known-id": { title: "Known", handle: "known-id", url: "./known.md" },
  };

  updateRefs(tree, infoMap);
  const output = await stringifyAstTree(tree);

  expect(output).toContain("[known-id][known-id]");
  // The unknown wikilink stays literal, verbatim and unescaped: the ref can
  // resolve on a future run once the target note exists (the forward-ref
  // pattern). The real pipeline errors on unresolved wikilinks before ever
  // writing a file; this tests the AST layer beneath that guard.
  expect(output).toContain("[[unknown-id]]");
  expect(output).not.toContain("[unknown-id]:");
});

test("updateRefs output is idempotent for wikilinks", async () => {
  const md = `---
title: test
---

See [[my-note]] twice: [[my-note]].
`;
  const infoMap: RefInfoMap = {
    "my-note": { title: "My Note", handle: "my-note", url: "./my-note.md" },
  };

  const tree1 = await generateAstTree(md);
  updateRefs(tree1, infoMap);
  const pass1 = await stringifyAstTree(tree1);

  const tree2 = await generateAstTree(pass1);
  updateRefs(tree2, infoMap);
  const pass2 = await stringifyAstTree(tree2);

  expect(pass2).toBe(pass1);
});

test("updateRefs strips leftover brackets when [[x]] meets an existing definition", async () => {
  // With a definition present, remark parses the inner [x] of [[x]] as a
  // shortcut linkReference and the outer brackets become literal text.
  const md = `---
title: test
---

Re-added wikilink [[my-note]] after an earlier run.

[my-note]: ./old-path.md "Old"
`;
  const tree = await generateAstTree(md);

  const infoMap: RefInfoMap = {
    "my-note": { title: "My Note", handle: "my-note", url: "./my-note.md" },
  };

  updateRefs(tree, infoMap);
  const output = await stringifyAstTree(tree);

  expect(output).not.toContain("[[");
  expect(output).not.toContain("]]");
  expect(output).toContain('[my-note]: ./my-note.md "My Note"');
});

// ---------------------------------------------------------------------------
// End-to-end: updateMarkdownFile fail-loud semantics
// ---------------------------------------------------------------------------

const tmpDir = path.resolve("tests/tmp/wikilinks");
const dbPath = path.join(tmpDir, "test.db");

async function writeNote(name: string, content: string): Promise<string> {
  const p = path.join(tmpDir, name);
  await fs.writeFile(p, content, "utf8");
  return p;
}

beforeEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });

  for (const ext of ["", "-wal", "-shm"]) {
    await fs.rm(dbPath + ext, { force: true });
  }
  await closeDb();

  await writeNote(
    "target.md",
    `---
title: Target Note
handle: target-note
---

Target content.
`
  );

  const db = await getDbConnection(dbPath);
  await db.exec("DELETE FROM markdown_files");
  await db.exec("DELETE FROM file_links");
  await scanAndStoreMarkdownIds(tmpDir, db, []);
  await closeDb();
});

test("updateMarkdownFile resolves a [[handle]] wikilink end-to-end", async () => {
  const src = await writeNote(
    "source.md",
    `---
title: Source
handle: source-note
---

Link via wikilink: [[target-note]].
`
  );

  await updateMarkdownFile(src, dbPath, { debug: true });

  const output = await fs.readFile(
    src.replace(/\.md$/, "-debug.md"),
    "utf8"
  );
  expect(output).toContain("[target-note][target-note]");
  expect(output).toContain("[target-note]: ./target.md");
  expect(output).not.toContain("[[");
});

test("updateMarkdownFile preserves authored sections after ## References", async () => {
  // Regression (2026-09-06): removeReferencesSection spliced to end-of-file,
  // eating every section an author appended below the generated block.
  const src = await writeNote(
    "source.md",
    `---
title: Source
handle: source-note
---

Link via wikilink: [[target-note]].

## References

### Links to

- [target-note](./target.md)

## Nachtrag

Authored content below the generated section must survive.
`
  );

  await updateMarkdownFile(src, dbPath, { debug: true });

  const output = await fs.readFile(src.replace(/\.md$/, "-debug.md"), "utf8");
  expect(output).toContain("## Nachtrag");
  expect(output).toContain("must survive");
  // The stale generated section is still removed, not duplicated.
  expect(output.match(/## References/g)?.length ?? 0).toBeLessThanOrEqual(1);
});

test("updateMarkdownFile rejects malformed wikilinks loudly", async () => {
  const src = await writeNote(
    "malformed.md",
    `---
title: Malformed
handle: malformed-note
---

Bad link: [[target-note|Some Alias]].
`
  );

  await expect(
    updateMarkdownFile(src, dbPath, { debug: true })
  ).rejects.toThrow(/Malformed wikilink/);
});

test("updateMarkdownFile rejects unresolvable wikilinks loudly", async () => {
  const src = await writeNote(
    "unresolved.md",
    `---
title: Unresolved
handle: unresolved-note
---

Typo link: [[target-notee]].
`
  );

  await expect(
    updateMarkdownFile(src, dbPath, { debug: true })
  ).rejects.toThrow(/Unresolved wikilink/);
});

test("updateMarkdownFile still leaves unresolved shorthand [x] silent", async () => {
  const src = await writeNote(
    "prose.md",
    `---
title: Prose
handle: prose-note
---

Wikilink [[target-note]] plus prose brackets [sic] stay untouched.
`
  );

  await updateMarkdownFile(src, dbPath, { debug: true });

  const output = await fs.readFile(src.replace(/\.md$/, "-debug.md"), "utf8");
  expect(output).toContain("[target-note][target-note]");
  expect(output).toContain("[sic]");
  expect(output).not.toContain("[sic]:");
});
