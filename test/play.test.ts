import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import {
  compass,
  formatPlay,
  parseSteps,
  splitAtShots,
  stepsTimeoutMs,
  type PlayStep,
} from "../src/play.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { FakePlugin, type FakeHandler } from "./fakePlugin.js";

describe("passos do studio_play (parseSteps)", () => {
  it("entende andar, virar, olhar e usar em português e inglês", () => {
    const { steps, errors } = parseSteps([
      "walk Workspace/Loja",
      "andar 10 0 -5 30",
      "turn right 90",
      "virar esquerda 45",
      "turn -30",
      "pitch down 15",
      "look Loja",
      "look reset",
      "move frente 2",
      "jump",
      "use 3",
      "prompt Vendedor",
      "equip Espada",
      "touch Checkpoint1",
      "tp 0 10 0",
      "wait 2",
      "around 80",
      "state",
      "shot",
    ].slice(0, 12));
    expect(errors).toEqual([]);
    expect(steps).toEqual([
      { op: "walk", to: "Workspace/Loja", timeout: 25 },
      { op: "walk", to: [10, 0, -5], timeout: 30 },
      { op: "turn", degrees: 90 },
      { op: "turn", degrees: -45 },
      { op: "turn", degrees: -30 },
      { op: "pitch", degrees: -15 },
      { op: "look", at: "Loja" },
      { op: "look", reset: true },
      { op: "move", dir: "forward", seconds: 2 },
      { op: "jump" },
      { op: "use", times: 3 },
      { op: "prompt", target: "Vendedor" },
    ]);
  });

  it("respeita aspas e limita tempos", () => {
    const { steps } = parseSteps(['walk "Workspace/Minha Loja"', "wait 999", "move back 99", "walk x 500", "around 1"]);
    expect(steps).toEqual([
      { op: "walk", to: "Workspace/Minha Loja", timeout: 25 },
      { op: "wait", seconds: 15 },
      { op: "move", dir: "back", seconds: 10 },
      { op: "walk", to: "x", timeout: 60 },
      { op: "around", radius: 5 },
    ]);
  });

  it("explica o que está errado em vez de adivinhar", () => {
    const { errors } = parseSteps(["voar", "walk", "turn abc", "move cima", "prompt"]);
    expect(errors).toHaveLength(5);
    expect(errors[0]).toContain("passo desconhecido");
  });

  it("limita a 12 passos e 4 prints por chamada", () => {
    expect(parseSteps(Array(13).fill("jump")).errors[0]).toContain("no máximo 12");
    expect(parseSteps(Array(5).fill("shot")).errors.join()).toContain("no máximo 4 prints");
  });

  it("separa os blocos nos prints e calcula o tempo máximo", () => {
    const { steps } = parseSteps(["walk A", "shot", "turn 90", "shot", "shot"]);
    const plan = splitAtShots(steps);
    expect(plan.map((p) => p.kind)).toEqual(["run", "shot", "run", "shot", "shot"]);
    expect(stepsTimeoutMs([{ op: "walk", to: "A", timeout: 20 }] as PlayStep[])).toBe(34_000);
    expect(stepsTimeoutMs([])).toBe(10_000);
  });

  it("bússola e texto do resultado", () => {
    expect(compass(0)).toBe("norte");
    expect(compass(90)).toBe("leste");
    expect(compass(-90)).toBe("oeste");
    const text = formatPlay(
      [{ op: "turn", degrees: 90 }, { op: "jump" }, { op: "state" }],
      {
        results: [{ op: "turn", ok: true }, { op: "jump", ok: false, detail: "sem humanoide" }],
        state: { pos: [1.2, 3, 4], heading: 90, health: 80, maxHealth: 100, nearby: ["Loja a 12 studs à frente"] },
      },
    );
    expect(text).toContain("✓ turn 90");
    expect(text).toContain("✗ jump — sem humanoide");
    expect(text).toContain("· state — não executado");
    expect(text).toContain("câmera para leste");
    expect(text).toContain("vida 80/100");
    expect(text).toContain("- Loja a 12 studs à frente");
  });
});

/** Simula o servidor do Play: conversa com a ponte pelas rotas /play/*, como o harness faz. */
class FakeGame {
  readonly done: Promise<unknown>;
  readonly ops: { op: string; args: Record<string, unknown> }[] = [];
  private finish: (value: unknown) => void = () => undefined;

  constructor(
    private readonly params: Record<string, unknown>,
    private readonly opts: { noHello?: boolean; handler?: (op: string, args: Record<string, unknown>) => unknown } = {},
  ) {
    this.done = new Promise((resolve) => {
      this.finish = resolve;
    });
    void this.run();
  }

  private url(path: string): string {
    return `http://127.0.0.1:${String(this.params.port)}${path}?token=${String(this.params.token)}`;
  }

  private async run(): Promise<void> {
    if (this.opts.noHello) return;
    await fetch(this.url("/play/hello"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    for (;;) {
      const res = await fetch(this.url("/play/poll"));
      if (res.status === 403) return this.finish({ ok: true, notes: ["token recusado"] });
      if (res.status !== 200) {
        await res.body?.cancel();
        continue;
      }
      const command = (await res.json()) as { id: string; op: string; args: Record<string, unknown> };
      this.ops.push({ op: command.op, args: command.args });
      let body: Record<string, unknown>;
      if (command.op === "finish") {
        body = { id: command.id, ok: true, data: {} };
      } else if (this.opts.handler) {
        try {
          body = { id: command.id, ok: true, data: this.opts.handler(command.op, command.args) };
        } catch (err) {
          body = { id: command.id, ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      } else {
        const steps = (command.args.steps as { op: string }[]) ?? [];
        body = {
          id: command.id,
          ok: true,
          data: {
            results: steps.map((s) => ({ op: s.op, ok: true })),
            state: { pos: [0, 5, 0], heading: 90, health: 100, maxHealth: 100 },
          },
        };
      }
      await fetch(this.url("/play/result"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (command.op === "finish") return this.finish({ ok: true, durationSeconds: 12, checks: [], errors: [] });
    }
  }
}

describe("studio_play (de ponta a ponta com um jogo falso)", () => {
  let root: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  let captures = 0;
  let game: FakeGame | null = null;
  let allowed = true;
  let gameOpts: ConstructorParameters<typeof FakeGame>[1] = {};

  const startPlugin = async (extra: Record<string, FakeHandler> = {}) => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      screenshot_check: () => ({ allowed }),
      run_playtest: (params) => {
        game = new FakeGame(params, gameOpts);
        return game.done;
      },
      ...extra,
    });
    await plugin.hello();
    plugin.start();
  };

  const play = async (args: Record<string, unknown>) => {
    const r = await client.callTool({ name: "studio_play", arguments: args });
    const content = r.content as { type: string; text?: string }[];
    return { isError: r.isError === true, text: content.filter((c) => c.type === "text").map((c) => c.text).join("\n"), images: content.filter((c) => c.type === "image").length };
  };

  beforeEach(async () => {
    captures = 0;
    allowed = true;
    game = null;
    gameOpts = {};
    root = await mkdtemp(join(tmpdir(), "ragb-play-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(root), {
      captureScreen: async () => {
        captures += 1;
        return "iVBORw0KGgo=";
      },
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
  });

  afterEach(async () => {
    bridge.play.close("fim do teste"); // se um teste falhar no meio, solta o plugin preso no run_playtest
    await plugin?.stop();
    plugin = null;
    await client.close();
    await bridge.stop();
    await rm(root, { recursive: true, force: true });
  });

  it("start → do com print → stop: roda os passos, tira o print e devolve o relatório final", async () => {
    await startPlugin();
    const started = await play({ action: "start" });
    expect(started.isError).toBe(false);
    expect(started.text).toContain("Jogo iniciado");
    expect(started.text).toContain("Estado: posição (0, 5, 0)");
    // O plugin recebeu o pedido interativo com token e porta.
    const params = plugin!.received.find((c) => c.type === "run_playtest")!.params;
    expect(params).toMatchObject({ interactive: true, port: bridge.port });
    expect(typeof params.token).toBe("string");
    expect(typeof (params.harness as { server: string }).server).toBe("string");

    const done = await play({ action: "do", steps: ["look Loja", "walk Loja", "shot", "turn right 90"] });
    expect(done.isError).toBe(false);
    expect(done.images).toBe(1);
    expect(captures).toBe(1);
    expect(done.text).toContain("✓ look Loja");
    expect(done.text).toContain("✓ walk Loja");
    expect(done.text).toContain("print 1");
    expect(done.text).toContain("✓ turn 90");
    // Os passos foram enviados em dois blocos (antes e depois do print).
    const doOps = game!.ops.filter((o) => o.op === "do").slice(1); // o primeiro "do" é o estado inicial do start
    expect(doOps.map((o) => (o.args.steps as unknown[]).length)).toEqual([2, 1]);
    expect((await readdir(join(root, ".roblox-ai", "screenshots"))).filter((f) => f.startsWith("jogo-1"))).toHaveLength(1);

    const stopped = await play({ action: "stop" });
    expect(stopped.isError).toBe(false);
    expect(stopped.text).toContain("Jogo encerrado");
    expect(bridge.play.active).toBe(false);
    // Depois do stop, pode começar de novo.
    expect((await play({ action: "do", steps: ["jump"] })).text).toContain("não há jogo em andamento");
  });

  it("shot: true no start tira um print do estado inicial", async () => {
    await startPlugin();
    const started = await play({ action: "start", shot: true });
    expect(started.images).toBe(1);
    expect(captures).toBe(1);
    await play({ action: "stop" });
  });

  it("outros comandos ao Studio falham rápido durante a sessão e voltam depois do stop", async () => {
    await startPlugin({ ping: () => ({ pong: true }) });
    await play({ action: "start" });
    const r = await client.callTool({ name: "studio_get_tree", arguments: {} });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0].text).toContain("sessão de jogo");
    await play({ action: "stop" });
    await expect(bridge.call("ping", {})).resolves.toEqual({ pong: true });
  });

  it("não deixa começar duas vezes e pede start antes de do", async () => {
    await startPlugin();
    const early = await play({ action: "do", steps: ["jump"] });
    expect(early.isError).toBe(true);
    expect(early.text).toContain("action start");
    await play({ action: "start" });
    const twice = await play({ action: "start" });
    expect(twice.isError).toBe(true);
    expect(twice.text).toContain("já existe um jogo");
    await play({ action: "stop" });
  });

  it("passos inválidos viram erro com a lista, sem tocar no jogo", async () => {
    await startPlugin();
    await play({ action: "start" });
    const before = game!.ops.length;
    const r = await play({ action: "do", steps: ["voar alto"] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("passos inválidos");
    expect(game!.ops.length).toBe(before);
    await play({ action: "stop" });
  });

  it("print sem a permissão do painel: start falha antes de abrir o Play; no meio da sessão explica e não captura", async () => {
    allowed = false;
    await startPlugin();
    const blocked = await play({ action: "start", shot: true });
    expect(blocked.isError).toBe(true);
    expect(blocked.text).toContain("Capturas de tela");
    expect(plugin!.received.some((c) => c.type === "run_playtest")).toBe(false);
    expect(bridge.play.active).toBe(false);

    // Sem pedir print, a sessão funciona; pedir print depois explica o que fazer.
    expect((await play({ action: "start" })).isError).toBe(false);
    const mid = await play({ action: "do", steps: ["shot"] });
    expect(mid.isError).toBe(true);
    expect(mid.text).toContain("encerre (stop)");
    expect(captures).toBe(0);
    await play({ action: "stop" });
  });

  it("jogo que não se conecta: start devolve erro com as causas comuns e libera a sessão", async () => {
    gameOpts = { noHello: true };
    await startPlugin({ run_playtest: () => new Promise((resolve) => setTimeout(() => resolve({ ok: false }), 50)) });
    const r = await play({ action: "start" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("não consegui entrar no jogo");
    expect(r.text).toContain("studio_run_playtest");
    expect(bridge.play.active).toBe(false);
  });

  it("erro do jogo em um passo chega como erro da ferramenta", async () => {
    gameOpts = {
      handler: (op) => {
        if (op === "do") throw new Error("Humanoid sumiu");
        return {};
      },
    };
    await startPlugin();
    // O start roda "state/around" e falha: o erro do jogo aparece e a sessão continua utilizável para stop.
    const r = await play({ action: "start" });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("Humanoid sumiu");
    await play({ action: "stop" });
  });

  it("jogo que termina sozinho: do mostra o resultado final uma vez", async () => {
    let finishPlaytest: (v: unknown) => void = () => undefined;
    await startPlugin({
      run_playtest: (params) => {
        game = new FakeGame(params, gameOpts);
        return new Promise((resolve) => {
          finishPlaytest = resolve;
        });
      },
    });
    await play({ action: "start" });
    finishPlaytest({ ok: true, durationSeconds: 3, checks: [], errors: [] });
    await new Promise((r) => setTimeout(r, 50));
    const r = await play({ action: "do", steps: ["jump"] });
    expect(r.isError).toBe(true);
    expect(r.text).toContain("já foi encerrado");
    expect(r.text).toContain("Resultado final");
    expect((await play({ action: "stop" })).text).toContain("Não há jogo em andamento");
  });
});

describe("canal /play da ponte (segurança)", () => {
  let bridge: StudioBridge;
  let base: string;

  beforeEach(async () => {
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 200, defaultCallTimeoutMs: 1000 });
    await bridge.start();
    base = `http://127.0.0.1:${bridge.port}`;
  });
  afterEach(async () => {
    await bridge.stop();
  });

  it("sem sessão aberta ou com token errado responde 403", async () => {
    expect((await fetch(`${base}/play/hello?token=x`, { method: "POST", body: "{}" })).status).toBe(403);
    const { token } = bridge.play.open(1000);
    expect((await fetch(`${base}/play/poll`)).status).toBe(403);
    expect((await fetch(`${base}/play/poll?token=errado`)).status).toBe(403);
    expect((await fetch(`${base}/play/result?token=errado`, { method: "POST", body: "{}" })).status).toBe(403);
    expect((await fetch(`${base}/play/hello?token=${token}`, { method: "POST", body: "{}" })).status).toBe(200);
    bridge.play.close();
  });

  it("navegadores (Origin) são bloqueados mesmo com o token certo", async () => {
    const { token } = bridge.play.open(1000);
    const res = await fetch(`${base}/play/poll?token=${token}`, { headers: { origin: "https://exemplo.com" } });
    expect(res.status).toBe(403);
    bridge.play.close();
  });

  it("resultado de comando desconhecido dá 404 e o token deixa de valer ao fechar", async () => {
    const { token } = bridge.play.open(1000);
    await fetch(`${base}/play/hello?token=${token}`, { method: "POST", body: "{}" });
    const unknown = await fetch(`${base}/play/result?token=${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "nao-existe", ok: true }),
    });
    expect(unknown.status).toBe(404);
    bridge.play.close();
    expect((await fetch(`${base}/play/poll?token=${token}`)).status).toBe(403);
  });

  it("poll sem comando responde 204 depois do tempo", async () => {
    const { token } = bridge.play.open(1000);
    await fetch(`${base}/play/hello?token=${token}`, { method: "POST", body: "{}" });
    expect((await fetch(`${base}/play/poll?token=${token}`)).status).toBe(204);
    bridge.play.close();
  });
});
