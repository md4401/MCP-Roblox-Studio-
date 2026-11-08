import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StudioLink, WindowInfo } from "../src/bridge/link.js";
import { PROTOCOL_VERSION } from "../src/bridge/protocol.js";
import { StudioBridge } from "../src/bridge/server.js";
import { GameRegistry, projectNotes, syncSessionIdentity } from "../src/project/registry.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { FakePlugin } from "./fakePlugin.js";

const window = (placeName: string, placeId = 0): WindowInfo => ({
  windowId: placeName,
  sessionId: "s",
  placeName,
  placeId,
  connectedAt: "2026-01-01T00:00:00Z",
});

/** O mínimo de StudioLink que os avisos do projeto usam (rótulo e alvo). */
const fakeLink = () => ({ label: "x", target: {} }) as unknown as StudioLink;

describe("lista de jogos e trava entre sessões", () => {
  let dir: string;
  let home: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ragb-reg-"));
    home = join(dir, "home");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("guarda os jogos, o mais recente primeiro, e acha por nome, pasta ou lugar", async () => {
    const registry = new GameRegistry(home);
    await registry.upsert({ dir: join(dir, "obby"), name: "Obby do Rafa", genre: "obby", place: { placeId: 10, placeName: "Obby" } });
    await registry.upsert({ dir: join(dir, "tycoon"), name: "Tycoon", place: { placeName: "Tycoon.rbxl" } });
    expect((await registry.list()).map((g) => g.name)).toEqual(["Tycoon", "Obby do Rafa"]);
    await registry.upsert({ dir: join(dir, "obby"), name: "Obby do Rafa" }); // reabriu: volta ao topo e mantém o lugar
    const games = await registry.list();
    expect(games.map((g) => g.name)).toEqual(["Obby do Rafa", "Tycoon"]);
    expect(games[0].place).toEqual({ placeId: 10, placeName: "Obby" });
    expect((await registry.find("obby do rafa"))?.dir).toBe(join(dir, "obby"));
    expect((await registry.find("tyc"))?.name).toBe("Tycoon");
    expect((await registry.find(join(dir, "tycoon")))?.name).toBe("Tycoon");
    expect((await registry.byPlace({ placeId: 10 })).map((g) => g.name)).toEqual(["Obby do Rafa"]);
    expect((await registry.byPlace({ placeName: "tycoon.rbxl" })).map((g) => g.name)).toEqual(["Tycoon"]);
  });

  it("duas sessões gravando no mesmo projeto ao mesmo tempo não perdem tarefas", async () => {
    const a = new ProjectStore(dir);
    const b = new ProjectStore(dir);
    await a.init({ name: "Jogo", genre: "obby", pitch: "x" });
    await Promise.all(
      Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).createTask({ title: `tarefa ${i}`, role: "programmer" })),
    );
    const tasks = await a.listTasks();
    expect(tasks).toHaveLength(12);
    expect(new Set(tasks.map((t) => t.id)).size).toBe(12);
    expect(existsSync(join(dir, ".roblox-ai", ".lock"))).toBe(false);
  });
});

describe("projeto ligado ao lugar do Studio", () => {
  let dir: string;
  let home: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ragb-link-"));
    home = join(dir, "home");
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("liga sozinho na primeira conexão, depois avisa lugar diferente", async () => {
    const store = new ProjectStore(join(dir, "obby"));
    await store.init({ name: "Obby do Rafa", genre: "obby", pitch: "x" });
    const link = fakeLink();
    const registry = new GameRegistry(home);
    const first = await projectNotes(store, link, window("Obby", 10), registry);
    expect(first).toMatch(/Liguei o projeto "Obby do Rafa" ao lugar "Obby" \(placeId 10\)/);
    expect((await store.load()).studio).toMatchObject({ placeId: 10, placeName: "Obby" });
    expect(link.target.place).toEqual({ placeId: 10, placeName: "Obby" });
    expect(await projectNotes(store, link, window("Obby", 10), registry)).toBeUndefined();
    expect(await projectNotes(store, link, window("Tycoon", 20), registry)).toMatch(/o Studio está no lugar "Tycoon".*é do lugar "Obby"/);
    expect(await store.getContext()).toContain(`Lugar do Studio: Obby (placeId 10) · pasta ${join(dir, "obby")}`);
  });

  it("pasta sem projeto, mas o lugar é de um jogo conhecido: diz qual e onde", async () => {
    const registry = new GameRegistry(home);
    const obby = new ProjectStore(join(dir, "obby"));
    await obby.init({ name: "Obby do Rafa", genre: "obby", pitch: "x" });
    await registry.upsert({ dir: obby.root, name: "Obby do Rafa", place: { placeId: 10 } });
    const empty = new ProjectStore(join(dir, "errada"));
    const note = await projectNotes(empty, fakeLink(), window("Obby", 10), registry);
    expect(note).toContain(`é do jogo "Obby do Rafa" em ${obby.root}: use project_games open "Obby do Rafa"`);
  });

  it("o rótulo da sessão e o lugar vêm do projeto", async () => {
    const store = new ProjectStore(dir);
    await store.init({ name: "Tycoon", genre: "tycoon", pitch: "x" });
    await store.linkStudio({ placeName: "Tycoon.rbxl" });
    const link = fakeLink();
    await syncSessionIdentity(store, link);
    expect(link.label).toBe("Tycoon");
    expect(link.target.place).toEqual({ placeId: undefined, gameId: undefined, placeName: "Tycoon.rbxl" });
  });
});

describe("project_games", () => {
  let dir: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;

  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError === true, text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
  };

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ragb-games-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(join(dir, "obby")), { captureScreen: async () => "AAA=" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
  });

  afterEach(async () => {
    await plugin?.stop();
    plugin = null;
    await client.close();
    await bridge.stop();
    await rm(dir, { recursive: true, force: true });
  });

  it("list, link, open e unlink; ao trocar de jogo, os arquivos vão para a pasta nova", async () => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      status: () => ({}),
      screenshot_check: () => ({ allowed: false }),
      run_playtest: () => ({ ok: true, durationSeconds: 2, checks: [], errors: [], output: [] }),
    });
    await plugin.hello({ placeName: "Obby", placeId: 10, windowId: "A", protocolVersion: PROTOCOL_VERSION });
    plugin.start();

    expect((await call("project_init", { name: "Obby do Rafa", genre: "obby", pitch: "x" })).isError).toBe(false);
    expect(bridge.label).toBe("Obby do Rafa");
    const linked = await call("project_games", { action: "link" });
    expect(linked.text).toBe('Projeto "Obby do Rafa" ligado ao lugar "Obby" (placeId 10).');
    expect(bridge.target.place).toEqual({ placeId: 10, gameId: undefined, placeName: "Obby" });

    // Outro jogo em outra pasta (criado por "outra sessão").
    const tycoon = new ProjectStore(join(dir, "tycoon"));
    await tycoon.init({ name: "Tycoon", genre: "tycoon", pitch: "y" });
    const opened = await call("project_games", { action: "open", project: join(dir, "tycoon") });
    expect(opened.text).toContain(`Esta sessão agora usa o jogo "Tycoon" em ${join(dir, "tycoon")}`);
    expect(bridge.label).toBe("Tycoon");
    expect(bridge.target.place).toBeUndefined();
    const status = JSON.parse((await call("studio_status", {})).text);
    expect(status.project).toMatch(/Liguei o projeto "Tycoon" ao lugar "Obby"/); // projeto sem lugar: liga à janela em uso
    await call("project_games", { action: "unlink" });
    await call("studio_run_playtest", { save: "loja", durationSeconds: 2 });
    expect(existsSync(join(dir, "tycoon", ".roblox-ai", "tests", "loja.json"))).toBe(true);

    const list = await call("project_games", { action: "list" });
    expect(list.text).toMatch(/- Tycoon \(tycoon\) — .*tycoon · sem lugar ligado .*← esta sessão/);
    expect(list.text).toMatch(/- Obby do Rafa \(obby\) — .*obby · lugar "Obby" \(placeId 10\)/);

    const back = await call("project_games", { action: "open", project: "obby do rafa" });
    expect(back.text).toContain('"Obby do Rafa"');
    expect(bridge.target.place).toEqual({ placeId: 10, gameId: undefined, placeName: "Obby" });
    expect((await call("project_games", { action: "open", project: "nao existe" })).isError).toBe(true);
  });

  it("project_get_context numa pasta sem projeto aponta o jogo do lugar aberto", async () => {
    const obby = new ProjectStore(join(dir, "outra-pasta"));
    await obby.init({ name: "Obby Antigo", genre: "obby", pitch: "x" });
    await new GameRegistry().upsert({ dir: obby.root, name: "Obby Antigo", place: { placeId: 77 } });
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {});
    await plugin.hello({ placeName: "Obby", placeId: 77, windowId: "A", protocolVersion: PROTOCOL_VERSION });
    plugin.start();
    const r = await call("project_get_context", {});
    expect(r.isError).toBe(true);
    expect(r.text).toContain('use project_games open "Obby Antigo"');
  });
});
