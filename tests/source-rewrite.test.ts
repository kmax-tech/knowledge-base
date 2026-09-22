import { test, expect } from "vitest";
import { generateAstTree } from "../src/core/markdown-utils.js";
import { rewriteReferences } from "../src/update/source-rewrite.js";
import type { RefInfoMap } from "../src/core/types.js";

const info: RefInfoMap = {
  "shell-navigation": {
    title: "shell-navigation",
    handle: "shell-navigation",
    url: "./shell/shell-navigation.md",
  },
};

const BLOCK = `## References

### Links to

- [shell-navigation](./shell/shell-navigation.md)
`;

async function rewrite(md: string, block = BLOCK, map = info) {
  return rewriteReferences(md, await generateAstTree(md), map, block);
}

// Every shape the remark round-trip mangled in ~/work (2026-09-06 task lists,
// 2026-09-22 navigation-workflow.md and zsh-autocomplete.md): escapes,
// underscores, `***`/`---`, hard breaks, tight lists, code spans with
// backticks, YAML layout, prose brackets. The reference is the ONLY change.
const HOSTILE = `---
title:   "Spaces   kept"
tags: [a, b]
---

Text with snake_case and *emphasis* and a literal \\* star.
A hard break with two spaces  
and one with a backslash\\
then \`\` \`tick\` \`\` in a code span, \`[[not-a-link]]\` either.

---

- tight
- list
   - odd indent kept

1. one
1. one again

> quote with [[shell-navigation]] inside
> and [sic] prose brackets

| col | \`a_b\` |
|---|---|
| x | \\_y |

- [x] done
- [ ] open

\`\`\`
[[shell-navigation]] in a fence stays
\`\`\`

See [[shell-navigation]] and again \\[[shell-navigation]] escaped.

***
`;

test("only the references change; every other byte survives", async () => {
  const out = await rewrite(HOSTILE);

  const expected =
    HOSTILE.replace(
      "> quote with [[shell-navigation]] inside",
      "> quote with [shell-navigation][shell-navigation] inside"
    ).replace(
      "See [[shell-navigation]] and again",
      "See [shell-navigation][shell-navigation] and again"
    ) +
    `
[shell-navigation]: ./shell/shell-navigation.md "shell-navigation"

` +
    BLOCK;

  expect(out).toBe(expected);
});

test("a second run is byte-identical", async () => {
  const once = await rewrite(HOSTILE);
  const twice = await rewrite(once);
  expect(twice).toBe(once);
});

test("the References block is regenerated in place, authored sections after it survive", async () => {
  const md = `---
title: t
---

See [shell-navigation][shell-navigation].

[shell-navigation]: ./stale/path.md "old"

## References

### Links to

- [stale](./stale.md)

## Nachtrag

Kept verbatim.
`;
  const out = await rewrite(md);
  expect(out).toBe(`---
title: t
---

See [shell-navigation][shell-navigation].

[shell-navigation]: ./shell/shell-navigation.md "shell-navigation"

## References

### Links to

- [shell-navigation](./shell/shell-navigation.md)

## Nachtrag

Kept verbatim.
`);
});

test("an empty block removes a stale References section", async () => {
  const md = `---
title: t
---

Body.

## References

### Links to

- [gone](./gone.md)
`;
  const out = await rewrite(md, "", {});
  expect(out).toBe(`---
title: t
---

Body.
`);
});

test("[[x]] next to an existing definition consumes the outer brackets", async () => {
  const md = `---
title: t
---

Re-added [[shell-navigation]] after a run.

[shell-navigation]: ./old.md "old"
`;
  const out = await rewrite(md, "");
  expect(out).toContain("Re-added [shell-navigation][shell-navigation] after a run.");
  expect(out).toContain('[shell-navigation]: ./shell/shell-navigation.md "shell-navigation"');
  expect(out).not.toContain("[[");
});

test("a full reference with an author-chosen title is left alone", async () => {
  const md = `---
title: t
---

Read [the shell note][shell-navigation] first.

[shell-navigation]: ./old.md
`;
  const out = await rewrite(md, "");
  expect(out).toContain("Read [the shell note][shell-navigation] first.");
  expect(out).toContain('[shell-navigation]: ./shell/shell-navigation.md "shell-navigation"');
});

test("a valid shortcut reference is the author's text and stays", async () => {
  const md = `---
title: t
---

See [shell-navigation] (shortcut) and [shell-navigation][] (collapsed).

[shell-navigation]: ./old.md
`;
  const out = await rewrite(md, "");
  expect(out).toContain("See [shell-navigation] (shortcut) and [shell-navigation][] (collapsed).");
  expect(out).toContain('[shell-navigation]: ./shell/shell-navigation.md "shell-navigation"');
});

test("an empty-titled full reference is filled in", async () => {
  const md = `---
title: t
---

See [][shell-navigation].

[shell-navigation]: ./old.md
`;
  const out = await rewrite(md, "");
  expect(out).toContain("See [shell-navigation][shell-navigation].");
});

test("a destination with spaces is angle-bracketed", async () => {
  const md = `---
title: t
---

[[weird]]
`;
  const out = await rewrite(md, "", {
    weird: { title: "weird", handle: "weird", url: "./a dir/note (1).md" },
  });
  expect(out).toContain('[weird]: <./a dir/note (1).md> "weird"');
});

test("a file without a trailing newline gets exactly one", async () => {
  const out = await rewrite("---\ntitle: t\n---\n\n[[shell-navigation]]", "");
  expect(out.endsWith('"shell-navigation"\n')).toBe(true);
  expect(out.endsWith("\n\n")).toBe(false);
});
