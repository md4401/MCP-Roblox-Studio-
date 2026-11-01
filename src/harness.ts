import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Pasta harness/ do repositório (scripts que o studio_run_playtest injeta no Play). */
export const HARNESS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "harness");

export interface PlaytestHarness {
  server: string;
  client: string;
  /** Módulo do teste automático (`explore`); o plugin só o cria quando o teste pede. */
  explore: string;
}

export function loadHarness(dir: string = HARNESS_DIR): PlaytestHarness {
  return {
    server: readFileSync(join(dir, "Runner.server.luau"), "utf8"),
    client: readFileSync(join(dir, "Reporter.client.luau"), "utf8"),
    explore: readFileSync(join(dir, "Explore.luau"), "utf8"),
  };
}

/**
 * Embrulha o corpo das verificações escrito pela IA num ModuleScript que devolve function(ctx).
 * O corpo começa na linha 2 do módulo.
 */
export function wrapChecks(body: string): string {
  return `return function(ctx)\n${body}\nend\n`;
}
