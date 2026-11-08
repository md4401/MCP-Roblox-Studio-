import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { MAX_CHAT_CHARS, formatSelection } from "../src/chat.js";
import { encodePng } from "../src/imageCompare.js";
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
      content: "deixa essa torre maior\n\n[Seleção no Studio:\n- Workspace/Torre\n- Workspace/Casa]",
      meta: { chat_id: "studio" },
    });
  });

  it("seleção detalhada: classe, tamanho, posição, filhos e o começo do script", async () => {
    await connectPlugin();
    await post({
      kind: "message",
      text: "o que é isso?",
      selection: [
        { path: "Workspace/Loja", class: "Model", size: [20, 12.04, 18], position: [10, 0, 30], children: 45 },
        { path: "ServerScriptService/Main", class: "Script", lines: 120, preview: "local Players = game:GetService('Players')" },
        { semCaminho: true },
      ],
    });
    await flush();
    expect(notes[0].params?.content).toBe(
      "o que é isso?\n\n[Seleção no Studio:\n" +
        "- Workspace/Loja (Model · 20×12×18 studs · em (10, 0, 30) · 45 filho(s))\n" +
        "- ServerScriptService/Main (Script · 120 linha(s))\n  começo: local Players = game:GetService('Players')]",
    );
  });

  it("formatSelection corta em 10 itens e 2 KB", () => {
    const many = Array.from({ length: 15 }, (_, i) => `Workspace/Peca${i}`);
    expect(formatSelection(many).split("\n").at(-1)).toBe("- … e mais 5");
    const long = Array.from({ length: 10 }, (_, i) => ({ path: `Workspace/${"x".repeat(290)}${i}` }));
    const text = formatSelection(long);
    expect(text.length).toBeLessThan(2200);
    expect(text).toContain("… e mais");
  });

  it("imagem anexada no painel é salva em references e o Claude recebe o caminho", async () => {
    await connectPlugin();
    const img = { width: 4, height: 3, data: new Uint8Array(4 * 3 * 4).fill(200) };
    const res = await post({ kind: "attachment", name: "Referência Loja.png", data: encodePng(img).toString("base64"), text: "faz igual" });
    const body = (await res.json()) as { ok: boolean; file: string };
    expect(body.ok).toBe(true);
    const saved = await readdir(join(dir, ".roblox-ai", "references"));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatch(/^Referencia-Loja-\d{8}-\d{6}\.png$/);
    expect((await readFile(body.file)).subarray(0, 4).toString("hex")).toBe("89504e47");
    await flush();
    expect(notes[0].params?.content).toContain("faz igual");
    expect(notes[0].params?.content).toContain(`(4x3)`);
    expect(notes[0].params?.content).toContain(`studio_reference analyze com image "${saved[0]}"`);
    expect(notes[0].params?.meta).toEqual({ chat_id: "studio", attachment: saved[0] });
  });

  it("anexo que não é imagem é recusado sem salvar nada", async () => {
    await connectPlugin();
    const res = await post({ kind: "attachment", name: "virus.png", data: Buffer.from("MZ executável").toString("base64") });
    expect(await res.json()).toEqual({ ok: false, error: "o arquivo não é PNG nem JPEG" });
    expect((await post({ kind: "attachment", name: "", data: "x" })).status).toBe(400);
    await flush();
    expect(notes).toHaveLength(0);
  });

  it("aviso do painel (note) chega ao Claude marcado como aviso", async () => {
    await connectPlugin();
    expect(await (await post({ kind: "note", text: "O usuário desfez as 3 alterações da sua última resposta." })).json()).toEqual({ ok: true });
    await flush();
    expect(notes[0].params).toEqual({
      content: "[Painel do Studio] O usuário desfez as 3 alterações da sua última resposta. (só um aviso; responda só se precisar)",
      meta: { chat_id: "studio", note: "true" },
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
    expect(appended).toEqual([
      {
        kind: "claude",
        text: "Pronto, torre maior!",
        rich: "Pronto, torre maior!",
        blocks: [{ kind: "text", rich: "Pronto, torre maior!", raw: "Pronto, torre maior!" }],
        from: "Claude",
        fromId: expect.any(String),
      },
    ]);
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
        {
          kind: "permission",
          requestId: "abcde",
          tool: "Bash",
          description: "Run shell command",
          preview: '{"command":"ls"}',
          from: "Claude",
          fromId: expect.any(String),
        },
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
    expect(plugin).toContain("label.RichText = isRich");
    expect(plugin).toMatch(/makeLabel\(\s*1,\s*if kind == "claude" and rich ~= nil then rich else text,\s*kind == "claude" and rich ~= nil\s*\)/);
    expect(plugin).toContain('if kind == "claude" and type(blocks) == "table" and #blocks > 0 then');
    expect(plugin).toContain("type(p.rich) == \"string\"");
  });

  it("o status ao vivo do chat tem um rótulo em português para cada comando do plugin", () => {
    const plugin = readFileSync(join(import.meta.dirname, "..", "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    expect(plugin).toContain("chatNote(tostring(command.type), currentOrigin)");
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
    const between = (a: string, b: string) => plugin.slice(plugin.indexOf(a), plugin.indexOf(b));
    const quick =
      between("local function slashCommand", "sendMessage = function") + between("local TEST_TEXT", "local function refreshChips");
    expect(quick.length).toBeGreaterThan(500);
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
    expect(JSON.stringify(playtest.inputSchema)).toContain("scenario");
    expect(cited).toContain("studio_play");
  });

  it("o painel anexa imagens, desfaz a resposta inteira, manda a seleção detalhada e tem comandos /", () => {
    const plugin = readFileSync(join(import.meta.dirname, "..", "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    for (const needle of [
      'PromptImportFile({ "png", "jpg", "jpeg" })',
      'kind = "attachment"',
      'kind = "note"',
      "Desfazer esta resposta",
      "ChangeHistoryService.OnUndo:Connect",
      '("AI: %s #%d"):format(name, aiHistory.count + 1)',
      "GetBoundingBox()",
      "table.insert(selection, describeSelected(inst))",
      'command == "limpar"',
      'command == "desfazer"',
      "WindowFocusReleased",
      "PlayLocalSound",
      "p.blocks",
      "Copiar código",
      "playtestActive = true",
      // várias sessões do Claude: seletor, rótulo de quem respondeu e desfazer só da sessão da resposta
      '"/chat/sessions?session="',
      '"Para: " .. target.label',
      "aiHistory.origins[index] == from",
      "target = fromId",
      "windowId = WINDOW_ID",
    ]) {
      expect(plugin, needle).toContain(needle);
    }
  });

  it("o chat guarda o histórico, avisa com o painel fechado e segue o tema do Studio", () => {
    const plugin = readFileSync(join(import.meta.dirname, "..", "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    for (const needle of [
      "RAGB_ChatHistory",
      "RAGB_ChatAutoOpen",
      "ThemeChanged",
      "StudioStyleGuideColor",
      'chatWidget.Title = "AI Chat •"',
      'chatWidget.Title = "AI Chat • nova resposta"',
      "chatToolbarButton:SetActive(",
      "Enum.KeyCode.Up",
    ]) {
      expect(plugin, needle).toContain(needle);
    }
  });
});
