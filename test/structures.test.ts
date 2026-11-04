import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import type { BuildNode } from "../src/kits.js";
import { PALETTES } from "../src/presets/palettes.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { archSegments, radialYaw, roofGeometry, structureNodes, type StructureRequest } from "../src/structures.js";
import { FURNITURE } from "../src/furniture.js";
import { furnitureOne } from "../src/interior.js";
import { STRUCTURE_KINDS } from "../src/structures.js";
import { FakePlugin } from "./fakePlugin.js";

type Vec = [number, number, number];

const make = (req: Partial<StructureRequest> & Pick<StructureRequest, "kind">) =>
  structureNodes({ style: "medieval", position: [0, 0, 0], ...req });

function parts(nodes: BuildNode[]): BuildNode[] {
  return nodes[0].children!.filter((c) => c.name !== "Base");
}

interface Box {
  name: string;
  size: Vec;
  position: Vec;
}
const boxes = (nodes: BuildNode[]): Box[] =>
  parts(nodes).map((p) => ({ name: p.name!, size: p.properties!.Size as Vec, position: p.properties!.Position as Vec }));

describe("studio_structure: prédios", () => {
  it("monta paredes ao redor da porta e das janelas (dá para entrar) e põe a porta no lado pedido", () => {
    const { nodes } = make({ kind: "building", size: [24, 18], floors: 1, door: "south", windows: 2, roof: "flat" });
    const walls = boxes(nodes).filter((b) => b.name.startsWith("MuroS"));
    // Nenhuma peça de parede ocupa o vão da porta (x entre -2.5 e 2.5, de y=1 a 8) na parede sul.
    const blocking = walls.filter((b) => {
      const [sx, sy] = b.size;
      const [px, py] = b.position;
      const x0 = px - sx / 2;
      const x1 = px + sx / 2;
      const y0 = py - sy / 2;
      return x0 < 2 && x1 > -2 && y0 < 7;
    });
    expect(blocking).toHaveLength(0);
    // E a parede acima da porta existe (verga).
    expect(boxes(nodes).some((b) => b.name.startsWith("Verga"))).toBe(true);
    // Nenhuma janela na parede norte quando só a sul tem porta? (windows vale para todos os lados)
    expect(boxes(nodes).filter((b) => b.name.startsWith("Vidro")).length).toBeGreaterThanOrEqual(6);
  });

  it("andares empilhados, friso entre eles e o modelo tem Base como PrimaryPart", () => {
    const { nodes, modelName, groundSnap } = make({ kind: "building", size: [20, 20], floors: 3, roof: "none", name: "Casarao" });
    expect(modelName).toBe("Casarao");
    expect(groundSnap).toBe(true);
    expect(nodes[0].properties!.PrimaryPart).toBe("./Base");
    const pisos = boxes(nodes).filter((b) => b.name.startsWith("Piso"));
    expect(pisos.map((p) => p.position[1])).toEqual([1.5, 12.5, 23.5]);
    expect(boxes(nodes).filter((b) => b.name.startsWith("Friso"))).toHaveLength(2);
  });

  it("y diferente de 0 vale exatamente (não assenta no chão)", () => {
    expect(make({ kind: "building", position: [0, 30, 0] }).groundSnap).toBe(false);
    expect(structureNodes({ kind: "tower", style: "medieval", position: [5, 0, 5], rotation: 90 }).nodes[0].properties!.$pivot).toEqual([5, 0, 5, 0, 90, 0]);
  });

  it("telhado de duas águas: o topo dos dois planos encontra a cumeeira", () => {
    for (const [w, d] of [
      [24, 18],
      [16, 30],
    ] as [number, number][]) {
      const { nodes } = make({ kind: "building", size: [w, d], floors: 1, roof: "gable" });
      const planes = parts(nodes).filter((p) => p.name!.startsWith("Telhado"));
      expect(planes).toHaveLength(2);
      const g = roofGeometry(w, d);
      const topY = 1 + 11;
      for (const plane of planes) {
        const props = plane.properties!;
        const size = props.Size as Vec;
        const pos = props.Position as Vec;
        const orientation = props.Orientation as Vec;
        // direção ao longo do plano (eixo local que inclina) depois de girar
        let dirHoriz: Vec;
        let angle: number;
        if (g.ridgeAlongX) {
          angle = (orientation[0] * Math.PI) / 180; // gira em X: eixo Z do plano
          // R_x(θ) aplicado a (0,0,1) = (0, -sinθ, cosθ)
          dirHoriz = [0, -Math.sin(angle), Math.cos(angle)];
        } else {
          angle = (orientation[2] * Math.PI) / 180; // gira em Z: eixo X do plano
          // R_z(θ) aplicado a (1,0,0) = (cosθ, sinθ, 0)
          dirHoriz = [Math.cos(angle), Math.sin(angle), 0];
        }
        const half = (g.ridgeAlongX ? size[2] : size[0]) / 2;
        const ends = [1, -1].map((s) => [pos[0] + dirHoriz[0] * half * s, pos[1] + dirHoriz[1] * half * s, pos[2] + dirHoriz[2] * half * s] as Vec);
        const high = ends.reduce((a, b) => (b[1] > a[1] ? b : a));
        // A ponta mais alta fica no eixo da cumeeira (horizontal ≈ 0) e na altura topY + rise.
        const across = g.ridgeAlongX ? high[2] : high[0];
        expect(Math.abs(across)).toBeLessThan(0.15);
        expect(high[1]).toBeCloseTo(topY + g.rise, 1);
      }
    }
  });

  it("estilos: desconhecido dá erro; todos geram prédio sem erro", () => {
    expect(() => make({ kind: "building", style: "inexistente" })).toThrow(/não existe/);
    for (const style of Object.keys(PALETTES)) expect(parts(make({ kind: "building", style }).nodes).length).toBeGreaterThan(10);
    const red = make({ kind: "building", color: "#ff0000", roof: "none" });
    expect(parts(red.nodes).find((p) => p.name!.startsWith("MuroN"))!.properties!.Color).toBe("#ff0000");
  });

  it("valida tamanhos e janelas", () => {
    expect(() => make({ kind: "building", size: [-3, 10] })).toThrow(/size/);
    expect(() => make({ kind: "building", windows: 40 })).toThrow(/windows/);
  });
});

describe("studio_structure: torre, muralha, arco, escada", () => {
  it("torre redonda: cilindro em pé, coroa com ameias e porta no lado pedido", () => {
    const { nodes } = make({ kind: "tower", size: [12, 36], roof: "battlement", door: "east" });
    const body = parts(nodes).find((p) => p.name === "Corpo")!;
    expect(body.properties!.Shape).toBe("Cylinder");
    expect(body.properties!.Orientation).toEqual([0, 0, 90]);
    expect(body.properties!.Size).toEqual([36, 12, 12]);
    expect(parts(nodes).filter((p) => p.name!.startsWith("Ameia")).length).toBeGreaterThanOrEqual(6);
    const door = parts(nodes).find((p) => p.name === "Porta")!;
    expect((door.properties!.Position as Vec)[0]).toBeGreaterThan(5);
    expect(Math.abs((door.properties!.Position as Vec)[2])).toBeLessThan(0.01);
  });

  it("giro radial aponta o eixo Z para fora", () => {
    // Leste (a=0) -> Y=90: o eixo Z local vira +X. Sul (a=π/2) -> Y=0: Z continua +Z.
    expect(radialYaw(0)).toBe(90);
    expect(radialYaw(Math.PI / 2)).toBe(0);
    expect(radialYaw(Math.PI)).toBe(-90);
  });

  it("muralha tem passarela e ameias; arco tem pilares e aduelas em volta de um vão livre", () => {
    const wall = make({ kind: "wall", size: [40, 14, 3] });
    expect(parts(wall.nodes).some((p) => p.name === "Passarela")).toBe(true);
    expect(wall.nodes[0].children!.filter((c) => c.name!.startsWith("Ameia")).length).toBeGreaterThan(5);
    const none = make({ kind: "wall", roof: "none" });
    expect(parts(none.nodes).some((p) => p.name === "Passarela")).toBe(false);

    const arch = archSegments(14, 16, 3);
    expect(arch.opening).toBeCloseTo(14 - 2 * arch.pillar, 5);
    // A altura total (reta + raio + espessura do arco) é a pedida.
    expect(arch.straight + arch.radius + arch.pillar).toBeCloseTo(16, 5);
    // Todas as aduelas ficam acima da parte reta, simétricas.
    expect(arch.segments.every((s) => s.y >= arch.straight - 1e-6)).toBe(true);
    const sumX = arch.segments.reduce((s, v) => s + v.x, 0);
    expect(Math.abs(sumX)).toBeLessThan(1e-6);
    const { nodes } = make({ kind: "arch" });
    expect(parts(nodes).filter((p) => p.name!.startsWith("Aduela")).length).toBe(arch.segments.length);
  });

  it("escada sobe de sul para norte com a altura total pedida", () => {
    const { nodes } = make({ kind: "stairs", size: [8, 8, 12] });
    const steps = boxes(nodes).filter((b) => b.name.startsWith("Degrau"));
    const top = steps.at(-1)!;
    expect(top.position[1] + top.size[1] / 2).toBeCloseTo(8, 5);
    expect(steps[0].position[2]).toBeGreaterThan(top.position[2]);
  });
});

/** Caminhos são por nome: dois irmãos com o mesmo nome tornam um deles inalcançável ("Muralha/Base" acha o primeiro). */
function duplicateSiblings(nodes: BuildNode[], where = ""): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of nodes) {
    const name = n.name ?? n.className;
    if (seen.has(name)) out.push(`${where}/${name}`);
    seen.add(name);
    out.push(...duplicateSiblings(n.children ?? [], `${where}/${name}`));
  }
  return out;
}

describe("nomes únicos entre irmãos", () => {
  it("toda estrutura, em todos os telhados, tem filhos com nomes únicos", () => {
    for (const kind of STRUCTURE_KINDS) {
      for (const roof of ["flat", "gable", "pyramid", "dome", "battlement", "none"] as const) {
        expect(duplicateSiblings(make({ kind, roof }).nodes), `${kind}/${roof}`).toEqual([]);
      }
    }
  });

  it("todo móvel tem filhos com nomes únicos", () => {
    for (const name of Object.keys(FURNITURE)) {
      expect(duplicateSiblings(furnitureOne(name, [0, 0, 0], 0, "moderno", 1, 1)), name).toEqual([]);
    }
  });
});

describe("studio_structure e terreno por grade (ferramentas)", () => {
  let root: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;
  const calls: { type: string; params: Record<string, unknown> }[] = [];

  beforeEach(async () => {
    calls.length = 0;
    root = await mkdtemp(join(tmpdir(), "ragb-struct-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(root));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
    const record = (type: string, result: unknown) => (p: Record<string, unknown>) => {
      calls.push({ type, params: p });
      return result;
    };
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      build: record("build", { created: 40, paths: ["Workspace/Predio"], errors: [] }),
      snap_to_ground: record("snap", { moved: 1 }),
      terrain: record("terrain", { columns: 100, step: 8, minHeight: 0, maxHeight: 20 }),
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
    return { isError: r.isError === true, text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
  };

  it("sem kind lista os tipos e estilos", async () => {
    const r = await call("studio_structure", {});
    expect(r.text).toContain("building");
    expect(r.text).toContain("medieval");
  });

  it("constrói, assenta no chão com y = 0 e não assenta com y definido", async () => {
    const ok = await call("studio_structure", { kind: "building", style: "moderno", size: [20, 20], floors: 2, roof: "flat" });
    expect(ok.isError).toBe(false);
    expect(ok.text).toContain("Assentado");
    expect(calls.map((c) => c.type)).toEqual(["build", "snap"]);
    expect(calls[1].params.paths).toEqual(["Workspace/Predio"]);
    calls.length = 0;
    await call("studio_structure", { kind: "tower", position: [0, 12, 0] });
    expect(calls.map((c) => c.type)).toEqual(["build"]);
  });

  it("roof/door inválidos viram erro claro", async () => {
    expect((await call("studio_structure", { kind: "building", roof: "espiral" })).text).toContain("roof inválido");
    expect((await call("studio_structure", { kind: "building", door: "cima" })).text).toContain("door inválido");
  });

  it("terreno heightmap exige a matriz e repassa ao plugin", async () => {
    expect((await call("studio_terrain", { action: "heightmap" })).text).toContain("heights");
    const ok = await call("studio_terrain", { action: "heightmap", heights: [[0, 10], [5, 20]], materials: [["Grass", "Rock"], ["Sand", "Snow"]], size: [128], waterLevel: 2 });
    expect(ok.isError).toBe(false);
    expect(ok.text).toContain("Terreno mapa de alturas");
    expect(calls.at(-1)!.params).toMatchObject({ action: "heightmap", waterLevel: 2 });
  });
});
