// Compila flows/*.yaml a apps/bot/src/flows.generated.json, validando cada flujo y los saltos entre flujos.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { FlowRegistry } from "../packages/flow-runtime/src/index.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "flows");
const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort();

const defs: unknown[] = [];
for (const f of files) {
  try {
    defs.push(parse(readFileSync(join(dir, f), "utf8")));
  } catch (e) {
    console.error(`flows/${f}: YAML inválido\n${(e as Error).message}`);
    process.exit(1);
  }
}

let registry: FlowRegistry;
try {
  registry = new FlowRegistry(defs);
} catch (e) {
  console.error(`Flujos inválidos:\n${(e as Error).message}`);
  process.exit(1);
}

const out = join(root, "apps/bot/src/flows.generated.json");
writeFileSync(out, JSON.stringify(registry.all(), null, 2) + "\n");
console.log(`${registry.all().length} flujos compilados en apps/bot/src/flows.generated.json`);
