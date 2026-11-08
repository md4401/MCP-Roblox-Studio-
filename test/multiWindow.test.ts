import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findWindow, resolveWindow, type WindowInfo } from "../src/bridge/link.js";
import { PROTOCOL_VERSION } from "../src/bridge/protocol.js";
import { StudioBridge } from "../src/bridge/server.js";
import { FakePlugin } from "./fakePlugin.js";

const win = (over: Partial<WindowInfo>): WindowInfo => ({
  windowId: "w",
  sessionId: "s",
  connectedAt: "2026-01-01T00:00:00Z",
  ...over,
});

describe("escolha da janela", () => {
  const a = win({ windowId: "A", placeName: "Obby", placeId: 10, connectedAt: "2026-01-01T00:00:01Z" });
  const b = win({ windowId: "B", placeName: "Tycoon", placeId: 0, connectedAt: "2026-01-01T00:00:02Z" });

  it("uma janela só serve para todos; nenhuma explica como conectar", () => {
    expect(resolveWindow([a], {})).toBe(a);
    expect(resolveWindow([a], { place: { placeName: "Outro" } })).toBe(a);
    expect(resolveWindow([], {})).toEqual({ problem: expect.stringContaining("nenhuma janela") });
  });

  it("com várias: fixada, depois o lugar do projeto (placeId ou nome), senão erro com a lista", () => {
    expect(resolveWindow([a, b], { pin: "B" })).toBe(b);
    expect(resolveWindow([a, b], { place: { placeId: 10 } })).toBe(a);
    expect(resolveWindow([a, b], { place: { placeName: "tycoon" } })).toBe(b);
    const problem = resolveWindow([a, b], {});
    expect(problem).toEqual({ problem: expect.stringContaining('"Obby" (placeId 10), "Tycoon"') });
    expect(resolveWindow([a, b], { pin: "sumiu" })).toEqual({ problem: expect.stringContaining("desconectou") });
  });

  it("findWindow aceita windowId, placeId, nome ou parte do nome", () => {
    expect(findWindow([a, b], "B")).toBe(b);
    expect(findWindow([a, b], "10")).toBe(a);
    expect(findWindow([a, b], "tyc")).toBe(b);
    expect(findWindow([a, b], "nada")).toBeUndefined();
  });
});

describe("ponte com várias janelas do Studio", () => {
  let bridge: StudioBridge;
  const plugins: FakePlugin[] = [];
  const open = async (windowId: string | undefined, placeName: string, placeId = 0) => {
    const plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      quem: () => ({ placeName }),
      run_playtest: () => "rodou",
    });
    await plugin.hello({ placeName, placeId, protocolVersion: PROTOCOL_VERSION, ...(windowId ? { windowId } : {}) });
    plugin.start();
    plugins.push(plugin);
    return plugin;
  };

  beforeEach(async () => {
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000, label: "Obby do Rafa" });
    await bridge.start();
  });

  afterEach(async () => {
    for (const p of plugins.splice(0)) await p.stop();
    await bridge.stop();
  });

  it("duas janelas ficam conectadas juntas e cada comando vai para a janela escolhida", async () => {
    const obby = await open("A", "Obby", 10);
    const tycoon = await open("B", "Tycoon");
    expect(bridge.listWindows().map((w) => w.placeName).sort()).toEqual(["Obby", "Tycoon"]);
    expect(obby.stoppedReason).toBeNull();
    await expect(bridge.call("quem")).rejects.toThrow(/Não sei em qual janela.*2 janelas/);
    bridge.target = { place: { placeId: 10 } };
    expect(await bridge.call("quem")).toEqual({ placeName: "Obby" });
    bridge.target = { pin: "B" };
    expect(await bridge.call("quem")).toEqual({ placeName: "Tycoon" });
    // O comando chega com a origem (rótulo da sessão do Claude) para o Ctrl+Z e o status do chat.
    expect(tycoon.received.at(-1)).toMatchObject({ type: "quem", origin: "Obby do Rafa" });
  });

  it("a mesma janela reconectando substitui só a própria sessão", async () => {
    const first = await open("A", "Obby");
    const other = await open("B", "Tycoon");
    await open("A", "Obby");
    await expect.poll(() => first.stoppedReason).toBe("superseded");
    expect(other.stoppedReason).toBeNull();
    expect(bridge.listWindows()).toHaveLength(2);
  });

  it("jogo rodando trava só a janela dele", async () => {
    await open("A", "Obby");
    await open("B", "Tycoon");
    bridge.target = { pin: "A" };
    const { token, hello } = bridge.play.open(5000);
    hello.catch(() => undefined);
    // Antes do run_playtest, a própria sessão espera (o jogo vai começar).
    await expect(bridge.call("quem")).rejects.toThrow(/sessão de jogo/);
    await expect(bridge.call("run_playtest", { interactive: true, token })).resolves.toBe("rodou");
    expect(bridge.listWindows().find((w) => w.windowId === "A")?.playing).toBe(true);
    await expect(bridge.call("quem")).rejects.toThrow(/sessão de jogo/);
    bridge.target = { pin: "B" };
    expect(await bridge.call("quem")).toEqual({ placeName: "Tycoon" });
    bridge.play.close();
  });
});
