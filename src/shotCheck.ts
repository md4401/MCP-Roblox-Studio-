import { decodeImage, deltaE, encodePng, resize, type Raster, type RGB } from "./imageCompare.js";
import type { CaptureFn, CaptureOptions } from "./screenshot.js";

/**
 * Tratamento de cada print antes de ele chegar à IA:
 * 1. Recorte da viewport: o plugin (modo de edição) ou o harness (Play) desenha quatro quadradinhos magenta nos cantos
 *    da área 3D; aqui eles são achados no PNG e a imagem é cortada só na viewport (sem Explorer, Output e barras).
 * 2. Conferência: avisa quando a imagem está quase preta, de uma cor só (carregando) ou igual ao print anterior.
 */

/** Nome da ScreenGui dos marcadores (no CoreGui no modo de edição; no PlayerGui durante o Play). */
export const MARKER_GUI = "__RAGB_Marcadores";
/** Lado de cada marcador, em pixels da interface. */
export const MARKER_PX = 10;

export interface ViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Lado de um marcador na imagem (px), para cortar os marcadores fora. */
  marker: number;
  /** Quantos dos 4 cantos foram achados (3 basta: o quarto pode estar coberto por um botão do Studio). */
  corners: number;
}

function isMagenta(data: Uint8Array, i: number): boolean {
  const r = data[i];
  const g = data[i + 1];
  const b = data[i + 2];
  return r >= 190 && b >= 190 && g <= 90 && Math.abs(r - b) <= 50;
}

interface Blob {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  n: number;
}

/** Manchas magenta pequenas e quadradas (os marcadores); manchas grandes ou finas são ignoradas. */
function magentaBlobs(img: Raster): Blob[] | string {
  const { width, height, data } = img;
  const mask = new Uint8Array(width * height);
  let count = 0;
  for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
    if (isMagenta(data, i)) {
      mask[p] = 1;
      count++;
    }
  }
  if (count === 0) return "nenhum marcador na imagem (a viewport estava coberta ou o Studio não estava visível?)";
  if (count > mask.length * 0.03) return "magenta demais na imagem para achar os marcadores";
  const maxSide = Math.max(40, Math.round(Math.max(width, height) * 0.06));
  const blobs: Blob[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue;
    mask[start] = 2;
    stack.push(start);
    const blob: Blob = { minX: Infinity, minY: Infinity, maxX: -1, maxY: -1, n: 0 };
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % width;
      const y = (p - x) / width;
      blob.n++;
      if (x < blob.minX) blob.minX = x;
      if (x > blob.maxX) blob.maxX = x;
      if (y < blob.minY) blob.minY = y;
      if (y > blob.maxY) blob.maxY = y;
      if (x > 0 && mask[p - 1] === 1) {
        mask[p - 1] = 2;
        stack.push(p - 1);
      }
      if (x < width - 1 && mask[p + 1] === 1) {
        mask[p + 1] = 2;
        stack.push(p + 1);
      }
      if (y > 0 && mask[p - width] === 1) {
        mask[p - width] = 2;
        stack.push(p - width);
      }
      if (y < height - 1 && mask[p + width] === 1) {
        mask[p + width] = 2;
        stack.push(p + width);
      }
    }
    const w = blob.maxX - blob.minX + 1;
    const h = blob.maxY - blob.minY + 1;
    if (blob.n < 3 || w > maxSide || h > maxSide) continue;
    if (w / h < 0.5 || w / h > 2) continue;
    if (blob.n / (w * h) < 0.6) continue;
    blobs.push(blob);
  }
  if (blobs.length === 0) return "só achei manchas magenta que não parecem marcadores";
  return blobs;
}

/**
 * Acha a viewport pelos marcadores. `viewport` (largura e altura informadas pelo Studio) confere a proporção.
 * Devolve o retângulo ou o motivo de não ter achado.
 */
export function findViewportMarkers(img: Raster, viewport?: [number, number]): ViewportRect | { reason: string } {
  const blobs = magentaBlobs(img);
  if (typeof blobs === "string") return { reason: blobs };
  const attempt = (list: Blob[]): ViewportRect | string => {
    const left = Math.min(...list.map((b) => b.minX));
    const right = Math.max(...list.map((b) => b.maxX));
    const top = Math.min(...list.map((b) => b.minY));
    const bottom = Math.max(...list.map((b) => b.maxY));
    const width = right - left + 1;
    const height = bottom - top + 1;
    if (width < img.width * 0.2 || height < img.height * 0.2) return "os marcadores estão perto demais uns dos outros";
    const tol = Math.max(3, Math.round(Math.max(width, height) * 0.02));
    const near = (a: number, b: number) => Math.abs(a - b) <= tol;
    const corners = [
      list.some((b) => near(b.minX, left) && near(b.minY, top)),
      list.some((b) => near(b.maxX, right) && near(b.minY, top)),
      list.some((b) => near(b.minX, left) && near(b.maxY, bottom)),
      list.some((b) => near(b.maxX, right) && near(b.maxY, bottom)),
    ].filter(Boolean).length;
    if (corners < 3) return `só ${corners} canto(s) da viewport com marcador`;
    if (viewport && viewport[0] > 0 && viewport[1] > 0) {
      const expected = viewport[0] / viewport[1];
      if (Math.abs(width / height - expected) / expected > 0.08) return "a proporção dos marcadores não bate com a viewport do Studio";
    }
    const sizes = list.map((b) => Math.max(b.maxX - b.minX, b.maxY - b.minY) + 1).sort((a, b) => a - b);
    return { x: left, y: top, width, height, marker: sizes[Math.floor(sizes.length / 2)], corners };
  };
  const first = attempt(blobs);
  if (typeof first !== "string") return first;
  // Uma mancha solta (algo magenta na cena) estraga o retângulo: tenta sem cada uma delas.
  if (blobs.length >= 4 && blobs.length <= 12) {
    for (let skip = 0; skip < blobs.length; skip++) {
      const again = attempt(blobs.filter((_, i) => i !== skip));
      if (typeof again !== "string") return again;
    }
  }
  return { reason: first };
}

/** Corta um retângulo em pixels. */
export function cropRect(src: Raster, x: number, y: number, width: number, height: number): Raster {
  const x0 = Math.max(0, Math.min(src.width - 1, Math.round(x)));
  const y0 = Math.max(0, Math.min(src.height - 1, Math.round(y)));
  const w = Math.max(1, Math.min(src.width - x0, Math.round(width)));
  const h = Math.max(1, Math.min(src.height - y0, Math.round(height)));
  const out = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row++) {
    const from = ((y0 + row) * src.width + x0) * 4;
    out.set(src.data.subarray(from, from + w * 4), row * w * 4);
  }
  return { width: w, height: h, data: out };
}

/** A viewport sem os marcadores (corta a faixa da borda onde eles ficam). */
export function cropToViewport(img: Raster, rect: ViewportRect): Raster {
  const inset = Math.ceil(rect.marker) + 1;
  return cropRect(img, rect.x + inset, rect.y + inset, rect.width - inset * 2, rect.height - inset * 2);
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export interface Inspection {
  warnings: string[];
  /** Preta ou de uma cor só: provavelmente não mostra o jogo. */
  blank: boolean;
}

/** Confere o print: quase preto, de uma cor só ou igual ao anterior. */
export function inspectShot(img: Raster, previous?: Raster): Inspection {
  const small = resize(img, 64, 36);
  let sum = 0;
  let sumSq = 0;
  const n = 64 * 36;
  for (let i = 0; i < small.data.length; i += 4) {
    const l = luminance(small.data[i], small.data[i + 1], small.data[i + 2]);
    sum += l;
    sumSq += l * l;
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  const warnings: string[] = [];
  let blank = false;
  if (mean < 14) {
    warnings.push("print quase todo preto (o jogo ainda carregando, a janela coberta ou a câmera dentro de algo?)");
    blank = true;
  } else if (std < 5) {
    warnings.push("print quase de uma cor só (tela de carregamento, céu vazio ou câmera encostada numa parede?)");
    blank = true;
  }
  if (previous && !blank) {
    const a = resize(img, 32, 18);
    const b = resize(previous, 32, 18);
    let total = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      const ca: RGB = [a.data[i], a.data[i + 1], a.data[i + 2]];
      const cb: RGB = [b.data[i], b.data[i + 1], b.data[i + 2]];
      total += deltaE(ca, cb);
    }
    if (total / (32 * 18) < 1.5) warnings.push("print igual ao anterior: nada mudou na tela");
  }
  return { warnings, blank };
}

export interface ProcessedShot {
  /** PNG em base64 (recortado quando os marcadores foram achados). */
  data: string;
  raster?: Raster;
  warnings: string[];
  blank: boolean;
  /** true se a imagem foi cortada na viewport. */
  cropped: boolean;
}

export interface ProcessOptions {
  /** Os marcadores estavam na tela: tenta recortar a viewport. */
  markers?: boolean;
  /** Tamanho da viewport informado pelo Studio (confere a proporção). */
  viewport?: [number, number];
  /** Print anterior, para avisar se nada mudou. */
  previous?: Raster;
}

/** Recorta e confere um print. Imagem que não dá para decodificar volta como veio, sem avisos. */
export function processShot(base64: string, opts: ProcessOptions = {}): ProcessedShot {
  let img: Raster;
  try {
    img = decodeImage(Buffer.from(base64, "base64"));
  } catch {
    return { data: base64, warnings: [], blank: false, cropped: false };
  }
  const warnings: string[] = [];
  let cropped = false;
  if (opts.markers) {
    const found = findViewportMarkers(img, opts.viewport);
    if ("reason" in found) {
      warnings.push(`não recortei a viewport: ${found.reason}; a imagem é a janela inteira`);
    } else {
      img = cropToViewport(img, found);
      cropped = true;
    }
  }
  const inspection = inspectShot(img, opts.previous);
  warnings.push(...inspection.warnings);
  return {
    data: cropped ? encodePng(img).toString("base64") : base64,
    raster: img,
    warnings,
    blank: inspection.blank,
    cropped,
  };
}

export interface TakeOptions extends CaptureOptions {
  markers?: boolean;
  viewport?: [number, number];
}

/**
 * Tira prints um atrás do outro lembrando do anterior (para "nada mudou") e, se pedido, refaz uma vez depois de 1 s
 * um print preto ou de uma cor só (o jogo ainda carregando).
 */
export class ShotTaker {
  private previous?: Raster;

  constructor(
    private readonly capture: CaptureFn,
    private readonly retryBlankMs = 0,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  async take(opts: TakeOptions = {}): Promise<ProcessedShot> {
    const { markers, viewport, ...capture } = opts;
    let shot = processShot(await this.capture(capture), { markers, viewport, previous: this.previous });
    if (shot.blank && this.retryBlankMs > 0) {
      await this.sleep(this.retryBlankMs);
      const again = processShot(await this.capture(capture), { markers, viewport, previous: this.previous });
      shot = again.blank ? { ...again, warnings: [...again.warnings, "refeito depois de 1 s e continuou assim"] } : again;
    }
    if (shot.raster && !shot.blank) this.previous = shot.raster;
    return shot;
  }
}
