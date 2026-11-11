import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import {
  analyze,
  colorName,
  compareImages,
  cropFractions,
  decodeImage,
  deltaE,
  dominantColors,
  encodePng,
  formatAnalysis,
  horizonPercent,
  resize,
  type Raster,
} from "../src/imageCompare.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { FakePlugin } from "./fakePlugin.js";

function solid(width: number, height: number, rgb: [number, number, number]): Raster {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = rgb[0];
    data[i + 1] = rgb[1];
    data[i + 2] = rgb[2];
    data[i + 3] = 255;
  }
  return { width, height, data };
}

/** Céu em cima, chão embaixo, uma "casa" vermelha no meio. */
function scene(sky: [number, number, number], ground: [number, number, number], house: [number, number, number], width = 160, height = 90): Raster {
  const img = solid(width, height, sky);
  const horizon = Math.floor(height * 0.5);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      let c = sky;
      if (y >= horizon) c = ground;
      if (x > width * 0.4 && x < width * 0.6 && y > height * 0.3 && y < height * 0.7) c = house;
      img.data[i] = c[0];
      img.data[i + 1] = c[1];
      img.data[i + 2] = c[2];
    }
  }
  return img;
}

describe("imageCompare", () => {
  it("decodifica PNG e recusa formatos desconhecidos", () => {
    const png = encodePng(solid(4, 3, [10, 20, 30]));
    const img = decodeImage(png);
    expect([img.width, img.height]).toEqual([4, 3]);
    expect([...img.data.slice(0, 4)]).toEqual([10, 20, 30, 255]);
    expect(() => decodeImage(Buffer.from("GIF89a....."))).toThrow(/PNG ou JPEG/);
  });

  it("nomeia cores em português e mede diferença", () => {
    expect(colorName([135, 206, 235])).toBe("azul claro");
    expect(colorName([20, 20, 20])).toBe("preto");
    expect(colorName([200, 40, 30])).toBe("vermelho");
    expect(colorName([90, 60, 30])).toMatch(/^marrom/);
    expect(deltaE([10, 10, 10], [10, 10, 10])).toBe(0);
    expect(deltaE([255, 0, 0], [0, 0, 255])).toBeGreaterThan(50);
  });

  it("acha as cores dominantes com a porcentagem de cada uma", () => {
    const img = scene([135, 206, 235], [80, 140, 60], [200, 40, 30]);
    const palette = dominantColors(img, 4);
    expect(palette[0].percent).toBeGreaterThanOrEqual(40);
    const names = palette.map((p) => p.name);
    expect(names).toContain("azul claro");
    expect(names.some((n) => n.startsWith("verde"))).toBe(true);
    expect(names).toContain("vermelho");
  });

  it("estima o horizonte e monta o mapa de cores", () => {
    const img = scene([135, 206, 235], [60, 90, 40], [200, 40, 30]);
    const horizon = horizonPercent(img)!;
    expect(horizon).toBeGreaterThan(40);
    expect(horizon).toBeLessThan(60);
    const a = analyze(img, 8, 4);
    expect(a.map).toHaveLength(4);
    expect(a.map[0]).toHaveLength(8);
    const text = formatAnalysis(a);
    expect(text).toContain("Paleta");
    expect(text).toContain("horizonte");
  });

  it("imagens iguais dão semelhança máxima; recorte e redução funcionam", () => {
    const img = scene([135, 206, 235], [80, 140, 60], [200, 40, 30]);
    const same = compareImages(img, img);
    expect(same.score).toBe(100);
    expect(same.report).toContain("Nenhuma região com diferença grande");
    expect(resize(img, 20, 10).width).toBe(20);
    const cropped = cropFractions(img, [0.25, 0, 0.25, 0]);
    expect(cropped.width).toBe(80);
    expect(cropped.height).toBe(90);
  });

  it("um mapa vazio não passa por fiel: a nota cai e o relatório diz que faltam objetos", () => {
    // Referência: céu, grama e um castelo (torres, muralha, telhados, portão). É o caso que dava 84/100 com o mapa vazio.
    const W = 640;
    const H = 360;
    const sky: [number, number, number] = [110, 170, 235];
    const grass: [number, number, number] = [86, 140, 70];
    const stone: [number, number, number] = [140, 140, 134];
    const roof: [number, number, number] = [122, 59, 46];
    const wood: [number, number, number] = [92, 63, 37];
    type Paint = (x: number, y: number) => number[];
    const make = (paint: Paint, noise = 0): Raster => {
      const data = new Uint8Array(W * H * 4);
      let seed = 7;
      const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const c = paint(x / W, y / H).map((v) => Math.max(0, Math.min(255, v + (noise ? (rnd() - 0.5) * 2 * noise : 0))));
          data.set([c[0], c[1], c[2], 255], (y * W + x) * 4);
        }
      }
      return { width: W, height: H, data };
    };
    const empty: Paint = (_x, y) => (y < 0.55 ? sky : grass);
    const castle: Paint = (x, y) => {
      const tower = (cx: number) => Math.abs(x - cx) < 0.045 && y > 0.22 && y < 0.62;
      const cap = (cx: number) => Math.abs(x - cx) < 0.06 && y > 0.14 && y <= 0.22;
      if (cap(0.36) || cap(0.64)) return roof;
      if (tower(0.36) || tower(0.64)) return stone;
      if (x > 0.36 && x < 0.64 && y > 0.36 && y < 0.62) return Math.abs(x - 0.5) < 0.03 && y > 0.48 ? wood : stone;
      return empty(x, y);
    };
    const ref = make(castle);
    const vazio = compareImages(ref, make(empty));
    expect(vazio.score).toBeLessThan(70); // a regra de parada do /replicar é ≥ 80
    expect(vazio.detailScore).toBeLessThan(50);
    expect(vazio.report).toContain("faltam objetos");
    // O que está perto de pronto continua com nota alta, e acima do mapa vazio.
    const close = {
      ruido: compareImages(ref, make(castle, 8)),
      escuro: compareImages(ref, make((x, y) => castle(x, y).map((v) => v * 0.88))),
      deslocado: compareImages(ref, make((x, y) => castle(x + 0.03, y))),
    };
    expect(close.ruido.score).toBeGreaterThanOrEqual(97); // ruído de compressão não conta como contorno
    for (const [name, result] of Object.entries(close)) {
      expect(result.score, name).toBeGreaterThanOrEqual(80);
      expect(result.score, name).toBeGreaterThan(vazio.score + 15);
    }
    // Objeto no lugar errado: o detalhe existe, mas em outro ponto.
    const errado = compareImages(ref, make((x, y) => castle(x + 0.3, y)));
    expect(errado.score).toBeLessThan(75);
    expect(errado.report).toContain("em lugares diferentes");
    // E o contrário: o jogo com coisa a mais que a referência também perde nota.
    expect(compareImages(make(empty), ref).score).toBeLessThan(70);
  });

  it("aponta cor que falta, brilho e a região mais diferente", () => {
    const ref = scene([135, 206, 235], [80, 140, 60], [200, 40, 30]);
    const dark = scene([20, 20, 40], [30, 40, 30], [200, 40, 30]);
    const result = compareImages(ref, dark);
    expect(result.score).toBeLessThan(70);
    expect(result.report).toContain("mais escuro");
    expect(result.report).toContain("Cores da referência que faltam");
    expect(result.report).toContain("no topo");
    expect(result.worst.length).toBeGreaterThan(0);
    // O painel lado a lado é um PNG com três painéis.
    const panel = decodeImage(result.sideBySide);
    expect(panel.width).toBeGreaterThan(ref.width);
  });

  it("avisa quando as proporções são diferentes", () => {
    const wide = scene([135, 206, 235], [80, 140, 60], [200, 40, 30], 160, 90);
    const tall = scene([135, 206, 235], [80, 140, 60], [200, 40, 30], 90, 160);
    expect(compareImages(wide, tall).report).toContain("proporções diferentes");
  });
});

describe("studio_reference e studio_ui", () => {
  let root: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  let captured: Raster = scene([135, 206, 235], [80, 140, 60], [200, 40, 30]);
  let built: Record<string, unknown>[] = [];

  beforeEach(async () => {
    built = [];
    captured = scene([135, 206, 235], [80, 140, 60], [200, 40, 30]);
    root = await mkdtemp(join(tmpdir(), "ragb-ref-"));
    await mkdir(join(root, ".roblox-ai", "references"), { recursive: true });
    await writeFile(join(root, ".roblox-ai", "references", "ceu.png"), encodePng(scene([135, 206, 235], [80, 140, 60], [200, 40, 30])));
    await writeFile(join(root, "nao-e-imagem.txt"), "oi");
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(root), {
      captureScreen: async () => encodePng(captured).toString("base64"),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      screenshot_check: () => ({ allowed: true }),
      build: (p) => {
        built.push(p);
        return { created: 3, paths: ["StarterGui/HUD"], errors: [] };
      },
    });
    await plugin.hello();
    plugin.start();
  });

  afterEach(async () => {
    await plugin?.stop();
    await client.close();
    await bridge.stop();
    await rm(root, { recursive: true, force: true });
  });

  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const content = r.content as { type: string; text?: string }[];
    return { isError: r.isError === true, text: content.filter((c) => c.type === "text").map((c) => c.text).join("\n"), images: content.filter((c) => c.type === "image").length };
  };

  it("analyze lê a referência pelo nome (pasta references) e devolve paleta e mapa", async () => {
    const r = await call("studio_reference", { action: "analyze", image: "ceu.png" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Paleta");
    expect(r.text).toContain("azul claro");
    expect(r.text).toContain("Mapa de cores");
  });

  it("compare captura o jogo agora, recorta e devolve o painel + relatório", async () => {
    const same = await call("studio_reference", { action: "compare", image: "ceu.png" });
    expect(same.images).toBe(1);
    expect(same.text).toContain("Semelhança 100/100");
    captured = scene([20, 20, 40], [30, 40, 30], [200, 40, 30]);
    const diff = await call("studio_reference", { action: "compare", image: "ceu.png", crop: [0.1, 0.1, 0.1, 0.1] });
    expect(diff.text).toContain("recortado");
    expect(diff.text).toContain("mais escuro");
  });

  it("compare com um arquivo de print já salvo (shot) não precisa de permissão", async () => {
    await writeFile(join(root, "meu-print.png"), encodePng(scene([135, 206, 235], [80, 140, 60], [200, 40, 30])));
    const r = await call("studio_reference", { action: "compare", image: "ceu.png", shot: join(root, "meu-print.png") });
    expect(r.text).toContain("Semelhança 100/100");
  });

  it("erros claros: arquivo inexistente e formato errado", async () => {
    const missing = await call("studio_reference", { action: "analyze", image: "nao-existe.png" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("não achei a imagem");
    const wrong = await call("studio_reference", { action: "analyze", image: join(root, "nao-e-imagem.txt") });
    expect(wrong.isError).toBe(true);
    expect(wrong.text).toContain("PNG ou JPEG");
  });

  it("studio_ui monta a ScreenGui com a moldura na proporção da referência", async () => {
    const r = await call("studio_ui", {
      name: "HUD",
      refSize: [1920, 1080],
      elements: [
        { type: "bar", x: 0.02, y: 0.03, w: 0.25, h: 0.04, color: "#222222", fill: 0.7, fillColor: "#e53935", radius: 12 },
        { type: "text", text: "Moedas 120", x: 0.85, y: 0.03, w: 0.13, h: 0.05, align: "right", children: [{ x: 0, y: 0, w: 0.5, h: 1, color: "#ffffff" }] },
      ],
    });
    expect(r.isError).toBe(false);
    const call0 = built[0] as { parent: string; replaceExisting: boolean; nodes: { className: string; name: string; children: { className: string; properties?: Record<string, unknown>; children?: { className: string; properties?: Record<string, unknown> }[] }[] }[] };
    expect(call0.parent).toBe("StarterGui");
    expect(call0.replaceExisting).toBe(true);
    const gui = call0.nodes[0];
    expect(gui.className).toBe("ScreenGui");
    const frame = gui.children[0];
    expect(frame.children![0].className).toBe("UIAspectRatioConstraint");
    expect(frame.children![0].properties!.AspectRatio).toBe(1.7778);
    const bar = frame.children!.find((c) => c.className === "Frame")! as unknown as { children: { className: string; name?: string; properties: Record<string, unknown> }[] };
    expect(bar.children.some((c) => c.className === "UICorner")).toBe(true);
    const fill = bar.children.find((c) => c.name === "Preenchimento")!;
    expect(fill.properties.Size).toEqual([0.7, 0, 1, 0]);
  });

  it("studio_ui recusa medidas que não são frações e passa de 150 elementos", async () => {
    const bad = await call("studio_ui", { refSize: [1920, 1080], elements: [{ x: 100, y: 0, w: 0.2, h: 0.1 }] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("frações");
    const many = await call("studio_ui", {
      refSize: [1920, 1080],
      elements: [{ x: 0, y: 0, w: 0.1, h: 0.1, children: Array.from({ length: 160 }, () => ({ x: 0, y: 0, w: 0.1, h: 0.1 })) }],
    });
    expect(many.isError).toBe(true);
    expect(many.text).toContain("150");
  });
});
