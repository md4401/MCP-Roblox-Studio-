import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { StudioLink } from "../bridge/link.js";
import {
  KIT_VERSION_ATTRIBUTE,
  KitError,
  describeKit,
  installOrder,
  kitMarkerPath,
  kitScripts,
  loadKits,
  planKit,
  summarizeKit,
  type Kit,
} from "../kits.js";
import type { ProjectStore } from "../project/store.js";
import { safe, text } from "./util.js";

interface BuildResult {
  createdCount?: number;
  roots?: string[];
  errors?: unknown[];
}

export function registerKitTools(server: McpServer, bridge: StudioLink, store: ProjectStore, kitsDir?: string): void {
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
        "Instala um kit (e dependências que faltam) com opções; registra o contrato em project systems. Reinstalar atualiza o código do kit e mantém o que é do jogo: o conteúdo (catálogo, missões, diálogos, itens) e as opções já escolhidas. reset: true volta tudo ao padrão do kit.",
      inputSchema: {
        name: z.string(),
        options: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
        withDependencies: z
          .boolean()
          .default(true)
          .describe("Instala as dependências que ainda não estão no lugar (com opções padrão)."),
        reset: z
          .boolean()
          .default(false)
          .describe("Reinstalação limpa: o conteúdo do jogo e as opções deste kit voltam ao padrão (o que estava no lugar é perdido)."),
      },
    },
    safe(async ({ name, options, withDependencies, reset }) => {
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

      installed.push(...(await performInstall(bridge, toInstall, { [name]: options }, { reset: reset ? [name] : [] })));

      const documented = await documentContracts(store, toInstall);
      // Só o contrato do kit pedido: o das dependências já está no documento systems (ou em kit_list(name)).
      const lines = installed.flatMap((i) => describeInstall(i, all.get(i.kit)!));
      if (alreadyPresent.length) {
        const outdated: string[] = [];
        for (const kitName of alreadyPresent) {
          const kit = all.get(kitName)!;
          const version = await installedVersion(bridge, kit);
          if (version !== undefined && version < kit.version) outdated.push(`${kitName} (v${version}, atual v${kit.version})`);
        }
        lines.push(`Já instalados: ${alreadyPresent.join(", ")}`);
        if (outdated.length) lines.push(`Desatualizados: ${outdated.join(", ")}. Reinstale com studio_install_kit para atualizar o código (conteúdo e opções são mantidos).`);
      }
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
  /** Módulos de conteúdo do jogo que já estavam no lugar e foram mantidos. */
  keptContent: string[];
  /** Opções que continuaram com o valor que já estava no lugar. */
  keptOptions: string[];
  /** Versão que estava instalada antes (se a pasta do kit trazia a versão). */
  previousVersion?: number;
}

interface SourceResult {
  path: string;
  exists: boolean;
  source?: string;
}

/** O que o kit já tem no lugar: o código atual dos seus scripts (caminho -> código). Vazio numa instalação nova. */
async function existingSources(bridge: StudioLink, kit: Kit): Promise<Map<string, string>> {
  const paths = kitScripts(kit).map((s) => s.path);
  const found = (await bridge.call("get_sources", { paths }, 60_000)) as SourceResult[];
  const out = new Map<string, string>();
  for (const item of found ?? []) if (item?.exists && typeof item.source === "string") out.set(item.path, item.source);
  return out;
}

/** Versão gravada na pasta do kit instalado (kits instalados antes de existir versão: undefined). */
export async function installedVersion(bridge: StudioLink, kit: Kit): Promise<number | undefined> {
  try {
    const r = (await bridge.call("get_properties", { path: kitMarkerPath(kit), properties: ["Name"] }, 15_000)) as { attributes?: Record<string, unknown> };
    const version = r?.attributes?.[KIT_VERSION_ATTRIBUTE];
    return typeof version === "number" ? version : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Instala kits na ordem dada (dependências antes), validando todas as opções antes de mexer no Studio.
 * Reinstalação: o código do kit é trocado, mas o conteúdo do jogo e as opções que já estavam no lugar ficam
 * (ver planKit). `reset` lista os kits que devem voltar ao padrão.
 */
export async function performInstall(
  bridge: StudioLink,
  toInstall: Kit[],
  optionsByKit: Record<string, Record<string, unknown>> = {},
  opts: { reset?: string[] } = {},
): Promise<InstalledKit[]> {
  // Valida as opções de todos antes de ler ou alterar qualquer coisa.
  for (const kit of toInstall) planKit(kit, optionsByKit[kit.name] ?? {});
  const installed: InstalledKit[] = [];
  for (const kit of toInstall) {
    const reset = opts.reset?.includes(kit.name) === true;
    // Se a leitura falhar, a instalação para aqui: seguir sem ela apagaria o conteúdo do jogo.
    const existing = reset ? new Map<string, string>() : await existingSources(bridge, kit);
    const previousVersion = existing.size > 0 ? await installedVersion(bridge, kit) : undefined;
    const plan = planKit(kit, optionsByKit[kit.name] ?? {}, existing);
    const roots: string[] = [];
    let created = 0;
    const errors: unknown[] = [];
    for (const { parent, nodes } of plan.targets) {
      const result = (await bridge.call("build", { parent, nodes, replaceExisting: true }, 120_000)) as BuildResult;
      roots.push(...(result?.roots ?? []));
      created += result?.createdCount ?? 0;
      if (result?.errors) errors.push(...result.errors);
    }
    installed.push({
      kit: kit.name,
      roots,
      created,
      ...(errors.length ? { errors } : {}),
      keptContent: plan.keptContent,
      keptOptions: plan.keptOptions,
      ...(previousVersion !== undefined ? { previousVersion } : {}),
    });
  }
  return installed;
}

/** Linhas do resultado de uma instalação: o que foi criado e o que do jogo foi mantido. */
export function describeInstall(i: InstalledKit, kit: Kit): string[] {
  const upgrade = i.previousVersion !== undefined && i.previousVersion !== kit.version ? ` (atualizado da v${i.previousVersion})` : "";
  const lines = [
    `Instalado ${i.kit} v${kit.version}${upgrade}: ${i.created} instâncias em ${i.roots.join(", ")}${i.errors ? ` — erros: ${JSON.stringify(i.errors)}` : ""}`,
  ];
  if (i.keptContent.length) lines.push(`  Conteúdo do jogo mantido: ${i.keptContent.join(", ")} (reset: true volta ao padrão do kit).`);
  if (i.keptOptions.length) lines.push(`  Opções mantidas como estavam: ${i.keptOptions.join(", ")}.`);
  return lines;
}

/**
 * O kit está instalado? A pasta-marcador precisa existir e ter os scripts do kit: uma pasta de mesmo nome que
 * não é o kit (ou uma instalação pela metade) não conta.
 */
export async function isInstalled(bridge: StudioLink, kit: Kit): Promise<boolean> {
  try {
    await bridge.call("get_tree", { path: kitMarkerPath(kit), depth: 0, maxNodes: 1 });
  } catch (err) {
    if (err instanceof Error && /não encontrada/.test(err.message)) return false;
    throw err;
  }
  const scripts = kitScripts(kit).map((s) => s.path);
  let found: SourceResult[];
  try {
    found = (await bridge.call("get_sources", { paths: scripts }, 60_000)) as SourceResult[];
  } catch {
    return true; // sem como conferir os scripts: vale a pasta, como antes
  }
  return Array.isArray(found) && scripts.every((path) => found.some((f) => f?.path === path && f.exists));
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
