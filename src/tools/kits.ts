import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioBridge } from "../bridge/server.js";
import { KitError, describeKit, installOrder, kitMarkerPath, loadKits, renderKit, summarizeKit, type Kit } from "../kits.js";
import type { ProjectStore } from "../project/store.js";
import { safe, text } from "./util.js";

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
      title: "Kits prontos",
      description:
        "Sistemas prontos e testados (dados, moedas, combate, inventário, missões, níveis, loja...). Sem name: resumo; com name: opções e contrato. Prefira kit a reescrever.",
      inputSchema: { name: z.string().optional() },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ name }) => {
      const all = kits();
      if (name) {
        const kit = all.get(name);
        if (!kit) throw new KitError(`kit "${name}" não existe. Disponíveis: ${[...all.keys()].join(", ")}`);
        return text(describeKit(kit));
      }
      return text(all.size ? [...all.values()].map(summarizeKit).join("\n") : "(nenhum kit encontrado)");
    }),
  );

  server.registerTool(
    "studio_install_kit",
    {
      title: "Instalar kit",
      description:
        "Instala um kit (e dependências que faltam) com opções; registra o contrato em project systems. Reinstalar substitui as pastas do kit.",
      inputSchema: {
        name: z.string(),
        options: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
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

      const installed: InstalledKit[] = [];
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

      installed.push(...(await performInstall(bridge, toInstall, { [name]: options })));

      const documented = await documentContracts(store, toInstall);
      // Só o contrato do kit pedido: o das dependências já está no documento systems (ou em kit_list(name)).
      const lines = installed.map(
        (i) => `Instalado ${i.kit}: ${i.created} instâncias em ${i.roots.join(", ")}${i.errors ? ` — erros: ${JSON.stringify(i.errors)}` : ""}`,
      );
      if (alreadyPresent.length) lines.push(`Já instalados: ${alreadyPresent.join(", ")}`);
      lines.push(documented ? "Contratos registrados em project systems." : "Sem projeto: contratos não registrados.");
      lines.push("", `Contrato de ${target.name}:`, target.contract);
      return text(lines.join("\n"));
    }),
  );
}

export interface InstalledKit {
  kit: string;
  roots: string[];
  created: number;
  errors?: unknown[];
}

/** Instala kits na ordem dada (dependências antes), validando todas as opções antes de mexer no Studio. */
export async function performInstall(
  bridge: StudioBridge,
  toInstall: Kit[],
  optionsByKit: Record<string, Record<string, unknown>> = {},
): Promise<InstalledKit[]> {
  const rendered = toInstall.map((kit) => ({ kit, targets: renderKit(kit, optionsByKit[kit.name] ?? {}) }));
  const installed: InstalledKit[] = [];
  for (const { kit, targets } of rendered) {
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
  return installed;
}

export async function isInstalled(bridge: StudioBridge, kit: Kit): Promise<boolean> {
  try {
    await bridge.call("get_tree", { path: kitMarkerPath(kit), depth: 0, maxNodes: 1 });
    return true;
  } catch (err) {
    if (err instanceof Error && /não encontrada/.test(err.message)) return false;
    throw err;
  }
}

/** Acrescenta o contrato de cada kit à seção systems, uma vez por kit. */
export async function documentContracts(store: ProjectStore, kits: Kit[]): Promise<boolean> {
  if (!kits.length || !(await store.exists())) return false;
  const current = await store.readDoc("systems");
  for (const kit of kits) {
    const header = `### Kit: ${kit.title} (${kit.name})`;
    if (current.includes(header)) continue;
    await store.updateDoc("systems", `${header}\n${kit.contract}`, "append");
  }
  return true;
}
