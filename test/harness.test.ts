import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadHarness, wrapChecks } from "../src/harness.js";
import { HELP_TOPICS } from "../src/tools/help.js";

const root = join(import.meta.dirname, "..");
const plugin = readFileSync(join(root, "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
const harness = loadHarness();

function ctxMembers(source: string): Set<string> {
  const names = new Set<string>();
  for (const m of source.matchAll(/function ctx\.([a-zA-Z]+)\(/g)) names.add(m[1]);
  for (const m of source.matchAll(/\bctx\.([a-zA-Z]+)\s*=/g)) names.add(m[1]);
  return names;
}

function describedMembers(side: "servidor" | "cliente"): string[] {
  // A API do ctx é documentada em studio_help("playtest") (fora das descrições, para economizar tokens).
  const doc = HELP_TOPICS.playtest;
  const start = doc.indexOf(side === "servidor" ? "Servidor:" : "Cliente:");
  const end = side === "servidor" ? doc.indexOf("Cliente:") : doc.indexOf("Alvos:");
  return [...new Set([...doc.slice(start, end).matchAll(/ctx\.([a-zA-Z]+)/g)].map((m) => m[1]))];
}

describe("harness do playtest", () => {
  it("encerra o teste pelo servidor e usa o canal de relatório", () => {
    expect(harness.server).toContain("StudioTestService:EndTest(");
    expect(harness.server).toContain("OnServerEvent");
    expect(harness.client).toContain(":FireServer(");
    expect(harness.client).not.toContain("EndTest"); // EndTest só pode ser chamado no servidor
  });

  it("usa os mesmos nomes de instância que o plugin cria", () => {
    expect(plugin).toContain('local PLAYTEST_FOLDER = "__RAGB_Playtest"');
    for (const source of [harness.server, harness.client]) expect(source).toContain('"__RAGB_Playtest"');
    for (const name of ['"Args"', '"Report"']) {
      expect(plugin).toContain(name);
      expect(harness.server).toContain(name);
    }
    expect(plugin).toContain('"Checks"');
    expect(harness.server).toContain('FindFirstChild("Checks")');
    expect(plugin).toContain('"ClientChecks"');
    expect(harness.client).toContain('FindFirstChild("ClientChecks")');
  });

  it("todo ctx.* descrito na ferramenta existe no harness do lado certo", () => {
    const server = ctxMembers(harness.server);
    const client = ctxMembers(harness.client);
    // player/character/humanoid/gui são campos atribuídos; o restante são funções.
    for (const name of describedMembers("servidor")) expect(server, `servidor: ctx.${name}`).toContain(name);
    for (const name of describedMembers("cliente")) expect(client, `cliente: ctx.${name}`).toContain(name);
    expect(describedMembers("servidor").length).toBeGreaterThan(8);
    expect(describedMembers("cliente").length).toBeGreaterThan(6);
  });

  it("embrulha as verificações como módulo que devolve function(ctx)", () => {
    expect(wrapChecks('ctx.check("a", true)')).toBe('return function(ctx)\nctx.check("a", true)\nend\n');
  });
});
