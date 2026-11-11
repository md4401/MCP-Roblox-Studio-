import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Kits: sistemas prontos (salvamento, moedas, checkpoints, rodadas, loja) em `kits/<nome>/`.
 *
 * kit.json descreve onde instalar (`install`, no mesmo formato do studio_build, com `sourceFile`
 * apontando para arquivos .luau da pasta) e o contrato que os outros sistemas podem usar.
 * Opções ficam nos próprios arquivos Luau, em linhas marcadas com `--@option`:
 *   Config.NOME = "Moedas" --@option Nome exibido no placar
 * O valor da linha é o padrão; o instalador o troca pelo valor pedido.
 *
 * Reinstalar um kit atualiza o CÓDIGO dele e preserva o que é do jogo: os módulos marcados com `"content": true`
 * no kit.json (catálogo da loja, missões, diálogos, itens...) ficam como estão no lugar, e as opções já escolhidas
 * continuam valendo. `version` (inteiro) vai gravado na pasta instalada, para saber quando um kit está desatualizado.
 */

/** dist/kits.js e src/kits.ts ficam no mesmo nível; os kits estão em ../kits. */
export const KITS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "kits");

export type OptionValue = string | number | boolean;

export interface KitOption {
  name: string;
  file: string;
  type: "string" | "number" | "boolean";
  default: OptionValue;
  description: string;
}

export interface KitNode {
  className: string;
  name?: string;
  properties?: Record<string, unknown>;
  sourceFile?: string;
  /** Conteúdo do jogo (catálogo, missões, diálogos): ao reinstalar, o que está no lugar é mantido. */
  content?: boolean;
  children?: KitNode[];
}

export interface KitInstallTarget {
  parent: string;
  nodes: KitNode[];
}

export interface Kit {
  name: string;
  /** Versão do kit (inteiro, começa em 1): sobe quando o código do kit muda de um jeito que vale reinstalar. */
  version: number;
  title: string;
  /** Frase curta para o resumo de kit_list (a descrição completa fica em kit_list(name)). */
  summary?: string;
  description: string;
  requires: string[];
  install: KitInstallTarget[];
  contract: string;
  dir: string;
  options: KitOption[];
}

/** Nó pronto para o comando build do plugin (fontes já com as opções aplicadas). */
export interface BuildNode {
  className: string;
  name?: string;
  properties?: Record<string, unknown>;
  source?: string;
  children?: BuildNode[];
}

export class KitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KitError";
  }
}

const OPTION_LINE = /^(\s*Config\.([A-Z][A-Z0-9_]*)\s*=\s*)(.+?)(\s*--@option\b\s*(.*))$/;

function parseLiteral(raw: string, where: string): OptionValue {
  const value = raw.trim();
  if (value === "true" || value === "false") return value === "true";
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (/^"([^"\\]|\\.)*"$/.test(value)) return JSON.parse(value) as string;
  throw new KitError(`${where}: valor padrão não suportado (${value}); use texto entre aspas, número ou booleano`);
}

/** Converte um valor para literal Luau. */
export function toLuauLiteral(value: OptionValue): string {
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new KitError("números precisam ser finitos");
    return String(value);
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(value)) throw new KitError("textos não podem ter caracteres de controle (quebras de linha, tabs)");
  // JSON.stringify gera um literal válido em Luau para textos sem caracteres de controle.
  return JSON.stringify(value);
}

function parseOptions(source: string, file: string): KitOption[] {
  const options: KitOption[] = [];
  source.split("\n").forEach((line, index) => {
    if (!line.includes("--@option")) return;
    const match = OPTION_LINE.exec(line);
    if (!match) throw new KitError(`${file}:${index + 1}: linha com --@option fora do formato Config.NOME = valor`);
    const value = parseLiteral(match[3], `${file}:${index + 1}`);
    options.push({
      name: match[2],
      file,
      type: typeof value as KitOption["type"],
      default: value,
      description: match[5].trim(),
    });
  });
  return options;
}

function collectSourceFiles(nodes: KitNode[], out: Set<string> = new Set()): Set<string> {
  for (const node of nodes) {
    if (node.sourceFile) out.add(node.sourceFile);
    if (node.children) collectSourceFiles(node.children, out);
  }
  return out;
}

export function loadKit(dir: string): Kit {
  const manifestPath = join(dir, "kit.json");
  let manifest: Omit<Kit, "dir" | "options">;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (err) {
    throw new KitError(`${manifestPath}: ${(err as Error).message}`);
  }
  for (const field of ["name", "title", "description", "contract"] as const) {
    if (typeof manifest[field] !== "string" || !manifest[field]) {
      throw new KitError(`${manifestPath}: campo "${field}" obrigatório`);
    }
  }
  if (!Array.isArray(manifest.requires) || !Array.isArray(manifest.install) || manifest.install.length === 0) {
    throw new KitError(`${manifestPath}: "requires" e "install" precisam ser listas (install não vazia)`);
  }
  if (manifest.version === undefined) manifest.version = 1;
  if (!Number.isInteger(manifest.version) || manifest.version < 1) {
    throw new KitError(`${manifestPath}: "version" precisa ser um inteiro a partir de 1`);
  }
  const options: KitOption[] = [];
  for (const target of manifest.install) {
    for (const file of collectSourceFiles(target.nodes)) {
      const path = join(dir, file);
      if (!existsSync(path)) throw new KitError(`${manifestPath}: arquivo ${file} não existe`);
      options.push(...parseOptions(readFileSync(path, "utf8"), file));
    }
  }
  const seen = new Set<string>();
  for (const option of options) {
    if (seen.has(option.name)) throw new KitError(`${manifest.name}: opção ${option.name} definida duas vezes`);
    seen.add(option.name);
  }
  return { ...manifest, dir, options };
}

export function loadKits(dir: string = KITS_DIR): Map<string, Kit> {
  const kits = new Map<string, Kit>();
  if (!existsSync(dir)) return kits;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const kit = loadKit(join(dir, entry.name));
    if (kit.name !== entry.name) {
      throw new KitError(`kits/${entry.name}: o nome no kit.json ("${kit.name}") precisa ser igual ao da pasta`);
    }
    kits.set(kit.name, kit);
  }
  for (const kit of kits.values()) {
    for (const dep of kit.requires) {
      if (!kits.has(dep)) throw new KitError(`${kit.name}: requer o kit inexistente "${dep}"`);
    }
  }
  installOrder(kits, [...kits.keys()]); // detecta ciclos
  return kits;
}

/** Ordem de instalação (dependências primeiro) para os kits pedidos. */
export function installOrder(kits: Map<string, Kit>, names: string[]): string[] {
  const order: string[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (name: string, path: string[]) => {
    const kit = kits.get(name);
    if (!kit) throw new KitError(`kit "${name}" não existe`);
    if (state.get(name) === "done") return;
    if (state.get(name) === "visiting") throw new KitError(`dependência circular: ${[...path, name].join(" -> ")}`);
    state.set(name, "visiting");
    for (const dep of kit.requires) visit(dep, [...path, name]);
    state.set(name, "done");
    order.push(name);
  };
  for (const name of names) visit(name, []);
  return order;
}

/** Valida as opções pedidas e devolve o valor final de cada uma. */
export function resolveOptions(kit: Kit, given: Record<string, unknown> = {}): Map<string, OptionValue> {
  const values = new Map<string, OptionValue>(kit.options.map((o) => [o.name, o.default]));
  for (const [name, value] of Object.entries(given)) {
    const option = kit.options.find((o) => o.name === name);
    if (!option) {
      const known = kit.options.map((o) => o.name).join(", ") || "nenhuma";
      throw new KitError(`o kit ${kit.name} não tem a opção ${name} (opções: ${known})`);
    }
    if (typeof value !== option.type) {
      throw new KitError(`a opção ${name} do kit ${kit.name} espera ${option.type}, recebeu ${typeof value}`);
    }
    toLuauLiteral(value as OptionValue); // valida (finito, sem caracteres de controle)
    values.set(name, value as OptionValue);
  }
  return values;
}

export function applyOptions(source: string, values: Map<string, OptionValue>): string {
  return applyLiterals(source, new Map([...values].map(([name, value]) => [name, toLuauLiteral(value)])));
}

/** Troca o valor das linhas `--@option` pelos textos Luau dados (os que não estão no mapa ficam como estão). */
function applyLiterals(source: string, literals: ReadonlyMap<string, string>): string {
  return source
    .split("\n")
    .map((line) => {
      const match = OPTION_LINE.exec(line);
      if (!match || !literals.has(match[2])) return line;
      return `${match[1]}${literals.get(match[2])!}${match[4]}`;
    })
    .join("\n");
}

/** Atributos gravados nas pastas instaladas: qual kit é e em que versão. */
export const KIT_NAME_ATTRIBUTE = "RAGB_Kit";
export const KIT_VERSION_ATTRIBUTE = "RAGB_KitVersion";

export interface KitScript {
  /** Caminho do script no lugar ("ReplicatedStorage/Loja/Catalog"). */
  path: string;
  /** Arquivo .luau do kit. */
  file: string;
  content: boolean;
}

/** Todos os scripts que o kit instala, com o caminho de cada um no lugar. */
export function kitScripts(kit: Kit): KitScript[] {
  const out: KitScript[] = [];
  const walk = (node: KitNode, parent: string) => {
    const path = `${parent}/${node.name ?? node.className}`;
    if (node.sourceFile) out.push({ path, file: node.sourceFile, content: node.content === true });
    for (const child of node.children ?? []) walk(child, path);
  };
  for (const target of kit.install) for (const node of target.nodes) walk(node, target.parent);
  return out;
}

/** Valor (texto Luau, como está escrito) de cada opção `--@option` de um código-fonte. */
export function readOptionLiterals(source: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of source.split("\n")) {
    const match = OPTION_LINE.exec(line);
    if (match) out.set(match[2], match[3].trim());
  }
  return out;
}

export interface KitPlan {
  targets: { parent: string; nodes: BuildNode[] }[];
  /** Módulos de conteúdo que já existiam no lugar e foram mantidos. */
  keptContent: string[];
  /** Opções que já tinham um valor diferente do padrão no lugar e continuaram com ele. */
  keptOptions: string[];
}

/**
 * Monta a instalação do kit. `existing` (caminho -> código que está no lugar) faz a reinstalação preservar o que é
 * do jogo: conteúdo (`content`) fica como está, e cada opção vale o valor pedido agora, senão o que já estava no
 * lugar, senão o padrão do kit.
 */
export function planKit(kit: Kit, given: Record<string, unknown> = {}, existing: ReadonlyMap<string, string> = new Map()): KitPlan {
  const requested = resolveOptions(kit, given);
  const literals = new Map<string, string>();
  const keptOptions: string[] = [];
  const current = new Map<string, string>();
  for (const script of kitScripts(kit)) {
    const source = existing.get(script.path);
    if (source !== undefined && !script.content) for (const [name, literal] of readOptionLiterals(source)) current.set(name, literal);
  }
  for (const option of kit.options) {
    const fallback = toLuauLiteral(option.default);
    if (Object.hasOwn(given, option.name)) {
      literals.set(option.name, toLuauLiteral(requested.get(option.name)!));
    } else if (current.has(option.name)) {
      literals.set(option.name, current.get(option.name)!);
      if (current.get(option.name) !== fallback) keptOptions.push(option.name);
    } else {
      literals.set(option.name, fallback);
    }
  }
  const keptContent: string[] = [];
  const render = (node: KitNode, parent: string, top: boolean): BuildNode => {
    const path = `${parent}/${node.name ?? node.className}`;
    const out: BuildNode = { className: node.className };
    if (node.name) out.name = node.name;
    if (node.properties || top) {
      out.properties = { ...(node.properties ?? {}), ...(top ? { [`@${KIT_NAME_ATTRIBUTE}`]: kit.name, [`@${KIT_VERSION_ATTRIBUTE}`]: kit.version } : {}) };
    }
    if (node.sourceFile) {
      const kept = node.content ? existing.get(path) : undefined;
      if (kept !== undefined) {
        out.source = kept;
        keptContent.push(path);
      } else {
        out.source = applyLiterals(readFileSync(join(kit.dir, node.sourceFile), "utf8"), literals);
      }
    }
    if (node.children) out.children = node.children.map((child) => render(child, path, false));
    return out;
  };
  const targets = kit.install.map((target) => ({ parent: target.parent, nodes: target.nodes.map((node) => render(node, target.parent, true)) }));
  return { targets, keptContent, keptOptions };
}

/** Monta os alvos de instalação com as fontes lidas e as opções aplicadas (instalação nova). */
export function renderKit(kit: Kit, given: Record<string, unknown> = {}): { parent: string; nodes: BuildNode[] }[] {
  return planKit(kit, given).targets;
}

/** Caminho da primeira pasta instalada pelo kit — usado para saber se ele já está no lugar. */
export function kitMarkerPath(kit: Kit): string {
  const target = kit.install[0];
  const node = target.nodes[0];
  return `${target.parent}/${node.name ?? node.className}`;
}

/** Uma linha por kit: o suficiente para escolher; detalhes com kit_list(name). */
export function summarizeKit(kit: Kit): string {
  const requires = kit.requires.length ? ` [requer ${kit.requires.join(", ")}]` : "";
  return `- ${kit.name}: ${kit.summary ?? kit.description}${requires}`;
}

export function describeKit(kit: Kit): string {
  const lines = [`## ${kit.name} — ${kit.title} (versão ${kit.version})`, kit.description];
  if (kit.requires.length) lines.push(`Requer: ${kit.requires.join(", ")}`);
  const content = kitScripts(kit).filter((s) => s.content).map((s) => s.path);
  if (content.length) lines.push(`Conteúdo do jogo (edite à vontade; é mantido ao reinstalar o kit): ${content.join(", ")}`);
  if (kit.options.length) {
    lines.push("Opções:");
    for (const o of kit.options) lines.push(`- \`${o.name}\` (${o.type}, padrão ${JSON.stringify(o.default)}): ${o.description}`);
  }
  lines.push("Contrato:", kit.contract);
  return lines.join("\n");
}
