import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { FlowRegistry } from "../src/index.ts";

/** Registro con los flujos reales del repositorio. */
export function repoFlows(): FlowRegistry {
  const dir = join(import.meta.dirname, "../../../flows");
  const defs = readdirSync(dir)
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => parse(readFileSync(join(dir, f), "utf8")));
  return new FlowRegistry(defs);
}
