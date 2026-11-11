import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { longString, luauAvailable, luauRequired, root, runLuauCases } from "./luauRunner.js";

/**
 * Executa o plugin de verdade (o arquivo que vai para a pasta Plugins do Studio) com o Luau oficial, sobre um mock
 * do Studio (test/luau/studio.luau): o arquivo inteiro carrega, os handlers rodam e o laço de conexão conversa com
 * uma ponte falsa. O mock não tem física, interface de verdade nem as regras do motor: prova a lógica do plugin,
 * não a aparência no Studio. Precisa do binário `luau` (npm run luau:setup); sem ele é pulado (no CI é obrigatório).
 */
export function pluginScript(pluginSource?: string): string {
  const mock = readFileSync(join(root, "test", "luau", "roblox.luau"), "utf8");
  const studio = readFileSync(join(root, "test", "luau", "studio.luau"), "utf8");
  const plugin = pluginSource ?? readFileSync(join(root, "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
  const cases = readFileSync(join(root, "test", "luau", "pluginCases.luau"), "utf8");
  return [
    `local Mock = (function()\n${mock}\nend)()`,
    `local Studio = (function()\n${studio}\nreturn Studio\nend)()`,
    `local PLUGIN = ${longString(plugin)}`,
    cases,
  ].join("\n\n");
}

describe("plugin executado com o Luau", () => {
  it("o script de teste é montado com o mock, o plugin e os casos (sem precisar do binário)", () => {
    const script = pluginScript();
    expect(script).toContain("local PLUGIN = [");
    expect(script).toContain("Studio.load(");
    expect(script).toContain("RESULTADO");
  });

  const run = luauAvailable || luauRequired ? it : it.skip;
  run(`casos do plugin passam${luauAvailable ? "" : " (sem binário: rode npm run luau:setup)"}`, () => {
    const outcome = runLuauCases(pluginScript());
    expect(outcome.failures, outcome.output).toEqual([]);
    expect(outcome.passed).toBeGreaterThan(4);
    expect(outcome.failed).toBe(0);
  });
});
