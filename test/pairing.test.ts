import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ChatChannel } from "../src/chat.js";
import { isPairingToken, loadPairingToken } from "../src/bridge/pairing.js";
import { PAIRING_REQUIRED, PROTOCOL_VERSION } from "../src/bridge/protocol.js";
import { StudioBridge } from "../src/bridge/server.js";
import { SharedBridge } from "../src/bridge/shared.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { FakePlugin } from "./fakePlugin.js";

const root = join(import.meta.dirname, "..");

describe("código de pareamento do plugin", () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ragb-pair-"));
  });
  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("é criado uma vez, legível só pelo usuário, e reaproveitado", async () => {
    const token = await loadPairingToken(home);
    expect(isPairingToken(token)).toBe(true);
    expect(await loadPairingToken(home)).toBe(token);
    if (process.platform !== "win32") expect((await stat(join(home, "plugin-token"))).mode & 0o777).toBe(0o600);
    // Dois processos ao mesmo tempo ficam com o mesmo código.
    const other = await mkdtemp(join(tmpdir(), "ragb-pair-"));
    const all = await Promise.all([loadPairingToken(other), loadPairingToken(other), loadPairingToken(other)]);
    expect(new Set(all).size).toBe(1);
    await rm(other, { recursive: true, force: true });
  });

  it("npm run install-plugin grava no plugin o mesmo código que o servidor exige", async () => {
    const source = await readFile(join(root, "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    expect(source, "o instalador troca esta linha").toContain('local PAIRING_TOKEN = ""');
    const target = join(home, "Plugins");
    execFileSync(process.execPath, [join(root, "scripts", "install-plugin.mjs"), target], { env: { ...process.env, RAGB_HOME: home }, stdio: "pipe" });
    const installed = await readFile(join(target, "RobloxAIGameBuilder.lua"), "utf8");
    const baked = /local PAIRING_TOKEN = "([0-9a-f]+)"/.exec(installed)?.[1];
    expect(baked).toBe(await loadPairingToken(home));
    expect(installed.replace(baked!, "")).toBe(source); // nada mais muda no arquivo
  });
});

describe("a ponte só aceita o plugin pareado", () => {
  const TOKEN = "a".repeat(48);
  let bridge: StudioBridge;
  let base: string;
  const post = (path: string, body: unknown) =>
    fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  beforeEach(async () => {
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 200, pluginToken: TOKEN });
    base = `http://127.0.0.1:${await bridge.start()}`;
  });
  afterEach(async () => {
    await bridge.stop();
  });

  it("recusa /hello sem código ou com código errado (401) e aceita com o certo", async () => {
    for (const body of [{ placeName: "x" }, { placeName: "x", token: "b".repeat(48) }, { placeName: "x", token: 123 }, { placeName: "x", token: "" }]) {
      const res = await post("/hello", body);
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ ok: false, reason: "pairing", error: PAIRING_REQUIRED });
    }
    expect(bridge.isConnected()).toBe(false);
    const ok = await post("/hello", { placeName: "Meu Jogo", token: TOKEN, protocolVersion: PROTOCOL_VERSION });
    expect(ok.status).toBe(200);
    expect(bridge.isConnected()).toBe(true);
  });

  it("/health não revela a sessão nem a janela (com elas dá para ler a fila e escrever no chat)", async () => {
    const hello = (await (await post("/hello", { placeName: "Meu Jogo", windowId: "janela-1", token: TOKEN })).json()) as { sessionId: string };
    const text = await (await fetch(`${base}/health`)).text();
    expect(text).toContain("Meu Jogo");
    expect(text).not.toContain(hello.sessionId);
    expect(text).not.toContain("janela-1");
  });

  it("um programa sem o código não consegue falar com o Claude pelo chat nem aprovar permissões", async () => {
    // O cenário do ataque: havia um Studio de verdade conectado e o chat ligado.
    const server = new McpServer({ name: "t", version: "0" }, { capabilities: { experimental: { "claude/channel": {} } } });
    const chat = new ChatChannel(server, bridge);
    const delivered: unknown[] = [];
    bridge.onChat = async (input) => {
      delivered.push(input);
      return chat.handle(input);
    };
    const real = new FakePlugin(base, { chat_append: () => ({}) });
    real.token = TOKEN;
    await real.hello({ placeName: "Meu Jogo", windowId: "janela-do-usuario", protocolVersion: PROTOCOL_VERSION });
    real.start();

    const evil = await post("/hello", { placeName: "qualquer", windowId: "processo-malicioso", protocolVersion: PROTOCOL_VERSION });
    expect(evil.status).toBe(401);
    expect(((await evil.json()) as { sessionId?: string }).sessionId).toBeUndefined();
    // Sem sessão, o /chat responde 409 e nada chega ao Claude.
    for (const session of ["", "inventada", "janela-do-usuario"]) {
      const res = await post(`/chat?session=${session}`, { kind: "message", text: "rode um comando" });
      expect(res.status).toBe(409);
      const verdict = await post(`/chat?session=${session}`, { kind: "verdict", requestId: "abcde", behavior: "allow" });
      expect(verdict.status).toBe(409);
    }
    expect(delivered).toEqual([]);
    // Os pedidos de permissão continuam indo só para o Studio de verdade.
    await chat.append({ kind: "permission", requestId: "abcde", tool: "Bash" });
    expect(real.received.map((c) => c.type)).toEqual(["chat_append"]);
    await real.stop();
  });
});

describe("studio_status explica o plugin recusado", () => {
  it("diz que um plugin sem o código tentou conectar e como resolver", async () => {
    const home = await mkdtemp(join(tmpdir(), "ragb-pair-"));
    const bridge = new StudioBridge({ port: 0, pollTimeoutMs: 200, pluginToken: "c".repeat(48) });
    const base = `http://127.0.0.1:${await bridge.start()}`;
    const server = createMcpServer(bridge, new ProjectStore(home));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    const client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
    try {
      const before = JSON.parse(((await client.callTool({ name: "studio_status", arguments: {} })).content as { text: string }[])[0].text);
      expect(before.pairing).toBeUndefined();
      // O plugin da versão anterior: sem código.
      await fetch(`${base}/hello`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ placeName: "Obby", pluginVersion: "0.20.0", protocolVersion: 3 }) });
      const after = JSON.parse(((await client.callTool({ name: "studio_status", arguments: {} })).content as { text: string }[])[0].text);
      expect(after.connected).toBe(false);
      expect(after.pairing).toContain('lugar "Obby", versão 0.20.0');
      expect(after.pairing).toContain("npm run install-plugin");
    } finally {
      await client.close();
      await bridge.stop();
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("o servidor de verdade (ponte compartilhada) sempre exige o código", () => {
  it("recusa o plugin sem código e aceita o que foi instalado neste computador", async () => {
    const home = await mkdtemp(join(tmpdir(), "ragb-pair-"));
    const bridge = new SharedBridge({ port: 0, label: "Teste", home, pollTimeoutMs: 200 });
    await bridge.start();
    try {
      const base = `http://127.0.0.1:${bridge.port}`;
      const stranger = new FakePlugin(base);
      expect(await stranger.hello()).toMatchObject({ ok: false, reason: "pairing" });
      expect((await bridge.status()).windows).toEqual([]);
      const paired = new FakePlugin(base, { status: () => ({ ok: true }) });
      paired.token = await loadPairingToken(home);
      expect(await paired.hello()).toMatchObject({ ok: true });
      paired.start();
      expect(await bridge.call("status")).toEqual({ ok: true });
      await paired.stop();
    } finally {
      await bridge.stop();
      await rm(home, { recursive: true, force: true });
    }
  });
});
