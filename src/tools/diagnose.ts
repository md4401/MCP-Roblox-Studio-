import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { CHECKS, analyzePlace, formatFindings, overviewOf, type PlaceData, type ScriptSource } from "../diagnose.js";
import { safe, text } from "./util.js";

interface ListScriptsResult {
  scripts: { path: string; className: string; source?: string }[];
  truncated?: boolean;
}

interface PlaceIndexResult {
  entries: string[];
  truncated?: boolean;
}

async function loadPlace(bridge: StudioBridge): Promise<{ data: PlaceData; scriptsTruncated: boolean }> {
  const scripts = (await bridge.call("list_scripts", { root: "game", maxScripts: 1500 }, 120_000)) as ListScriptsResult;
  const index = (await bridge.call("place_index", {}, 120_000)) as PlaceIndexResult;
  const sources: ScriptSource[] = scripts.scripts.filter((s) => typeof s.source === "string").map((s) => ({ path: s.path, className: s.className, source: s.source as string }));
  return { data: { scripts: sources, index: index.entries, indexTruncated: index.truncated }, scriptsTruncated: scripts.truncated === true };
}

export function registerDiagnoseTool(server: McpServer, bridge: StudioBridge): void {
  server.registerTool(
    "studio_diagnose",
    {
      description:
        "Diagnóstico estático dos scripts do lugar, sem executar nada. action check (padrão): procura referências a instâncias que não existem (WaitForChild/FindFirstChild/caminhos/require), " +
        "remotes sem par entre cliente e servidor (e remote que não existe ou de classe errada), argumentos de remote sem validação e valores do cliente aplicados direto (moedas, vida), " +
        "scripts no lugar errado (LocalScript no servidor, Script em ReplicatedStorage, API de cliente no servidor), laços sem task.wait, DataStore sem pcall e código típico de backdoor; cada achado traz script, linha e a correção sugerida. " +
        "action overview: resumo estrutural de um script (funções, eventos, remotes, serviços, tags, atributos, require) para explicar como ele funciona. " +
        "Heurístico: confirme com studio_run_playtest / studio_play. Detalhes: studio_help diagnostico.",
      inputSchema: {
        action: z.enum(["check", "overview"]).default("check"),
        scope: z.string().optional().describe("check: só mostra achados dos scripts debaixo deste caminho (ex.: ServerScriptService/Combate); a análise usa o lugar inteiro"),
        checks: z.array(z.enum(CHECKS)).optional().describe("check: quais verificações rodar (padrão: todas)"),
        script: z.string().optional().describe("overview: caminho do script (ex.: ServerScriptService/Combate/CombateServer)"),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ action, scope, checks, script }) => {
      const { data, scriptsTruncated } = await loadPlace(bridge);
      if (action === "overview") {
        if (!script) throw new Error("overview pede script (caminho do script)");
        const target = data.scripts.find((s) => s.path === script) ?? data.scripts.find((s) => s.path.endsWith(`/${script}`));
        if (!target) {
          const close = data.scripts.filter((s) => s.path.toLowerCase().includes(script.toLowerCase().split("/").pop() ?? "")).slice(0, 5).map((s) => s.path);
          throw new Error(`script "${script}" não encontrado.${close.length ? ` Parecidos: ${close.join(", ")}` : ""}`);
        }
        return text(overviewOf(target, data));
      }
      const findings = analyzePlace(data, { scope, checks });
      const out = formatFindings(findings, { scripts: data.scripts.length, instances: data.index.length, truncated: data.indexTruncated });
      return text(scriptsTruncated ? `${out}\nAtenção: o lugar tem mais de 1500 scripts; só os primeiros foram analisados.` : out);
    }),
  );
}
