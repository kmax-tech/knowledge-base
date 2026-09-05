// assign-handles: two-tier derivation, collision resolution instead of
// skip, generic-stem denylist, determinism, idempotency.
import fs from "fs/promises";
import path from "path";
import { beforeEach, test, expect } from "vitest";
import { planAssignHandles, applyProposals } from "../src/core/assign-handles.js";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = path.resolve("tests/tmp/assign-handles");
  await fs.rm(tmpDir, { recursive: true, force: true });
  await fs.mkdir(tmpDir, { recursive: true });
});

async function write(rel: string, content = "body\n"): Promise<string> {
  const filePath = path.join(tmpDir, rel);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, "utf8");
  return filePath;
}

function handles(report: Awaited<ReturnType<typeof planAssignHandles>>) {
  return Object.fromEntries(
    report.proposals.map((p) => [path.relative(tmpDir, p.path), p.handle])
  );
}

test("cite-key stems collapse to authorYY; chapters get -chNN", async () => {
  await write("lenz09-soziologie-der-zweierbeziehung-eine-einfuehrung.md");
  await write("lenz09-soziologie-der-zweierbeziehung-ch02-verlaufsphasen.md");
  const report = await planAssignHandles([tmpDir], []);
  const h = handles(report);
  expect(h["lenz09-soziologie-der-zweierbeziehung-eine-einfuehrung.md"]).toBe("lenz09");
  expect(h["lenz09-soziologie-der-zweierbeziehung-ch02-verlaufsphasen.md"]).toBe("lenz09-ch02");
});

test("second non-chapter note on the same authorYY escalates with a rest token", async () => {
  await write("walton15-classification-of-fallacies.md");
  await write("walton15-kritik-und-antwort.md");
  const report = await planAssignHandles([tmpDir], []);
  const h = handles(report);
  // path-sorted: classification comes first and takes the base
  expect(h["walton15-classification-of-fallacies.md"]).toBe("walton15");
  expect(h["walton15-kritik-und-antwort.md"]).toBe("walton15-kritik");
});

test("sprint/week numbering is NOT mistaken for a cite-key", async () => {
  await write("sprint-05-planning.md");
  await write("week12-review.md"); // week12 DOES match ^[a-z]+\d\d — accepted shape
  const report = await planAssignHandles([tmpDir], []);
  const h = handles(report);
  expect(h["sprint-05-planning.md"]).toBe("sprint-05-planning");
  expect(h["week12-review.md"]).toBe("week12");
});

test("generic stems carry the parentdir", async () => {
  await write("proj-a/README.md");
  await write("proj-a/00-index.md");
  const report = await planAssignHandles([tmpDir], []);
  const h = handles(report);
  expect(h["proj-a/README.md"]).toBe("proj-a-readme");
  expect(h["proj-a/00-index.md"]).toBe("proj-a-index");
});

test("slug collision resolves via parentdir prefix, then numeric suffix", async () => {
  await write("a/exercise2.md");
  await write("b/exercise2.md");
  await write("c/exercise2.md");
  // taken by an existing note:
  await write("existing.md", `---\nhandle: exercise2\n---\n\nbody\n`);
  const report = await planAssignHandles([tmpDir], []);
  const h = handles(report);
  expect(h["a/exercise2.md"]).toBe("a-exercise2");
  expect(h["b/exercise2.md"]).toBe("b-exercise2");
  expect(h["c/exercise2.md"]).toBe("c-exercise2");
  expect(report.unresolved).toHaveLength(0);
});

test("two plans propose identically (determinism)", async () => {
  await write("walton15-a.md");
  await write("walton15-b.md");
  await write("z/exercise2.md");
  const first = await planAssignHandles([tmpDir], []);
  const second = await planAssignHandles([tmpDir], []);
  expect(second.proposals).toEqual(first.proposals);
});

test("embedded git repos are foreign territory and never walked", async () => {
  await write("vendored/README.md");
  await fs.mkdir(path.join(tmpDir, "vendored/.git"), { recursive: true });
  await write("own/note.md");
  const report = await planAssignHandles([tmpDir], []);
  const paths = report.proposals.map((p) => path.relative(tmpDir, p.path));
  expect(paths).toEqual(["own/note.md"]);
});

test("apply writes frontmatter and a re-plan proposes nothing (idempotency)", async () => {
  const file = await write("umlaut-über-note.md", "# Body\n");
  const report = await planAssignHandles([tmpDir], []);
  expect(report.proposals).toHaveLength(1);
  await applyProposals(report.proposals);

  const text = await fs.readFile(file, "utf8");
  expect(text).toContain('handle: "umlaut-ueber-note"');
  expect(text).toContain("# Body");

  const again = await planAssignHandles([tmpDir], []);
  expect(again.proposals).toHaveLength(0);
});
