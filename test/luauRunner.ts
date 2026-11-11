import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Roda scripts com o Luau oficial (fora do Studio). O binário vem de `npm run luau:setup` (.cache/luau) ou de
 * LUAU_BIN. Sem o binário os testes que dependem dele são pulados; com LUAU_REQUIRED=1 (o CI usa) eles falham.
 */
export const root = join(import.meta.dirname, "..");
export const luauBinary =
  process.env.LUAU_BIN ?? join(root, ".cache", "luau", "build", process.platform === "win32" ? "luau.exe" : "luau");
export const luauAvailable = existsSync(luauBinary);
export const luauRequired = process.env.LUAU_REQUIRED === "1";

/** Texto Luau entre colchetes longos, com um nível de "=" que não aparece no texto. */
export function longString(text: string): string {
  let level = 0;
  while (text.includes(`]${"=".repeat(level)}]`)) level += 1;
  const eq = "=".repeat(level);
  return `[${eq}[\n${text}]${eq}]`;
}

export interface LuauOutcome {
  output: string;
  /** Linhas "falhou <caso>: <motivo>". */
  failures: string[];
  passed: number;
  failed: number;
}

/** Executa o script e lê o resultado no formato dos casos ("ok ...", "falhou ...", "RESULTADO <ok> <falhas>"). */
export function runLuauCases(script: string): LuauOutcome {
  if (!luauAvailable) throw new Error(`LUAU_REQUIRED=1, mas o binário luau não existe em ${luauBinary}`);
  const dir = mkdtempSync(join(tmpdir(), "ragb-luau-"));
  try {
    const file = join(dir, "casos.luau");
    writeFileSync(file, script);
    let output: string;
    try {
      output = execFileSync(luauBinary, [file], { encoding: "utf8", timeout: 60_000 });
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message: string };
      throw new Error(`o luau falhou:\n${e.stdout ?? ""}\n${e.stderr ?? e.message}`);
    }
    const failures = output.split("\n").filter((l) => l.startsWith("falhou "));
    const result = /RESULTADO (\d+) (\d+)/.exec(output);
    if (!result) throw new Error(`o script não imprimiu RESULTADO:\n${output}`);
    return { output, failures, passed: Number(result[1]), failed: Number(result[2]) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
