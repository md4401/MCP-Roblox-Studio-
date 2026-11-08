import { PROTOCOL_VERSION } from "../src/bridge/protocol.js";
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
    const hello = await plugin.hello({ placeName: "Meu Jogo", placeId: 42, pluginVersion: "0.2.0" });
    expect(hello).toMatchObject({ ok: true, protocolVersion: PROTOCOL_VERSION });
    expect(hello.sessionId).toEqual(expect.any(String));
    expect(bridge.isConnected()).toBe(true);
    expect(bridge.session).toMatchObject({ placeName: "Meu Jogo", placeId: 42 });
    const health = await (await fetch(`${base}/health`)).json();
    expect(health).toMatchObject({ ok: true, connected: true });
  });

  it("responde 409 ao poll antes do hello e 204 quando não há comandos", async () => {
    const before = await fetch(`${base}/poll?session=qualquer`);
    expect(before.status).toBe(409);
    expect(await before.json()).toMatchObject({ reason: "no_session" });
    const fake = new FakePlugin(base);
    await fake.hello();
    const empty = await fetch(fake.pollUrl());
    expect(empty.status).toBe(204);
  });

  it("pede atualização (426) a plugins antigos que fazem poll sem sessão", async () => {
    await new FakePlugin(base).hello();
    const res = await fetch(`${base}/poll`);
    expect(res.status).toBe(426);
    expect((await res.json()).error).toMatch(/desatualizado/);
  });

  it("só uma janela do Studio fica ativa: um novo hello encerra a anterior", async () => {
    const first = new FakePlugin(base, { quem: () => "primeira" });
    await first.hello({ placeName: "Janela 1", protocolVersion: 2 });
    first.start();
    await new Promise((r) => setTimeout(r, 50)); // o poll da primeira fica aberto

    plugin = new FakePlugin(base, { quem: () => "segunda" });
    await plugin.hello({ placeName: "Janela 2", protocolVersion: 2 });
    plugin.start();

    await expect.poll(() => first.stoppedReason).toBe("superseded");
    expect(bridge.session?.placeName).toBe("Janela 2");
    // Comandos vão só para a janela ativa, nunca divididos entre as duas.
    const results = await Promise.all([bridge.call("quem"), bridge.call("quem"), bridge.call("quem")]);
    expect(results).toEqual(["segunda", "segunda", "segunda"]);
    expect(first.received).toHaveLength(0);
    await first.stop();
  });

  it("um poll abandonado pelo plugin não engole o próximo comando", async () => {
    const fake = new FakePlugin(base, { ping: () => "pong" });
    await fake.hello();
    // Poll que o "plugin" abandona (como um timeout do lado do Studio).
    const controller = new AbortController();
    const dropped = fetch(fake.pollUrl(), { signal: controller.signal }).catch(() => null);
    await new Promise((r) => setTimeout(r, 50));
    controller.abort();
    await dropped;
    await new Promise((r) => setTimeout(r, 50));

    const call = bridge.call("ping");
    plugin = fake;
    plugin.start();
    await expect(call).resolves.toBe("pong");
  });

  it("responde 400 a JSON inválido e a /hello que não é objeto", async () => {
    const invalid = await fetch(`${base}/hello`, { method: "POST", body: "{nao é json" });
    expect(invalid.status).toBe(400);
    const notObject = await fetch(`${base}/hello`, { method: "POST", body: "null" });
    expect(notObject.status).toBe(400);
    const array = await fetch(`${base}/hello`, { method: "POST", body: "[1,2]" });
    expect(array.status).toBe(400);
    expect(bridge.isConnected()).toBe(false);
  });

  it("um comando na fila espera o plugin terminar outro (o tempo conta a partir da entrega)", async () => {
    plugin = new FakePlugin(base, { lento: () => new Promise((r) => setTimeout(() => r("ok"), 500)) });
    await plugin.hello();
    plugin.start();
    const slow = bridge.call("lento", {}, 2000);
    await new Promise((r) => setTimeout(r, 50));
    // 200 ms de limite, mas o plugin passa ~450 ms ocupado com o primeiro: antes falhava na fila.
    const queued = bridge.call("lento", {}, 700);
    await expect(slow).resolves.toBe("ok");
    await expect(queued).resolves.toBe("ok");
  });

  it("resultado que chega depois do tempo é aceito e o erro avisa que pode ter sido aplicado", async () => {
    plugin = new FakePlugin(base, { lento: () => new Promise((r) => setTimeout(() => r("feito"), 400)) });
    await plugin.hello();
    plugin.start();
    await expect(bridge.call("lento", {}, 150)).rejects.toThrow(/pode ser aplicada mesmo assim/);
    await new Promise((r) => setTimeout(r, 450));
    // O FakePlugin registra o resultado; a ponte respondeu 200 (late) em vez de 404.
    expect(plugin.received.map((c) => c.type)).toEqual(["lento"]);
    expect(plugin.resultStatuses).toEqual([200]);
  });

  it("durante uma sessão de jogo só passa o run_playtest com o token da sessão", async () => {
    plugin = new FakePlugin(base, { run_playtest: () => "rodou" });
    await plugin.hello();
    plugin.start();
    const { hello, token } = bridge.play.open(5000);
    hello.catch(() => undefined);
    await expect(bridge.call("run_playtest", { players: 1 })).rejects.toThrow(/sessão de jogo/);
    await expect(bridge.call("run_playtest", { interactive: true, token: "outro" })).rejects.toThrow(/sessão de jogo/);
    await expect(bridge.call("build", {})).rejects.toThrow(/sessão de jogo/);
    await expect(bridge.call("run_playtest", { interactive: true, token })).resolves.toBe("rodou");
    bridge.play.close();
  });

  it("comando que ainda estava na fila quando outra janela assumiu é entregue à janela nova", async () => {
    // Janela antiga: fez hello mas não está buscando comandos.
    await new FakePlugin(base).hello();
    const pending = bridge.call("ping", {}, 3000);
    await new Promise((r) => setTimeout(r, 50));
    plugin = new FakePlugin(base, { ping: () => "pong da janela nova" });
    await plugin.hello();
    plugin.start();
    await expect(pending).resolves.toBe("pong da janela nova");
  });

  it("marca a sessão que substituiu outra ainda ativa (aparece no studio_status)", async () => {
    await new FakePlugin(base).hello();
    expect(bridge.session?.replacedPrevious).toBeUndefined();
    await new FakePlugin(base).hello();
    expect(bridge.session?.replacedPrevious).toBe(true);
  });

  it("rotas do canal de jogo exigem o método certo (405) e o token da sessão (403)", async () => {
    const { token, hello } = bridge.play.open(5000);
    hello.catch(() => undefined);
    const wrongMethod = await fetch(`${base}/play/result?token=${token}`);
    expect(wrongMethod.status).toBe(405);
    const wrongToken = await fetch(`${base}/play/hello?token=outro`, { method: "POST", body: "{}" });
    expect(wrongToken.status).toBe(403);
    const ok = await fetch(`${base}/play/hello?token=${token}`, { method: "POST", body: "{}" });
    expect(ok.status).toBe(200);
    await expect(hello).resolves.toBeUndefined();
    bridge.play.close();
  });

  it("encerrar a ponte desconecta a sessão", async () => {
    await new FakePlugin(base).hello();
    expect(bridge.isConnected()).toBe(true);
    await bridge.stop();
    expect(bridge.isConnected()).toBe(false);
    expect(bridge.session).toBeNull();
  });

  it("registra erro claro para porta inválida", async () => {
    const bad = new StudioBridge({ port: 70000 });
    await expect(bad.start()).rejects.toThrow(/Falha ao iniciar a ponte/);
    await expect(bad.call("status")).rejects.toThrow(/Falha ao iniciar a ponte/);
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
