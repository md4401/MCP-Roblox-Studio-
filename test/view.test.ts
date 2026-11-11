import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { ProjectStore } from "../src/project/store.js";
import { screenshotSteps } from "../src/screenshot.js";
import { createMcpServer } from "../src/server.js";
import { renderMap, type MapSample } from "../src/tools/view.js";
import { FakePlugin, type FakeHandler } from "./fakePlugin.js";

describe("captura de tela por sistema", () => {
  it("macOS captura sem som e reduz com sips", () => {
    expect(screenshotSteps("darwin", "/tmp/a.png", 1280)).toEqual([
      [
        { cmd: "screencapture", args: ["-x", "-t", "png", "/tmp/a.png"] },
        { cmd: "sips", args: ["-Z", "1280", "/tmp/a.png"] },
      ],
    ]);
  });

  it("Windows usa PowerShell com escala e escapa o caminho", () => {
    const [[step]] = screenshotSteps("win32", "C:\\Users\\O'Neil\\a.png", 1000);
    expect(step.cmd).toBe("powershell");
    const script = step.args.at(-1)!;
    expect(script).toContain("CopyFromScreen");
    expect(script).toContain("1000 / [Math]::Max");
    expect(script).toContain("'C:\\Users\\O''Neil\\a.png'");
  });

  it("Linux tenta ImageMagick e depois gnome-screenshot; outros sistemas não são suportados", () => {
    const options = screenshotSteps("linux", "/tmp/a.png");
    expect(options.map((o) => o[0].cmd)).toEqual(["import", "gnome-screenshot"]);
    expect(() => screenshotSteps("aix", "/tmp/a.png")).toThrow(/não suportada/);
  });
});

describe("mapa em texto", () => {
  const sample: MapSample = {
    center: [0, 0],
    size: 40,
    resolution: 4,
    cell: 10,
    names: ["Grass", "Water", "Part:Plastic"],
    // linha 0: grama grama água água; linha 1: grama peça peça água; linha 2: vazio...; linha 3: grama x4
    materials: [1, 1, 2, 2, 1, 3, 3, 2, 0, 0, 0, 0, 1, 1, 1, 1],
    heights: [10, 10, 0, 0, 10, 20, 20, 0, 0, 0, 0, 0, 5, 5, 5, 5],
    minHeight: 0,
    maxHeight: 20,
  };

  it("desenha materiais, alturas, legenda e orientação", () => {
    const out = renderMap(sample);
    expect(out).toContain("Mapa 4x4 centrado em x=0, z=0; 40 studs (célula 10)");
    expect(out).toContain(",=Grass");
    expect(out).toContain("~=Water");
    expect(out).toContain("#=peça Plastic");
    const lines = out.split("\n");
    const mat = lines.indexOf("Materiais:");
    expect(lines.slice(mat + 1, mat + 5)).toEqual([",,~~", ",##~", "", ",,,,"]);
    const alt = lines.findIndex((l) => l.startsWith("Alturas"));
    expect(lines.slice(alt + 1, alt + 5)).toEqual(["5500", "5990", "", "2222"]);
  });
});

describe("studio_view", () => {
  let root: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  let captures = 0;
  let restores = 0;
  let lastCapture: unknown;

  const start = async (handlers: Record<string, FakeHandler>) => {
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      view_restore: () => {
        restores += 1;
        return { restored: true };
      },
      ...handlers,
    });
    await plugin.hello();
    plugin.start();
  };

  beforeEach(async () => {
    captures = 0;
    restores = 0;
    root = await mkdtemp(join(tmpdir(), "ragb-view-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(root), {
      captureScreen: async (opts) => {
        captures += 1;
        lastCapture = opts;
        return "iVBORw0KGgo=";
      },
    });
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

  it("screenshot devolve imagem e restaura a câmera", async () => {
    let prepared: Record<string, unknown> = {};
    await start({
      view_prepare: (p) => {
        prepared = p;
        return { center: [0, 5, 0], distance: 42 };
      },
    });
    const r = await client.callTool({ name: "studio_view", arguments: { mode: "screenshot", target: "Workspace/Vila" } });
    const content = r.content as { type: string; data?: string; mimeType?: string; text?: string }[];
    expect(content[0]).toEqual({ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" });
    expect(content[1].text).toContain("Workspace/Vila (iso, distância 42)");
    expect(prepared).toMatchObject({ target: "Workspace/Vila", angle: "iso", forScreenshot: true });
    expect(captures).toBe(1);
    expect(restores).toBe(1);
  });

  it("a captura procura a janela do lugar desta sessão; com várias janelas, print sem marcadores vem com o aviso de outro jogo", async () => {
    const handlers = { screenshot_check: () => ({ allowed: true }), viewport_markers: () => ({ viewport: [800, 600] }) };
    const windows = [];
    for (const [windowId, placeName] of [["w1", "Obby"], ["w2", "Tycoon"]]) {
      const w = new FakePlugin(`http://127.0.0.1:${bridge.port}`, handlers);
      await w.hello({ placeName, placeId: 0, windowId, protocolVersion: 4 });
      w.start();
      windows.push(w);
    }
    try {
      await client.callTool({ name: "studio_status", arguments: { use: "Tycoon" } });
      const r = await client.callTool({ name: "studio_view", arguments: { mode: "screen" } });
      const text = (r.content as { type: string; text?: string }[]).find((c) => c.type === "text")!.text!;
      expect(lastCapture).toMatchObject({ focus: true, window: "Tycoon" });
      // O print de mentira não tem marcadores: com duas janelas, pode ser a do outro jogo.
      expect(text).toContain("2 janelas do Studio conectadas");
      expect(text).toContain('"Tycoon"');
      expect(text).toContain("OUTRO jogo");
      // Com uma janela só não há o que confundir.
      await windows[0].stop();
      await new Promise((resolve) => setTimeout(resolve, 400));
      const single = await client.callTool({ name: "studio_view", arguments: { mode: "screen" } });
      const singleText = (single.content as { type: string; text?: string }[]).find((c) => c.type === "text")!.text!;
      if ((await bridge.status()).windows.length === 1) expect(singleText).not.toContain("OUTRO jogo");
    } finally {
      for (const w of windows) await w.stop();
    }
  });

  it("captura bloqueada no plugin vira erro explicativo, sem capturar", async () => {
    await start({
      view_prepare: () => {
        throw new Error("capturas de tela estão bloqueadas: o usuário precisa ligar 'Capturas de tela pela IA'");
      },
    });
    const r = await client.callTool({ name: "studio_view", arguments: { mode: "screenshot", target: "Workspace" } });
    expect(r.isError).toBe(true);
    expect((r.content as { text: string }[])[0].text).toContain("bloqueadas");
    expect(captures).toBe(0);
  });

  it("focus só aponta a câmera; map desenha em texto", async () => {
    await start({
      view_prepare: (p) => {
        expect(p.forScreenshot).toBe(false);
        return { center: [0, 0, 0], distance: 30 };
      },
      map_sample: (p) => ({
        center: p.center,
        size: p.size,
        resolution: 4,
        cell: 50,
        names: ["Sand"],
        materials: Array(16).fill(1),
        heights: Array(16).fill(3),
        minHeight: 3,
        maxHeight: 3,
      }),
    });
    const focus = await client.callTool({ name: "studio_view", arguments: { mode: "focus", position: [0, 0, 0] } });
    expect((focus.content as { text: string }[])[0].text).toContain("Câmera apontada");
    expect(restores).toBe(0);
    const map = await client.callTool({ name: "studio_view", arguments: { mode: "map", center: [10, 20], size: 200 } });
    const out = (map.content as { text: string }[])[0].text;
    expect(out).toContain("centrado em x=10, z=20");
    expect(out).toContain("....");
    expect(captures).toBe(0);
  });
});
