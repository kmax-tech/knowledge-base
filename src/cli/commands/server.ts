import net from "net";
import fs from "fs";
import path from "path";
import type { Database } from "sqlite";
import { loadConfig } from "../../core/config.js";
import { getDbConnection, closeDb, initDb } from "../../core/db.js";
import {
  createMarkdownFile,
  createMarkdownFileRegisterIdOnly,
  reserveId,
} from "../../core/create-markdown.js";
import { scanAndStoreMarkdownIds } from "../../index/markdown-index.js";

interface CreateRequest {
  command: "create" | "create-id";
  title: string;
  titleShort?: string;
  dir?: string;
}

interface ReserveIdRequest {
  command: "reserve-id";
  title: string;
  titleShort?: string;
}

type Request = CreateRequest | ReserveIdRequest;

interface CreateResponse {
  ok: true;
  id: string;
  content: string;
}

interface ReserveIdResponse {
  ok: true;
  id: string;
  header: Record<string, unknown>;
}

interface ErrorResponse {
  ok: false;
  error: string;
}

type Response = CreateResponse | ReserveIdResponse | ErrorResponse;

async function handleRequest(
  db: Database,
  rootDir: string,
  req: Request
): Promise<Response> {
  switch (req.command) {
    case "create": {
      const outDir = req.dir || path.join(rootDir, "notes");
      const { id, content } = await createMarkdownFile(
        db,
        outDir,
        req.title,
        req.titleShort,
        undefined,
        { stdout: false }
      );
      return { ok: true, id, content };
    }
    case "create-id": {
      const outDir = req.dir || path.join(rootDir, "notes");
      const { id, content } = await createMarkdownFileRegisterIdOnly(
        db,
        outDir,
        req.title,
        req.titleShort,
        undefined,
        { stdout: false }
      );
      return { ok: true, id, content };
    }
    case "reserve-id": {
      const { id, header } = await reserveId(
        db,
        req.title,
        req.titleShort
      );
      return { ok: true, id, header };
    }
    default:
      return { ok: false, error: `Unknown command: ${(req as any).command}` };
  }
}

export async function serverCommand(socketPath?: string) {
  const config = await loadConfig();

  // Check if DB file exists before opening (opening creates it)
  const isNewDb = !fs.existsSync(config.dbPath);

  const db = await getDbConnection(config.dbPath);
  await initDb(db);

  // Index existing markdown files on first run
  if (isNewDb) {
    console.log("No existing database found. Indexing markdown files...");
    await scanAndStoreMarkdownIds(config.rootDir, db, config.ignore);
  }

  const sock = socketPath || "/tmp/remark-refs.sock";

  // Remove stale socket file
  try {
    fs.unlinkSync(sock);
  } catch {}

  const server = net.createServer((conn) => {
    let data = "";
    conn.on("data", (chunk) => {
      data += chunk.toString();
    });
    conn.on("end", async () => {
      let response: Response;
      try {
        const req: Request = JSON.parse(data);
        if (!req.command || !req.title) {
          response = { ok: false, error: "Missing 'command' or 'title'" };
        } else {
          response = await handleRequest(db, config.rootDir, req);
        }
      } catch (err: any) {
        response = { ok: false, error: err.message || String(err) };
      }
      conn.write(JSON.stringify(response));
      conn.end();
    });
  });

  server.listen(sock, () => {
    console.log(`Listening on ${sock}`);
  });

  const shutdown = async () => {
    server.close();
    try {
      fs.unlinkSync(sock);
    } catch {}
    await closeDb();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
