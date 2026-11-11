import jpeg from "jpeg-js";
import { PNG } from "pngjs";

/**
 * Análise e comparação de imagens (PNG/JPEG) para replicar uma imagem de referência no Studio:
 * a IA recebe números (paleta, grade de cores, horizonte, diferenças por região) em vez de "parece parecido".
 */

export interface Raster {
  width: number;
  height: number;
  /** RGBA, 4 bytes por pixel. */
  data: Uint8Array;
}

const MAX_PIXELS = 40_000_000;

export function decodeImage(buf: Buffer): Raster {
  if (buf.length > 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    const png = PNG.sync.read(buf);
    if (png.width * png.height > MAX_PIXELS) throw new Error("imagem grande demais (máximo 40 megapixels)");
    const data = new Uint8Array(png.data);
    flattenAlpha(data);
    return { width: png.width, height: png.height, data };
  }
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8) {
    const img = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 512, formatAsRGBA: true });
    if (img.width * img.height > MAX_PIXELS) throw new Error("imagem grande demais (máximo 40 megapixels)");
    return { width: img.width, height: img.height, data: new Uint8Array(img.data) };
  }
  throw new Error("formato não suportado: use PNG ou JPEG");
}

/** Pixels transparentes viram branco (evita fundo preto falso em PNG com transparência). */
function flattenAlpha(data: Uint8Array): void {
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3] / 255;
    if (a < 1) {
      for (let c = 0; c < 3; c++) data[i + c] = Math.round(data[i + c] * a + 255 * (1 - a));
      data[i + 3] = 255;
    }
  }
}

/** Reduz/amplia por média de caixa. */
export function resize(src: Raster, width: number, height: number): Raster {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * src.height) / height);
    const y1 = Math.max(y0 + 1, Math.min(src.height, Math.ceil(((y + 1) * src.height) / height)));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * src.width) / width);
      const x1 = Math.max(x0 + 1, Math.min(src.width, Math.ceil(((x + 1) * src.width) / width)));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * src.width + xx) * 4;
          r += src.data[i];
          g += src.data[i + 1];
          b += src.data[i + 2];
          n++;
        }
      }
      const o = (y * width + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = 255;
    }
  }
  return { width, height, data: out };
}

/** Corta as bordas (frações 0–0.9 de cada lado) — tira painéis do Studio de um print da janela. */
export function cropFractions(src: Raster, [left, top, right, bottom]: [number, number, number, number]): Raster {
  const x0 = Math.floor(src.width * clamp(left, 0, 0.9));
  const y0 = Math.floor(src.height * clamp(top, 0, 0.9));
  const x1 = Math.ceil(src.width * (1 - clamp(right, 0, 0.9)));
  const y1 = Math.ceil(src.height * (1 - clamp(bottom, 0, 0.9)));
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((y0 + y) * src.width + x0) * 4;
    out.set(src.data.subarray(from, from + w * 4), y * w * 4);
  }
  return { width: w, height: h, data: out };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

// ---------------------------------------------------------------- cor

export type RGB = [number, number, number];

export function hex([r, g, b]: RGB): string {
  return "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase();
}

function toLinear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function toLab([r, g, b]: RGB): [number, number, number] {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const x = (lr * 0.4124 + lg * 0.3576 + lb * 0.1805) / 0.95047;
  const y = lr * 0.2126 + lg * 0.7152 + lb * 0.0722;
  const z = (lr * 0.0193 + lg * 0.1192 + lb * 0.9505) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** Diferença de cor (CIE76): ~2 imperceptível, ~10 notável, ~25+ cor diferente. */
export function deltaE(a: RGB, b: RGB): number {
  const [l1, a1, b1] = toLab(a);
  const [l2, a2, b2] = toLab(b);
  return Math.sqrt((l1 - l2) ** 2 + (a1 - a2) ** 2 + (b1 - b2) ** 2);
}

/** Nome da cor em português (para a IA "ouvir" a cor sem decorar hex). */
export function colorName([r, g, b]: RGB): string {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  if (l < 0.1) return "preto";
  if (l > 0.93) return "branco";
  if (s < 0.12) return l < 0.3 ? "cinza escuro" : l < 0.65 ? "cinza" : "cinza claro";
  let h: number;
  if (max === rn) h = ((gn - bn) / d + 6) % 6;
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  h *= 60;
  let base: string;
  if (h < 15 || h >= 345) base = "vermelho";
  else if (h < 40) base = l < 0.45 ? "marrom" : "laranja";
  else if (h < 65) base = l < 0.4 ? "marrom" : "amarelo";
  else if (h < 160) base = "verde";
  else if (h < 195) base = "ciano";
  else if (h < 255) base = "azul";
  else if (h < 290) base = "roxo";
  else base = "rosa";
  const shade = l < 0.28 ? " escuro" : l > 0.72 ? " claro" : "";
  return base + shade;
}

function luminance([r, g, b]: RGB): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

// ---------------------------------------------------------------- análise

export interface PaletteEntry {
  rgb: RGB;
  hex: string;
  name: string;
  percent: number;
}

/** Cores dominantes: quantiza em 4 bits por canal, ordena por área e junta as parecidas. */
export function dominantColors(img: Raster, count = 8): PaletteEntry[] {
  const bins = new Map<number, { r: number; g: number; b: number; n: number }>();
  const step = Math.max(1, Math.floor(Math.sqrt((img.width * img.height) / 160_000)));
  let total = 0;
  for (let y = 0; y < img.height; y += step) {
    for (let x = 0; x < img.width; x += step) {
      const i = (y * img.width + x) * 4;
      const key = ((img.data[i] >> 4) << 8) | ((img.data[i + 1] >> 4) << 4) | (img.data[i + 2] >> 4);
      const bin = bins.get(key) ?? { r: 0, g: 0, b: 0, n: 0 };
      bin.r += img.data[i];
      bin.g += img.data[i + 1];
      bin.b += img.data[i + 2];
      bin.n++;
      bins.set(key, bin);
      total++;
    }
  }
  const sorted = [...bins.values()].sort((a, b) => b.n - a.n);
  const merged: { rgb: RGB; n: number }[] = [];
  for (const bin of sorted) {
    const rgb: RGB = [bin.r / bin.n, bin.g / bin.n, bin.b / bin.n];
    const near = merged.find((m) => deltaE(m.rgb, rgb) < 14);
    if (near) {
      const n = near.n + bin.n;
      near.rgb = [(near.rgb[0] * near.n + rgb[0] * bin.n) / n, (near.rgb[1] * near.n + rgb[1] * bin.n) / n, (near.rgb[2] * near.n + rgb[2] * bin.n) / n];
      near.n = n;
    } else {
      merged.push({ rgb, n: bin.n });
    }
  }
  return merged
    .sort((a, b) => b.n - a.n)
    .slice(0, count)
    .map((m) => ({ rgb: m.rgb.map(Math.round) as RGB, hex: hex(m.rgb), name: colorName(m.rgb), percent: Math.round((m.n / total) * 100) }));
}

export interface GridCell {
  rgb: RGB;
}

/** Cor média de cada célula de uma grade cols×rows (linha 0 = topo). */
export function colorGrid(img: Raster, cols: number, rows: number): RGB[][] {
  const small = resize(img, cols, rows);
  const out: RGB[][] = [];
  for (let y = 0; y < rows; y++) {
    const row: RGB[] = [];
    for (let x = 0; x < cols; x++) {
      const i = (y * cols + x) * 4;
      row.push([small.data[i], small.data[i + 1], small.data[i + 2]]);
    }
    out.push(row);
  }
  return out;
}

/** Diferença entre pixels vizinhos abaixo disto é ruído (compressão, granulação), não contorno. */
const DETAIL_NOISE = 6;

/**
 * Quanto contorno há em cada célula da grade: média da diferença de cor entre pixels vizinhos (0 = área lisa).
 * É o que distingue uma cena com objetos de um mapa vazio com as mesmas cores de céu e chão.
 */
export function detailGrid(img: Raster, cols: number, rows: number, sub = 8): number[] {
  const width = cols * sub;
  const height = rows * sub;
  const small = resize(img, width, height);
  const d = small.data;
  const out = new Array<number>(cols * rows).fill(0);
  const diff = (a: number, b: number) => (Math.abs(d[a] - d[b]) + Math.abs(d[a + 1] - d[b + 1]) + Math.abs(d[a + 2] - d[b + 2])) / 3;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const edge = Math.max(x + 1 < width ? diff(i, i + 4) : 0, y + 1 < height ? diff(i, i + width * 4) : 0);
      if (edge >= DETAIL_NOISE) out[Math.floor(y / sub) * cols + Math.floor(x / sub)] += edge;
    }
  }
  return out.map((v) => v / (sub * sub));
}

const SYMBOLS = "ABCDEFGHIJKL";

/** Desenha a grade em letras da paleta: um "mapa de cores" compacto da imagem. */
export function renderColorMap(grid: RGB[][], palette: PaletteEntry[]): string[] {
  return grid.map((row) =>
    row
      .map((rgb) => {
        let best = 0;
        let bestD = Infinity;
        palette.forEach((p, i) => {
          const d = deltaE(rgb, p.rgb);
          if (d < bestD) {
            bestD = d;
            best = i;
          }
        });
        return SYMBOLS[best] ?? "?";
      })
      .join(""),
  );
}

/** Linha do horizonte: onde o brilho médio das linhas muda mais (em % da altura), ou undefined se não há. */
export function horizonPercent(img: Raster): number | undefined {
  const rows = Math.min(48, img.height);
  const small = resize(img, 16, rows);
  const lum: number[] = [];
  for (let y = 0; y < rows; y++) {
    let sum = 0;
    for (let x = 0; x < 16; x++) {
      const i = (y * 16 + x) * 4;
      sum += luminance([small.data[i], small.data[i + 1], small.data[i + 2]]);
    }
    lum.push(sum / 16);
  }
  let best = -1;
  let bestJump = 14; // abaixo disto não é uma borda clara
  for (let y = Math.floor(rows * 0.12); y < Math.floor(rows * 0.88); y++) {
    const jump = Math.abs(lum[y + 1] - lum[y - 1]);
    if (jump > bestJump) {
      bestJump = jump;
      best = y;
    }
  }
  return best < 0 ? undefined : Math.round(((best + 0.5) / rows) * 100);
}

export interface Analysis {
  width: number;
  height: number;
  aspect: number;
  palette: PaletteEntry[];
  map: string[];
  horizon?: number;
  brightness: number;
}

export function analyze(img: Raster, cols = 16, rows = 9): Analysis {
  const palette = dominantColors(img, 8);
  const grid = colorGrid(img, cols, rows);
  let sum = 0;
  for (let i = 0; i < img.data.length; i += 16) sum += luminance([img.data[i], img.data[i + 1], img.data[i + 2]]);
  return {
    width: img.width,
    height: img.height,
    aspect: Math.round((img.width / img.height) * 100) / 100,
    palette,
    map: renderColorMap(grid, palette),
    horizon: horizonPercent(img),
    brightness: Math.round(sum / (img.data.length / 16)),
  };
}

export function formatAnalysis(a: Analysis, label = "Referência"): string {
  const lines = [
    `${label}: ${a.width}x${a.height} (proporção ${a.aspect}), brilho médio ${a.brightness}/255${a.horizon !== undefined ? `, horizonte ≈ ${a.horizon}% da altura (de cima)` : ""}.`,
    "Paleta (letra = cor no mapa):",
    ...a.palette.map((p, i) => `  ${SYMBOLS[i]} ${p.hex} ${p.name} ${p.percent}%`),
    `Mapa de cores ${a.map[0]?.length ?? 0}x${a.map.length} (topo → base):`,
    ...a.map.map((row) => `  ${row}`),
  ];
  return lines.join("\n");
}

// ---------------------------------------------------------------- comparação

export interface CellDiff {
  col: number;
  row: number;
  deltaE: number;
  ref: RGB;
  got: RGB;
}

export interface Comparison {
  /** 0–100: quão parecidas são as cores região a região. */
  colorScore: number;
  /** 0–100: quão parecido é o desenho de claro/escuro (a estrutura). */
  layoutScore: number;
  /** 0–100: as piores regiões (o quarto da imagem que mais difere), para um erro grande não se diluir na média. */
  worstScore: number;
  /** 0–100: contornos (objetos) nos mesmos lugares e na mesma quantidade. Um mapa vazio fica baixo aqui. */
  detailScore: number;
  /** Quanto contorno o jogo tem em relação à referência (1 = igual; 0,3 = o jogo tem 30% do detalhe). */
  detailRatio: number;
  score: number;
  worst: CellDiff[];
  report: string;
  /** PNG: referência | jogo | diferença. */
  sideBySide: Buffer;
}

const H_NAMES = ["à esquerda", "no centro", "à direita"];
const V_NAMES = ["no topo", "no meio", "na base"];

function regionName(col: number, row: number, cols: number, rows: number): string {
  const h = H_NAMES[Math.min(2, Math.floor((col / cols) * 3))];
  const v = V_NAMES[Math.min(2, Math.floor((row / rows) * 3))];
  return `${v} ${h}`;
}

function pearson(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, v) => s + v, 0) / n;
  const mb = b.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  if (da === 0 || db === 0) return da === db ? 1 : 0;
  return num / Math.sqrt(da * db);
}

function describeDifference(ref: RGB, got: RGB): string {
  const [l1, a1, b1] = toLab(ref);
  const [l2, a2, b2] = toLab(got);
  const parts: string[] = [];
  if (Math.abs(l2 - l1) > 8) parts.push(l2 < l1 ? "mais escuro" : "mais claro");
  const chroma1 = Math.hypot(a1, b1);
  const chroma2 = Math.hypot(a2, b2);
  if (Math.abs(chroma2 - chroma1) > 10) parts.push(chroma2 < chroma1 ? "menos saturado" : "mais saturado");
  if (colorName(ref).split(" ")[0] !== colorName(got).split(" ")[0]) parts.push(`matiz ${colorName(got).split(" ")[0]} em vez de ${colorName(ref).split(" ")[0]}`);
  return parts.join(", ") || "tom diferente";
}

export function compareImages(ref: Raster, got: Raster, cols = 16, rows = 9): Comparison {
  const refGrid = colorGrid(ref, cols, rows);
  const gotGrid = colorGrid(got, cols, rows);
  const cells: CellDiff[] = [];
  const refLum: number[] = [];
  const gotLum: number[] = [];
  let sum = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const d = deltaE(refGrid[y][x], gotGrid[y][x]);
      cells.push({ col: x, row: y, deltaE: d, ref: refGrid[y][x], got: gotGrid[y][x] });
      sum += d;
      refLum.push(luminance(refGrid[y][x]));
      gotLum.push(luminance(gotGrid[y][x]));
    }
  }
  const meanDelta = sum / cells.length;
  const colorScore = Math.round(clamp(100 - meanDelta * 2, 0, 100));
  const layoutScore = Math.round(clamp(pearson(refLum, gotLum), 0, 1) * 100);
  // Piores regiões: a média de toda a imagem esconde um objeto que falta (o céu e o chão "pagam" por ele).
  const byDelta = cells.map((c) => c.deltaE).sort((a, b) => b - a);
  const quarter = byDelta.slice(0, Math.max(1, Math.round(byDelta.length / 4)));
  const worstScore = Math.round(clamp(100 - avg(quarter) * 2, 0, 100));
  // Contornos: os objetos existem (quantidade) e estão nos mesmos lugares (sobreposição)?
  const refDetail = detailGrid(ref, cols, rows);
  const gotDetail = detailGrid(got, cols, rows);
  let detailDiff = 0;
  let detailUnion = 0;
  let refDetailSum = 0;
  let gotDetailSum = 0;
  for (let i = 0; i < refDetail.length; i++) {
    detailDiff += Math.abs(refDetail[i] - gotDetail[i]);
    detailUnion += Math.max(refDetail[i], gotDetail[i]);
    refDetailSum += refDetail[i];
    gotDetailSum += gotDetail[i];
  }
  const detailOverlap = detailUnion > 0 ? 1 - detailDiff / detailUnion : 1;
  const detailMax = Math.max(refDetailSum, gotDetailSum);
  const detailAmount = detailMax > 0 ? Math.min(refDetailSum, gotDetailSum) / detailMax : 1;
  const detailRatio = refDetailSum > 0 ? gotDetailSum / refDetailSum : gotDetailSum > 0 ? Infinity : 1;
  const detailScore = Math.round(100 * (0.6 * detailOverlap + 0.4 * detailAmount));
  const score = Math.round(colorScore * 0.3 + worstScore * 0.2 + layoutScore * 0.2 + detailScore * 0.3);

  const worst = [...cells].sort((a, b) => b.deltaE - a.deltaE).slice(0, 6).filter((c) => c.deltaE >= 12);

  // Paleta: cada cor dominante da referência existe no jogo?
  const refPalette = dominantColors(ref, 6);
  const gotPalette = dominantColors(got, 8);
  const missing = refPalette
    .filter((p) => p.percent >= 4)
    .map((p) => {
      const nearest = gotPalette.reduce((best, g) => (deltaE(p.rgb, g.rgb) < deltaE(p.rgb, best.rgb) ? g : best), gotPalette[0]);
      return { p, nearest, d: deltaE(p.rgb, nearest.rgb) };
    })
    .filter((m) => m.d > 15);

  const refHorizon = horizonPercent(ref);
  const gotHorizon = horizonPercent(got);

  const lines: string[] = [
    `Semelhança ${score}/100 (cor ${colorScore}, piores regiões ${worstScore}, claro/escuro ${layoutScore}, contornos ${detailScore}). ΔE médio ${meanDelta.toFixed(1)} (≤5 quase igual, ≥15 bem diferente).`,
  ];
  if (detailRatio < 0.6) {
    lines.push(`Contornos: o jogo tem ≈ ${Math.round(detailRatio * 100)}% do detalhe da referência: faltam objetos (a cena está mais vazia que a imagem). Construa o que falta antes de ajustar cores.`);
  } else if (detailRatio > 1.7) {
    lines.push(`Contornos: o jogo tem ≈ ${detailRatio === Infinity ? "muito mais" : `${Math.round(detailRatio * 100)}%`} do detalhe da referência: há objetos ou textura a mais (ou painéis do Studio no print: use crop).`);
  } else if (detailOverlap < 0.45) {
    lines.push("Contornos: a quantidade de detalhe é parecida, mas em lugares diferentes: confira a posição e a escala dos objetos e a câmera (from/fov).");
  }
  const aspectRef = ref.width / ref.height;
  const aspectGot = got.width / got.height;
  if (Math.abs(aspectRef - aspectGot) / aspectRef > 0.08) {
    lines.push(`Atenção: proporções diferentes (referência ${aspectRef.toFixed(2)}, jogo ${aspectGot.toFixed(2)}); use crop no print para tirar painéis do Studio e a comparação por região fica justa.`);
  }
  const briefDelta = Math.round(avg(gotLum) - avg(refLum));
  if (Math.abs(briefDelta) >= 12) lines.push(`Brilho geral: o jogo está ${Math.abs(briefDelta)} pontos ${briefDelta < 0 ? "mais escuro" : "mais claro"} que a referência (ajuste a iluminação: Brightness/ExposureCompensation/Ambient).`);
  if (refHorizon !== undefined && gotHorizon !== undefined && Math.abs(refHorizon - gotHorizon) >= 6) {
    lines.push(`Horizonte: referência em ${refHorizon}% da altura, jogo em ${gotHorizon}% (${gotHorizon < refHorizon ? "incline a câmera para cima ou abaixe-a" : "incline a câmera para baixo ou suba-a"}).`);
  } else if (refHorizon !== undefined && gotHorizon === undefined) {
    lines.push(`Horizonte: a referência tem horizonte em ${refHorizon}% da altura e o jogo não mostra uma linha clara (céu/terreno parecidos ou câmera olhando para o chão).`);
  }
  if (missing.length) {
    lines.push("Cores da referência que faltam no jogo:");
    for (const m of missing) lines.push(`  - ${m.p.hex} ${m.p.name} (${m.p.percent}% da imagem); o mais perto no jogo é ${m.nearest.hex} ${m.nearest.name}`);
  }
  if (worst.length) {
    lines.push("Regiões mais diferentes (coluna,linha na grade; % da imagem):");
    for (const c of worst) {
      const xPct = Math.round(((c.col + 0.5) / cols) * 100);
      const yPct = Math.round(((c.row + 0.5) / rows) * 100);
      lines.push(`  - ${regionName(c.col, c.row, cols, rows)} (x≈${xPct}%, y≈${yPct}%): referência ${hex(c.ref)} ${colorName(c.ref)}, jogo ${hex(c.got)} ${colorName(c.got)} → ${describeDifference(c.ref, c.got)}`);
    }
  } else {
    lines.push("Nenhuma região com diferença grande: ajuste só detalhes finos.");
  }

  return { colorScore, layoutScore, worstScore, detailScore, detailRatio, score, worst, report: lines.join("\n"), sideBySide: sideBySide(ref, got) };
}

function avg(values: number[]): number {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/** Imagem única: referência | jogo | diferença (mais vermelho = mais diferente). */
export function sideBySide(ref: Raster, got: Raster, panelWidth = 420): Buffer {
  const panelHeight = Math.max(60, Math.round((panelWidth * ref.height) / ref.width));
  const a = resize(ref, panelWidth, panelHeight);
  const b = resize(got, panelWidth, panelHeight);
  const gap = 6;
  const width = panelWidth * 3 + gap * 2;
  const png = new PNG({ width, height: panelHeight });
  png.data.fill(255);
  for (let y = 0; y < panelHeight; y++) {
    for (let x = 0; x < panelWidth; x++) {
      const i = (y * panelWidth + x) * 4;
      const ra: RGB = [a.data[i], a.data[i + 1], a.data[i + 2]];
      const rb: RGB = [b.data[i], b.data[i + 1], b.data[i + 2]];
      const diff = Math.min(1, deltaE(ra, rb) / 40);
      const put = (panel: number, rgb: RGB) => {
        const o = (y * width + panel * (panelWidth + gap) + x) * 4;
        png.data[o] = rgb[0];
        png.data[o + 1] = rgb[1];
        png.data[o + 2] = rgb[2];
        png.data[o + 3] = 255;
      };
      put(0, ra);
      put(1, rb);
      // Diferença: cinza escuro onde igual, vermelho forte onde muito diferente.
      put(2, [Math.round(30 + 225 * diff), Math.round(30 * (1 - diff)), Math.round(30 * (1 - diff))]);
    }
  }
  return PNG.sync.write(png);
}

/** Cria um PNG a partir de um Raster (usado em testes e para salvar recortes). */
export function encodePng(img: Raster): Buffer {
  const png = new PNG({ width: img.width, height: img.height });
  png.data = Buffer.from(img.data);
  return PNG.sync.write(png);
}

// ---------------------------------------------------------------- folha de contato

/** Dígitos 3×5 (1 = aceso), para numerar as miniaturas sem depender de fonte. */
const DIGITS: Record<string, string[]> = {
  "0": ["111", "101", "101", "101", "111"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["111", "001", "111", "100", "111"],
  "3": ["111", "001", "111", "001", "111"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "111", "001", "111"],
  "6": ["111", "100", "111", "101", "111"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["111", "101", "111", "101", "111"],
  "9": ["111", "101", "111", "001", "111"],
};

function fillRect(png: PNG, x: number, y: number, w: number, h: number, rgb: RGB): void {
  for (let yy = Math.max(0, y); yy < Math.min(png.height, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(png.width, x + w); xx++) {
      const o = (yy * png.width + xx) * 4;
      png.data[o] = rgb[0];
      png.data[o + 1] = rgb[1];
      png.data[o + 2] = rgb[2];
      png.data[o + 3] = 255;
    }
  }
}

/** Número branco numa etiqueta preta no canto de uma miniatura. */
function drawNumber(png: PNG, x: number, y: number, value: number, scale = 4): void {
  const text = String(value);
  const w = text.length * 4 * scale + scale;
  fillRect(png, x, y, w, 7 * scale, [0, 0, 0]);
  [...text].forEach((ch, k) => {
    const glyph = DIGITS[ch];
    if (!glyph) return;
    glyph.forEach((row, gy) => {
      [...row].forEach((bit, gx) => {
        if (bit === "1") fillRect(png, x + scale + k * 4 * scale + gx * scale, y + scale + gy * scale, scale, scale, [255, 255, 255]);
      });
    });
  });
}

/** Várias imagens numa só, em grade e numeradas (1, 2, 3…), para ver a sequência de prints de uma vez. */
export function contactSheet(images: Raster[], thumbWidth = 360, columns = 3): Buffer {
  if (images.length === 0) throw new Error("sem imagens para a folha de contato");
  const cols = Math.min(columns, images.length);
  const rows = Math.ceil(images.length / cols);
  const thumbHeight = Math.max(40, Math.round((thumbWidth * images[0].height) / images[0].width));
  const gap = 6;
  const png = new PNG({ width: cols * thumbWidth + (cols + 1) * gap, height: rows * thumbHeight + (rows + 1) * gap });
  fillRect(png, 0, 0, png.width, png.height, [40, 40, 40]);
  images.forEach((img, i) => {
    const thumb = resize(img, thumbWidth, thumbHeight);
    const ox = gap + (i % cols) * (thumbWidth + gap);
    const oy = gap + Math.floor(i / cols) * (thumbHeight + gap);
    for (let y = 0; y < thumbHeight; y++) {
      const from = y * thumbWidth * 4;
      const to = ((oy + y) * png.width + ox) * 4;
      png.data.set(thumb.data.subarray(from, from + thumbWidth * 4), to);
    }
    drawNumber(png, ox + 4, oy + 4, i + 1);
  });
  return PNG.sync.write(png);
}
