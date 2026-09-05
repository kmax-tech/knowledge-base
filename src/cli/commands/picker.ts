import { spawn } from "child_process";
import type { Database } from "sqlite";

/** The one candidate query — mirrored by the Emacs picker; keep in sync
 * with docs/handle-standard.md ("Kandidaten-Query"). */
const CANDIDATE_SQL =
  "SELECT handle, title, path FROM markdown_files " +
  "WHERE handle IS NOT NULL AND path IS NOT NULL ORDER BY handle";

interface CandidateRow {
  handle: string;
  title: string | null;
  path: string;
}

/**
 * Fuzzy-pick a note handle and emit `[[handle]]` (stdout + clipboard).
 *
 * `--list` prints the raw tab-separated candidates instead — the machine
 * face for editors that bring their own completion UI.
 */
export async function pickCommand(
  db: Database,
  options: { list?: boolean } = {}
): Promise<void> {
  const rows = await db.all<CandidateRow[]>(CANDIDATE_SQL);
  const lines = rows.map((r) => `${r.handle}\t${r.title ?? ""}\t${r.path}`);

  if (options.list) {
    process.stdout.write(lines.join("\n") + "\n");
    return;
  }

  const picked = await runFzf(lines);
  if (!picked) return; // aborted — not an error
  const handle = picked.split("\t")[0]!;
  const ref = `[[${handle}]]`;
  process.stdout.write(ref + "\n");
  await toClipboard(ref);
  console.error(`📋 ${ref} copied to clipboard`);
}

function runFzf(lines: string[]): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const fzf = spawn(
      "fzf",
      [
        "--delimiter=\t",
        "--with-nth=1,2",
        "--nth=1,2",
        "--preview",
        "bat --color=always --style=plain {3} 2>/dev/null || cat {3}",
      ],
      { stdio: ["pipe", "pipe", "inherit"] }
    );
    let out = "";
    fzf.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
    fzf.on("error", (err) =>
      reject(new Error(`fzf not available: ${err.message}`))
    );
    fzf.on("close", (code) =>
      resolve(code === 0 ? out.trim() || null : null)
    );
    fzf.stdin.write(lines.join("\n"));
    fzf.stdin.end();
  });
}

function toClipboard(text: string): Promise<void> {
  return new Promise((resolve) => {
    const pb = spawn("pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
    pb.on("error", () => resolve()); // no clipboard: stdout already has it
    pb.on("close", () => resolve());
    pb.stdin.write(text);
    pb.stdin.end();
  });
}
