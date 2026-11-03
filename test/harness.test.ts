import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HARNESS_OPS } from "../src/play.js";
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

  it("linha do tempo, ações do jogador e exploração usam os mesmos nomes no plugin, no servidor e no harness", () => {
    // O servidor MCP lê estes campos do resultado do playtest (startedWall e timeline cruzam com a hora dos prints).
    for (const field of ["startedWall = startedWall", "timeline = timeline", "explore = extra.explore"]) expect(harness.server).toContain(field);
    expect(harness.server).toContain("DateTime.now().UnixTimestampMillis");
    // RemoteEvent Act: o plugin cria, o servidor dispara, o cliente escuta e responde pelo canal Report.
    expect(plugin).toContain('actEvent.Name = "Act"');
    expect(harness.server).toContain('shared:FindFirstChild("Act")');
    expect(harness.client).toContain('shared:FindFirstChild("Act")');
    expect(harness.server).toContain('kind == "act"');
    expect(harness.client).toContain('send("act"');
    // O tratador de ações existe mesmo sem ClientChecks (vem antes do return antecipado).
    expect(harness.client.indexOf("actEvent.OnClientEvent")).toBeGreaterThan(-1);
    expect(harness.client.indexOf("actEvent.OnClientEvent")).toBeLessThan(harness.client.indexOf("if not clientChecks then"));
    // Toda ação pedida pelo servidor existe no cliente.
    const asked = new Set(
      [...(harness.server + harness.explore).matchAll(/ctx\.act\("([a-z]+)"/g)].map((m) => m[1]),
    );
    for (const op of ["prompt", "camera", "activate"]) asked.add(op);
    for (const op of asked) expect(harness.client, `ação ${op}`).toMatch(new RegExp(`function actions\\.${op}\\(`));
    // Módulo Explore: o plugin cria só quando o teste pede; o servidor carrega pelo mesmo nome.
    expect(plugin).toContain('newScript("ModuleScript", "Explore"');
    expect(harness.server).toContain('script.Parent:FindFirstChild("Explore")');
    expect(harness.explore).toContain("return function(ctx)");
  });

  it("o módulo Explore só usa ctx.* que existem no servidor do playtest", () => {
    const server = ctxMembers(harness.server);
    const used = [...new Set([...harness.explore.matchAll(/\bctx\.([a-zA-Z]+)/g)].map((m) => m[1]))];
    expect(used.length).toBeGreaterThan(8);
    for (const name of used) expect(server, `Explore usa ctx.${name}`).toContain(name);
    // Tags que a exploração procura = tags que os kits e templates realmente usam.
    for (const tag of ["Checkpoint", "ObjetivoMissao", "PontoDeVenda", "Coletavel", "Recurso", "OvoPet", "NPCDialogo", "SpawnRoubo", "Inimigo"]) {
      expect(harness.explore, tag).toContain(tag);
    }
  });


  it("studio_play: os passos do servidor MCP, o Runner, o Reporter, as rotas e os argumentos do plugin combinam", () => {
    // Todo passo que o servidor envia (HARNESS_OPS) tem um tratador em ops.<nome> no Runner.
    for (const op of HARNESS_OPS) expect(harness.server, `Runner ops.${op}`).toMatch(new RegExp(`ops\\.${op} = function`));
    // O Runner só pede ao cliente ações que existem no Reporter (andar, câmera, estado…).
    const asked = new Set([...harness.server.matchAll(/ctx\.act\("([a-z]+)"/g)].map((m) => m[1]));
    for (const op of ["walk", "move", "turn", "pitch", "look", "state"]) asked.add(op);
    for (const op of asked) expect(harness.client, `ação ${op}`).toMatch(new RegExp(`function actions\\.${op}\\(`));
    // Rotas da ponte e argumentos entregues pelo plugin.
    expect(harness.server).toContain('"http://127.0.0.1:%d/play"');
    for (const route of ["/hello", "/poll", "/result"]) expect(harness.server, route).toContain(`"${route}"`);
    for (const key of ["interactive", "token", "port", "idleSeconds"]) {
      expect(plugin, `plugin: ${key}`).toContain(`${key} = `);
      expect(harness.server, `Runner: args.${key}`).toContain(`args.${key}`);
    }
    // O Play precisa de HttpService ligado: o plugin liga antes e restaura depois.
    expect(plugin).toContain("HttpEnabled");
    // ctx.walk/turn/look/move documentados no playtest existem.
    const server = ctxMembers(harness.server);
    for (const name of ["walk", "turn", "look", "move"]) expect(server, `ctx.${name}`).toContain(name);
    expect(HELP_TOPICS.play).toContain("studio_play");
  });

  it("embrulha as verificações como módulo que devolve function(ctx)", () => {
    expect(wrapChecks('ctx.check("a", true)')).toBe('return function(ctx)\nctx.check("a", true)\nend\n');
  });
});
