import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { MAX_CHAT_CHARS } from "../src/chat.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { FakePlugin } from "./fakePlugin.js";

interface Note {
  method: string;
  params?: Record<string, unknown>;
}

describe("chat do Studio (canal do Claude Code)", () => {
  let dir: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  let notes: Note[];
  let appended: Record<string, unknown>[];

  beforeEach(async () => {
    notes = [];
    appended = [];
    dir = await mkdtemp(join(tmpdir(), "ragb-chat-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(dir));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "teste", version: "0" });
    client.fallbackNotificationHandler = async (n) => {
      notes.push({ method: n.method, params: n.params as Record<string, unknown> | undefined });
    };
    await client.connect(a);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await plugin?.stop();
    plugin = null;
    await client.close();
    await bridge.stop();
    await rm(dir, { recursive: true, force: true });
  });

  async function connectPlugin(handlers: Record<string, (p: Record<string, unknown>) => unknown> = {}) {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      chat_append: (p) => {
        appended.push(p);
        return { ok: true };
      },
      ...handlers,
    });
    await plugin.hello();
    plugin.start();
    return plugin;
  }

  const post = (body: unknown, session = plugin?.sessionId ?? "") =>
    fetch(`http://127.0.0.1:${bridge.port}/chat?session=${encodeURIComponent(session)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const flush = () => new Promise((r) => setTimeout(r, 30));

  it("declara as capacidades de canal e de relé de permissão", () => {
    const experimental = client.getServerCapabilities()?.experimental as Record<string, unknown> | undefined;
    expect(experimental).toHaveProperty("claude/channel");
    expect(experimental).toHaveProperty("claude/channel/permission");
  });

  it("mensagem do painel vira notifications/claude/channel, com a seleção", async () => {
    await connectPlugin();
    const res = await post({ kind: "message", text: "  deixa essa torre maior  ", selection: ["Workspace/Torre", 5, "Workspace/Casa"] });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    await flush();
    expect(notes).toHaveLength(1);
    expect(notes[0].method).toBe("notifications/claude/channel");
    expect(notes[0].params).toEqual({
      content: "deixa essa torre maior\n\n[Seleção no Studio: Workspace/Torre, Workspace/Casa]",
      meta: { chat_id: "studio" },
    });
  });

  it("recusa mensagem vazia, grande demais e mais de uma por segundo", async () => {
    await connectPlugin();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    expect((await (await post({ kind: "message", text: "   " })).json()) as { error: string }).toMatchObject({ ok: false, error: "mensagem vazia" });
    const big = (await (await post({ kind: "message", text: "x".repeat(MAX_CHAT_CHARS + 1) })).json()) as { error: string };
    expect(big.error).toContain("grande demais");
    expect(((await (await post({ kind: "message", text: "um" })).json()) as { ok: boolean }).ok).toBe(true);
    const fast = (await (await post({ kind: "message", text: "dois" })).json()) as { ok: boolean; error: string };
    expect(fast.ok).toBe(false);
    expect(fast.error).toContain("devagar");
    vi.setSystemTime(new Date("2026-01-01T00:00:01.100Z"));
    const third = (await (await post({ kind: "message", text: "três" })).json()) as { ok: boolean; error?: string };
    expect(third, JSON.stringify(third)).toMatchObject({ ok: true });
    await flush();
    expect(notes.map((n) => n.params?.content)).toEqual(["um", "três"]);
  });

  it("a rota /chat valida sessão, corpo e origem", async () => {
    await connectPlugin();
    expect((await post({ kind: "message", text: "oi" }, "outra-sessao")).status).toBe(409);
    expect((await post({ kind: "banana" })).status).toBe(400);
    expect((await post({ kind: "message", text: 5 })).status).toBe(400);
    expect((await post({ kind: "verdict", requestId: "ABCDE", behavior: "allow" })).status).toBe(400);
    expect((await post({ kind: "verdict", requestId: "abcll", behavior: "allow" })).status).toBe(400);
    expect((await post({ kind: "verdict", requestId: "abcde", behavior: "talvez" })).status).toBe(400);
    const origin = await fetch(`http://127.0.0.1:${bridge.port}/chat?session=${plugin!.sessionId}`, {
      method: "POST",
      headers: { origin: "http://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ kind: "message", text: "oi" }),
    });
    expect(origin.status).toBe(403);
    expect(notes).toHaveLength(0);
  });

  it("sem sessão do Studio, /chat responde 409", async () => {
    const res = await fetch(`http://127.0.0.1:${bridge.port}/chat?session=x`, {
      method: "POST",
      body: JSON.stringify({ kind: "message", text: "oi" }),
    });
    expect(res.status).toBe(409);
  });

  it("/health informa que o chat está ativo", async () => {
    const health = (await (await fetch(`http://127.0.0.1:${bridge.port}/health`)).json()) as { chat: boolean };
    expect(health.chat).toBe(true);
  });

  it("studio_chat_reply mostra a resposta no painel", async () => {
    await connectPlugin();
    const r = await client.callTool({ name: "studio_chat_reply", arguments: { text: "Pronto, torre maior!" } });
    expect(r.isError).toBeFalsy();
    expect(appended).toEqual([{ kind: "claude", text: "Pronto, torre maior!", rich: "Pronto, torre maior!" }]);
  });

  it("studio_chat_reply explica quando o Studio está desconectado ou o plugin é antigo", async () => {
    const off = await client.callTool({ name: "studio_chat_reply", arguments: { text: "oi" } });
    expect(off.isError).toBe(true);
    expect(JSON.stringify(off.content)).toContain("não está conectado");

    await connectPlugin({
      chat_append: () => {
        throw new Error("comando desconhecido: chat_append");
      },
    });
    const old = await client.callTool({ name: "studio_chat_reply", arguments: { text: "oi" } });
    expect(old.isError).toBe(true);
    expect(JSON.stringify(old.content)).toContain("npm run install-plugin");
  });

  describe("relé de permissões", () => {
    const request = (id: string) =>
      client.notification({
        method: "notifications/claude/channel/permission_request",
        params: { request_id: id, tool_name: "Bash", description: "Run shell command", input_preview: '{"command":"ls"}' },
      });

    it("pedido aparece no painel e o veredito volta ao Claude Code uma única vez", async () => {
      await connectPlugin();
      await request("abcde");
      await flush();
      expect(appended).toEqual([
        { kind: "permission", requestId: "abcde", tool: "Bash", description: "Run shell command", preview: '{"command":"ls"}' },
      ]);

      const ok = await post({ kind: "verdict", requestId: "abcde", behavior: "allow" });
      expect(await ok.json()).toEqual({ ok: true });
      await flush();
      expect(notes).toEqual([
        { method: "notifications/claude/channel/permission", params: { request_id: "abcde", behavior: "allow" } },
      ]);

      const again = (await (await post({ kind: "verdict", requestId: "abcde", behavior: "deny" })).json()) as { ok: boolean };
      expect(again.ok).toBe(false);
      await flush();
      expect(notes).toHaveLength(1);
    });

    it("veredito de um id que o Claude Code não pediu é ignorado", async () => {
      await connectPlugin();
      const res = (await (await post({ kind: "verdict", requestId: "zzzzz", behavior: "allow" })).json()) as { ok: boolean; error: string };
      expect(res.ok).toBe(false);
      expect(res.error).toContain("desconhecido");
      await flush();
      expect(notes).toHaveLength(0);
    });

    it("negar também é repassado", async () => {
      await connectPlugin();
      await request("fghij");
      await flush();
      await post({ kind: "verdict", requestId: "fghij", behavior: "deny" });
      await flush();
      expect(notes[0].params).toEqual({ request_id: "fghij", behavior: "deny" });
    });

    it("sem Studio conectado o pedido não derruba o servidor", async () => {
      await request("abcde");
      await flush();
      expect(appended).toHaveLength(0);
      await connectPlugin();
      const r = await client.callTool({ name: "studio_chat_reply", arguments: { text: "ainda funciona" } });
      expect(r.isError).toBeFalsy();
    });
  });

  it("o plugin implementa o que o servidor usa: handler chat_append, rota /chat e os dois tipos de envio", () => {
    const plugin = readFileSync(join(import.meta.dirname, "..", "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    expect(plugin).toContain("handlers.chat_append = function");
    expect(plugin).toContain('"/chat?session="');
    for (const kind of ['kind = "message"', 'kind = "verdict"', 'p.kind == "claude"', 'p.kind == "permission"']) {
      expect(plugin, kind).toContain(kind);
    }
    // Só o texto do Claude vira RichText (o servidor já escapa tudo); o resto fica sempre em texto puro.
    expect(plugin).toContain('label.RichText = kind == "claude" and rich ~= nil');
    expect(plugin).toContain("type(p.rich) == \"string\"");
  });

  it("o status ao vivo do chat tem um rótulo em português para cada comando do plugin", () => {
    const plugin = readFileSync(join(import.meta.dirname, "..", "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    expect(plugin).toContain("chatNote(tostring(command.type))");
    const labels = new Set([...plugin.matchAll(/^\t\t([a-z_]+) = "[^"\n]+",$/gm)].map((m) => m[1]));
    const handlers = [...plugin.matchAll(/^handlers\.([a-z_]+) = /gm)].map((m) => m[1]);
    expect(handlers.length).toBeGreaterThan(25);
    for (const name of handlers) {
      if (["chat_append", "screenshot_check"].includes(name)) continue;
      expect(labels.has(name), `falta rótulo de status para o comando ${name}`).toBe(true);
    }
  });

  it("os atalhos do chat citam ferramentas que existem", async () => {
    const plugin = readFileSync(join(import.meta.dirname, "..", "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    const quick = plugin.slice(plugin.indexOf("local QUICK = {"), plugin.indexOf("for index, entry in QUICK do"));
    const cited = [...new Set([...quick.matchAll(/studio_[a-z_]+/g)].map((m) => m[0]))];
    expect(cited.length).toBeGreaterThanOrEqual(3);
    const names = new Set((await client.listTools()).tools.map((t) => t.name));
    for (const tool of cited) expect(names.has(tool), tool).toBe(true);
    // e os modos/parâmetros citados existem no esquema
    const view = (await client.listTools()).tools.find((t) => t.name === "studio_view")!;
    expect(JSON.stringify(view.inputSchema)).toContain('"screen"');
    expect(JSON.stringify(view.inputSchema)).toContain('"map"');
    const playtest = (await client.listTools()).tools.find((t) => t.name === "studio_run_playtest")!;
    expect(JSON.stringify(playtest.inputSchema)).toContain("explore");
  });

  it("o chat guarda o histórico, avisa com o painel fechado e segue o tema do Studio", () => {
    const plugin = readFileSync(join(import.meta.dirname, "..", "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    for (const needle of [
      "RAGB_ChatHistory",
      "RAGB_ChatAutoOpen",
      "ThemeChanged",
      "StudioStyleGuideColor",
      'chatWidget.Title = "AI Chat •"',
      "chatToolbarButton:SetActive(",
      "Enum.KeyCode.Up",
    ]) {
      expect(plugin, needle).toContain(needle);
    }
  });
});
