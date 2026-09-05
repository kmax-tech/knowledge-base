import type { Config } from "../../core/config.js";
import {
  planAssignHandles,
  applyProposals,
  printReport,
} from "../../core/assign-handles.js";

/**
 * Propose (and with apply=true write) handles for every note that has none.
 * Frontmatter only — the DB is updated by the next sync.
 */
export async function assignHandlesCommand(
  config: Config,
  options: { apply?: boolean; verbose?: boolean } = {}
): Promise<void> {
  const { apply = false, verbose = false } = options;
  const report = await planAssignHandles(config.rootDirs, config.ignore);
  printReport(report, verbose);

  if (!apply) {
    console.log("\n(dry-run; re-run with --apply to write)");
    return;
  }
  const written = await applyProposals(report.proposals);
  console.log(`\n✍️  Wrote ${written} handle(s). Run sync to propagate.`);
}
