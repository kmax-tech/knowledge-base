import re
import uuid
import yaml
from pathlib import Path

def extract_metadata_to_yaml(md_path, default_tags=None, version="1.0", show_only=False):
    """
    Converts or updates YAML front matter in a Markdown file.
    Robustly extracts **Key:** value pairs even if there are no blank lines or other markdown after.
    Updates existing YAML if present.
    """
    md_path = Path(md_path)
    default_tags = default_tags or []
    text = md_path.read_text(encoding="utf-8")

    # Check for an existing YAML header
    yaml_match = re.match(r"^---\n(.*?)\n---\s*\n?", text, re.DOTALL)
    if yaml_match:
        yaml_text = yaml_match.group(1)
        rest = text[yaml_match.end():]
        metadata = yaml.safe_load(yaml_text) or {}
    else:
        # Find all **Key:** Value pairs from the top part of the file
        metadata = {}
        lines = text.splitlines()
        match_list = []
        rest_start = 0

        # Collect lines that look like "**Key:** value"
        for i, line in enumerate(lines):
            match = re.match(r"^\s*\*\*(.+?)\*\*\s*(.+)", line)
            if match:
                match_list.append(match)
            # elif not line.strip():  # allow small gaps
            #     continue
            else:
                rest_start = i
                break

        # Extract key-value pairs
        for match in match_list:
            key = match.group(1).strip().lower()
            val = match.group(2).strip()

            # 🔹 Normalize specific keys
            if key in ("author(s)", "authors"):
                key = "author"

            metadata[key] = val

        # Remaining text after metadata
        rest = "\n".join(lines[rest_start:])

    # Add or update automatic fields
    metadata.setdefault("id", uuid.uuid4().hex[:8])
    metadata.setdefault("tags", default_tags)
    metadata.setdefault("bibtex", "")
    metadata["version"] = version

    # Build YAML front matter
    yaml_header = yaml.safe_dump(metadata, sort_keys=False, allow_unicode=True).strip()
    new_content = f"---\n{yaml_header}\n---\n\n{rest.strip()}\n"

    if show_only:
        print(f"---\n{yaml_header}\n---")
    else:
        md_path.write_text(new_content, encoding="utf-8")

    return metadata

# Example usage:

# ➤ To update in place
# extract_metadata_to_yaml("example.md", default_tags=["AI", "argumentation"])

if __name__ == "__main__":
    extract_metadata_to_yaml("/Users/max/work/projects/fang25-progressive-document-level-text-simplification-via-large-language-models.md",show_only=True)