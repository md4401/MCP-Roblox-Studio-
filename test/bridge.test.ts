import { request as httpRequest } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { FakePlugin } from "./fakePlugin.js";

describe("StudioBridge", () => {
  let bridge: StudioBridge;
  let base: string;
  let plugin: FakePlugin | null = null;

  beforeEach(async () => {
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 2000 });
    const port = await bridge.start();
    base = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await plugin?.stop();
    plugin = null;
    await bridge.stop();
  });

  it("rejeita chamadas quando o Studio não está conectado", async () => {
    expect(bridge.isConnected()).toBe(false);
    await expect(bridge.call("status")).rejects.toThrow(/não está conectado/);
  });

  it("registra a sessão no /hello e expõe no /health", async () => {
    plugin = new FakePlugin(base);
    const hello = await plugin.hello({ placeName: "Meu Jogo", placeId: 42, pluginVersion: "0.1.0" });
    expect(hello).toMatchObject({ ok: true, protocolVersion: 1 });
    expect(bridge.isConnected()).toBe(true);
    expect(bridge.session).toMatchObject({ placeName: "Meu Jogo", placeId: 42 });
    const health = await (await fetch(`${base}/health`)).json();
    expect(health).toMatchObject({ ok: true, connected: true });
  });

  it("responde 409 ao poll antes do hello e 204 quando não há comandos", async () => {
    const before = await fetch(`${base}/poll`);
    expect(before.status).toBe(409);
    await before.body?.cancel();
    await new FakePlugin(base).hello();
    const empty = await fetch(`${base}/poll`);
    expect(empty.status).toBe(204);
  });

  it("entrega comandos e correlaciona os resultados pelo id", async () => {
    plugin = new FakePlugin(base, {
      echo: (p) => ({ echoed: p.value }),
      soma: (p) => (p.a as number) + (p.b as number),
    });
    await plugin.hello();
    plugin.start();
    const [a, b, c] = await Promise.all([
      bridge.call("echo", { value: "x" }),
      bridge.call("soma", { a: 2, b: 3 }),
      bridge.call("echo", { value: "y" }),
    ]);
    expect(a).toEqual({ echoed: "x" });
    expect(b).toBe(5);
    expect(c).toEqual({ echoed: "y" });
    expect(plugin.received.map((r) => r.type)).toEqual(["echo", "soma", "echo"]);
  });

  it("propaga erros do plugin", async () => {
    plugin = new FakePlugin(base, {
      falha: () => {
        throw new Error("Instância não encontrada: 'Workspace/X'");
      },
    });
    await plugin.hello();
    plugin.start();
    await expect(bridge.call("falha")).rejects.toThrow(/Instância não encontrada/);
  });

  it("expira comandos que não são buscados", async () => {
    await new FakePlugin(base).hello(); // conectado, mas sem poll
    await expect(bridge.call("status", {}, 200)).rejects.toThrow(/não foi buscado/);
    const health = await (await fetch(`${base}/health`)).json();
    expect(health.queued).toBe(0);
    expect(health.pending).toBe(0);
  });

  it("expira comandos entregues sem resposta", async () => {
    plugin = new FakePlugin(base, { lento: () => new Promise((r) => setTimeout(() => r("tarde"), 600)) });
    await plugin.hello();
    plugin.start();
    await expect(bridge.call("lento", {}, 200)).rejects.toThrow(/não respondeu/);
  });

  it("recusa requisições vindas de navegadores (Origin) e hosts estranhos", async () => {
    const withOrigin = await fetch(`${base}/health`, { headers: { origin: "https://evil.example" } });
    expect(withOrigin.status).toBe(403);
    // fetch ignora o cabeçalho Host; usa node:http para simular DNS rebinding.
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        { host: "127.0.0.1", port: bridge.port, path: "/health", headers: { host: "evil.example" } },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it("rejeita resultados inválidos ou desconhecidos", async () => {
    const invalid = await fetch(`${base}/result`, { method: "POST", body: JSON.stringify({ foo: 1 }) });
    expect(invalid.status).toBe(400);
    const unknown = await fetch(`${base}/result`, {
      method: "POST",
      body: JSON.stringify({ id: "nao-existe", ok: true }),
    });
    expect(unknown.status).toBe(404);
  });

  it("informa porta em uso ao iniciar", async () => {
    const other = new StudioBridge({ port: bridge.port });
    await expect(other.start()).rejects.toThrow(/já está em uso/);
    await expect(other.call("status")).rejects.toThrow(/já está em uso/);
  });
});
