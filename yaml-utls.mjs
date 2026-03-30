import yaml from "js-yaml";

/**
 * Extract YAML frontmatter from a Markdown string.
 * @param {string} markdownText
 * @returns {{ yaml: object|null, content: string, rawHeader: string|null }}
 */
export function extractYamlHeader(markdownText) {
  const yamlPattern = /^---\n([\s\S]*?)\n---\n?/;
  const match = markdownText.match(yamlPattern);

  if (match) {
    try {
      const parsedYaml = yaml.load(match[1]);
      const content = markdownText.slice(match[0].length);
      return {
        yaml: parsedYaml || {},
        content,
        rawHeader: match[1]
      };
    } catch (err) {
      console.warn("⚠️ Failed to parse YAML header:", err.message);
      return { yaml: null, content: markdownText, rawHeader: match[1] };
    }
  }

  // No YAML header found
  return { yaml: null, content: markdownText, rawHeader: null };
}

/**
 * Get the value of a specific key from YAML frontmatter.
 * Returns `null` if the header or key doesn't exist.
 * @param {string} markdownText
 * @param {string} key
 * @returns {any|null}
 */
export function getYamlValue(markdownText, key) {
  const { yaml: existingYaml } = extractYamlHeader(markdownText);
  return existingYaml && key in existingYaml ? existingYaml[key] : null;
}

/**
 * Update or add keys in YAML frontmatter.
 * If no header exists, one is created automatically.
 * @param {string} markdownText
 * @param {object} updates - Key/value pairs to set in YAML header.
 * @param {object} [options]
 * @param {boolean} [options.createIfMissing=true] - Whether to add a new YAML block if missing.
 * @returns {string} Updated Markdown string
 */
export function updateYamlHeader(markdownText, updates, options = {}) {
  const { createIfMissing = true } = options;
  const { yaml: existingYaml, content } = extractYamlHeader(markdownText);

  // Merge or create YAML
  const newYaml = { ...(existingYaml || {}), ...updates };

  // If YAML didn't exist and we shouldn't create, return untouched
  if (!existingYaml && !createIfMissing) return markdownText;

  const newHeader = `---\n${yaml.dump(newYaml, { lineWidth: 1000 })}---\n\n`;
  return newHeader + content.trimStart() + "\n";
}



import fs from "fs/promises";
// import { extractYamlHeader, getYamlValue, updateYamlHeader } from "./update-links.mjs"; // if used in other file

// Load the file
const md = await fs.readFile("example.md", "utf8");

// 🧠 Read existing metadata
const id = getYamlValue(md, "id");
console.log("📄 Document ID:", id);  // → "doc-001"

// 🧩 Extract full YAML
const { yaml: header } = extractYamlHeader(md);
console.log("🧾 Full YAML header:", header);

// ✏️ Update metadata
const updatedMd = updateYamlHeader(md, {
  id: "doc-002",
  lastModified: new Date().toISOString(),
  tags: [...(header.tags || []), "updated"]
});

// 💾 Write updated Markdown file
await fs.writeFile("example-updated.md", updatedMd, "utf8");
console.log("✅ Markdown file updated with new YAML header.");
