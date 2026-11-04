import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { FakePlugin, type FakeHandler } from "./fakePlugin.js";

/**
 * Ferramentas básicas de instância (ler propriedades, criar, alterar, apagar, mover, clonar) e parar a simulação:
 * o que chega ao plugin (nome do comando e parâmetros) e o texto que volta para a IA.
 */
describe("ferramentas de instância", () => {
  let root: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  /** Comandos recebidos pelo plugin falso, na ordem. */
  let seen: { type: string; params: Record<string, unknown> }[];

  const start = async (handlers: Record<string, FakeHandler>) => {
    const wrapped: Record<string, FakeHandler> = {};
    for (const [type, fn] of Object.entries(handlers)) {
      wrapped[type] = (params) => {
        seen.push({ type, params });
        return fn(params);
      };
    }
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, wrapped);
    await plugin.hello();
    plugin.start();
  };
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError === true, text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
  };

  beforeEach(async () => {
    seen = [];
    root = await mkdtemp(join(tmpdir(), "ragb-instance-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(root));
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
    await rm(root, { recursive: true, force: true });
  });

  it("studio_get_properties repassa caminho e lista e devolve o JSON do plugin", async () => {
    await start({
      get_properties: () => ({ path: "Workspace/Porta", class: "Part", properties: { Anchored: true }, tags: ["Porta"] }),
    });
    const r = await call("studio_get_properties", { path: "Workspace/Porta", properties: ["Anchored"] });
    expect(seen[0]).toEqual({ type: "get_properties", params: { path: "Workspace/Porta", properties: ["Anchored"] } });
    expect(JSON.parse(r.text)).toMatchObject({ class: "Part", properties: { Anchored: true }, tags: ["Porta"] });
  });

  it("studio_create_instance mostra o caminho criado e os erros por propriedade", async () => {
    await start({
      create_instance: (p) => ({ path: `${String(p.parent)}/${String(p.name)}`, class: p.className, errors: { Foo: "não existe" } }),
    });
    const r = await call("studio_create_instance", {
      className: "Part",
      parent: "Workspace",
      name: "Bloco",
      properties: { Size: [4, 1, 4], Foo: 1 },
    });
    expect(seen[0].params).toMatchObject({ className: "Part", parent: "Workspace", name: "Bloco", properties: { Size: [4, 1, 4] } });
    expect(r.text).toBe("Criado Workspace/Bloco (Part)\nErros:\n- Foo: não existe");
  });

  it("studio_set_properties resume e lista só as falhas (verbose lista tudo)", async () => {
    await start({
      set_properties: (p) =>
        (p.paths as string[]).map((path, i) =>
          i === 0 ? { path, applied: ["Color"] } : { path, applied: [], errors: { Color: "cor inválida" } },
        ),
    });
    const r = await call("studio_set_properties", { paths: ["Workspace/A", "Workspace/B"], properties: { Color: "#ff0000" } });
    expect(seen[0].params).toEqual({ paths: ["Workspace/A", "Workspace/B"], properties: { Color: "#ff0000" } });
    expect(r.text).toBe("Alteradas 2 instância(s), 1 com erro.\n- Workspace/B.Color: cor inválida");
    const verbose = await call("studio_set_properties", { paths: ["Workspace/A"], properties: { Color: "#ff0000" }, verbose: true });
    expect(verbose.text).toContain("Workspace/A: Color");
  });

  it("studio_delete_instance, studio_move_instance e studio_clone_instance repassam os parâmetros", async () => {
    await start({
      delete_instance: (p) => ({ deleted: p.paths }),
      move_instance: (p) => ({ path: `${String(p.newParent)}/${String(p.newName)}` }),
      clone_instance: (p) => ({ created: Array.from({ length: Number(p.count) }, (_, i) => `Workspace/Arvore_${i + 1}`) }),
    });
    expect(JSON.parse((await call("studio_delete_instance", { paths: ["Workspace/Lixo"] })).text)).toEqual({ deleted: ["Workspace/Lixo"] });
    expect(JSON.parse((await call("studio_move_instance", { path: "Workspace/A", newParent: "Workspace/Mapa", newName: "B" })).text)).toEqual({
      path: "Workspace/Mapa/B",
    });
    const clone = JSON.parse((await call("studio_clone_instance", { path: "Workspace/Arvore", count: 3, offset: [10, 0, 0] })).text);
    expect(clone.created).toHaveLength(3);
    expect(seen.map((c) => c.type)).toEqual(["delete_instance", "move_instance", "clone_instance"]);
    expect(seen[2].params).toEqual({ path: "Workspace/Arvore", count: 3, offset: [10, 0, 0] });
  });

  it("valida a entrada antes de falar com o plugin", async () => {
    await start({});
    expect((await call("studio_delete_instance", { paths: [] })).isError).toBe(true);
    expect((await call("studio_clone_instance", { path: "Workspace/A", count: 500 })).isError).toBe(true);
    expect((await call("studio_clone_instance", { path: "Workspace/A", offset: [1, 2] })).isError).toBe(true);
    expect(seen).toEqual([]);
  });

  it("erro do plugin vira resultado de erro legível", async () => {
    await start({
      delete_instance: () => {
        throw new Error("não é possível apagar serviços");
      },
    });
    const r = await call("studio_delete_instance", { paths: ["Workspace"] });
    expect(r.isError).toBe(true);
    expect(r.text).toBe("Erro: não é possível apagar serviços");
  });

  it("studio_stop_simulation devolve o estado do plugin", async () => {
    await start({ stop_simulation: () => ({ stopped: false, message: "a simulação não estava rodando" }) });
    const r = await call("studio_stop_simulation");
    expect(JSON.parse(r.text)).toEqual({ stopped: false, message: "a simulação não estava rodando" });
    expect(seen[0].type).toBe("stop_simulation");
  });
});
