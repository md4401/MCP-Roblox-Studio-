import { FURNITURE, type FurnitureStyle, type Piece } from "./furniture.js";
import type { BuildNode } from "./kits.js";
import { seededRandom } from "./prefabs.js";
import { PALETTES } from "./presets/palettes.js";
import { part, type Vec } from "./roads.js";
import type { Side } from "./structures.js";

/**
 * Cômodos mobiliados (studio_interior). O layout é calculado num quadro virtual em que a porta fica na parede sul (+Z) e a parede
 * "principal" ao norte; depois tudo gira em volta do centro conforme a porta pedida. Cada peça só entra se couber no cômodo, longe da
 * porta e sem bater em outra: o resultado nunca tem móvel atravessado, e o que não coube é informado.
 */

export const ROOM_PRESETS = ["sala", "quarto", "cozinha", "banheiro", "escritorio", "loja", "restaurante", "bar", "quarto_infantil", "sala_de_jantar"] as const;
export type RoomPreset = (typeof ROOM_PRESETS)[number];

export const ROOM_DESCRIPTIONS: Record<RoomPreset, string> = {
  sala: "sofá, mesa de centro, poltronas, TV, tapete, planta e luminária",
  quarto: "cama de casal, criados-mudos, guarda-roupa, cômoda, tapete e quadro",
  cozinha: "geladeira, pia, fogão, armários, mesa com cadeiras",
  banheiro: "vaso, pia com espelho, box e banheira",
  escritorio: "mesa com monitor, cadeira, estantes, poltrona e planta",
  loja: "prateleiras com produtos nas paredes e no centro, balcão e caixa registradora",
  restaurante: "mesas redondas com cadeiras, balcão com bancos e plantas",
  bar: "balcão com bancos altos, prateleiras de bebidas e mesas pequenas",
  quarto_infantil: "cama de solteiro, caixa de brinquedos, tapete, mesinha e estante",
  sala_de_jantar: "mesa de jantar com cadeiras, cômoda, quadro e planta",
};

export interface RoomRequest {
  preset: RoomPreset;
  /** Centro do piso [x, y, z] (y = altura do piso). */
  position: Vec;
  /** Tamanho útil [largura X, profundidade Z] antes de girar. */
  size: [number, number];
  /** Giro do cômodo em graus (Y). */
  rotation?: number;
  /** Lado da porta no cômodo sem girar (padrão south). */
  door?: Exclude<Side, "none">;
  style?: string;
  seed?: number;
  /** Cria piso, paredes com porta e teto (para um cômodo solto); padrão false (mobiliar um prédio que já tem paredes). */
  walls?: boolean;
  /** Luz de teto (padrão sim). */
  lights?: boolean;
  name?: string;
}

export interface Placement {
  piece: string;
  /** Posição e giro NO QUADRO REAL do cômodo (antes de rotation). */
  x: number;
  z: number;
  rot: number;
}

export interface RoomResult {
  nodes: BuildNode[];
  placed: Placement[];
  skipped: string[];
  /** Retângulos ocupados no quadro real (x, z, w, d) — usados nos testes. */
  rects: { piece: string; x: number; z: number; w: number; d: number; flat: boolean }[];
}

export function furnitureStyle(style = "moderno"): FurnitureStyle {
  const p = PALETTES[style];
  if (!p) throw new Error(`estilo "${style}" não existe. Disponíveis: ${Object.keys(PALETTES).join(", ")}`);
  return { wood: { color: p.floor.color, material: p.floor.material === "Concrete" || p.floor.material === "Metal" || p.floor.material === "DiamondPlate" ? "WoodPlanks" : p.floor.material }, accent: p.roof.color, metal: "#9ca3af", fabric: p.wall.color };
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function dims(name: string): Piece {
  const def = FURNITURE[name];
  if (!def) throw new Error(`móvel "${name}" não existe. Disponíveis: ${Object.keys(FURNITURE).join(", ")}`);
  return def.build(furnitureStyle(), seededRandom(1));
}

const DOOR_CLEAR = 2.6; // meia largura da área livre na porta
const DOOR_DEPTH = 3.2;
const GAP = 0.15;

/** Layout no quadro virtual: porta ao sul (+Z), parede principal ao norte (-Z). */
export function layoutVirtual(preset: RoomPreset, vw: number, vd: number): Placement[] {
  const out: Placement[] = [];
  const at = (piece: string, x: number, z: number, rot = 0) => out.push({ piece, x, z, rot });
  const wallN = (piece: string, along: number) => at(piece, along, -vd / 2 + dims(piece).d / 2 + GAP, 0);
  const wallS = (piece: string, along: number) => at(piece, along, vd / 2 - dims(piece).d / 2 - GAP, 180);
  const wallW = (piece: string, along: number) => at(piece, -vw / 2 + dims(piece).d / 2 + GAP, along, 90);
  const wallE = (piece: string, along: number) => at(piece, vw / 2 - dims(piece).d / 2 - GAP, along, 270);
  const corners = (piece: string) => {
    const p = dims(piece);
    at(piece, -vw / 2 + p.w / 2 + GAP, -vd / 2 + p.d / 2 + GAP, 0);
    at(piece, vw / 2 - p.w / 2 - GAP, -vd / 2 + p.d / 2 + GAP, 0);
  };
  const lustre = (x = 0, z = 0) => at("lustre", x, z, 0);

  switch (preset) {
    case "sala": {
      wallN("sofa", 0);
      const sofa = dims("sofa");
      const tableZ = -vd / 2 + sofa.d + 2.2 + dims("mesa_de_centro").d / 2;
      at("tapete", 0, tableZ, 0);
      at("mesa_de_centro", 0, tableZ, 0);
      wallW("poltrona", tableZ);
      wallE("poltrona", tableZ);
      if (vw >= 16) wallS("tv_com_movel", vw / 2 - dims("tv_com_movel").w / 2 - GAP);
      wallN("quadro", 0);
      corners("planta_em_vaso");
      at("luminaria_de_chao", vw / 2 - 1.4, vd / 2 - 3.8, 0);
      lustre();
      break;
    }
    case "quarto": {
      wallN("cama_de_casal", 0);
      const bed = dims("cama_de_casal");
      wallN("criado_mudo", -bed.w / 2 - 1.3);
      wallN("criado_mudo", bed.w / 2 + 1.3);
      wallW("guarda_roupa", Math.min(vd / 2 - 4, 2));
      wallE("comoda", 0);
      at("tapete", 0, -vd / 2 + bed.d + 1.2, 0);
      wallN("quadro", 0);
      at("planta_em_vaso", vw / 2 - 1.2, vd / 2 - 1.2, 0);
      lustre();
      break;
    }
    case "cozinha": {
      let x = -vw / 2 + GAP;
      for (const piece of ["geladeira", "pia_de_cozinha", "fogao"]) {
        const p = dims(piece);
        wallN(piece, x + p.w / 2);
        if (piece !== "geladeira") wallN("armario_aereo", x + p.w / 2);
        x += p.w + GAP;
      }
      if (vd >= 13 && vw >= 11) {
        const tz = Math.min(2, vd / 2 - 7);
        at("mesa_de_jantar", 0, tz, 0);
        for (const [dx, dz, rot] of [[-1.8, -2.7, 0], [1.8, -2.7, 0], [-1.8, 2.7, 180], [1.8, 2.7, 180]] as [number, number, number][]) at("cadeira", dx, tz + dz, rot);
      }
      lustre();
      break;
    }
    case "banheiro": {
      wallN("vaso_sanitario", -vw / 2 + dims("vaso_sanitario").w / 2 + GAP);
      wallN("pia_de_banheiro", 0);
      wallN("box_de_banho", vw / 2 - dims("box_de_banho").w / 2 - GAP);
      if (vw >= 11 && vd >= 11) wallW("banheira", 1.5);
      lustre();
      break;
    }
    case "escritorio": {
      wallN("mesa_de_escritorio", 0);
      at("cadeira_de_escritorio", 0, -vd / 2 + dims("mesa_de_escritorio").d + 1.6, 180);
      wallW("estante", -2.4);
      wallE("estante", -2.4);
      at("poltrona", vw / 2 - 2.2, vd / 2 - 3, 180);
      wallN("quadro", -vw / 4);
      at("planta_em_vaso", -vw / 2 + 1.2, vd / 2 - 1.2, 0);
      lustre();
      break;
    }
    case "loja": {
      for (let a = -vd / 2 + 4.5; a <= vd / 2 - 9.5; a += 6.4) {
        wallW("prateleira_de_loja", a);
        wallE("prateleira_de_loja", a);
      }
      for (let x = -vw / 2 + 9; x <= vw / 2 - 9; x += 6.4) wallN("prateleira_de_loja", x);
      wallS("caixa_registradora", vw / 2 - 4);
      if (vw >= 24 && vd >= 22) {
        at("prateleira_de_loja", -4.5, -2, 0);
        at("prateleira_de_loja", 4.5, -2, 180);
      }
      wallS("balcao", -vw / 2 + 5);
      at("planta_em_vaso", vw / 2 - 1.2, vd / 2 - 8, 0);
      lustre(-vw / 5, 0);
      lustre(vw / 5, 0);
      break;
    }
    case "restaurante": {
      wallN("balcao", 0);
      for (const dx of [-4.5, -1.5, 1.5, 4.5]) at("banco_alto", dx, -vd / 2 + dims("balcao").d + 2.2, 0);
      const tableZ0 = -vd / 2 + 9;
      for (let z = tableZ0; z <= vd / 2 - 7.5; z += 7) {
        for (let x = -vw / 2 + 6; x <= vw / 2 - 6; x += 7.5) {
          at("mesa_redonda", x, z, 0);
          at("cadeira", x, z - 2.9, 0);
          at("cadeira", x, z + 2.9, 180);
          at("cadeira", x - 2.9, z, 90);
          at("cadeira", x + 2.9, z, 270);
        }
      }
      corners("planta_em_vaso");
      lustre(-vw / 4, 0);
      lustre(vw / 4, 0);
      break;
    }
    case "bar": {
      wallN("prateleira_de_loja", -vw / 4);
      wallN("prateleira_de_loja", vw / 4);
      const counterZ = -vd / 2 + 1.6 + dims("prateleira_de_loja").d + 1.8;
      for (const dx of [-3.7, 3.7]) at("balcao", dx, counterZ, 0);
      for (const dx of [-6, -3.6, -1.2, 1.2, 3.6, 6]) at("banco_alto", dx, counterZ + 2.6, 0);
      at("mesa_redonda", -vw / 2 + 4.5, vd / 2 - 6, 0);
      at("cadeira", -vw / 2 + 4.5, vd / 2 - 8.9, 0);
      at("cadeira", -vw / 2 + 4.5, vd / 2 - 3.1, 180);
      at("mesa_redonda", vw / 2 - 4.5, vd / 2 - 6, 0);
      at("cadeira", vw / 2 - 4.5, vd / 2 - 8.9, 0);
      at("cadeira", vw / 2 - 4.5, vd / 2 - 3.1, 180);
      lustre();
      break;
    }
    case "quarto_infantil": {
      wallN("cama_de_solteiro", -vw / 2 + 2.6);
      wallE("caixa_de_brinquedos", 3.8);
      wallE("estante", -2.5);
      at("tapete", 1, 1, 0);
      at("mesa_de_centro", 3, -1.2, 0);
      wallN("quadro", vw / 4);
      lustre();
      break;
    }
    case "sala_de_jantar": {
      at("mesa_de_jantar", 0, 0, 0);
      for (const dx of [-2.4, 0, 2.4]) {
        at("cadeira", dx, -2.9, 0);
        at("cadeira", dx, 2.9, 180);
      }
      wallW("comoda", 0);
      wallN("quadro", 0);
      corners("planta_em_vaso");
      lustre();
      break;
    }
  }
  return out;
}

interface Box {
  x: number;
  z: number;
  w: number;
  d: number;
}

function overlap(a: Box, b: Box, tol = 0.04): boolean {
  return Math.abs(a.x - b.x) < (a.w + b.w) / 2 - tol && Math.abs(a.z - b.z) < (a.d + b.d) / 2 - tol;
}

/** Aceita só o que cabe: dentro do cômodo, fora da porta e sem bater em outro móvel (decoração plana e de parede não colide). */
export function fitPlacements(candidates: Placement[], vw: number, vd: number): { accepted: Placement[]; skipped: string[]; boxes: (Box & { flat: boolean })[] } {
  const door: Box = { x: 0, z: vd / 2 - DOOR_DEPTH / 2, w: DOOR_CLEAR * 2, d: DOOR_DEPTH };
  const accepted: Placement[] = [];
  const boxes: (Box & { flat: boolean })[] = [];
  const skipped: string[] = [];
  for (const c of candidates) {
    const p = dims(c.piece);
    const swap = Math.round(c.rot / 90) % 2 !== 0;
    const w = swap ? p.d : p.w;
    const d = swap ? p.w : p.d;
    const box: Box = { x: c.x, z: c.z, w, d };
    const inside = Math.abs(c.x) + w / 2 <= vw / 2 + 0.05 && Math.abs(c.z) + d / 2 <= vd / 2 + 0.05;
    const flat = !!p.flat || !!p.wall;
    const collides = !flat && (overlap(box, door) || boxes.some((b) => !b.flat && overlap(box, b)));
    if (!inside || collides) {
      skipped.push(`${c.piece} (${!inside ? "não cabe no cômodo" : "bateria em outro móvel ou na porta"})`);
      continue;
    }
    accepted.push(c);
    boxes.push({ ...box, flat });
  }
  return { accepted, skipped, boxes };
}

function toReal(p: Placement, theta: number): Placement {
  const t = (theta * Math.PI) / 180;
  return { piece: p.piece, x: p.x * Math.cos(t) + p.z * Math.sin(t), z: -p.x * Math.sin(t) + p.z * Math.cos(t), rot: (p.rot + theta) % 360 };
}

const DOOR_THETA: Record<Exclude<Side, "none">, number> = { south: 0, north: 180, east: 90, west: 270 };

function furnitureModel(name: string, label: string, x: number, z: number, rot: number, style: FurnitureStyle, seed: number): BuildNode {
  const piece = FURNITURE[name].build(style, seededRandom(seed));
  const base = part("Base", [1, 0.2, 1], [0, 0, 0], { Transparency: 1, CanCollide: false, CanTouch: false, CanQuery: false });
  return { className: "Model", name: label, properties: { PrimaryPart: "./Base", $pivot: [r2(x), 0, r2(z), 0, r2(rot), 0] }, children: [base, ...piece.parts] };
}

export function roomNodes(req: RoomRequest): RoomResult {
  const [w, d] = req.size;
  if (!(w >= 6 && w <= 80 && d >= 6 && d <= 80)) throw new Error("size do cômodo: de 6 a 80 studs em cada lado");
  const door = req.door ?? "south";
  const theta = DOOR_THETA[door];
  const vw = theta % 180 === 0 ? w : d;
  const vd = theta % 180 === 0 ? d : w;
  const style = furnitureStyle(req.style);
  const palette = PALETTES[req.style ?? "moderno"];
  const rng = seededRandom(req.seed ?? 1);
  const { accepted, skipped, boxes } = fitPlacements(layoutVirtual(req.preset, vw, vd), vw, vd);
  if (req.lights === false) {
    for (let i = accepted.length - 1; i >= 0; i--) {
      if (accepted[i].piece === "lustre") {
        accepted.splice(i, 1);
        boxes.splice(i, 1);
      }
    }
  }

  const children: BuildNode[] = [part("Base", [1, 0.2, 1], [0, 0, 0], { Transparency: 1, CanCollide: false, CanTouch: false, CanQuery: false })];
  const placed: Placement[] = [];
  const rects: RoomResult["rects"] = [];
  const counts = new Map<string, number>();
  accepted.forEach((a, i) => {
    const real = toReal(a, theta);
    placed.push(real);
    const n = (counts.get(a.piece) ?? 0) + 1;
    counts.set(a.piece, n);
    children.push(furnitureModel(a.piece, `${capitalize(a.piece)}${n}`, real.x, real.z, real.rot, style, Math.floor(rng() * 1e6)));
    const b = boxes[i];
    const swapped = theta % 180 !== 0;
    rects.push({ piece: a.piece, x: real.x, z: real.z, w: swapped ? b.d : b.w, d: swapped ? b.w : b.d, flat: b.flat });
  });

  if (req.walls) {
    const t = 0.8;
    const h = 10;
    const wallSurface = { Material: palette.wall.material, Color: palette.wall.color };
    children.push(part("Piso", [w + 2 * t, 0.4, d + 2 * t], [0, -0.2, 0], { Material: palette.floor.material, Color: palette.floor.color }));
    const doorW = 6;
    const doorH = 8;
    const sides: Record<string, { len: number; pos: (a: number) => Vec; size: (len: number, hh: number) => Vec }> = {
      north: { len: w + 2 * t, pos: (a) => [a, 0, -d / 2 - t / 2], size: (len, hh) => [len, hh, t] },
      south: { len: w + 2 * t, pos: (a) => [a, 0, d / 2 + t / 2], size: (len, hh) => [len, hh, t] },
      west: { len: d, pos: (a) => [-w / 2 - t / 2, 0, a], size: (len, hh) => [t, hh, len] },
      east: { len: d, pos: (a) => [w / 2 + t / 2, 0, a], size: (len, hh) => [t, hh, len] },
    };
    for (const [side, s] of Object.entries(sides)) {
      const place = (name: string, a: number, y: number, len: number, hh: number) => {
        const p = s.pos(a);
        children.push(part(name, s.size(len, hh), [p[0], y + hh / 2, p[2]], wallSurface));
      };
      if (side === door) {
        const side1 = (s.len - doorW) / 2;
        place(`Parede${capitalize(side)}A`, -(doorW / 2 + side1 / 2), 0, side1, h);
        place(`Parede${capitalize(side)}B`, doorW / 2 + side1 / 2, 0, side1, h);
        place(`Verga${capitalize(side)}`, 0, doorH, doorW, h - doorH);
      } else {
        place(`Parede${capitalize(side)}`, 0, 0, s.len, h);
      }
    }
    children.push(part("Teto", [w + 2 * t, 0.4, d + 2 * t], [0, h + 0.2, 0], { Material: palette.roof.material, Color: palette.roof.color }));
  }

  const name = req.name ?? `Interior_${req.preset}`;
  return {
    nodes: [{ className: "Model", name, properties: { PrimaryPart: "./Base", $pivot: [r2(req.position[0]), r2(req.position[1]), r2(req.position[2]), 0, r2(req.rotation ?? 0), 0] }, children }],
    placed,
    skipped,
    rects,
  };
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function furnitureOne(name: string, position: Vec, rotation: number, style: string | undefined, seed: number, scale: number): BuildNode[] {
  const st = furnitureStyle(style);
  const node = furnitureModel(name, capitalize(name), position[0], position[2], rotation, st, seed);
  node.properties = { ...node.properties, $pivot: [r2(position[0]), r2(position[1]), r2(position[2]), 0, r2(rotation), 0] };
  if (scale !== 1) {
    for (const child of node.children ?? []) {
      const props = child.properties as { Size?: number[]; Position?: number[] } | undefined;
      if (props?.Size && props.Position) {
        props.Size = props.Size.map((v) => r2(v * scale));
        props.Position = props.Position.map((v) => r2(v * scale));
      }
    }
  }
  return [node];
}

export const INTERIOR_HELP = `studio_interior — móveis e cômodos mobiliados
action list: presets de cômodo e móveis. action room: preset (${ROOM_PRESETS.join(", ")}), position [x, y, z] = centro do PISO (y = altura do piso), size [largura, profundidade]
  úteis em studs (antes de girar), door north|south|east|west (lado da porta; a área da porta fica livre), rotation (graus em Y), style (paleta), seed, lights (luz de teto),
  walls (true = cria piso, paredes com a porta e teto para um cômodo solto; false = só mobília dentro de algo que já tem paredes).
  from + floor: caminho de um prédio do studio_structure (ex.: Workspace/Predio1) e o andar (0 = térreo) — o cômodo ocupa o interior do prédio naquele andar,
  com o giro do prédio, e a porta fica no lado da porta do prédio (door do prédio; padrão south).
  Tamanhos que funcionam bem: quarto 14x12, sala 18x14, cozinha 14x12, banheiro 10x10, escritório 14x12, loja 28x24, restaurante 30x24, bar 24x18.
  Só entra móvel que cabe no cômodo, fora da porta e sem bater em outro; o que não coube é listado. A mobília é sempre contra as paredes (circulação livre no meio).
action furniture: furniture (nome), position [x, y, z] (centro da base), rotation, scale, style, seed, parent — um móvel só. A frente do móvel é +Z (rotation 180 a vira para -Z).
Fluxo para uma casa: studio_structure building → studio_interior room (from) por andar e por tipo (um cômodo por andar; para dividir em cômodos use walls=false e size menores
com position diferente) → studio_lighting → studio_view/studio_play para conferir.`;
