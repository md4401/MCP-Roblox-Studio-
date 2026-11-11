import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIGHT_COMMANDS, PROTOCOL_VERSION } from "../src/bridge/protocol.js";
import { StudioBridge } from "../src/bridge/server.js";
import { FakePlugin } from "./fakePlugin.js";

/** Um comando pesado que só termina quando o teste manda. */
function gate() {
  let release!: (value: unknown) => void;
  const done = new Promise((r) => (release = r));
  return { done, release };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("comandos leves enquanto o plugin está ocupado", () => {
  let bridge: StudioBridge;
  let base: string;
  let plugin: FakePlugin;

  beforeEach(async () => {
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 2000, defaultCallTimeoutMs: 3000 });
    base = `http://127.0.0.1:${await bridge.start()}`;
  });
  afterEach(async () => {
    await plugin?.stop();
    await bridge.stop();
  });

  const connect = async (handlers: ConstructorParameters<typeof FakePlugin>[1], protocolVersion = PROTOCOL_VERSION) => {
    plugin = new FakePlugin(base, handlers);
    plugin.concurrent = protocolVersion >= 4;
    await plugin.hello({ placeName: "Jogo", placeId: 1, windowId: "w1", protocolVersion });
    plugin.start();
  };

  it("a lista de comandos leves do plugin é a mesma do servidor", () => {
    const source = readFileSync(join(import.meta.dirname, "..", "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    const block = /local LIGHT_COMMANDS = \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? "";
    const inPlugin = [...block.matchAll(/(\w+) = true/g)].map((m) => m[1]).sort();
    expect(inPlugin).toEqual([...LIGHT_COMMANDS].sort());
    // Todo comando leve tem handler no plugin.
    for (const name of LIGHT_COMMANDS) expect(source).toContain(`handlers.${name} = function`);
  });

  it("o chat e o Output são atendidos no meio de um comando pesado; os pesados continuam um por vez, em ordem", async () => {
    const first = gate();
    const order: string[] = [];
    await connect({
      build: async (p) => {
        order.push(`build ${String(p.n)} começou`);
        if (p.n === 1) await first.done;
        order.push(`build ${String(p.n)} terminou`);
        return p.n;
      },
      chat_append: () => (order.push("chat"), {}),
      get_output: () => (order.push("output"), { entries: [] }),
    });
    const heavy1 = bridge.call("build", { n: 1 });
    await sleep(50);
    const heavy2 = bridge.call("build", { n: 2 });
    // Leves chegam e voltam com o primeiro build ainda rodando.
    await expect(bridge.call("chat_append", { kind: "claude", text: "oi" }, 1000)).resolves.toEqual({});
    await expect(bridge.call("get_output", {}, 1000)).resolves.toEqual({ entries: [] });
    expect(order).toEqual(["build 1 começou", "chat", "output"]);
    first.release(undefined);
    await expect(heavy1).resolves.toBe(1);
    // O segundo build sai assim que o primeiro termina (sem esperar o poll de 2 s expirar).
    const started = Date.now();
    await expect(heavy2).resolves.toBe(2);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(order).toEqual(["build 1 começou", "chat", "output", "build 1 terminou", "build 2 começou", "build 2 terminou"]);
  });

  it("sem comando pesado em andamento a ordem de chegada é mantida, inclusive entre leves e pesados", async () => {
    const order: string[] = [];
    plugin = new FakePlugin(base, { build: () => (order.push("build"), 1), chat_append: () => (order.push("chat"), {}) });
    await plugin.hello({ placeName: "Jogo", windowId: "w1", protocolVersion: PROTOCOL_VERSION });
    // Tudo entra na fila antes de o plugin começar a buscar.
    const calls = [bridge.call("build"), bridge.call("chat_append"), bridge.call("build")];
    plugin.start();
    await Promise.all(calls);
    expect(order).toEqual(["build", "chat", "build"]);
  });

  it("durante um jogo (studio_play) o chat passa, mas editar continua bloqueado", async () => {
    await connect({ run_playtest: () => new Promise(() => undefined), chat_append: () => ({ shown: true }), status: () => ({ ok: true }) });
    const { token } = bridge.play.open(5000);
    bridge.call("run_playtest", { token, interactive: true }, 5000).catch(() => undefined);
    await sleep(50);
    await expect(bridge.call("chat_append", { kind: "claude", text: "achei um bug" }, 1000)).resolves.toEqual({ shown: true });
    await expect(bridge.call("status", {}, 1000)).resolves.toEqual({ ok: true });
    await expect(bridge.call("build", { parent: "Workspace", nodes: [] })).rejects.toThrow(/sessão de jogo/);
    bridge.play.close("fim do teste");
  });

  it("com um plugin antigo (protocolo 3) o chat durante o jogo continua recusado na hora, com a explicação", async () => {
    const playing = gate(); // o plugin antigo fica preso no run_playtest até o jogo acabar
    await connect({ run_playtest: () => playing.done, chat_append: () => ({}) }, 3);
    const { token } = bridge.play.open(5000);
    bridge.call("run_playtest", { token, interactive: true }, 5000).catch(() => undefined);
    await sleep(50);
    await expect(bridge.call("chat_append", { kind: "claude", text: "oi" }, 1000)).rejects.toThrow(/sessão de jogo/);
    bridge.play.close("fim do teste");
    playing.release({});
  });
});
