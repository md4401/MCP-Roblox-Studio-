import { readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { SIDEWALK, cityNodes, countParts, describePlan, planCity, shade, type Rect } from "../src/city.js";
import { FURNITURE } from "../src/furniture.js";
import { ROOM_PRESETS, fitPlacements, layoutVirtual, roomNodes, type RoomPreset } from "../src/interior.js";
import type { BuildNode } from "../src/kits.js";
import { PREFABS, prefabNodes } from "../src/prefabs.js";
import { PALETTES } from "../src/presets/palettes.js";
import { ProjectStore } from "../src/project/store.js";
import { SETUP_PRESETS, describeColors, matchStyle, restyleRules, setupRules, spawnNodes } from "../src/region.js";
import { ROAD_KINDS, polylineLength, roadNodes, smoothPoints, yawOf } from "../src/roads.js";
import { createMcpServer } from "../src/server.js";
import { HELP_TOPICS } from "../src/tools/help.js";
import { fountainNodes, lagoonCalls, poolNodes, riverParams } from "../src/water.js";
import { FakePlugin, type FakeHandler } from "./fakePlugin.js";

type Vec = [number, number, number];
const props = (n: BuildNode) => n.properties as Record<string, unknown>;
const size = (n: BuildNode) => props(n).Size as Vec;
const pos = (n: BuildNode) => props(n).Position as Vec;
const flatten = (nodes: BuildNode[]): BuildNode[] => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
const parts = (nodes: BuildNode[]) => flatten(nodes).filter((n) => /Part$|^Part$|^SpawnLocation$/.test(n.className));
const hit = (a: Rect, b: Rect, tol = 0.01) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 - tol && Math.abs(a.z - b.z) < (a.d + b.d) / 2 - tol;

describe("prefabs novos", () => {
  it("são 27 e todos geram peças válidas com Base e PrimaryPart", () => {
    const names = Object.keys(PREFABS);
    expect(names).toHaveLength(27);
    for (const name of ["arbusto", "flores", "grama_alta", "tronco", "lixeira", "hidrante", "placa", "caixa_de_correio", "cone", "mesa_de_piquenique", "barraca", "estatua", "muro_baixo", "portao", "caixa_dagua", "semaforo", "carro"]) {
      expect(names, name).toContain(name);
    }
    for (const name of names) {
      const { nodes } = prefabNodes({ name, position: [0, 0, 0], count: 1, radius: 0, scale: 1, seed: 3 });
      const model = nodes[0];
      expect(props(model).PrimaryPart, name).toBe("./Base");
      const list = parts(model.children ?? []);
      expect(list.length, `${name}: peças`).toBeGreaterThanOrEqual(2);
      for (const p of list) {
        expect(size(p).every((v) => v > 0 && Number.isFinite(v)), `${name}.${p.name}: Size`).toBe(true);
        expect(pos(p).every(Number.isFinite), `${name}.${p.name}: Position`).toBe(true);
      }
    }
    for (const name of names) expect(HELP_TOPICS.prefabs, name).toContain(name);
  });

  it("minDistance e avoid impedem sobreposição e plantar em áreas evitadas", () => {
    const { modelNames, nodes, skipped } = prefabNodes({
      name: "arbusto",
      position: [0, 0, 0],
      count: 40,
      radius: 30,
      scale: 1,
      seed: 5,
      minDistance: 6,
      avoid: [[0, 0, 20, 20]],
    });
    const all = flatten(nodes).filter((n) => n.className === "Model" && n.name !== undefined && n.name.startsWith("Arbusto"));
    expect(all.length).toBe(modelNames.length);
    const points = all.map((m) => (props(m).$pivot as number[]).slice(0, 3) as Vec);
    for (const [x, , z] of points) expect(Math.abs(x) > 11 || Math.abs(z) > 11, "dentro da área evitada").toBe(true);
    for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) expect(Math.hypot(points[i][0] - points[j][0], points[i][2] - points[j][2])).toBeGreaterThanOrEqual(6);
    expect(skipped + points.length).toBe(40);
    const none = prefabNodes({ name: "arbusto", position: [0, 0, 0], count: 3, radius: 5, scale: 1, seed: 1, avoid: [[0, 0, 100, 100]] });
    expect(none.nodes).toHaveLength(0);
    expect(none.skipped).toBe(3);
  });
});

describe("studio_road", () => {
  it("rua reta: asfalto na direção certa, faixas, calçadas com meio-fio e faixa de pedestre", () => {
    const r = roadNodes({ kind: "rua", points: [[0, 0], [0, 100]], crosswalks: true });
    const model = r.nodes[0];
    const list = model.children!;
    const via = list.find((n) => n.name === "Via1")!;
    expect(size(via)).toEqual([20, 0.4, 100]);
    expect(pos(via)).toEqual([0, 0.2, 50]);
    expect((props(via).Orientation as number[])[1]).toBe(0);
    expect(list.filter((n) => /^LinhaCentro/.test(n.name!))).toHaveLength(2);
    expect(list.filter((n) => /^(Calcada|MeioFio)/.test(n.name!))).toHaveLength(4);
    expect(list.filter((n) => /^Faixa/.test(n.name!)).length).toBeGreaterThanOrEqual(8);
    expect(r.length).toBe(100);
    // Leste: 90°
    const east = roadNodes({ kind: "rua", points: [[0, 0], [100, 0]] }).nodes[0].children!.find((n) => n.name === "Via1")!;
    expect((props(east).Orientation as number[])[1]).toBe(90);
    expect(pos(east)[0]).toBe(50);
  });

  it("curvas têm junta, spline suaviza e o comprimento é a soma dos trechos", () => {
    const corner = roadNodes({ kind: "rua", points: [[0, 0], [0, 50], [50, 50]] });
    expect(corner.nodes[0].children!.some((n) => n.name === "Junta1")).toBe(true);
    const smooth = smoothPoints([[0, 0], [30, 0], [30, 30], [60, 30]]);
    expect(smooth.length).toBeGreaterThan(4);
    expect(smooth[0]).toEqual([0, 0]);
    expect(smooth.at(-1)).toEqual([60, 30]);
    expect(polylineLength([[0, 0], [3, 4]])).toBe(5);
    expect(Math.round(yawOf([0, 0], [1, 1]))).toBe(45);
  });

  it("calçada, trilha (materiais), ciclovia e validações", () => {
    for (const kind of ROAD_KINDS) expect(roadNodes({ kind, points: [[0, 0], [30, 10]], material: "pedra" }).parts, kind).toBeGreaterThan(0);
    const trail = roadNodes({ kind: "trilha", points: [[0, 0], [20, 0]], material: "madeira" }).nodes[0].children!.find((n) => n.name === "Via1")!;
    expect(props(trail).Material).toBe("WoodPlanks");
    expect(() => roadNodes({ kind: "trilha", points: [[0, 0], [1, 1]], material: "lava" })).toThrow(/material de trilha/);
    expect(() => roadNodes({ kind: "rua", points: [[0, 0]] })).toThrow(/2 pontos/);
    expect(() => roadNodes({ kind: "rua", points: [[0, 0], [1, 1]], width: 900 })).toThrow(/width/);
  });
});

describe("studio_city (planejamento)", () => {
  const plan = planCity({ position: [100, 5, -40], seed: 4 });
  const inner = (b: Rect): Rect => ({ x: b.x, z: b.z, w: b.w - 2 * SIDEWALK, d: b.d - 2 * SIDEWALK });

  it("monta a grade: 3x3 quarteirões, praça no centro e ruas que cobrem a área", () => {
    expect(plan.blocks).toEqual([3, 3]);
    expect(plan.plaza).toEqual([1, 1]);
    expect(plan.blockRects).toHaveLength(9);
    const [bw, bd] = plan.blockSize;
    expect(bw * 3 + 4 * plan.roadWidth).toBeCloseTo(240, 5);
    expect(bd * 3 + 4 * plan.roadWidth).toBeCloseTo(240, 5);
    expect(plan.blockRects[4].x).toBeCloseTo(100, 5);
    expect(plan.blockRects[4].z).toBeCloseTo(-40, 5);
  });

  it("nenhum lote toca uma rua, todos ficam dentro do piso do quarteirão e não se sobrepõem", () => {
    const real = plan.lots.filter((l) => l.kind !== "vazio");
    expect(real.length).toBeGreaterThan(10);
    for (const lot of plan.lots) {
      const block = plan.blockRects[lot.block[1] * plan.blocks[0] + lot.block[0]];
      const room = inner(block);
      expect(Math.abs(lot.rect.x - block.x) + lot.rect.w / 2).toBeLessThanOrEqual(room.w / 2 + 0.01);
      expect(Math.abs(lot.rect.z - block.z) + lot.rect.d / 2).toBeLessThanOrEqual(room.d / 2 + 0.01);
      for (const road of plan.roads) expect(hit(lot.rect, road), `lote ${lot.rect.x},${lot.rect.z} sobre rua`).toBe(false);
      expect(lot.block).not.toEqual(plan.plaza);
    }
    for (let i = 0; i < plan.lots.length; i++) for (let j = i + 1; j < plan.lots.length; j++) expect(hit(plan.lots[i].rect, plan.lots[j].rect), `lotes ${i}/${j}`).toBe(false);
  });

  it("ruas horizontais só existem entre as verticais (cruzamentos sem sobreposição)", () => {
    const vertical = plan.roads.filter((r) => r.d === 240);
    const horizontal = plan.roads.filter((r) => r.d !== 240);
    expect(vertical).toHaveLength(4);
    expect(horizontal).toHaveLength(12);
    for (const h of horizontal) for (const v of vertical) expect(hit(h, v)).toBe(false);
  });

  it("a porta de cada prédio fica virada para a borda mais próxima do quarteirão", () => {
    for (const lot of plan.lots) {
      const block = plan.blockRects[lot.block[1] * plan.blocks[0] + lot.block[0]];
      const d = { west: lot.rect.x - (block.x - block.w / 2), east: block.x + block.w / 2 - lot.rect.x, north: lot.rect.z - (block.z - block.d / 2), south: block.z + block.d / 2 - lot.rect.z };
      const nearest = Object.entries(d).sort((a, b) => a[1] - b[1])[0][0];
      expect(lot.door).toBe(nearest);
    }
  });

  it("é determinística por seed, varia com outra e prédios são mais altos perto do centro", () => {
    const a = JSON.stringify(cityNodes({ position: [0, 0, 0], seed: 9 }).batches);
    expect(JSON.stringify(cityNodes({ position: [0, 0, 0], seed: 9 }).batches)).toBe(a);
    expect(JSON.stringify(cityNodes({ position: [0, 0, 0], seed: 10 }).batches)).not.toBe(a);
    const big = planCity({ position: [0, 0, 0], size: [480, 480], seed: 2 });
    const dist = (l: { rect: Rect }) => Math.hypot(l.rect.x, l.rect.z);
    const real = big.lots.filter((l) => l.kind !== "vazio").sort((a, b) => dist(a) - dist(b));
    const avg = (list: typeof real) => list.reduce((s, l) => s + l.floors, 0) / list.length;
    expect(avg(real.slice(0, 20))).toBeGreaterThan(avg(real.slice(-20)));
  });

  it("gera as pastas, a praça com fonte, bancos e spawn, e a contagem de peças bate", () => {
    const city = cityNodes({ position: [0, 0, 0], cars: 6, seed: 3 });
    expect(city.batches[0].nodes.map((n) => n.name)).toEqual(["Ruas", "Calcadas", "Praca", "Predios", "Natureza", "Postes", "Carros"]);
    const all = city.batches.flatMap((b) => b.nodes);
    const names = flatten(all).map((n) => n.name);
    expect(names).toContain("Fonte");
    expect(names.filter((n) => n?.startsWith("Banco"))).toHaveLength(4);
    expect(flatten(all).filter((n) => n.className === "SpawnLocation")).toHaveLength(1);
    expect(flatten(all).filter((n) => n.className === "ParticleEmitter").length).toBeGreaterThanOrEqual(5);
    expect(city.stats.cars).toBe(6);
    expect(city.stats.parts).toBe(city.batches.reduce((s, b) => s + countParts(b.nodes), 0));
    expect(city.stats.parts).toBeGreaterThan(1500);
    for (const b of city.batches) expect(countParts(b.nodes)).toBeLessThanOrEqual(1200);
    const text = describePlan(city);
    expect(text).toContain("[P]");
    expect(text).toContain("prédios");
  });

  it("valida o tamanho, o estilo e o limite de peças; sem praça e sem laje também funcionam", () => {
    expect(() => planCity({ position: [0, 0, 0], size: [100, 100], blocks: [3, 3] })).toThrow(/quarteirões/);
    expect(() => cityNodes({ position: [0, 0, 0], style: "inexistente" })).toThrow(/não existe/);
    expect(() => cityNodes({ position: [0, 0, 0], size: [900, 900], density: "alta", cars: 80 })).toThrow(/peças/);
    const bare = cityNodes({ position: [0, 0, 0], plaza: false, base: false, trees: false, lamps: false, crosswalks: false });
    expect(bare.plan.plaza).toBeUndefined();
    expect(bare.stats.trees).toBe(0);
    expect(bare.stats.lamps).toBe(0);
    expect(flatten(bare.batches.flatMap((b) => b.nodes)).some((n) => n.name === "Laje")).toBe(false);
    expect(shade("#808080", 1.5)).toBe("#c0c0c0");
    expect(Object.keys(PALETTES)).toContain("moderno");
  });
});

describe("studio_water", () => {
  it("fonte: bacia, água, pilar e jatos; piscina: bordas, água e escada", () => {
    const fountain = fountainNodes({ position: [0, 0, 0], radius: 8 })[0];
    const names = flatten([fountain]).map((n) => n.name);
    for (const n of ["Bacia", "Agua", "Pilar", "Prato", "Jato"]) expect(names, n).toContain(n);
    expect(flatten([fountain]).filter((n) => n.className === "ParticleEmitter").length).toBeGreaterThanOrEqual(5);
    expect(() => fountainNodes({ position: [0, 0, 0], radius: 1 })).toThrow(/radius/);
    const pool = poolNodes({ position: [0, 0, 0], size: [20, 10] })[0];
    const waterNode = pool.children!.find((n) => n.name === "Agua")!;
    expect(props(waterNode).Transparency).toBe(0.45);
    expect(size(waterNode)[0]).toBe(20);
    expect(pool.children!.filter((n) => /^Borda/.test(n.name!))).toHaveLength(4);
    expect(() => poolNodes({ position: [0, 0, 0], size: [2, 2] })).toThrow(/size/);
  });

  it("lagoa: escava, forra de areia e enche; rio: parâmetros suavizados e validados", () => {
    const calls = lagoonCalls([0, 10, 0], 30, 6);
    expect(calls.map((c) => c.material)).toEqual(["Air", "Sand", "Sand", "Air", "Water"]);
    expect(calls.every((c) => c.action === "cylinder")).toBe(true);
    expect(calls[4].size![0]).toBe(56);
    expect(() => lagoonCalls([0, 0, 0], 2)).toThrow(/radius/);
    const river = riverParams({ points: [[0, 0], [40, 10], [80, 0]], width: 12, depth: 5, y: 3 });
    expect(river.points.length).toBeGreaterThan(3);
    expect(river).toMatchObject({ width: 12, depth: 5, y: 3 });
    expect(riverParams({ points: [[0, 0], [10, 0], [20, 0]], smooth: false }).points).toHaveLength(3);
    expect(() => riverParams({ points: [[0, 0]] })).toThrow(/pontos/);
    expect(() => riverParams({ points: [[0, 0], [1, 1]], width: 1 })).toThrow(/width/);
  });
});

describe("móveis e cômodos", () => {
  it("todo móvel tem peças válidas dentro da área declarada", () => {
    expect(Object.keys(FURNITURE).length).toBeGreaterThanOrEqual(30);
    for (const [name, def] of Object.entries(FURNITURE)) {
      const piece = def.build({ wood: { color: "#8b6b43", material: "WoodPlanks" }, accent: "#aa4444", metal: "#9ca3af", fabric: "#cccccc" }, () => 0.5);
      expect(piece.parts.length, name).toBeGreaterThanOrEqual(1);
      for (const p of parts(piece.parts)) {
        const [sx, sy, sz] = size(p);
        const [x, y, z] = pos(p);
        expect(sx > 0 && sy > 0 && sz > 0, `${name}.${p.name}: tamanho`).toBe(true);
        const rotated = (props(p).Orientation as number[] | undefined)?.[2] === 90 && props(p).Shape === "Cylinder";
        expect(y - (rotated ? sx : sy) / 2, `${name}.${p.name}: abaixo do chão`).toBeGreaterThanOrEqual(-0.01);
        const hx = rotated ? sy : sx;
        const hz = rotated ? sz : sz;
        expect(Math.abs(x) + hx / 2, `${name}.${p.name}: fora em X`).toBeLessThanOrEqual(piece.w / 2 + 0.31);
        expect(Math.abs(z) + hz / 2, `${name}.${p.name}: fora em Z`).toBeLessThanOrEqual(piece.d / 2 + 0.31);
      }
    }
  });

  const SIZES: Record<RoomPreset, [number, number]> = {
    sala: [18, 14],
    quarto: [14, 12],
    cozinha: [14, 12],
    banheiro: [12, 11],
    escritorio: [14, 12],
    loja: [28, 24],
    restaurante: [30, 24],
    bar: [24, 18],
    quarto_infantil: [12, 12],
    sala_de_jantar: [14, 12],
  };

  it("cada preset, em cada lado de porta: tudo dentro do cômodo, longe da porta e sem móveis sobrepostos", () => {
    expect(ROOM_PRESETS).toHaveLength(10);
    for (const preset of ROOM_PRESETS) {
      for (const door of ["south", "north", "east", "west"] as const) {
        const [w, d] = SIZES[preset];
        const sz: [number, number] = door === "east" || door === "west" ? [d, w] : [w, d];
        const r = roomNodes({ preset, position: [0, 0, 0], size: sz, door });
        expect(r.placed.length, `${preset}/${door}`).toBeGreaterThanOrEqual(3);
        const doorZone: Rect =
          door === "south" ? { x: 0, z: sz[1] / 2 - 1.6, w: 5.2, d: 3.2 } : door === "north" ? { x: 0, z: -sz[1] / 2 + 1.6, w: 5.2, d: 3.2 } : door === "east" ? { x: sz[0] / 2 - 1.6, z: 0, w: 3.2, d: 5.2 } : { x: -sz[0] / 2 + 1.6, z: 0, w: 3.2, d: 5.2 };
        const solid = r.rects.filter((x) => !x.flat);
        for (const b of r.rects) {
          expect(Math.abs(b.x) + b.w / 2, `${preset}/${door}/${b.piece} X`).toBeLessThanOrEqual(sz[0] / 2 + 0.06);
          expect(Math.abs(b.z) + b.d / 2, `${preset}/${door}/${b.piece} Z`).toBeLessThanOrEqual(sz[1] / 2 + 0.06);
        }
        for (const b of solid) expect(hit({ x: b.x, z: b.z, w: b.w, d: b.d }, doorZone, 0.05), `${preset}/${door}/${b.piece} na porta`).toBe(false);
        for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) expect(hit(solid[i], solid[j], 0.05), `${preset}/${door}: ${solid[i].piece} × ${solid[j].piece}`).toBe(false);
      }
    }
  });

  it("o que não cabe é listado, a luz é opcional, a mobília é determinística e o cômodo solto tem piso, paredes com porta e teto", () => {
    const tiny = roomNodes({ preset: "quarto", position: [0, 0, 0], size: [8, 8] });
    expect(tiny.skipped.length).toBeGreaterThan(0);
    expect(() => roomNodes({ preset: "quarto", position: [0, 0, 0], size: [3, 3] })).toThrow(/size/);
    const off = roomNodes({ preset: "sala", position: [0, 0, 0], size: [18, 14], lights: false });
    expect(off.placed.some((p) => p.piece === "lustre")).toBe(false);
    expect(JSON.stringify(roomNodes({ preset: "sala", position: [0, 0, 0], size: [18, 14], seed: 5 }).nodes)).toBe(JSON.stringify(roomNodes({ preset: "sala", position: [0, 0, 0], size: [18, 14], seed: 5 }).nodes));
    const walled = roomNodes({ preset: "quarto", position: [10, 2, 10], size: [14, 12], walls: true, door: "east", rotation: 30 }).nodes[0];
    expect(props(walled).$pivot).toEqual([10, 2, 10, 0, 30, 0]);
    const names = walled.children!.map((n) => n.name);
    for (const n of ["Piso", "Teto", "ParedeNorth", "ParedeWest", "ParedeSouth", "ParedeEastA", "ParedeEastB", "VergaEast"]) expect(names, n).toContain(n);
    const direct = fitPlacements(layoutVirtual("sala", 18, 14), 18, 14);
    expect(direct.accepted.length).toBeGreaterThan(8);
  });
});

describe("studio_region (regras)", () => {
  it("restyle: um conjunto de regras por papel, com cor e material da paleta", () => {
    const { rules, roles } = restyleRules("medieval", "#112233");
    expect(rules).toHaveLength(roles.length);
    const wall = rules.find((r) => r.name === "^Muro")!;
    expect(wall.properties).toEqual({ Color: "#112233", Material: "Cobblestone" });
    const glass = rules.find((r) => r.name === "^Vidro")!;
    expect(glass.properties).toEqual({ Color: PALETTES.medieval.glass.color });
    expect(() => restyleRules("nada")).toThrow(/não existe/);
    expect(() => restyleRules("moderno", "azul")).toThrow(/RRGGBB/);
  });

  it("setup: cada preset tem regras e a descrição", () => {
    for (const preset of SETUP_PRESETS) expect(setupRules(preset).length, preset).toBeGreaterThan(0);
    expect(setupRules("sombras")[0]).toMatchObject({ maxSize: 4, properties: { CastShadow: false } });
    expect(setupRules("ancorar")[0]).toMatchObject({ unanchoredOnly: true });
    expect(setupRules("decoracao")[0].properties).toEqual({ CanCollide: false, CanTouch: false, CanQuery: false });
  });

  it("detect: reconhece a paleta pelas cores e materiais", () => {
    const medieval = PALETTES.medieval;
    const key = (hex: string) => hex.slice(1).replace(/(..)/g, (h) => ((parseInt(h, 16) & 0xf0).toString(16).padStart(2, "0")));
    const colors = [
      { key: key(medieval.wall.color), percent: 50 },
      { key: key(medieval.roof.color), percent: 30 },
      { key: key(medieval.trim.color), percent: 20 },
    ];
    const match = matchStyle(colors, [{ key: "Cobblestone", percent: 50 }]);
    expect(match[0].style).toBe("medieval");
    const cartoon = matchStyle([{ key: key("#f6d58e"), percent: 60 }, { key: key("#e0584b"), percent: 40 }], [{ key: "SmoothPlastic", percent: 100 }]);
    expect(cartoon[0].style).toBe("cartoon");
    expect(describeColors([{ key: "80a0c0", percent: 10 }])[0].hex).toMatch(/^#[0-9A-F]{6}$/);
  });

  it("spawn: anel, grade e lista viram SpawnLocation neutros", () => {
    const ring = spawnNodes({ center: [0, 5, 0], count: 4, radius: 10 });
    expect(ring).toHaveLength(4);
    expect(ring.every((n) => n.className === "SpawnLocation" && props(n).Neutral === true)).toBe(true);
    expect(Math.hypot(pos(ring[0])[0], pos(ring[0])[2])).toBeCloseTo(10, 1);
    expect(spawnNodes({ center: [0, 0, 0], count: 9, shape: "grade" })).toHaveLength(9);
    expect(spawnNodes({ center: [0, 0, 0], positions: [[1, 2, 3], [4, 5, 6]] }).map((n) => pos(n))).toEqual([[1, 2.5, 3], [4, 5.5, 6]]);
    expect(() => spawnNodes({ center: [0, 0, 0], count: 100 })).toThrow(/count/);
  });
});

describe("ferramentas do mapa (com plugin simulado)", () => {
  let dir: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  let calls: { type: string; params: Record<string, unknown> }[] = [];

  const rec = (type: string, result: unknown): FakeHandler => (params) => {
    calls.push({ type, params });
    return typeof result === "function" ? (result as (p: Record<string, unknown>) => unknown)(params) : result;
  };

  beforeEach(async () => {
    calls = [];
    dir = await mkdtemp(join(tmpdir(), "ragb-map-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 5000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(dir));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      build: rec("build", (p: Record<string, unknown>) => ({ createdCount: (p.nodes as unknown[]).length, roots: (p.nodes as { name: string }[]).map((n) => `${String(p.parent)}/${n.name}`), errors: [] })),
      terrain: rec("terrain", { action: "fill" }),
      terrain_path: rec("terrain_path", { blocks: 40 }),
      bounds_of: rec("bounds_of", { path: "Workspace/Predio1/Fundacao", center: [100, 0.5, 50], size: [25, 1, 19], yaw: 90 }),
      scale_instances: rec("scale", (p: Record<string, unknown>) => ({ scaled: p.paths })),
      bulk_set: rec("bulk", (p: Record<string, unknown>) => ({ scanned: 500, counts: Object.fromEntries((p.rules as unknown[]).map((_, i) => [String(i + 1), i === 0 ? 7 : 0])), errors: [], dryRun: p.dryRun === true })),
      style_scan: rec("style", { parts: 120, colors: [{ key: "8c8c80", percent: 60 }, { key: "703020", percent: 30 }], materials: [{ key: "Cobblestone", percent: 55 }] }),
      region_clear: rec("clear", { count: 3, names: ["Workspace/A", "Workspace/B", "Workspace/C"], dryRun: false }),
      region_expand: rec("expand", (p: Record<string, unknown>) => ({ created: Array.from({ length: Number(p.count) }, (_, i) => `Workspace/Cidade_${i + 2}`) })),
      terrain_copy: rec("terrain_copy", { copied: true }),
      snap_to_ground: rec("snap", (p: Record<string, unknown>) => ({ moved: (p.paths as unknown[]).length })),
      perf: rec("perf", { stats: { parts: 100, unanchored: 0, smallShadow: 0, meshes: 0, unions: 0, lights: 0, lightsShadow: 0, emitters: 0, emitterRate: 0, soundsPlaying: 0, decals: 0 }, heaviest: [], scripts: 0, scriptLines: 0 }),
    });
    await plugin.hello();
    plugin.start();
  });

  afterEach(async () => {
    await plugin?.stop();
    await client.close();
    await bridge.stop();
    await rm(dir, { recursive: true, force: true });
  });

  const run = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError === true, text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
  };

  it("studio_road monta a via e pede o build ao plugin", async () => {
    const r = await run("studio_road", { kind: "rua", points: [[0, 0], [0, 60]], crosswalks: true, name: "Avenida" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("60 studs");
    const build = calls.find((c) => c.type === "build")!.params as { parent: string; nodes: { name: string }[] };
    expect(build.parent).toBe("Workspace");
    expect(build.nodes[0].name).toBe("Avenida");
    expect((await run("studio_road", { kind: "rua", points: [[0, 0]] })).isError).toBe(true);
  });

  it("studio_city cria a pasta substituindo a anterior e envia as pastas em lotes", async () => {
    const r = await run("studio_city", { position: [0, 0, 0], seed: 2, name: "Vila" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain('Cidade "Vila" criada em Workspace/Vila');
    expect(r.text).toContain("[P]");
    const builds = calls.filter((c) => c.type === "build").map((c) => c.params as { parent: string; replaceExisting?: boolean; nodes: BuildNode[] });
    expect(builds[0]).toMatchObject({ parent: "Workspace", replaceExisting: true });
    expect(builds[0].nodes[0]).toMatchObject({ className: "Folder", name: "Vila" });
    expect(new Set(builds.slice(1).map((b) => b.parent))).toEqual(new Set(["Workspace/Vila", "Workspace/Vila/Ruas", "Workspace/Vila/Calcadas", "Workspace/Vila/Praca", "Workspace/Vila/Predios", "Workspace/Vila/Natureza", "Workspace/Vila/Postes"]));
    expect(builds.length).toBeGreaterThan(8);
    expect((await run("studio_city", { position: [0, 0, 0], size: [90, 90] })).text).toContain("quarteirões");
    expect((await run("studio_city", { position: [0, 0, 0], style: "xyz" })).isError).toBe(true);
  });

  it("studio_water: rio chama terrain_path, lagoa faz 5 chamadas de terreno, piscina e fonte viram build", async () => {
    const river = await run("studio_water", { kind: "rio", points: [[0, 0], [50, 20], [100, 0]], width: 14, y: 2 });
    expect(river.text).toContain("14 studs");
    expect(calls.find((c) => c.type === "terrain_path")!.params).toMatchObject({ width: 14, depth: 6, y: 2 });
    calls = [];
    await run("studio_water", { kind: "lagoa", position: [0, 10, 0], radius: 25 });
    expect(calls.filter((c) => c.type === "terrain")).toHaveLength(5);
    calls = [];
    await run("studio_water", { kind: "piscina", position: [0, 0, 0], size: [18, 9] });
    await run("studio_water", { kind: "fonte", position: [5, 0, 5], radius: 6 });
    expect(calls.filter((c) => c.type === "build")).toHaveLength(2);
    expect((await run("studio_water", { kind: "rio" })).isError).toBe(true);
    expect((await run("studio_water", { kind: "lagoa" })).text).toContain("position");
  });

  it("studio_interior: lista, cômodo por position, por prédio (from + floor) e móvel avulso", async () => {
    const list = await run("studio_interior", { action: "list" });
    expect(list.text).toContain("sofa");
    expect(list.text).toContain("restaurante");
    const r = await run("studio_interior", { action: "room", preset: "sala", position: [0, 0, 0], size: [18, 14], door: "north" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("sofa");
    const fromBuilding = await run("studio_interior", { action: "room", preset: "quarto", from: "Workspace/Predio1", floor: 1, door: "south" });
    expect(fromBuilding.isError).toBe(false);
    const build = calls.filter((c) => c.type === "build").at(-1)!.params as { parent: string; nodes: BuildNode[] };
    expect(build.parent).toBe("Workspace/Predio1");
    // Fundação 25x19 → interior 21,4 x 15,4; piso do 2º andar: base 0 + 2 + 11 = 13; giro do prédio.
    expect(props(build.nodes[0]).$pivot).toEqual([100, 13, 50, 0, 90, 0]);
    expect(calls.some((c) => c.type === "bounds_of" && (c.params as { part: string }).part === "Fundacao")).toBe(true);
    const one = await run("studio_interior", { action: "furniture", furniture: "geladeira", position: [1, 0, 2], rotation: 180, scale: 2 });
    expect(one.isError).toBe(false);
    expect((await run("studio_interior", { action: "furniture", furniture: "naoexiste", position: [0, 0, 0] })).isError).toBe(true);
    expect((await run("studio_interior", { action: "room", preset: "sala" })).text).toContain("position");
  });

  it("studio_region: escala, restyle, detect, clear, expand, spawn, setup e optimize", async () => {
    const scale = await run("studio_region", { action: "scale", target: "Workspace/Predio1", factor: 1.3 });
    expect(scale.text).toContain("×1.3");
    expect(calls.find((c) => c.type === "scale")!.params).toEqual({ paths: ["Workspace/Predio1"], factor: 1.3, pivot: "base" });

    const restyle = await run("studio_region", { action: "restyle", target: "Workspace/Cidade", style: "medieval" });
    expect(restyle.text).toContain("7 peças");
    const bulk = calls.find((c) => c.type === "bulk")!.params as { path: string; rules: { name: string }[] };
    expect(bulk.path).toBe("Workspace/Cidade");
    expect(bulk.rules.map((r) => r.name)).toContain("^Muro");

    const detect = await run("studio_region", { action: "detect", target: "Workspace/Cidade" });
    expect(detect.text).toContain("Paleta mais parecida");
    expect(detect.text).toContain("%");

    const dry = await run("studio_region", { action: "clear", center: [0, 0, 0], size: [100, 100, 100], dryRun: true });
    expect(dry.text).toContain("Workspace/A");
    expect((await run("studio_region", { action: "clear" })).text).toContain("center e size");

    const expand = await run("studio_region", { action: "expand", target: "Workspace/Cidade", count: 2, terrain: true });
    expect(expand.text).toContain("Cidade_2");
    expect(calls.filter((c) => c.type === "terrain_copy")).toHaveLength(2);
    expect(calls.find((c) => c.type === "expand")!.params).toMatchObject({ offset: [35, 0, 0], count: 2 });

    const spawn = await run("studio_region", { action: "spawn", center: [0, 5, 0], count: 4, radius: 12 });
    expect(spawn.text).toContain("Assentados no chão: 4/4");

    const setup = await run("studio_region", { action: "setup", preset: "sombras", target: "Workspace/Cidade", dryRun: true });
    expect(setup.text).toContain("Seriam ajustadas");
    expect((await run("studio_region", { action: "setup" })).text).toContain("preset");

    calls = [];
    const optimize = await run("studio_region", { action: "optimize", apply: true });
    expect(optimize.text).toContain("aplicada");
    expect(calls.filter((c) => c.type === "bulk" && (c.params as { dryRun: boolean }).dryRun === false).length).toBeGreaterThan(0);
    expect(optimize.text).toContain("Desempenho");
  });
});

describe("plugin e ajuda", () => {
  it("o plugin tem todos os handlers novos", () => {
    const plugin = readFileSync(join(import.meta.dirname, "..", "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    for (const h of ["terrain_path", "bounds_of", "bulk_set", "scale_instances", "region_clear", "region_expand", "terrain_copy", "style_scan"]) expect(plugin, h).toContain(`handlers.${h} = function`);
  });

  it("os tópicos cidade, interior e regiao existem e citam as ferramentas e todos os presets", () => {
    expect(HELP_TOPICS.cidade).toContain("studio_city");
    expect(HELP_TOPICS.cidade).toContain("studio_road");
    expect(HELP_TOPICS.cidade).toContain("studio_water");
    expect(HELP_TOPICS.interior).toContain("studio_interior");
    for (const preset of ROOM_PRESETS) expect(HELP_TOPICS.interior, preset).toContain(preset);
    expect(HELP_TOPICS.regiao).toContain("studio_region");
    for (const action of ["scale", "restyle", "detect", "clear", "expand", "spawn", "setup", "optimize"]) expect(HELP_TOPICS.regiao, action).toContain(`- ${action}`);
  });
});
