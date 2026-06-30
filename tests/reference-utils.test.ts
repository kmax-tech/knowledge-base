import { test, expect } from "vitest";
import { generateAstTree, stringifyAstTree } from "../src/core/markdown-utils.js";
import { findRefs, updateRefs } from "../src/core/reference-utils.js";
import type { RefInfoMap } from "../src/core/types.js";

test("findRefs extracts linkReference nodes", async () => {
  const md = `---
title: test
id: abc123
---

See [Example][ex] for details.

[ex]: https://example.com "Example"
`;
  const tree = await generateAstTree(md);
  const { usages, definitions } = findRefs(tree);

  expect(usages).toHaveLength(1);
  expect(usages[0]!.ref).toBe("ex");
  expect(usages[0]!.title).toBe("Example");

  expect(definitions).toHaveLength(1);
  expect(definitions[0]!.ref).toBe("ex");
  expect(definitions[0]!.url).toBe("https://example.com");
});

test("findRefs extracts shorthand [id] from text nodes", async () => {
  const md = `---
title: test
id: abc123
---

Some text [my-ref] and more [other-ref] here.
`;
  const tree = await generateAstTree(md);
  const { usages } = findRefs(tree);

  const refs = usages.map(u => u.ref);
  expect(refs).toContain("my-ref");
  expect(refs).toContain("other-ref");
});

test("findRefs normalizes to lowercase", async () => {
  const md = `---
title: test
id: abc
---

Link to [MyRef-ABC] here.
`;
  const tree = await generateAstTree(md);
  const { usages } = findRefs(tree);

  expect(usages[0]!.ref).toBe("myref-abc");
});

test("findRefs skips code blocks", async () => {
  const md = `---
title: test
id: abc
---

\`\`\`
[should-not-match]
\`\`\`

\`[inline-code-ref]\`

Real ref: [real-ref]
`;
  const tree = await generateAstTree(md);
  const { usages } = findRefs(tree);

  const refs = usages.map(u => u.ref);
  expect(refs).not.toContain("should-not-match");
  expect(refs).not.toContain("inline-code-ref");
  expect(refs).toContain("real-ref");
});

test("findRefs skips inline links (not references)", async () => {
  const md = `---
title: test
id: abc
---

[Click here](https://example.com) is not a reference.
`;
  const tree = await generateAstTree(md);
  const { usages } = findRefs(tree);

  expect(usages).toHaveLength(0);
});

test("updateRefs rewrites linkReference text from infoMap", async () => {
  const md = `---
title: test
id: abc
---

See [ex] for more.

[ex]: https://old-url.com "Old Title"
`;
  const tree = await generateAstTree(md);

  const infoMap: RefInfoMap = {
    ex: { title: "Example Site", title_short: "Example", url: "./example.md" },
  };

  updateRefs(tree, infoMap);

  const output = await stringifyAstTree(tree);
  // Definition should be updated to new URL
  expect(output).toContain("./example.md");
  expect(output).toContain("Example Site");
});

test("updateRefs appends new definitions for unknown refs", async () => {
  const md = `---
title: test
id: abc
---

Link to [new-ref] here.
`;
  const tree = await generateAstTree(md);

  const infoMap: RefInfoMap = {
    "new-ref": { title: "New Note", title_short: "new note", url: "./new-note.md" },
  };

  updateRefs(tree, infoMap);

  const output = await stringifyAstTree(tree);
  expect(output).toContain("[new-ref]: ./new-note.md");
});

test("updateRefs is case-insensitive", async () => {
  const md = `---
title: test
id: abc
---

See [MyNote] here.
`;
  const tree = await generateAstTree(md);

  const infoMap: RefInfoMap = {
    mynote: { title: "My Note Title", title_short: "my note", url: "./my-note.md" },
  };

  updateRefs(tree, infoMap);

  const output = await stringifyAstTree(tree);
  expect(output).toContain("./my-note.md");
});

test("updateRefs leaves unknown refs untouched", async () => {
  const md = `---
title: test
id: abc
---

Known [known-id] and unknown [unknown-id] refs.
`;
  const tree = await generateAstTree(md);

  const infoMap: RefInfoMap = {
    "known-id": { title: "Known", title_short: "known", url: "./known.md" },
  };

  updateRefs(tree, infoMap);

  const output = await stringifyAstTree(tree);
  // known-id gets a definition
  expect(output).toContain("[known-id]: ./known.md");
  // unknown-id stays as plain text (no definition added)
  expect(output).not.toContain("[unknown-id]:");
});
