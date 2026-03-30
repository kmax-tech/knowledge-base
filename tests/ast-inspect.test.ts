import { test, expect } from "vitest";
import { visit } from "unist-util-visit";
import type { Text } from "mdast";

import {
  generateAstTree,
  getExistingDefsFromAstTree,
} from "../src/core/markdown-utils.js";

function printNode(node: any, depth = 0): void {
  const indent = " ".repeat(depth * 2);
  const parts = [`type: ${node.type}`];

  if ("value" in node && node.value) parts.push(`value: "${node.value}"`);
  if ("depth" in node) parts.push(`depth: ${node.depth}`);
  if ("url" in node && node.url) parts.push(`url: ${node.url}`);
  if ("identifier" in node && node.identifier) parts.push(`id: ${node.identifier}`);

  console.log(indent + "- " + parts.join(", "));

  if (node.children) {
    for (const child of node.children) {
      printNode(child, depth + 1);
    }
  }
}

test("parses markdown and inspects AST + extracts definitions", async () => {
  const markdown = `
# Hello World

This is **bold** and *italic* text.

- Item 1
- Item 2

\`\`\`
sdf [not to be found] hjf
\`\`\`

[direct in line](https://example2.com)

sdf [Main] hjf

[Example][ex]

[ex]: https://example.com "Example site"
`;

  const ast = await generateAstTree(markdown);

  console.log("\n==== PRETTY TREE ====\n");
  printNode(ast);

  expect(ast.type).toBe("root");
  expect(ast.children.length).toBeGreaterThan(0);

  const heading = ast.children.find((n) => n.type === "heading");
  expect(heading).toBeDefined();
  expect(heading?.children?.[0]?.type).toBe("text");
  expect((heading?.children?.[0] as Text).value).toBe("Hello World");

  const texts: string[] = [];
  visit(ast, "text", (node) => {
    texts.push(node.value);
  });
  expect(texts).toContain("bold");
  expect(texts).toContain("italic");

  const defs = await getExistingDefsFromAstTree(ast);
  console.log("\n==== DEFINITIONS ====\n", defs);

  expect(defs).toBeDefined();
  const exDef = defs.get("ex");
  expect(exDef).toBeDefined();
  expect(exDef?.url).toBe("https://example.com");
});
