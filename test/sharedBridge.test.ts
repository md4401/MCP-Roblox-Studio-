import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readHubFile } from "../src/bridge/hubFile.js";
import { loadPairingToken } from "../src/bridge/pairing.js";
import { PROTOCOL_VERSION, type ChatInbound } from "../src/bridge/protocol.js";
import { SharedBridge } from "../src/bridge/shared.js";
import { FakePlugin } from "./fakePlugin.js";

/** Uma porta livre (o hub e os clientes precisam da MESMA porta, então não dá para usar 0). */
async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as { port: number }).port;
      server.close(() => resolve(port));
    });
  });
}

describe("ponte compartilhada entre sessões do Claude", () => {
  let home: string;
  let port: number;
  const bridges: SharedBridge[] = [];
  const plugins: FakePlugin[] = [];

  const session = async (label: string) => {
    const bridge = new SharedBridge({ port, label, home, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000, retryMs: 100, clientTimeoutMs: 5000 });
    await bridge.start();
    bridges.push(bridge);
    return bridge;
  };
  const studio = async (windowId: string, placeName: string, extra: Record<string, (p: Record<string, unknown>) => unknown> = {}) => {
    const plugin = new FakePlugin(`http://127.0.0.1:${port}`, { quem: () => ({ placeName }), ...extra });
    plugin.token = await loadPairingToken(home);
    await plugin.hello({ placeName, placeId: 0, windowId, protocolVersion: PROTOCOL_VERSION });
    plugin.start();
    plugins.push(plugin);
    return plugin;
  };

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ragb-hub-"));
    port = await freePort();
  });

  afterEach(async () => {
    for (const p of plugins.splice(0)) await p.stop();
    for (const b of bridges.splice(0).reverse()) await b.stop();
    await rm(home, { recursive: true, force: true });
  });

  it("a primeira sessão abre a porta e grava o hub.json; a segunda passa por ela", async () => {
    const hub = await session("Obby");
    const other = await session("Tycoon");
    expect(hub.role).toBe("hub");
    expect(other.role).toBe("client");
    const info = await readHubFile(port, home);
    expect(info?.token).toMatch(/^[0-9a-f]{48}$/);
    if (process.platform !== "win32") expect((await stat(join(home, `hub-${port}.json`))).mode & 0o777).toBe(0o600);

    const plugin = await studio("A", "Obby");
    expect(await other.call("quem")).toEqual({ placeName: "Obby" });
    expect(await hub.call("quem")).toEqual({ placeName: "Obby" });
    expect(plugin.received.map((c) => c.origin)).toEqual(["Tycoon", "Obby"]);

    const st = await other.status();
    expect(st.role).toBe("client");
    expect(st.clients.map((c) => c.label).sort()).toEqual(["Obby", "Tycoon"]);
    expect(st.window?.placeName).toBe("Obby");
  });

  it("cada sessão manda na janela do seu jogo", async () => {
    const hub = await session("Obby");
    const other = await session("Tycoon");
    await studio("A", "Obby");
    await studio("B", "Tycoon");
    hub.target = { place: { placeName: "Obby" } };
    other.target = { place: { placeName: "Tycoon" } };
    await new Promise((r) => setTimeout(r, 50)); // o registro com o lugar novo vai ao hub
    expect(await hub.call("quem")).toEqual({ placeName: "Obby" });
    expect(await other.call("quem")).toEqual({ placeName: "Tycoon" });
  });

  it("as rotas /relay recusam quem não tem o segredo", async () => {
    await session("Obby");
    const res = await fetch(`http://127.0.0.1:${port}/relay/call`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-ragb-hub": "errado" },
      body: JSON.stringify({ clientId: "x", type: "run_luau", params: {} }),
    });
    expect(res.status).toBe(403);
  });

  it("o chat vai para a sessão escolhida no painel, e a lista de sessões marca a padrão", async () => {
    const hub = await session("Obby");
    const other = await session("Tycoon");
    const received: { who: string; input: ChatInbound }[] = [];
    hub.onChat = async (input) => (received.push({ who: "hub", input }), { ok: true });
    other.onChat = async (input) => (received.push({ who: "other", input }), { ok: true });
    const plugin = await studio("B", "Tycoon");
    other.target = { place: { placeName: "Tycoon" } };
    await new Promise((r) => setTimeout(r, 50));
    const sessions = (await (await fetch(`http://127.0.0.1:${port}/chat/sessions?session=${plugin.sessionId}`)).json()) as {
      sessions: { id: string; label: string; default: boolean }[];
    };
    expect(sessions.sessions.find((s) => s.default)?.label).toBe("Tycoon");

    const post = (body: unknown) =>
      fetch(`http://127.0.0.1:${port}/chat?session=${plugin.sessionId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }).then((r) => r.json());
    expect(await post({ kind: "message", text: "oi tycoon" })).toEqual({ ok: true });
    expect(await post({ kind: "message", text: "oi obby", target: hub.clientId })).toEqual({ ok: true });
    expect(received.map((r) => [r.who, (r.input as { text: string }).text])).toEqual([
      ["other", "oi tycoon"],
      ["hub", "oi obby"],
    ]);
    expect(await post({ kind: "message", text: "?", target: "sumiu" })).toMatchObject({ ok: false, error: expect.stringContaining("fechou") });

    // A resposta da sessão volta para a janela que falou com ela, com o rótulo de quem respondeu.
    const appended: Record<string, unknown>[] = [];
    const replying = await studio("C", "Outro", { chat_append: (p) => (appended.push(p), { ok: true }) });
    await post({ kind: "message", text: "x" }); // ainda janela B
    await fetch(`http://127.0.0.1:${port}/chat?session=${replying.sessionId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ kind: "message", text: "de C", target: other.clientId }),
    });
    await other.call("chat_append", { kind: "claude", text: "resposta" });
    expect(appended).toEqual([{ kind: "claude", text: "resposta", from: "Tycoon", fromId: other.clientId }]);
  });

  it("studio_play de uma sessão cliente: o jogo fala com o hub e o print pedido pelo jogo sai no cliente", async () => {
    await session("Obby");
    const other = await session("Tycoon");
    let token = "";
    await studio("A", "Obby", { run_playtest: (p) => ((token = String(p.token)), "rodando") });
    const shots: string[] = [];
    const opened = other.play.open(5000, { onShot: async ({ label }) => (shots.push(label), { ok: true, index: 1 }) });
    expect(await other.call("run_playtest", { interactive: true, token: opened.token })).toBe("rodando");
    expect(token).toBe(opened.token);

    // O "jogo" (harness) conecta pela porta do hub com o token.
    const base = `http://127.0.0.1:${port}/play`;
    await fetch(`${base}/hello?token=${token}`, { method: "POST", body: "{}" });
    await opened.hello;
    const harness = (async () => {
      const poll = await fetch(`${base}/poll?token=${token}`);
      const command = (await poll.json()) as { id: string; op: string };
      await fetch(`${base}/result?token=${token}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: command.id, ok: true, data: { op: command.op } }),
      });
    })();
    expect(await other.play.send("do", { steps: [] }, 5000)).toEqual({ op: "do" });
    await harness;

    const shot = await fetch(`${base}/shot?token=${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "loja" }),
    });
    expect(await shot.json()).toEqual({ ok: true, index: 1 });
    expect(shots).toEqual(["loja"]);
    other.play.close();
  });

  it("quando o hub fecha, a outra sessão assume a porta e o Studio reconecta", async () => {
    const hub = await session("Obby");
    const other = await session("Tycoon");
    const plugin = await studio("A", "Obby");
    plugin.autoReconnect = true;
    expect(await other.call("quem")).toEqual({ placeName: "Obby" });
    await hub.stop();
    bridges.splice(bridges.indexOf(hub), 1);
    await expect.poll(() => other.role, { timeout: 5000 }).toBe("hub");
    await expect.poll(async () => (await other.status()).windows.length, { timeout: 5000 }).toBe(1);
    expect(await other.call("quem")).toEqual({ placeName: "Obby" });
    expect((await readHubFile(port, home))?.pid).toBe(process.pid);
  });

  it("porta ocupada por outro programa: explica e tenta de novo depois", async () => {
    const blocker = createServer();
    await new Promise<void>((r) => blocker.listen(port, "127.0.0.1", () => r()));
    const lonely = await session("Sozinha");
    expect(lonely.role).toBe("off");
    expect(lonely.startError).toMatch(/não é a ponte compartilhada/);
    await expect(lonely.call("quem")).rejects.toThrow(/não é a ponte compartilhada/);
    await new Promise<void>((r) => blocker.close(() => r()));
    await expect.poll(() => lonely.role, { timeout: 3000 }).toBe("hub");
  });
});
