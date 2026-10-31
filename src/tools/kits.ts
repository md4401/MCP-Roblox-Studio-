import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { KitError, describeKit, installOrder, kitMarkerPath, loadKits, renderKit, type Kit } from "../kits.js";
import type { ProjectStore } from "../project/store.js";
import { json, safe, text } from "./util.js";

interface BuildResult {
  createdCount?: number;
  roots?: string[];
  errors?: unknown[];
}

export function registerKitTools(server: McpServer, bridge: StudioBridge, store: ProjectStore, kitsDir?: string): void {
  // Carrega na hora de cada chamada: editar um kit não exige reiniciar o servidor.
  const kits = () => loadKits(kitsDir);

  server.registerTool(
    "kit_list",
    {
      title: "Listar kits prontos",
      description:
        "Lista os kits de sistemas prontos e testados (salvamento de dados, moedas, checkpoints, rodadas, loja, combate com inimigos, inventário com coletáveis, missões, níveis/XP, habilidades, diálogos de NPC, conquistas e recompensa diária), " +
        "com dependências, opções e o contrato (caminhos, remotes, atributos) que o resto do jogo pode usar. " +
        "Prefira um kit a escrever o mesmo sistema do zero.",
      annotations: { readOnlyHint: true },
    },
    safe(async () => {
      const all = [...kits().values()];
      return text(all.length ? all.map(describeKit).join("\n\n") : "(nenhum kit encontrado)");
    }),
  );

  server.registerTool(
    "studio_install_kit",
    {
      title: "Instalar kit pronto",
      description:
        "Instala um kit no Studio (scripts, módulos, remotes e pastas), com as opções escolhidas. " +
        "Dependências que faltam são instaladas antes. Reinstalar um kit substitui as pastas dele " +
        "(perde edições feitas nelas). O contrato do kit é acrescentado ao documento systems do projeto.",
      inputSchema: {
        name: z.string().describe("Nome do kit (veja kit_list)."),
        options: z
          .record(z.string(), z.union([z.string(), z.number(), z.boolean()]))
          .default({})
          .describe('Opções do kit, ex.: {"CURRENCY_NAME": "Gemas", "START_AMOUNT": 100}.'),
        withDependencies: z
          .boolean()
          .default(true)
          .describe("Instala as dependências que ainda não estão no lugar (com opções padrão)."),
      },
    },
    safe(async ({ name, options, withDependencies }) => {
      const all = kits();
      const target = all.get(name);
      if (!target) {
        throw new KitError(`kit "${name}" não existe. Disponíveis: ${[...all.keys()].join(", ")}`);
      }

      const installed: { kit: string; roots: string[]; created: number; errors?: unknown[] }[] = [];
      const alreadyPresent: string[] = [];
      const toInstall: Kit[] = [];

      for (const kitName of installOrder(all, [name])) {
        const kit = all.get(kitName)!;
        if (kitName === name) {
          toInstall.push(kit);
          continue;
        }
        if (await isInstalled(bridge, kit)) {
          alreadyPresent.push(kitName);
        } else if (withDependencies) {
          toInstall.push(kit);
        } else {
          throw new KitError(
            `o kit ${name} requer ${kitName}, que não está instalado. Instale-o antes ou use withDependencies=true.`,
          );
        }
      }

      for (const kit of toInstall) {
        // Valida e monta tudo antes de mexer no Studio.
        renderKit(kit, kit.name === name ? options : {});
      }

      for (const kit of toInstall) {
        const targets = renderKit(kit, kit.name === name ? options : {});
        const roots: string[] = [];
        let created = 0;
        const errors: unknown[] = [];
        for (const { parent, nodes } of targets) {
          const result = (await bridge.call("build", { parent, nodes, replaceExisting: true }, 120_000)) as BuildResult;
          roots.push(...(result?.roots ?? []));
          created += result?.createdCount ?? 0;
          if (result?.errors) errors.push(...result.errors);
        }
        installed.push({ kit: kit.name, roots, created, ...(errors.length ? { errors } : {}) });
      }

      const documented = await documentContracts(store, toInstall);
      return json({
        installed,
        alreadyPresent: alreadyPresent.length ? alreadyPresent : undefined,
        documentedInProject: documented,
        contract: toInstall.map((k) => `### Kit: ${k.title} (${k.name})\n${k.contract}`).join("\n\n"),
      });
    }),
  );
}

async function isInstalled(bridge: StudioBridge, kit: Kit): Promise<boolean> {
  try {
    await bridge.call("get_tree", { path: kitMarkerPath(kit), depth: 0, maxNodes: 1 });
    return true;
  } catch (err) {
    if (err instanceof Error && /não encontrada/.test(err.message)) return false;
    throw err;
  }
}

/** Acrescenta o contrato de cada kit à seção systems, uma vez por kit. */
async function documentContracts(store: ProjectStore, kits: Kit[]): Promise<boolean> {
  if (!kits.length || !(await store.exists())) return false;
  const current = await store.readDoc("systems");
  for (const kit of kits) {
    const header = `### Kit: ${kit.title} (${kit.name})`;
    if (current.includes(header)) continue;
    await store.updateDoc("systems", `${header}\n${kit.contract}`, "append");
  }
  return true;
}
