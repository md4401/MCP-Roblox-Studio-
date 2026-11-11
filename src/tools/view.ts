import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { StudioLink } from "../bridge/link.js";
import { SCREENSHOT_BLOCKED, saveScreenshot, takeScreenshot, type CaptureFn } from "../screenshot.js";
import { ShotTaker, type ProcessedShot } from "../shotCheck.js";
import { safe, text } from "./util.js";
import { dirOf, type DirRef } from "../paths.js";

export interface MapSample {
  center: [number, number];
  size: number;
  resolution: number;
  cell: number;
  names: string[];
  heights: number[];
  materials: number[];
  minHeight?: number;
  maxHeight?: number;
}

/** Símbolo por material (terreno); peças usam letras maiúsculas por material. */
const TERRAIN_CHARS: Record<string, string> = {
  Water: "~",
  Grass: ",",
  LeafyGrass: ",",
  Sand: ".",
  Sandstone: ".",
  Rock: "^",
  Slate: "^",
  Basalt: "^",
  CrackedLava: "!",
  Snow: "*",
  Glacier: "*",
  Ice: "*",
  Mud: ":",
  Ground: ":",
  Salt: ":",
  Asphalt: "=",
  Concrete: "=",
  Pavement: "=",
  Brick: "b",
  Cobblestone: "c",
  WoodPlanks: "w",
  Limestone: "l",
};

const PART_CHARS = "#ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function charFor(name: string, partIndex: Map<string, string>): string {
  if (!name.startsWith("Part:")) return TERRAIN_CHARS[name] ?? "?";
  let c = partIndex.get(name);
  if (!c) {
    c = PART_CHARS[Math.min(partIndex.size, PART_CHARS.length - 1)];
    partIndex.set(name, c);
  }
  return c;
}

/** Mapa visto de cima em texto: materiais e alturas (0–9), com legenda e orientação. */
export function renderMap(m: MapSample): string {
  const partIndex = new Map<string, string>();
  const n = m.resolution;
  const matRows: string[] = [];
  const heightRows: string[] = [];
  const range = m.maxHeight !== undefined && m.minHeight !== undefined ? Math.max(1, m.maxHeight - m.minHeight) : 1;
  const used = new Map<string, string>();
  for (let row = 0; row < n; row++) {
    let mats = "";
    let hs = "";
    for (let col = 0; col < n; col++) {
      const i = row * n + col;
      const idx = m.materials[i];
      if (!idx) {
        mats += " ";
        hs += " ";
        continue;
      }
      const name = m.names[idx - 1];
      const c = charFor(name, partIndex);
      used.set(c, name.replace(/^Part:/, "peça "));
      mats += c;
      hs += String(Math.min(9, Math.floor(((m.heights[i] - (m.minHeight ?? 0)) / range) * 10)));
    }
    matRows.push(mats.trimEnd());
    heightRows.push(hs.trimEnd());
  }
  const legend = [...used.entries()].map(([c, name]) => `${c}=${name}`).join(" ");
  return [
    `Mapa ${n}x${n} centrado em x=${m.center[0]}, z=${m.center[1]}; ${m.size} studs (célula ${m.cell}). ` +
      "Colunas: x crescente →; linhas: z crescente ↓. Espaço = vazio.",
    `Legenda: ${legend || "(nada atingido)"}`,
    "Materiais:",
    ...matRows,
    `Alturas 0–9 (0=${m.minHeight ?? "?"}, 9=${m.maxHeight ?? "?"} studs):`,
    ...heightRows,
  ].join("\n");
}

/** Pergunta ao plugin se o usuário ligou "Capturas de tela pela IA". Lança o erro da ponte (plugin antigo explicado). */
async function askScreenshotsAllowed(bridge: StudioLink): Promise<boolean> {
  try {
    return ((await bridge.call("screenshot_check", {}, 10_000)) as { allowed?: boolean }).allowed === true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/desconhecido/.test(message)) throw new Error("o plugin do Studio é antigo e não tem esta função: rode npm run install-plugin e reabra o Studio");
    throw err;
  }
}

/** true se o usuário ligou "Capturas de tela pela IA" (false também se não der para perguntar ao plugin). */
export async function screenshotsAllowed(bridge: StudioLink): Promise<boolean> {
  return askScreenshotsAllowed(bridge).catch(() => false);
}

/** Falha cedo, com a explicação, se o usuário não ligou "Capturas de tela pela IA" no painel do plugin. */
export async function ensureScreenshotsAllowed(bridge: StudioLink): Promise<void> {
  if (!(await askScreenshotsAllowed(bridge))) throw new Error(SCREENSHOT_BLOCKED);
}

/** Tamanho da viewport [largura, altura] devolvido pelo plugin (plugins antigos não mandam). */
function viewportOf(value: unknown): [number, number] | undefined {
  const v = (value as { viewport?: unknown } | null)?.viewport;
  return Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === "number") ? [v[0], v[1]] : undefined;
}

/** Linhas de aviso de um print (recorte que falhou, imagem preta, nada mudou). */
export function shotWarnings(shot: ProcessedShot, extra: string[] = []): string {
  return [...shot.warnings, ...extra].map((w) => `\n⚠ ${w}`).join("");
}

/** Nome do lugar da janela que esta sessão usa: a captura procura a janela do Studio com esse nome no título. */
export function captureWindow(bridge: StudioLink): string | undefined {
  return bridge.session?.placeName;
}

/**
 * Com várias janelas do Studio conectadas, um print sem os marcadores (que só a janela certa desenha) pode ser de
 * outro jogo: avisa em vez de deixar a IA concluir coisas sobre o lugar errado.
 */
export async function wrongWindowWarning(bridge: StudioLink, cropped: boolean, markersExpected: boolean): Promise<string[]> {
  if (cropped || !markersExpected) return [];
  const status = await bridge.status().catch(() => undefined);
  if (!status || status.windows.length < 2) return [];
  return [
    `há ${status.windows.length} janelas do Studio conectadas e os marcadores da janela de "${status.window?.placeName ?? "?"}" não apareceram: este print pode ser de OUTRO jogo. Traga essa janela para a frente e repita`,
  ];
}

export function registerViewTool(
  server: McpServer,
  bridge: StudioLink,
  capture: CaptureFn = takeScreenshot,
  shotsDir?: DirRef,
): void {
  const taker = new ShotTaker(capture);
  server.registerTool(
    "studio_view",
    {
      description:
        "A IA vê o lugar. screenshot: aponta a câmera para um target (caminho) ou position e devolve uma imagem (angle iso/top/front; ou from = posição exata da câmera + fov, para reproduzir o ponto de vista de uma imagem); a câmera volta depois. screen: captura a janela do Studio como está agora, sem mexer na câmera. map: planta vista de cima em texto (materiais e alturas), sem precisar de permissão. focus: só aponta a câmera. Imagens exigem 'Capturas de tela pela IA' ligado. Detalhes: studio_help ver.",
      inputSchema: {
        mode: z.enum(["screenshot", "screen", "map", "focus"]),
        target: z.string().optional(),
        position: z.array(z.number()).length(3).optional(),
        from: z.array(z.number()).length(3).optional(),
        fov: z.number().min(20).max(120).optional(),
        angle: z.enum(["iso", "top", "front"]).default("iso"),
        center: z.array(z.number()).length(2).optional(),
        size: z.number().min(8).max(4096).default(200),
        resolution: z.number().int().min(4).max(64).default(32),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args): Promise<CallToolResult> => {
      if (args.mode === "map") {
        const sample = (await bridge.call("map_sample", {
          center: args.center ?? [0, 0],
          size: args.size,
          resolution: args.resolution,
        })) as MapSample;
        return text(renderMap(sample));
      }
      if (args.mode === "screen") {
        await ensureScreenshotsAllowed(bridge);
        // Marcadores nos cantos da viewport (plugin antigo não tem: a imagem fica inteira).
        const markers = await bridge.call("viewport_markers", { show: true }, 10_000).catch(() => null);
        let shot: ProcessedShot;
        try {
          shot = await taker.take({ focus: true, markers: markers !== null, viewport: viewportOf(markers), window: captureWindow(bridge) });
        } finally {
          if (markers !== null) await bridge.call("viewport_markers", { show: false }, 10_000).catch(() => undefined);
        }
        const other = await wrongWindowWarning(bridge, shot.cropped, markers !== null);
        const file = dirOf(shotsDir) ? await saveScreenshot(dirOf(shotsDir)!, "tela", shot.data) : undefined;
        return {
          content: [
            { type: "image", data: shot.data, mimeType: "image/png" },
            {
              type: "text",
              text: `Captura ${shot.cropped ? "da viewport do Studio" : "da janela do Studio"} como está agora (sem mexer na câmera).${file ? ` Arquivo: ${file}` : ""}${shotWarnings(shot, other)}`,
            },
          ],
        };
      }
      const framing = { target: args.target, position: args.position, angle: args.angle, from: args.from, fov: args.fov };
      const prepared = (await bridge.call("view_prepare", {
        ...framing,
        forScreenshot: args.mode === "screenshot",
        markers: args.mode === "screenshot",
      })) as { center: number[]; distance: number; markers?: boolean; viewport?: [number, number] };
      const where = args.from
        ? `câmera em ${JSON.stringify(args.from)} olhando para ${args.target ?? JSON.stringify(args.position)}${args.fov ? ` (campo de visão ${args.fov}°)` : ""}`
        : `câmera em ${args.target ?? JSON.stringify(args.position)} (${args.angle}, distância ${prepared.distance})`;
      if (args.mode === "focus") return text(`Câmera apontada: ${where}.`);
      try {
        const shot = await taker.take({ focus: true, markers: prepared.markers === true, viewport: viewportOf(prepared), window: captureWindow(bridge) });
        const other = await wrongWindowWarning(bridge, shot.cropped, prepared.markers === true);
        const file = dirOf(shotsDir) ? await saveScreenshot(dirOf(shotsDir)!, "vista", shot.data) : undefined;
        return {
          content: [
            { type: "image", data: shot.data, mimeType: "image/png" },
            {
              type: "text",
              text: `Captura ${shot.cropped ? "da viewport" : "da tela"} com a ${where}. A câmera voltou à posição anterior.${file ? ` Arquivo: ${file}` : ""}${shotWarnings(shot, other)}`,
            },
          ],
        };
      } finally {
        await bridge.call("view_restore", {}, 10_000).catch(() => undefined);
      }
    }),
  );
}
