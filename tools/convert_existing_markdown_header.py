import json
import re
import socket
import uuid
import yaml
from pathlib import Path

NOTEWEAVE_SOCKET = "/tmp/noteweave.sock"


def reserve_id_from_server(title, title_short=None):
    """
    Request a unique ID and base header from the noteweave socket server.
    Falls back to a prefixed random ID if the server is not running.
    """
    req = {"command": "reserve-id", "title": title}
    if title_short:
        req["titleShort"] = title_short

    try:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.connect(NOTEWEAVE_SOCKET)
        sock.sendall(json.dumps(req).encode())
        sock.shutdown(socket.SHUT_WR)

        data = b""
        while True:
            chunk = sock.recv(4096)
            if not chunk:
                break
            data += chunk
        sock.close()

        resp = json.loads(data.decode())
        if resp.get("ok"):
            return resp["id"], resp.get("header", {})
        else:
            print(f"⚠️ Server error: {resp.get('error')}. Falling back to random ID.")
    except (ConnectionRefusedError, FileNotFoundError):
        print("⚠️ noteweave server not running. Using random ID (run `npm run server` to enable).")
    except Exception as e:
        print(f"⚠️ Could not reach noteweave server: {e}. Falling back to random ID.")

    return f"unsynced-{uuid.uuid4().hex[:8]}", {}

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
            key = match.group(1).strip().rstrip(":").strip().lower()
            val = match.group(2).strip()

            # 🔹 Normalize specific keys
            if key in ("author(s)", "authors"):
                key = "author"

            metadata[key] = val

        # Remaining text after metadata
        rest = "\n".join(lines[rest_start:])

    # Extract title from first heading if not in metadata
    if "title" not in metadata:
        heading_match = re.search(r"^#\s+(.+)", rest, re.MULTILINE)
        if heading_match:
            metadata["title"] = heading_match.group(1).strip()

    # Get base header from server if no ID exists yet
    if "id" not in metadata:
        title = metadata.get("title", md_path.stem)
        title_short = metadata.get("title_short")
        ref_id, base_header = reserve_id_from_server(title, title_short)
        # Server header provides defaults, file-extracted metadata takes priority
        merged = {**base_header, **metadata}
        merged["id"] = ref_id
        metadata = merged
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