import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { StudioLink } from "../bridge/link.js";
import { formatBuild, type BuildResult } from "./format.js";
import { parseElements, uiNodes } from "../uiLayout.js";
import { analyze, compareImages, cropFractions, decodeImage, formatAnalysis, type Raster } from "../imageCompare.js";
import { saveScreenshot, takeScreenshot, type CaptureFn } from "../screenshot.js";
import { processShot } from "../shotCheck.js";
import { safe } from "./util.js";
import { captureWindow, ensureScreenshotsAllowed, wrongWindowWarning } from "./view.js";
import { dirOf, type DirRef } from "../paths.js";

const MAX_FILE_BYTES = 25 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg"]);

/**
 * Acha o arquivo de imagem: caminho absoluto, relativo à pasta do projeto ou só o nome
 * (procura em .roblox-ai/references e .roblox-ai/screenshots).
 */
export function resolveImagePath(input: string, storeDir: string): string {
  const root = dirname(storeDir);
  const candidates = isAbsolute(input)
    ? [input]
    : [resolve(root, input), join(storeDir, "references", input), join(storeDir, "screenshots", input), resolve(input)];
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(
      `não achei a imagem "${input}". Salve a referência na pasta do projeto ou em ${join(storeDir, "references")} e passe o caminho completo.`,
    );
  }
  if (!IMAGE_EXTENSIONS.has(extname(found).toLowerCase())) throw new Error("só PNG ou JPEG (.png, .jpg, .jpeg)");
  return found;
}

async function loadImage(path: string): Promise<Raster> {
  const info = await stat(path);
  if (!info.isFile()) throw new Error(`${path} não é um arquivo`);
  if (info.size > MAX_FILE_BYTES) throw new Error("imagem grande demais (máximo 25 MB)");
  return decodeImage(await readFile(path));
}

const crop4 = z.array(z.number().min(0).max(0.9)).length(4);

export function registerReferenceTool(
  server: McpServer,
  bridge: StudioLink,
  storeRef: DirRef,
  capture: CaptureFn = takeScreenshot,
): void {
  server.registerTool(
    "studio_reference",
    {
      description:
        "Trabalha com uma imagem de referência (PNG/JPEG salvo em arquivo). analyze: lê a imagem e devolve a paleta (cor, nome e % da área), um mapa de cores em letras, o horizonte e o brilho. compare: compara o jogo com a referência (captura a janela do Studio agora, ou usa o arquivo de print em shot) e devolve um painel lado a lado (referência | jogo | diferença em vermelho) e um relatório com semelhança 0–100, cores que faltam, brilho, horizonte e as regiões mais diferentes. Protocolo completo de replicação: studio_help replicar.",
      inputSchema: {
        action: z.enum(["analyze", "compare"]),
        image: z.string().describe("arquivo da referência: caminho completo, relativo à pasta do projeto, ou só o nome (procura em .roblox-ai/references)"),
        shot: z.string().optional().describe("compare: arquivo de um print já salvo do jogo; sem isso, captura a janela do Studio agora"),
        crop: crop4.optional().describe("compare: bordas do print a descartar, em frações [esquerda, topo, direita, base] (tira Explorer/Properties)"),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ action, image, shot, crop }): Promise<CallToolResult> => {
      const storeDir = dirOf(storeRef);
      const refPath = resolveImagePath(image, storeDir);
      const ref = await loadImage(refPath);

      if (action === "analyze") {
        return { content: [{ type: "text", text: formatAnalysis(analyze(ref)) }] };
      }

      let got: Raster;
      let source: string;
      if (shot) {
        const shotPath = resolveImagePath(shot, storeDir);
        got = await loadImage(shotPath);
        source = shotPath;
      } else {
        await ensureScreenshotsAllowed(bridge);
        // Sem crop manual, recorta a viewport pelos marcadores do plugin (plugin antigo: janela inteira).
        const markers = crop ? null : await bridge.call("viewport_markers", { show: true }, 10_000).catch(() => null);
        let data: string;
        try {
          data = await capture({ focus: true, window: captureWindow(bridge) });
        } finally {
          if (markers !== null) await bridge.call("viewport_markers", { show: false }, 10_000).catch(() => undefined);
        }
        const processed = processShot(data, { markers: markers !== null });
        got = processed.raster ?? decodeImage(Buffer.from(data, "base64"));
        source = processed.cropped ? "captura agora da viewport do Studio (recortada pelos marcadores)" : "captura agora da janela do Studio";
        const other = await wrongWindowWarning(bridge, processed.cropped, markers !== null);
        if (other.length) source += ` — ATENÇÃO: ${other[0]}`;
      }
      if (crop) got = cropFractions(got, crop as [number, number, number, number]);

      const result = compareImages(ref, got);
      const file = await saveScreenshot(join(storeDir, "screenshots"), "comparacao", result.sideBySide.toString("base64"));
      return {
        content: [
          { type: "image", data: result.sideBySide.toString("base64"), mimeType: "image/png" },
          {
            type: "text",
            text:
              `Comparação (esquerda: referência, meio: jogo, direita: diferença em vermelho). Jogo: ${source}${crop ? `, recortado ${JSON.stringify(crop)}` : ""}.\n` +
              `${result.report}\nArquivo: ${file}`,
          },
        ],
      };
    }),
  );
}

export function registerUiTool(server: McpServer, bridge: StudioLink): void {
  server.registerTool(
    "studio_ui",
    {
      description:
        "Monta uma ScreenGui em StarterGui a partir de medidas feitas numa imagem de referência: cada elemento tem x, y, w, h em frações (0–1) do pai, mais cor, cantos, contorno, degradê, texto, imagem ou barra de progresso, e pode ter filhos. A tela fica numa moldura com a proporção da referência. Substitui a ScreenGui de mesmo nome. Formato completo e como medir: studio_help ui.",
      inputSchema: {
        name: z.string().default("HUD").describe("nome da ScreenGui"),
        refSize: z.array(z.number().positive()).length(2).describe("tamanho em pixels da imagem de referência: [largura, altura]"),
        elements: z.array(z.record(z.string(), z.unknown())).min(1).max(60).describe("elementos {type, x, y, w, h, color, text, radius, stroke, gradient, children...}; ordem = camadas"),
      },
    },
    safe(async ({ name, refSize, elements }) => {
      const nodes = uiNodes({ name, refSize: refSize as [number, number], elements: parseElements(elements) });
      const built = (await bridge.call("build", { parent: "StarterGui", nodes, replaceExisting: true }, 60_000)) as BuildResult;
      return { content: [{ type: "text", text: formatBuild(built, false) }] };
    }),
  );
}
