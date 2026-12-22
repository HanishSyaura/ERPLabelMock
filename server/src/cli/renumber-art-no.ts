import { loadConfig } from "../config/env";
import { createPrisma } from "../lib/prisma";
import { renumberLabels } from "../modules/bom/art-no";

/**
 * Labels made before Art No = Part Code = <customer code>-<running number> get
 * their new code. Shows what would change; `--apply` changes it (all or nothing).
 */
const config = loadConfig();
const db = createPrisma(config.DATABASE_URL, 2);
const apply = process.argv.includes("--apply");

async function main() {
  const r = await renumberLabels(db, new Date(), apply);
  for (const c of r.changed) console.log(`${c.from} / ${c.partFrom ?? "no part"} -> ${c.to}  ${c.label}`);
  if (r.skipped.length) console.log("\nNot renumbered (customer missing or not in the Customer Master):");
  for (const s of r.skipped) console.log(`${s.artNo} / ${s.partCode ?? "no part"}  ${s.label}  [${s.customer ?? "no customer"}]`);
  console.log(`\n${r.changed.length} ${apply ? "renumbered" : "would be renumbered (nothing changed yet, add --apply)"}, ${r.skipped.length} kept.`);
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
