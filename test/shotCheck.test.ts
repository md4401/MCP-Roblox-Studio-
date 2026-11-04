import { describe, expect, it, vi } from "vitest";
import { PlayChannel } from "../src/bridge/play.js";
import { contactSheet, decodeImage, encodePng, type Raster } from "../src/imageCompare.js";
import { MAX_PLAYTEST_SHOTS, ShotScheduler, describeShot } from "../src/playtestShots.js";
import { ShotTaker, cropToViewport, findViewportMarkers, inspectShot, processShot } from "../src/shotCheck.js";

/** Imagem com ruído suave (não é "de uma cor só"), em tons de verde/azul. */
function scene(width: number, height: number, seed = 1): Raster {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = 40 + ((x * 3 + seed * 17) % 60);
      data[i + 1] = 90 + ((y * 2 + x + seed * 5) % 120);
      data[i + 2] = 120 + ((x + y * 3) % 90);
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

function fill(img: Raster, x: number, y: number, w: number, h: number, rgb: [number, number, number]): void {
  for (let yy = y; yy < y + h; yy++) {
    for (let xx = x; xx < x + w; xx++) {
      const i = (yy * img.width + xx) * 4;
      img.data[i] = rgb[0];
      img.data[i + 1] = rgb[1];
      img.data[i + 2] = rgb[2];
    }
  }
}

/** Janela 400x300 com a viewport em (60,30)-(340,240) e marcadores de 6 px nos cantos. */
function windowWithViewport(skipCorner?: number): Raster {
  const img = scene(400, 300);
  fill(img, 0, 0, 400, 30, [45, 45, 45]); // barra do Studio
  fill(img, 0, 0, 60, 300, [50, 50, 55]); // Explorer
  const corners: [number, number][] = [
    [60, 30],
    [334, 30],
    [60, 234],
    [334, 234],
  ];
  corners.forEach(([x, y], i) => {
    if (i !== skipCorner) fill(img, x, y, 6, 6, [255, 0, 255]);
  });
  return img;
}

const solid = (rgb: [number, number, number]): Raster => {
  const img = scene(64, 36);
  fill(img, 0, 0, 64, 36, rgb);
  return img;
};

describe("recorte da viewport pelos marcadores", () => {
  it("acha os quatro cantos e corta só a viewport, sem os marcadores", () => {
    const found = findViewportMarkers(windowWithViewport());
    expect(found).toMatchObject({ x: 60, y: 30, width: 280, height: 210, marker: 6, corners: 4 });
    if ("reason" in found) throw new Error(found.reason);
    const cropped = cropToViewport(windowWithViewport(), found);
    expect(cropped.width).toBe(280 - 14);
    expect(cropped.height).toBe(210 - 14);
    // Nenhum pixel magenta sobra na imagem cortada.
    for (let i = 0; i < cropped.data.length; i += 4) {
      expect(cropped.data[i] === 255 && cropped.data[i + 1] === 0 && cropped.data[i + 2] === 255).toBe(false);
    }
  });

  it("aceita três cantos (o quarto coberto por um botão do Studio)", () => {
    expect(findViewportMarkers(windowWithViewport(1))).toMatchObject({ x: 60, y: 30, width: 280, height: 210, corners: 3 });
  });

  it("explica quando não há marcadores ou a proporção não bate com a viewport", () => {
    expect(findViewportMarkers(scene(200, 100))).toEqual({ reason: expect.stringContaining("nenhum marcador") });
    expect(findViewportMarkers(windowWithViewport(), [1000, 300])).toEqual({ reason: expect.stringContaining("proporção") });
    expect(findViewportMarkers(windowWithViewport(), [280, 210])).toMatchObject({ corners: 4 });
  });

  it("ignora uma mancha magenta solta na cena", () => {
    const img = windowWithViewport();
    fill(img, 200, 120, 5, 5, [250, 10, 250]);
    expect(findViewportMarkers(img)).toMatchObject({ x: 60, y: 30, width: 280, height: 210 });
  });
});

describe("conferência do print", () => {
  it("avisa print preto, de uma cor só e igual ao anterior", () => {
    expect(inspectShot(solid([3, 3, 3]))).toEqual({ warnings: [expect.stringContaining("preto")], blank: true });
    expect(inspectShot(solid([120, 160, 200]))).toEqual({ warnings: [expect.stringContaining("uma cor só")], blank: true });
    const a = scene(64, 36, 1);
    expect(inspectShot(a)).toEqual({ warnings: [], blank: false });
    expect(inspectShot(a, scene(64, 36, 1)).warnings).toEqual([expect.stringContaining("igual ao anterior")]);
    expect(inspectShot(a, scene(64, 36, 7)).warnings).toEqual([]);
  });

  it("processShot recorta, devolve PNG novo e mantém imagens que não decodificam", () => {
    const shot = processShot(encodePng(windowWithViewport()).toString("base64"), { markers: true });
    expect(shot.cropped).toBe(true);
    expect(decodeImage(Buffer.from(shot.data, "base64")).width).toBe(266);
    const noMarkers = processShot(encodePng(scene(200, 100)).toString("base64"), { markers: true });
    expect(noMarkers.cropped).toBe(false);
    expect(noMarkers.warnings[0]).toMatch(/não recortei a viewport/);
    expect(processShot("AAA=", { markers: true })).toEqual({ data: "AAA=", warnings: [], blank: false, cropped: false });
  });

  it("ShotTaker refaz uma vez o print preto e lembra o anterior", async () => {
    const black = encodePng(solid([0, 0, 0])).toString("base64");
    const good = encodePng(scene(64, 36)).toString("base64");
    const capture = vi.fn().mockResolvedValueOnce(black).mockResolvedValueOnce(good).mockResolvedValueOnce(good);
    const sleep = vi.fn(async () => undefined);
    const taker = new ShotTaker(capture, 1000, sleep);
    const first = await taker.take({ focus: true });
    expect(sleep).toHaveBeenCalledWith(1000);
    expect(first.data).toBe(good);
    expect(first.warnings).toEqual([]);
    const second = await taker.take({ focus: true });
    expect(second.warnings).toEqual([expect.stringContaining("igual ao anterior")]);
    expect(capture).toHaveBeenCalledWith({ focus: true });
  });
});

describe("folha de contato", () => {
  it("junta as imagens em grade, com número em cada uma", () => {
    const sheet = decodeImage(contactSheet([scene(160, 90), scene(160, 90, 2), scene(160, 90, 3), scene(160, 90, 4)], 100, 3));
    expect(sheet.width).toBe(3 * 100 + 4 * 6);
    expect(sheet.height).toBe(2 * 56 + 3 * 6);
    // A etiqueta do número é preta e o dígito branco.
    const at = (x: number, y: number) => Array.from(sheet.data.subarray((y * sheet.width + x) * 4, (y * sheet.width + x) * 4 + 3));
    expect(at(6 + 4 + 1, 6 + 4 + 1)).toEqual([0, 0, 0]);
    expect(at(6 + 4 + 4 + 4, 6 + 4 + 4)).toEqual([255, 255, 255]);
  });
});

describe("prints pedidos pelo jogo", () => {
  it("shootNow tira na hora, numera na ordem e respeita o limite", async () => {
    const scheduler = new ShotScheduler(async () => "AAA=");
    const first = await scheduler.shootNow("loja aberta");
    expect(first).toMatchObject({ index: 1, label: "loja aberta", data: "AAA=" });
    for (let i = 2; i <= MAX_PLAYTEST_SHOTS; i++) await scheduler.shootNow(`p${i}`);
    expect(await scheduler.shootNow("demais")).toEqual({ error: expect.stringContaining("limite") });
    const shots = await scheduler.stop();
    expect(shots.map((s) => s.label)).toEqual(["loja aberta", "p2", "p3", "p4", "p5", "p6"]);
    expect(await scheduler.shootNow("depois")).toEqual({ error: "o teste já terminou" });
  });

  it("describeShot mostra o nome dado pelo jogo e os avisos", () => {
    const text = describeShot({ index: 2, label: "baú", capturedAtMs: 5000, warnings: ["print quase todo preto"] }, 1000, [
      { t: 1, wall: 2000, label: "outra marca" },
    ]);
    expect(text).toBe("print 2 · ≈ 4 s do Play · 📷 baú · ⚠ print quase todo preto");
    expect(describeShot({ index: 1, label: "x", capturedAtMs: 0 }, undefined, [])).toBe("print 1 · pedido pelo jogo · 📷 x");
  });

  it("POST /play/shot chama quem tira o print e devolve o resultado ao jogo", async () => {
    const channel = new PlayChannel(1000, 1024 * 1024);
    const onShot = vi.fn(async ({ label }: { label: string }) => ({ ok: true, index: label.length }));
    const { token } = channel.open(5000, { onShot });
    const respond = async (route: string, token_: string, body: unknown, on: PlayChannel = channel) => {
      const sent: { status?: number; body?: unknown } = {};
      const res = {
        writeHead: (status: number) => {
          sent.status = status;
          return res;
        },
        end: (data?: string) => {
          sent.body = data ? JSON.parse(data) : undefined;
        },
        writableEnded: false,
        destroyed: false,
        on: () => res,
      };
      const url = new URL(`http://x${route.split(" ")[1]}?token=${token_}`);
      await on.handle(route, url, {} as never, res as never, async () => body);
      return sent;
    };
    expect(await respond("POST /play/shot", token, { label: "loja" })).toEqual({ status: 200, body: { ok: true, index: 4 } });
    expect(onShot).toHaveBeenCalledWith({ label: "loja" });
    expect((await respond("POST /play/shot", "errado", {})).status).toBe(403);
    expect((await respond("GET /play/shot", token, {})).status).toBe(405);
    channel.close();
    const plain = new PlayChannel(1000, 1024);
    const second = plain.open(5000);
    expect(await respond("POST /play/shot", second.token, {}, plain)).toEqual({
      status: 200,
      body: { ok: false, error: expect.stringContaining("não tira prints") },
    });
    plain.close();
  });
});
