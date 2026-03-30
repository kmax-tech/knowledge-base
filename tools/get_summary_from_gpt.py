from dotenv import load_dotenv
from openai import OpenAI
from pypdf import PdfReader
import json
import os
import re
import requests
import socket
import sys
import tempfile
import tiktoken
import time
import yaml
import logging

load_dotenv()

client = OpenAI(api_key=os.getenv("GPT_KEY"))

# === CONFIG ===
# Replace with your actual OpenAI API key
model = "gpt-4o-2024-08-06"  # or "gpt-3.5-turbo"
# gpt-4o-mini-2024-07-18

DEFAULT_STORE_OF_FILES = "/Users/max/work/tmp"
REMARK_REFS_SOCKET = "/tmp/remark-refs.sock"


# === LOGGING SETUP ===
LOG_FILE = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "paper_summarizer.log"
)

logging.basicConfig(
    filename=LOG_FILE,
    level=logging.ERROR,
    format="%(asctime)s [%(levelname)s] %(message)s",
)


def reserve_id_from_server(title, title_short=None):
    """
    Request a unique ID and base header from the remark-refs socket server.
    Falls back to a random hex ID if the server is not running.
    """
    req = {"command": "reserve-id", "title": title}
    if title_short:
        req["titleShort"] = title_short

    try:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.connect(REMARK_REFS_SOCKET)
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
            return resp["id"], resp["header"]
        else:
            print(f"⚠️ Server error: {resp.get('error')}. Falling back to random ID.")
    except (ConnectionRefusedError, FileNotFoundError):
        print("⚠️ remark-refs server not running. Using random ID (run `npm run server` to enable).")
    except Exception as e:
        print(f"⚠️ Could not reach remark-refs server: {e}. Falling back to random ID.")

    # Fallback: prefixed ID so unregistered ones are easy to find later
    # e.g. grep for "unsynced-" in frontmatter to find notes needing registration
    import uuid
    fallback_id = f"unsynced-{uuid.uuid4().hex[:8]}"
    return fallback_id, None


def download_pdf(url):
    print(f"Downloading PDF from {url} ...")
    response = requests.get(url)
    response.raise_for_status()

    # Ensure the folder exists
    os.makedirs(DEFAULT_STORE_OF_FILES, exist_ok=True)

    # Create a unique temp file in your folder
    tmp_fd, tmp_path = tempfile.mkstemp(suffix=".pdf", dir=DEFAULT_STORE_OF_FILES)
    with os.fdopen(tmp_fd, "wb") as tmp_file:
        tmp_file.write(response.content)

    print(f"Downloaded to {tmp_path}")
    return tmp_path


def extract_text_from_pdf(path):
    with open(path, "rb") as f:
        reader = PdfReader(f)
        text = ""
        for page in reader.pages:
            page_text = page.extract_text()
            if page_text:
                text += page_text + "\n"
    return text


def num_tokens_from_text(text: str, model_name: str = "gpt-4o-2024-08-06") -> int:
    """Return number of tokens in a text string for a given model."""
    encoding = tiktoken.encoding_for_model(model_name)
    return len(encoding.encode(text))


def chunk_text(
    text: str, max_tokens: int = 12000, model_name: str = "gpt-4o-2024-08-06"
):
    """
    Split a long text into chunks that fit within token limits.
    max_tokens is per chunk — the function will return a list of text chunks.
    """
    encoding = tiktoken.encoding_for_model(model_name)
    tokens = encoding.encode(text)

    chunks = []
    for i in range(0, len(tokens), max_tokens):
        chunk = tokens[i : i + max_tokens]
        chunks.append(encoding.decode(chunk))

    return chunks


def summarize_large_text(text: str, model_name: str = "gpt-4o-2024-08-06"):
    """
    Automatically chunk long text and summarize each piece,
    then merge into a final overall summary.
    """
    total_tokens = num_tokens_from_text(text, model_name)
    print(f"Text has ~{total_tokens:,} tokens")

    SAFE_LIMIT = 120000  # a bit under the context max
    CHUNK_SIZE = 12000  # size of each sub-summary batch

    if total_tokens < SAFE_LIMIT:
        print("Text fits within model context, summarizing directly...")
        return get_summary(text)

    # Otherwise, split into chunks
    print("Text exceeds safe limit. Splitting into smaller chunks...")
    chunks = chunk_text(text, max_tokens=CHUNK_SIZE, model_name=model_name)

    partial_summaries = []
    for i, chunk in enumerate(chunks, 1):
        print(f"Summarizing chunk {i}/{len(chunks)} ({len(chunk)} chars)...")
        try:
            summary = get_summary(chunk)
            partial_summaries.append(f"### Part {i}\n{summary}\n")
            time.sleep(1)  # small pause to avoid rate limits
        except Exception as e:
            print(f"Error summarizing chunk {i}: {e}")
            continue

    # Combine all partial summaries into one consolidated summary
    print("Merging partial summaries into final overview...")
    merged_text = "\n".join(partial_summaries)

    # Ask GPT for one concise overall summary
    merge_prompt = f"""
    You are a scientific summarizer. You are given multiple section summaries from a paper.
    Please synthesize them into a single concise Markdown summary with:

    - 1-2 sentence overview
    - 3-6 key points (bullet list)

    Section Summaries:
    {merged_text}
    """

    response = client.chat.completions.create(
        model=model_name,
        messages=[
            {
                "role": "system",
                "content": "You synthesize summaries into final concise Markdown summaries.",
            },
            {"role": "user", "content": merge_prompt},
        ],
        temperature=0.3,
        max_tokens=500,
    )

    final_summary = (response.choices[0].message.content or "").strip()
    return final_summary


def get_summary(text):
    prompt = f"""You are an assistant that reads scientific papers and generates concise summaries in Markdown format.

        Task:  
        Summarize the scientific paper below with:

        - Summary: 1-2 sentence high-level overview  
        - Key Points: 3-6 bullet points highlighting the main contributions, methods, and findings

        Paper Content:  
        {text}

        Output Format (Markdown):  
        **Summary:**  
        *<Concise overview of the paper>*

        **Key Points:**  
        - ...
        - ...
        - ...
        - ...
        """

    response = client.chat.completions.create(
        model=model,
        messages=[
            {
                "role": "system",
                "content": "You summarize scientific papers in short markdown.",
            },
            {"role": "user", "content": prompt},
        ],
        temperature=0.3,
        max_tokens=500,
    )

    content = (response.choices[0].message.content or "").strip()

    return content


def clean_json_block(text):
    """
    Extract and return the raw JSON object from a text that may include
    markdown code fences or extra text.
    Example input:
        ```json
        { "a": 1 }
        ```
    Output:
        { "a": 1 }
    """
    # Find the first {...} block
    match = re.search(r"\{.*\}", text, re.DOTALL)
    if match:
        return match.group(0).strip()
    return text.strip()


def ask_metadata_from_gpt(text):
    """
    Extract structured metadata (title, authors, year, etc.) from the paper text.
    Returns a clean and normalized dictionary with guaranteed string values.
    """
    prompt = f"""
You are an assistant that extracts structured metadata from a scientific paper.
Return the information in JSON format with the following keys:

- first_author_lastname: lowercase ASCII letters only, no accents or spaces
- year: four-digit publication year
- title: full paper title (plain ASCII text)
- authors: full author list as a comma-separated string

Paper text (truncated for safety):
{text[:6000]}

Output only valid JSON, no explanation.
    """

    response = client.chat.completions.create(
        model=model,
        messages=[
            {
                "role": "system",
                "content": "You extract structured metadata from scientific papers.",
            },
            {"role": "user", "content": prompt},
        ],
        temperature=0,
        max_tokens=200,
    )

    content = (response.choices[0].message.content or "").strip()
    content_clean = clean_json_block(content)

    try:
        metadata = json.loads(content_clean)
    except json.JSONDecodeError:
        print("⚠️ Warning: Metadata not valid JSON. Falling back to defaults.")
        metadata = {}

    # === Normalize & fill defaults ===
    first_author = metadata.get("first_author_lastname", "unknown") or "unknown"
    year = metadata.get("year", "0000") or "0000"
    title = metadata.get("title", "Unknown Title") or "Unknown Title"
    authors = metadata.get("authors", "Unknown Author(s)") or "Unknown Author(s)"

    # Ensure correct data types
    first_author = str(first_author).lower()
    year = str(year)
    title = str(title)
    authors = str(authors)

    # Final cleaned metadata dictionary
    metadata_clean = {
        "first_author_lastname": first_author,
        "year": year,
        "title": title,
        "authors": authors,
    }

    return metadata_clean


def sanitize_filename(filename):
    filename = filename.lower()
    filename = filename.replace(" ", "-")
    filename = re.sub(r"[^a-z0-9\-]", "", filename)
    filename = re.sub(r"-+", "-", filename)
    filename = filename.strip("-")
    return filename


def extract_metadata(text):
    """
    Uses GPT to get metadata and constructs filename + YAML front matter.
    Requests a unique ID from the remark-refs server to avoid duplicates.
    """
    global FILE_NAME
    metadata = ask_metadata_from_gpt(text)

    # Sanitize title for filename
    title_slug = sanitize_filename(metadata["title"])
    first_author = metadata["first_author_lastname"]
    year_short = metadata["year"][-2:]  # last two digits

    FILE_NAME = f"{first_author}{year_short}-{title_slug}"
    filename = f"{FILE_NAME}.md"

    # Get unique ID (and base header) from remark-refs server
    ref_id, base_header = reserve_id_from_server(
        title=metadata["title"],
        title_short=f"{first_author}{year_short}",
    )

    # Build header: start from server base (if available), then overlay paper-specific fields
    header = {}
    if base_header:
        header.update(base_header)

    header.update({
        "file": f"{FILE_NAME}.pdf",
        "title": metadata["title"],
        "year": metadata["year"],
        "author(s)": metadata["authors"],
        "id": ref_id,
        "tags": base_header.get("tags", []) if base_header else [],
        "bibtex": "",
        "version": "1.0",
    })

    return filename, header


def rename_pdf_file(pdf_path):
    global FILE_NAME
    dir_path = os.path.dirname(pdf_path)
    new_pdf_name = f"{FILE_NAME}.pdf"
    new_pdf_path = os.path.join(dir_path, new_pdf_name)

    # Only rename if different filename (case-insensitive)
    current_pdf_name = os.path.basename(pdf_path)
    if current_pdf_name.lower() != new_pdf_name.lower():

        # if os.path.exists(target_pdf_path):
        #     # Avoid clobbering
        #     target_pdf_path = unique_path(args.outdir, filename_base, ".pdf")
        print(f"Renaming PDF from '{current_pdf_name}' to '{new_pdf_name}'")
        os.rename(pdf_path, new_pdf_path)
        return new_pdf_name
    else:
        print("PDF filename matches the target name; no rename needed.")
        return current_pdf_name


def main():

    if len(sys.argv) != 2:
        print("Usage: python script.py /path/to/paper.pdf OR URL")
        sys.exit(1)
    input_path_or_url = sys.argv[1]

    # If input looks like a URL, download it first
    if input_path_or_url.startswith("http://") or input_path_or_url.startswith(
        "https://"
    ):
        pdf_path = download_pdf(input_path_or_url)
    else:
        pdf_path = input_path_or_url

    if not os.path.isfile(pdf_path):
        print(f"File not found: {pdf_path}")
        sys.exit(1)

    print("Extracting text from PDF...")
    text = extract_text_from_pdf(pdf_path)

    print("Generating summary with ChatGPT...")
    summary = summarize_large_text(text, model_name=model)

    filename, header = extract_metadata(text)
    pdf_dir = os.path.dirname(pdf_path)
    summary_path = os.path.join(pdf_dir, filename)

    print(f"Saving summary to {summary_path}...")

    # Rename the original PDF file based on extracted metadata
    pdf_name = rename_pdf_file(pdf_path)
    header["file"] = pdf_name  # update file field to match actual name

    with open(summary_path, "w", encoding="utf-8") as f:
        f.write("---\n")
        yaml.dump(header, f, sort_keys=False)
        f.write("---\n\n")
        f.write(summary)
        f.write("\n\n---\n# Notes:\n\n")

    print("Done.")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        logging.exception("Unhandled exception occurred:")
        print(f"❌ Error: {e}")
        print(f"Check the log file for details: {LOG_FILE}")
        sys.exit(1)
