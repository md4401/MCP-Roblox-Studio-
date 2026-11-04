/**
 * Formatadores de saída compactos: o modelo recebe texto denso em vez de JSON com chaves repetidas,
 * mensagens iguais agrupadas (×N) e só o que é útil para decidir o próximo passo.
 */

export interface TreeNode {
  name: string;
  class: string;
  childCount?: number;
  children?: TreeNode[];
  truncated?: boolean;
  path?: string;
}

export interface PathMatch {
  path: string;
  class: string;
}

export interface LogEntry {
  id?: number;
  type: string;
  message: string;
  source?: string;
}

export interface ScriptError {
  message: string;
  path?: string;
  line?: number;
  stack?: string;
  source?: string;
}

const MAX_LINE = 300;

function clip(text: string, max = MAX_LINE): string {
  const oneLine = text.replace(/\s*\n\s*/g, " ⏎ ");
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine;
}

/** Árvore indentada: `Nome (Classe) [filhos não listados]`. */
export function formatTree(root: TreeNode): string {
  const lines: string[] = [];
  const walk = (node: TreeNode, depth: number) => {
    const shown = node.children?.length ?? 0;
    const hidden = (node.childCount ?? 0) - shown;
    const suffix = hidden > 0 ? ` [+${hidden}]` : "";
    lines.push(`${"  ".repeat(depth)}${node.name} (${node.class})${suffix}`);
    for (const child of node.children ?? []) walk(child, depth + 1);
    if (node.truncated) lines.push(`${"  ".repeat(depth + 1)}… (limite de nós atingido)`);
  };
  walk(root, 0);
  const header = root.path ? `${root.path}\n` : "";
  return header + lines.join("\n") + "\n[+N] = filhos não listados (aumente depth ou leia esse caminho)";
}

export function formatMatches(matches: PathMatch[], truncated?: boolean, header?: string): string {
  const lines = matches.map((m) => `${m.path} (${m.class})`);
  const top = `${header ?? "Encontradas"}: ${matches.length}${truncated ? " (truncado; aumente limit ou refine)" : ""}`;
  return [top, ...lines].join("\n");
}

/** Agrupa mensagens idênticas (mesmo tipo, origem e texto), mantendo a ordem da primeira ocorrência. */
export function groupLogs(entries: LogEntry[]): { type: string; message: string; source?: string; count: number }[] {
  const groups = new Map<string, { type: string; message: string; source?: string; count: number }>();
  for (const e of entries) {
    const key = `${e.source ?? ""}|${e.type}|${e.message}`;
    const g = groups.get(key);
    if (g) g.count += 1;
    else groups.set(key, { type: e.type, message: e.message, source: e.source, count: 1 });
  }
  return [...groups.values()];
}

export function formatLogs(entries: LogEntry[], opts: { onlyProblems?: boolean; max?: number } = {}): string[] {
  const max = opts.max ?? 120;
  let groups = groupLogs(entries);
  const hiddenOutput = opts.onlyProblems ? groups.filter((g) => g.type !== "warning" && g.type !== "error") : [];
  if (opts.onlyProblems) groups = groups.filter((g) => g.type === "warning" || g.type === "error");
  const lines = groups.slice(-max).map((g) => {
    const src = g.source ? `[${g.source}]` : "";
    const times = g.count > 1 ? ` ×${g.count}` : "";
    return `${src}[${g.type}] ${clip(g.message)}${times}`;
  });
  if (groups.length > max) lines.unshift(`… ${groups.length - max} mensagens anteriores omitidas`);
  if (hiddenOutput.length) {
    const total = hiddenOutput.reduce((s, g) => s + g.count, 0);
    lines.push(`(${total} mensagens comuns omitidas; peça includeOutput para ver)`);
  }
  return lines;
}

/** Agrupa erros iguais (mensagem + script + linha) e mantém só o começo do stack. */
export function formatErrors(errors: ScriptError[], stackLines = 3): string[] {
  const groups = new Map<string, ScriptError & { count: number }>();
  for (const e of errors) {
    const key = `${e.source ?? ""}|${e.path ?? ""}|${e.line ?? ""}|${e.message}`;
    const g = groups.get(key);
    if (g) g.count += 1;
    else groups.set(key, { ...e, count: 1 });
  }
  const lines: string[] = [];
  for (const g of groups.values()) {
    const where = g.path ? `${g.path}${g.line ? `:${g.line}` : ""}` : "(sem script)";
    const src = g.source ? `[${g.source}] ` : "";
    lines.push(`- ${src}${where} — ${clip(g.message)}${g.count > 1 ? ` ×${g.count}` : ""}`);
    const stack = (g.stack ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("Stack Begin") && !l.startsWith("Stack End"))
      .slice(0, stackLines);
    for (const s of stack) lines.push(`    ${clip(s, 160)}`);
  }
  return lines;
}

export interface CheckResult {
  source: string;
  name: string;
  passed: boolean;
  detail?: string;
}

export interface ExploreTarget {
  name: string;
  kind: string;
  reached?: boolean;
  /** true = a ação teve efeito confirmado; false = sem efeito; ausente = não houve ação. */
  acted?: boolean;
  changes?: string[];
  note?: string;
}

/** Uma série medida durante o playtest (mínimo, média, máximo, primeiro e último valor). */
export interface SeriesSummary {
  min: number;
  avg: number;
  max: number;
  first: number;
  last: number;
  n?: number;
}

/** Desempenho medido pelo harness durante o playtest. */
export interface PlaytestPerf {
  clientFps?: SeriesSummary;
  clientMem?: SeriesSummary;
  serverHz?: SeriesSummary;
  serverMem?: SeriesSummary;
  instances?: SeriesSummary;
  unanchored?: SeriesSummary;
  lowFpsSeconds?: number;
}

/** Avisos de desempenho do playtest (os mesmos limites de peças soltas do studio_perf). */
export function playtestPerfWarnings(p: PlaytestPerf): string[] {
  const out: string[] = [];
  if ((p.lowFpsSeconds ?? 0) >= 3) out.push(`FPS do cliente abaixo de 30 por ${p.lowFpsSeconds} s (mínimo ${p.clientFps?.min ?? "?"})`);
  if (p.serverHz && p.serverHz.n !== 1 && p.serverHz.avg < 45) out.push(`servidor lento: Heartbeat ${p.serverHz.avg}/s em média (o normal é 60): scripts pesados em loop?`);
  for (const [label, series] of [["servidor", p.serverMem], ["cliente", p.clientMem]] as const) {
    if (series && series.last - series.first >= 100) out.push(`memória do ${label} subiu ${Math.round(series.last - series.first)} MB durante o teste (algo sendo criado sem parar?)`);
  }
  if (p.instances && p.instances.last - p.instances.first >= 2000) out.push(`+${Math.round(p.instances.last - p.instances.first)} instâncias no Workspace durante o teste (clones que nunca são destruídos?)`);
  if (p.unanchored && p.unanchored.last > 150) out.push(`${p.unanchored.last} peças soltas (não ancoradas) fora de personagens: física pesada; ancore o cenário`);
  return out;
}

/** Linhas de desempenho do relatório do playtest. */
export function formatPlaytestPerf(p: PlaytestPerf | undefined): string[] {
  if (!p) return [];
  const bits: string[] = [];
  if (p.clientFps) bits.push(`FPS do cliente ${p.clientFps.min}/${p.clientFps.avg}/${p.clientFps.max} (mín/média/máx)`);
  if (p.serverHz) bits.push(`servidor ${p.serverHz.avg} Hz`);
  if (p.serverMem) bits.push(`memória do servidor ${Math.round(p.serverMem.first)}→${Math.round(p.serverMem.last)} MB`);
  if (p.clientMem) bits.push(`do cliente ${Math.round(p.clientMem.first)}→${Math.round(p.clientMem.last)} MB`);
  if (p.instances) bits.push(`Workspace ${p.instances.first}→${p.instances.last} instâncias`);
  if (p.unanchored) bits.push(`${p.unanchored.last} peça(s) solta(s)`);
  if (!bits.length) return [];
  return [`Desempenho: ${bits.join(" · ")}`, ...playtestPerfWarnings(p).map((w) => `⚠ ${w}`)];
}

export interface RunReport {
  ok?: boolean;
  perf?: PlaytestPerf;
  /** Hora (ms) em que o harness começou e marcas da linha do tempo (a mesma hora de parede dos prints). */
  startedWall?: number;
  timeline?: { t: number; wall: number; label: string }[];
  explore?: { visited?: number; total?: number; targets?: ExploreTarget[] };
  durationSeconds?: number;
  ran?: number;
  players?: number;
  errors?: ScriptError[];
  checks?: CheckResult[];
  notes?: string[];
  output?: LogEntry[];
  errorCount?: number;
}

/** Relatório de playtest/simulação: resumo, verificações, erros agrupados, avisos/erros do Output. */
export function formatRun(report: RunReport, opts: { includeOutput?: boolean; title: string }): string {
  const errors = report.errors ?? [];
  const checks = report.checks ?? [];
  const failed = checks.filter((c) => !c.passed);
  const parts = [
    report.ok === undefined ? null : report.ok ? "OK" : "FALHOU",
    `${errors.length} erro(s)`,
    checks.length ? `${failed.length}/${checks.length} verificação(ões) falharam` : null,
    report.durationSeconds ?? report.ran ? `${report.durationSeconds ?? report.ran}s` : null,
    report.players !== undefined ? `${report.players} jogador(es)` : null,
  ].filter(Boolean);
  const out = [`${opts.title}: ${parts.join(" · ")}`];
  if (checks.length) {
    out.push("Verificações:");
    for (const c of checks) out.push(`${c.passed ? "✓" : "✗"} [${c.source}] ${c.name}${c.detail ? ` — ${clip(c.detail, 200)}` : ""}`);
  }
  if (report.explore?.targets?.length) {
    const e = report.explore;
    out.push(`Exploração: chegou a ${e.visited ?? e.targets!.filter((t) => t.reached).length}/${e.total ?? e.targets!.length} alvos`);
    for (const t of e.targets!) {
      const bits = [
        t.reached === undefined ? null : t.reached ? "chegou" : "não chegou",
        t.acted === undefined ? null : t.acted ? "ação ok" : "ação sem efeito",
        t.changes?.length ? t.changes.join(", ") : null,
        t.note ? clip(t.note, 120) : null,
      ].filter(Boolean);
      out.push(`- ${t.name} (${t.kind}): ${bits.join(" · ")}`);
    }
  } else if (report.timeline?.length) {
    out.push("Linha do tempo:", ...report.timeline.slice(0, 25).map((m) => `- ${m.t} s · ${m.label}`));
  }
  out.push(...formatPlaytestPerf(report.perf));
  if (errors.length) out.push("Erros:", ...formatErrors(errors));
  if (report.notes?.length) out.push("Notas:", ...report.notes.map((n) => `- ${n}`));
  const logs = formatLogs(report.output ?? [], { onlyProblems: !opts.includeOutput });
  if (logs.length) out.push(opts.includeOutput ? "Output:" : "Output (avisos e erros):", ...logs);
  return out.join("\n");
}

export interface BuildResult {
  createdCount?: number;
  roots?: string[];
  created?: string[];
  errors?: { path?: string; property?: string; error: string }[];
}

export function formatBuild(result: BuildResult, verbose: boolean): string {
  const out = [`Criadas ${result.createdCount ?? 0} instâncias. Raízes: ${(result.roots ?? []).join(", ") || "-"}`];
  if (result.errors?.length) {
    out.push(`Erros (${result.errors.length}):`);
    for (const e of result.errors) out.push(`- ${e.path ?? "?"}${e.property ? `.${e.property}` : ""}: ${clip(e.error, 200)}`);
  }
  if (verbose && result.created?.length) out.push("Criadas:", ...result.created);
  return out.join("\n");
}

export interface PropertyResult {
  path: string;
  applied?: string[];
  errors?: Record<string, string>;
}

export function formatPropertyResults(results: PropertyResult[], verbose: boolean): string {
  const failed = results.filter((r) => r.errors && Object.keys(r.errors).length);
  const out = [`Alteradas ${results.length} instância(s)${failed.length ? `, ${failed.length} com erro` : ""}.`];
  for (const r of failed) {
    for (const [prop, err] of Object.entries(r.errors ?? {})) out.push(`- ${r.path}.${prop}: ${clip(err, 200)}`);
  }
  if (verbose) for (const r of results) out.push(`${r.path}: ${(r.applied ?? []).join(", ")}`);
  return out.join("\n");
}

export interface PlaceSummary {
  placeName?: string;
  placeId?: number;
  services?: Record<string, { descendants: number; topClasses?: Record<string, number>; children?: string[] }>;
  scripts?: { path: string; class: string; lines?: number; enabled?: boolean }[];
}

const SHORT_CLASS: Record<string, string> = { Script: "S", LocalScript: "L", ModuleScript: "M" };

export function formatPlace(summary: PlaceSummary): string {
  const out = [`Lugar: ${summary.placeName ?? "?"} (placeId ${summary.placeId ?? "?"})`];
  for (const [name, s] of Object.entries(summary.services ?? {})) {
    const classes = Object.entries(s.topClasses ?? {})
      .map(([c, n]) => `${c} ${n}`)
      .join(", ");
    out.push(`${name}: ${s.descendants} instâncias (${classes})`);
    if (s.children?.length) out.push(`  filhos: ${s.children.join(", ")}`);
  }
  const scripts = summary.scripts ?? [];
  if (scripts.length) {
    out.push(`Scripts (${scripts.length}) — S=Script L=LocalScript M=ModuleScript, número = linhas, (off) = desativado:`);
    const byFolder = new Map<string, string[]>();
    for (const s of scripts) {
      const cut = s.path.lastIndexOf("/");
      const folder = cut > 0 ? s.path.slice(0, cut) : "";
      const entry = `${s.path.slice(cut + 1)} ${SHORT_CLASS[s.class] ?? s.class}${s.lines ?? "?"}${s.enabled === false ? " (off)" : ""}`;
      byFolder.set(folder, [...(byFolder.get(folder) ?? []), entry]);
    }
    for (const [folder, entries] of byFolder) out.push(`  ${folder}: ${entries.join(", ")}`);
  }
  return out.join("\n");
}

export function formatSearch(result: {
  count: number;
  scriptsScanned?: number;
  truncated?: boolean;
  matches: { path: string; line: number; text: string }[];
}): string {
  const top = `${result.count} ocorrência(s) em ${result.scriptsScanned ?? "?"} scripts${result.truncated ? " (truncado)" : ""}`;
  return [top, ...result.matches.map((m) => `${m.path}:${m.line}: ${clip(m.text.trim(), 200)}`)].join("\n");
}

/** Numera as linhas de um trecho de script (como `cat -n`), começando em `first`. */
export function numberLines(source: string, first: number): string {
  const lines = source.split("\n");
  const width = String(first + lines.length - 1).length;
  return lines.map((l, i) => `${String(first + i).padStart(width)}\t${l}`).join("\n");
}

export interface ScriptWriteResult {
  path: string;
  className?: string;
  lines?: number;
  created?: boolean;
  replacements?: number;
  syntaxError?: string;
}

/** Uma linha por escrita de script; erro de sintaxe em destaque para ser corrigido na hora. */
export function formatScriptWrite(r: ScriptWriteResult): string {
  const details = [r.className, r.lines !== undefined ? `${r.lines} linhas` : null, r.created ? "criado" : null,
    r.replacements !== undefined ? `${r.replacements} troca(s)` : null].filter(Boolean).join(", ");
  const head = `${r.path}${details ? ` (${details})` : ""}`;
  return r.syntaxError ? `${head}\nERRO DE SINTAXE ${r.syntaxError} — o script foi gravado assim; corrija agora.` : `${head} — sintaxe ok`;
}
