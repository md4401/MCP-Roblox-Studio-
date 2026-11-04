/**
 * Diagnóstico estático dos scripts do lugar (studio_diagnose): referências a instâncias que não existem,
 * remotes sem par entre cliente e servidor, validação fraca de argumentos vindos do cliente, scripts no lugar
 * errado e armadilhas comuns. Não executa nada: lê o código-fonte e a lista de instâncias do Studio.
 *
 * É heurístico (Luau não tem análise completa aqui): prefere deixar passar a acusar à toa, e marca como "aviso"
 * o que depende de contexto.
 */

export interface ScriptSource {
  path: string;
  className: string;
  source: string;
}

export type Severity = "erro" | "aviso" | "info";

export interface Finding {
  severity: Severity;
  check: "referencias" | "remotes" | "seguranca" | "qualidade" | "execucao";
  script?: string;
  line?: number;
  message: string;
  fix?: string;
}

export const CHECKS = ["referencias", "remotes", "seguranca", "qualidade", "execucao"] as const;
export type Check = (typeof CHECKS)[number];

export interface PlaceData {
  scripts: ScriptSource[];
  /** Lista "caminho|Classe" de todas as instâncias (como o plugin devolve). */
  index: string[];
  indexTruncated?: boolean;
}

// ---------------------------------------------------------------- texto

/** Troca comentários por espaços (mantém quebras de linha e posições). */
export function stripComments(source: string): string {
  return neutralize(source, false);
}

/** Também troca o conteúdo de strings (mantém as aspas), para procurar palavras-chave sem falsos positivos. */
export function blank(source: string): string {
  return neutralize(source, true);
}

function neutralize(source: string, blankStrings: boolean): string {
  const out = source.split("");
  const n = source.length;
  let i = 0;
  const wipe = (from: number, to: number) => {
    for (let k = from; k < to && k < n; k++) if (out[k] !== "\n") out[k] = " ";
  };
  while (i < n) {
    const c = source[i];
    if (c === "-" && source[i + 1] === "-") {
      const long = /^--\[(=*)\[/.exec(source.slice(i, i + 40));
      if (long) {
        const close = `]${long[1]}]`;
        const end = source.indexOf(close, i + long[0].length);
        const stop = end === -1 ? n : end + close.length;
        wipe(i, stop);
        i = stop;
      } else {
        let end = source.indexOf("\n", i);
        if (end === -1) end = n;
        wipe(i, end);
        i = end;
      }
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== "\n") {
        if (source[j] === "\\") j += 1;
        j += 1;
      }
      if (blankStrings) wipe(i + 1, j);
      i = j + 1;
    } else if (c === "[" && /^\[=*\[/.test(source.slice(i, i + 20))) {
      const open = /^\[(=*)\[/.exec(source.slice(i, i + 20))!;
      const close = `]${open[1]}]`;
      const end = source.indexOf(close, i + open[0].length);
      const stop = end === -1 ? n : end + close.length;
      if (blankStrings) wipe(i + open[0].length, stop - close.length);
      i = stop;
    } else {
      i += 1;
    }
  }
  return out.join("");
}

function lineOf(source: string, index: number): number {
  let line = 1;
  for (let k = 0; k < index && k < source.length; k++) if (source.charCodeAt(k) === 10) line += 1;
  return line;
}

/** Fim do bloco que começa em `start` (um `function`, `if` ou `do`): índice logo após o `end` correspondente. */
export function blockEnd(blanked: string, start: number): number {
  const re = /\b(function|if|do|end|elseif)\b/g;
  re.lastIndex = start;
  let depth = 0;
  for (let m = re.exec(blanked); m; m = re.exec(blanked)) {
    if (m[1] === "elseif") continue;
    if (m[1] === "end") {
      depth -= 1;
      if (depth === 0) return m.index + 3;
    } else {
      depth += 1;
    }
  }
  return blanked.length;
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

// ---------------------------------------------------------------- índice do lugar

class PlaceIndex {
  readonly classes = new Map<string, string>();
  readonly children = new Map<string, string[]>();
  readonly remotes = new Map<string, string[]>();

  constructor(lines: string[]) {
    for (const line of lines) {
      const cut = line.lastIndexOf("|");
      const path = cut === -1 ? line : line.slice(0, cut);
      const cls = cut === -1 ? "" : line.slice(cut + 1);
      this.classes.set(path, cls);
      const slash = path.lastIndexOf("/");
      const parent = slash === -1 ? "" : path.slice(0, slash);
      const name = slash === -1 ? path : path.slice(slash + 1);
      const list = this.children.get(parent) ?? [];
      list.push(name);
      this.children.set(parent, list);
      if (/Remote(Event|Function)$/.test(cls)) {
        const paths = this.remotes.get(name) ?? [];
        paths.push(path);
        this.remotes.set(name, paths);
      }
    }
  }

  has(path: string): boolean {
    return this.classes.has(path);
  }

  classOf(path: string): string | undefined {
    return this.classes.get(path);
  }

  closest(parent: string, name: string): string | undefined {
    const siblings = this.children.get(parent) ?? [];
    const lower = name.toLowerCase();
    return siblings.find((s) => s.toLowerCase() === lower && s !== name) ?? siblings.find((s) => levenshtein(s.toLowerCase(), lower) <= 2 && s !== name);
  }
}

// ---------------------------------------------------------------- cadeias de acesso

type Step = { kind: "dot" | "wait" | "find"; name: string; index: number };

interface Chain {
  base: string;
  /** Caminho já resolvido da base (ex.: ["ReplicatedStorage"]) ou undefined se for uma variável desconhecida. */
  baseSegments?: string[];
  steps: Step[];
  start: number;
  end: number;
}

const SERVICE_ALIASES: Record<string, string> = { workspace: "Workspace", Workspace: "Workspace" };

const NON_CHILD = new Set([
  "Parent", "Name", "ClassName", "Value", "Text", "Position", "Size", "CFrame", "Color", "Event", "Changed", "Touched", "TouchEnded",
  "OnServerEvent", "OnClientEvent", "OnServerInvoke", "OnClientInvoke", "PlayerAdded", "PlayerRemoving", "CharacterAdded", "Heartbeat",
  "RenderStepped", "Stepped", "Enabled", "Visible", "Health", "Source", "Anchored", "Transparency", "Material", "Brightness", "Rate", "Image",
  "Adornee", "AttributeChanged", "ChildAdded", "ChildRemoved", "DescendantAdded", "DescendantRemoving", "Destroying", "AncestryChanged",
  "Triggered", "Activated", "ClockTime", "TimeOfDay", "Ambient", "OutdoorAmbient", "FogEnd", "FogStart", "FogColor", "GlobalShadows",
  "Technology", "ExposureCompensation", "Gravity", "FallenPartsDestroyHeight", "StreamingEnabled", "CurrentCamera", "LocalPlayer",
]);

/** Lê uma cadeia de acesso a partir de `pos`: base + passos (.Nome, :WaitForChild("X"), :FindFirstChild("X")). */
function parseChain(text: string, pos: number, aliases: Map<string, string[]>, scriptSegments: string[]): Chain | undefined {
  const rest = text.slice(pos);
  let base: string;
  let baseSegments: string[] | undefined;
  let i = 0;
  const service = /^game\s*:\s*GetService\(\s*["'](\w+)["']\s*\)/.exec(rest);
  if (service) {
    base = service[0];
    baseSegments = [service[1]];
    i = base.length;
  } else {
    const word = /^[A-Za-z_]\w*/.exec(rest);
    if (!word) return undefined;
    base = word[0];
    i = base.length;
    if (base === "game") {
      const direct = /^\s*\.\s*([A-Z]\w*)/.exec(rest.slice(i));
      if (!direct) return undefined;
      baseSegments = [direct[1]];
      i += direct[0].length;
      base = rest.slice(0, i);
    } else if (SERVICE_ALIASES[base]) {
      baseSegments = [SERVICE_ALIASES[base]];
    } else if (base === "script") {
      baseSegments = [...scriptSegments];
    } else if (aliases.has(base)) {
      baseSegments = [...aliases.get(base)!];
    }
  }
  const steps: Step[] = [];
  for (;;) {
    const tail = rest.slice(i);
    let m = /^\s*:\s*(WaitForChild|FindFirstChild)\(\s*["']([^"']+)["']\s*(?:,\s*[\w.]+\s*)?\)/.exec(tail);
    if (m) {
      steps.push({ kind: m[1] === "WaitForChild" ? "wait" : "find", name: m[2], index: pos + i });
      i += m[0].length;
      continue;
    }
    m = /^\s*\.\s*([A-Za-z_]\w*)(?!\w)(?!\s*\()(?!\s*:\s*(?:Connect|Once|Wait|ConnectParallel)\b)/.exec(tail);
    if (m) {
      steps.push({ kind: "dot", name: m[1], index: pos + i });
      i += m[0].length;
      continue;
    }
    m = /^\s*\[\s*["']([^"']+)["']\s*\]/.exec(tail);
    if (m) {
      steps.push({ kind: "dot", name: m[1], index: pos + i });
      i += m[0].length;
      continue;
    }
    break;
  }
  // `x.Name(` é chamada de método: o último passo "dot" seguido de "(" já foi excluído pelo lookahead.
  return { base, baseSegments, steps, start: pos, end: pos + i };
}

function applyParent(segments: string[], steps: Step[]): { segments: string[]; steps: Step[] } {
  const out = [...segments];
  const rest: Step[] = [];
  for (const step of steps) {
    if (rest.length === 0 && step.kind === "dot" && step.name === "Parent") {
      out.pop();
    } else {
      rest.push(step);
    }
  }
  return { segments: out, steps: rest };
}

function resolveStatic(chain: Chain): string[] | undefined {
  if (!chain.baseSegments) return undefined;
  const { segments, steps } = applyParent(chain.baseSegments, chain.steps);
  const out = [...segments];
  for (const step of steps) {
    if (step.kind === "dot" && NON_CHILD.has(step.name)) return out.length ? out : undefined;
    out.push(step.name);
  }
  return out;
}

// ---------------------------------------------------------------- análise

function scriptSegmentsOf(path: string): string[] {
  return path.split("/");
}

function isClientPath(path: string): boolean {
  return /^(StarterPlayer|StarterGui|StarterPack|ReplicatedFirst|Players)\b/.test(path);
}

function runtimeNames(scripts: ScriptSource[]): Set<string> {
  const names = new Set<string>(["leaderstats", "CurrentCamera", "PlayerGui", "Backpack", "PlayerScripts", "Terrain"]);
  for (const s of scripts) {
    const code = stripComments(s.source);
    for (const m of code.matchAll(/\.Name\s*=\s*["']([^"']+)["']/g)) names.add(m[1]);
    for (const m of code.matchAll(/\bname\s*=\s*["']([^"']+)["']/g)) names.add(m[1]);
  }
  return names;
}

interface RemoteUse {
  name: string;
  script: string;
  line: number;
}

interface FileInfo {
  script: ScriptSource;
  code: string;
  blanked: string;
  aliases: Map<string, string[]>;
  lastNames: Map<string, string>;
}

function collectAliases(file: FileInfo): void {
  const segs = scriptSegmentsOf(file.script.path);
  for (let pass = 0; pass < 3; pass++) {
    for (const m of file.code.matchAll(/(?:^|\n)\s*(?:local\s+)?([A-Za-z_]\w*)\s*=\s*(?=[A-Za-z_])/g)) {
      const name = m[1];
      const pos = m.index! + m[0].length;
      const chain = parseChain(file.code, pos, file.aliases, segs);
      if (!chain) continue;
      const last = chain.steps.at(-1);
      if (last && last.kind !== "dot") file.lastNames.set(name, last.name);
      else if (last && last.kind === "dot" && !NON_CHILD.has(last.name)) file.lastNames.set(name, last.name);
      if (!chain.baseSegments || file.aliases.has(name)) continue;
      // Só guarda quando o resto da linha termina a cadeia (sem chamada depois).
      const after = file.code.slice(chain.end, chain.end + 80);
      if (!/^[ \t]*(\r?\n|;|$)/.test(after)) continue; // a expressão continua (and/or, chamada, argumento dinâmico): não é um alias fiel
      const resolved = resolveStatic(chain);
      if (resolved && resolved.length) file.aliases.set(name, resolved);
    }
  }
}

export function analyzePlace(data: PlaceData, options: { checks?: Check[]; scope?: string } = {}): Finding[] {
  const wanted = new Set<Check>(options.checks?.length ? options.checks : [...CHECKS]);
  const index = new PlaceIndex(data.index);
  const created = runtimeNames(data.scripts);
  const files: FileInfo[] = data.scripts.map((script) => {
    const code = stripComments(script.source);
    return { script, code, blanked: blank(script.source), aliases: new Map(), lastNames: new Map() };
  });
  for (const f of files) collectAliases(f);

  const findings: Finding[] = [];
  const push = (f: Finding) => findings.push(f);

  // ---- referências
  if (wanted.has("referencias") && !data.indexTruncated && data.index.length > 0) {
    for (const file of files) {
      const segs = scriptSegmentsOf(file.script.path);
      const seen = new Set<string>();
      const bases = file.code.matchAll(/(?<![\w.:"'])(game\s*:\s*GetService\(\s*["']\w+["']\s*\)|game\s*\.\s*[A-Z]\w*|workspace|script|[A-Za-z_]\w*)(?=\s*[.:\[])/g);
      for (const b of bases) {
        const chain = parseChain(file.code, b.index!, file.aliases, segs);
        if (!chain || !chain.baseSegments || chain.steps.length === 0) continue;
        if (chain.baseSegments[0] === "Players") continue;
        const { segments, steps } = applyParent(chain.baseSegments, chain.steps);
        let path = segments.join("/");
        if (segments.length && !index.has(path)) continue; // base fora do índice (ex.: script dentro de algo que não listamos)
        for (let k = 0; k < steps.length; k++) {
          const step = steps[k];
          if (step.kind === "dot" && NON_CHILD.has(step.name)) break;
          const next = path ? `${path}/${step.name}` : step.name;
          if (index.has(next)) {
            path = next;
            continue;
          }
          if (created.has(step.name)) break; // criado por script em tempo de execução
          const hasMore = k < steps.length - 1;
          const line = lineOf(file.code, step.index);
          const key = `${line}|${next}`;
          if (seen.has(key)) break;
          seen.add(key);
          const close = index.closest(path, step.name);
          const fix = close ? `Você quis dizer "${close}"?` : `Crie "${step.name}" em ${path || "game"} ou corrija o nome.`;
          if (step.kind === "wait") {
            push({ severity: isClientPath(file.script.path) ? "aviso" : "erro", check: "referencias", script: file.script.path, line, message: `WaitForChild("${step.name}") em ${path || "game"}: não existe no lugar (o script fica esperando para sempre: "Infinite yield")`, fix });
          } else if (step.kind === "find") {
            if (hasMore) push({ severity: "aviso", check: "referencias", script: file.script.path, line, message: `FindFirstChild("${step.name}") em ${path || "game"} devolve nil e a cadeia continua (erro "attempt to index nil")`, fix });
          } else {
            const parentClass = index.classOf(path) ?? "";
            if (/^(Folder|Model|ReplicatedStorage|ServerScriptService|ServerStorage|StarterGui|StarterPack|ReplicatedFirst|Configuration)$/.test(parentClass)) {
              push({ severity: "erro", check: "referencias", script: file.script.path, line, message: `"${path}.${step.name}": "${step.name}" não existe em ${path || "game"}`, fix });
            }
          }
          break;
        }
      }
      // require de algo que não é ModuleScript
      for (const m of file.code.matchAll(/\brequire\(\s*(?=[A-Za-z_])/g)) {
        const chain = parseChain(file.code, m.index! + m[0].length, file.aliases, segs);
        if (!chain?.baseSegments) continue;
        const resolved = resolveStatic(chain);
        if (!resolved) continue;
        const path = resolved.join("/");
        const cls = index.classOf(path);
        if (cls && cls !== "ModuleScript") {
          push({ severity: "erro", check: "referencias", script: file.script.path, line: lineOf(file.code, m.index!), message: `require("${path}"): é ${cls}, não ModuleScript`, fix: "require só funciona com ModuleScript." });
        }
      }
    }
  }

  // ---- remotes
  if (wanted.has("remotes")) {
    const clientFires: RemoteUse[] = [];
    const serverHandlers: RemoteUse[] = [];
    const serverFires: RemoteUse[] = [];
    const clientHandlers: RemoteUse[] = [];
    const nameBefore = (file: FileInfo, at: number): string | undefined => {
      const before = file.code.slice(Math.max(0, at - 160), at).replace(/\s+$/, "");
      let m = /(?:WaitForChild|FindFirstChild)\(\s*["']([^"']+)["']\s*(?:,\s*[\w.]+\s*)?\)$/.exec(before);
      if (m) return m[1];
      m = /\.\s*([A-Za-z_]\w*)$/.exec(before) ?? /(?:^|[^\w.])([A-Za-z_]\w*)$/.exec(before);
      if (!m) return undefined;
      return file.lastNames.get(m[1]) ?? m[1];
    };
    const verbs: [RegExp, RemoteUse[]][] = [
      [/:\s*(?:FireServer|InvokeServer)\s*\(/g, clientFires],
      [/\.\s*OnServerEvent\s*:\s*Connect\s*\(|\.\s*OnServerInvoke\s*=/g, serverHandlers],
      [/:\s*(?:FireClient|FireAllClients|FireClients)\s*\(/g, serverFires],
      [/\.\s*OnClientEvent\s*:\s*(?:Connect|Once)\s*\(|\.\s*OnClientInvoke\s*=/g, clientHandlers],
    ];
    for (const file of files) {
      // pcall(remote.InvokeServer, remote, ...) e pcall(remote.FireServer, remote, ...)
      for (const m of file.code.matchAll(/\b([A-Za-z_]\w*)\s*\.\s*(?:FireServer|InvokeServer)\s*,/g)) {
        clientFires.push({ name: file.lastNames.get(m[1]) ?? m[1], script: file.script.path, line: lineOf(file.code, m.index!) });
      }
      for (const [re, list] of verbs) {
        for (const m of file.code.matchAll(re)) {
          const name = nameBefore(file, m.index!);
          if (name) list.push({ name, script: file.script.path, line: lineOf(file.code, m.index!) });
        }
      }
    }
    const names = (list: RemoteUse[]) => new Set(list.map((u) => u.name));
    const hasServer = names(serverHandlers);
    const hasClient = names(clientHandlers);
    const exists = (name: string) => index.remotes.has(name) || created.has(name) || data.index.length === 0;
    const reported = new Set<string>();
    const once = (key: string) => (reported.has(key) ? false : (reported.add(key), true));
    for (const use of clientFires) {
      if (!exists(use.name) && once(`x1|${use.name}`)) {
        push({ severity: "erro", check: "remotes", script: use.script, line: use.line, message: `O cliente usa o remote "${use.name}", mas nenhum RemoteEvent/RemoteFunction com esse nome existe no lugar`, fix: `Crie "${use.name}" em ReplicatedStorage (ou corrija o nome).` });
      } else if (!hasServer.has(use.name) && once(`c1|${use.name}`)) {
        push({ severity: "erro", check: "remotes", script: use.script, line: use.line, message: `O cliente dispara "${use.name}", mas nenhum script de servidor escuta (OnServerEvent/OnServerInvoke)`, fix: `Conecte "${use.name}".OnServerEvent no servidor (Script em ServerScriptService).` });
      }
    }
    for (const use of serverFires) {
      if (!exists(use.name) && once(`x2|${use.name}`)) {
        push({ severity: "erro", check: "remotes", script: use.script, line: use.line, message: `O servidor usa o remote "${use.name}", mas ele não existe no lugar`, fix: `Crie "${use.name}" em ReplicatedStorage.` });
      } else if (!hasClient.has(use.name) && once(`s1|${use.name}`)) {
        push({ severity: "aviso", check: "remotes", script: use.script, line: use.line, message: `O servidor dispara "${use.name}" para o cliente, mas nenhum LocalScript escuta (OnClientEvent)`, fix: `Conecte "${use.name}".OnClientEvent num LocalScript (StarterPlayerScripts/StarterGui).` });
      }
    }
    for (const use of serverHandlers) {
      const fired = clientFires.some((c) => c.name === use.name);
      if (!fired && once(`h1|${use.name}`)) {
        push({ severity: "info", check: "remotes", script: use.script, line: use.line, message: `O servidor escuta "${use.name}", mas nenhum script do projeto o dispara (pode vir de outro lugar)` });
      }
    }
    for (const use of clientHandlers) {
      const fired = serverFires.some((c) => c.name === use.name);
      if (!fired && once(`h2|${use.name}`)) {
        push({ severity: "info", check: "remotes", script: use.script, line: use.line, message: `O cliente escuta "${use.name}", mas nenhum script do projeto o dispara pelo servidor` });
      }
    }
    // Classe errada: FireServer em RemoteFunction ou InvokeServer em RemoteEvent.
    for (const file of files) {
      for (const m of file.code.matchAll(/:\s*(FireServer|InvokeServer)\s*\(/g)) {
        const name = nameBefore(file, m.index!);
        const paths = name ? index.remotes.get(name) : undefined;
        if (!name || !paths || paths.length !== 1) continue;
        const cls = index.classOf(paths[0]) ?? "";
        const wrong = (m[1] === "FireServer" && cls.endsWith("RemoteFunction")) || (m[1] === "InvokeServer" && cls.endsWith("RemoteEvent"));
        if (wrong && once(`k|${name}|${file.script.path}`)) {
          push({ severity: "erro", check: "remotes", script: file.script.path, line: lineOf(file.code, m.index!), message: `${m[1]} em "${name}", que é ${cls}`, fix: m[1] === "FireServer" ? "Use InvokeServer em RemoteFunction." : "Use FireServer em RemoteEvent." });
        }
      }
    }
  }

  // ---- segurança
  if (wanted.has("seguranca")) {
    for (const file of files) {
      const handlerRe = /\.\s*(OnServerEvent\s*:\s*Connect\s*\(|OnServerInvoke\s*=)\s*function\s*\(([^)]*)\)/g;
      for (const m of file.code.matchAll(handlerRe)) {
        const params = m[2].split(",").map((p) => p.trim().replace(/:.*$/, "")).filter(Boolean);
        const fnStart = m.index! + m[0].indexOf("function");
        const end = blockEnd(file.blanked, fnStart);
        const text = file.code.slice(fnStart, end);
        const line = lineOf(file.code, m.index!);
        for (const param of params.slice(1)) {
          if (param === "..." || param.startsWith("_")) continue;
          const used = new RegExp(`\\b${param}\\b`, "g");
          const uses = [...text.matchAll(used)].length;
          if (uses <= 1) continue; // só aparece na lista de parâmetros
          const p = param.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&");
          const validated = new RegExp(
            `(typeof|type|tonumber|tostring)\\(\\s*${p}\\b|math\\.(clamp|floor|max|min)\\(\\s*${p}\\b|assert\\(|\\b${p}\\s*(==|~=|<=|>=|<|>)|(==|~=|<=|>=|<|>)\\s*${p}\\b|\\[\\s*${p}\\s*\\]|table\\.find\\([^)]*\\b${p}\\b|:\\s*IsA\\(|string\\.(match|len|find)\\(\\s*${p}\\b|${p}\\s*:\\s*(IsA|IsDescendantOf)|if\\s+not\\s+${p}\\b|if\\s+${p}\\s+then`,
          ).test(text);
          if (!validated) {
            push({ severity: "aviso", check: "seguranca", script: file.script.path, line, message: `Remote: o argumento "${param}" vem do cliente e é usado sem validar tipo nem faixa`, fix: `Valide no servidor: if typeof(${param}) ~= "number" or ${param} < 0 or ${param} > LIMITE then return end` });
          }
          const direct = new RegExp(
            `(\\+=|-=)\\s*[^\\n]*\\b${p}\\b|\\.Value\\s*=\\s*[^\\n]*\\b${p}\\b|Health\\s*=\\s*[^\\n]*\\b${p}\\b|TakeDamage\\(\\s*${p}\\b|(Currency|Moedas)\\.\\w+\\([^\\n]*\\b${p}\\b|SetAttribute\\([^\\n,]+,\\s*${p}\\b`,
          ).test(text);
          if (direct) {
            push({ severity: "erro", check: "seguranca", script: file.script.path, line, message: `Remote: o valor "${param}" enviado pelo cliente é aplicado direto (moeda, vida, placar ou atributo): o jogador pode trapacear`, fix: "Calcule o valor no servidor (preço do catálogo, dano da arma) e use o argumento só para escolher o item, validado." });
          }
        }
      }
      for (const m of file.code.matchAll(/\brequire\(\s*\d{5,}\s*\)|\b(loadstring|getfenv|setfenv)\s*\(/g)) {
        push({ severity: "aviso", check: "seguranca", script: file.script.path, line: lineOf(file.code, m.index!), message: `${m[0].replace(/\s+/g, "")} é típico de backdoor/código injetado; confirme que é seu`, fix: "Remova se veio de um modelo de terceiros (studio_asset remove scripts por padrão)." });
      }
    }
  }

  // ---- onde o script roda
  if (wanted.has("execucao")) {
    for (const file of files) {
      const { path, className } = file.script;
      const top = path.split("/")[0];
      const code = file.code;
      if (className === "LocalScript" && !/^(StarterPlayer|StarterGui|StarterPack|ReplicatedFirst|Players|Workspace)$/.test(top)) {
        push({ severity: "aviso", check: "execucao", script: path, message: `LocalScript em ${top} não executa (cliente só roda em StarterPlayerScripts, StarterGui, StarterPack, ReplicatedFirst ou no personagem)`, fix: "Mova para StarterPlayer/StarterPlayerScripts (ou outro lugar de cliente)." });
      }
      if (className === "Script" && /^(ReplicatedStorage|StarterGui|StarterPlayer|StarterPack)$/.test(top) && !/RunContext/.test(code)) {
        if (top === "ReplicatedStorage") {
          push({ severity: "aviso", check: "execucao", script: path, message: "Script comum em ReplicatedStorage não executa (só roda em Workspace ou ServerScriptService, ou com RunContext)", fix: "Mova para ServerScriptService ou troque o RunContext." });
        }
      }
      if (className === "Script" && /\bLocalPlayer\b|UserInputService|ContextActionService|\.RenderStepped\b|CurrentCamera/.test(blank(code)) && !/RunContext\s*=\s*Enum\.RunContext\.Client/.test(code)) {
        push({ severity: "aviso", check: "execucao", script: path, message: "Script de servidor usa API de cliente (LocalPlayer/UserInputService/câmera): isso é nil ou falha no servidor", fix: "Troque para LocalScript ou RunContext = Client." });
      }
      if (className === "LocalScript" && /GetService\(\s*["'](?:ServerScriptService|ServerStorage)["']|\bServerScriptService\s*[.:]|\bServerStorage\s*[.:]|\.OnServerEvent\b|:\s*FireClient\(|:\s*FireAllClients\(/.test(code)) {
        push({ severity: "aviso", check: "execucao", script: path, message: "LocalScript usa API de servidor (ServerScriptService/ServerStorage/OnServerEvent/FireClient): o cliente não enxerga isso", fix: "Mova essa parte para um Script de servidor e comunique por RemoteEvent." });
      }
    }
  }

  // ---- qualidade
  if (wanted.has("qualidade")) {
    for (const file of files) {
      const b = file.blanked;
      for (const m of b.matchAll(/\bwhile\s+true\s+do\b/g)) {
        const doIndex = m.index! + m[0].lastIndexOf("do");
        const end = blockEnd(b, doIndex);
        const body = b.slice(doIndex, end);
        if (!/\b(task\.wait|wait|Wait|Heartbeat|RenderStepped|Stepped|yield|coroutine\.yield|InvokeServer|Changed:Wait|\.Event:Wait|:Wait\()/.test(body)) {
          push({ severity: "erro", check: "qualidade", script: file.script.path, line: lineOf(file.code, m.index!), message: '"while true do" sem task.wait: trava o jogo (script exhausted/loop infinito)', fix: "Adicione task.wait() dentro do loop." });
        }
      }
      const old = new Map<string, number>();
      for (const m of b.matchAll(/(?<![\w.:])(wait|spawn|delay)\s*\(/g)) old.set(m[1], (old.get(m[1]) ?? 0) + 1);
      for (const [name, count] of old) {
        push({ severity: "info", check: "qualidade", script: file.script.path, message: `${name}() é antigo (${count}×)`, fix: `Use task.${name === "wait" ? "wait" : name === "spawn" ? "spawn" : "delay"}().` });
      }
      for (const m of file.code.matchAll(/:\s*(GetAsync|SetAsync|UpdateAsync|IncrementAsync|RemoveAsync)\s*\(/g)) {
        const before = file.code.slice(Math.max(0, m.index! - 300), m.index!);
        if (!/pcall\s*\(|xpcall\s*\(|retr|tentativ|attempt/i.test(before)) {
          push({ severity: "aviso", check: "qualidade", script: file.script.path, line: lineOf(file.code, m.index!), message: `DataStore ${m[1]} sem pcall: uma falha de rede derruba o script e perde dados`, fix: "Envolva em pcall e tente de novo algumas vezes." });
        }
      }
      for (const m of file.code.matchAll(/Instance\.new\(\s*["']\w+["']\s*,\s*[^)]+\)/g)) {
        push({ severity: "info", check: "qualidade", script: file.script.path, line: lineOf(file.code, m.index!), message: "Instance.new com pai no 2º argumento é lento e obsoleto", fix: "Defina as propriedades e só então .Parent = pai." });
        break;
      }
    }
  }

  const scope = options.scope?.replace(/\/+$/, "");
  const order: Record<Severity, number> = { erro: 0, aviso: 1, info: 2 };
  return findings
    .filter((f) => !scope || !f.script || f.script === scope || f.script.startsWith(`${scope}/`))
    .sort((a, b) => order[a.severity] - order[b.severity] || (a.script ?? "").localeCompare(b.script ?? "") || (a.line ?? 0) - (b.line ?? 0));
}

export function formatFindings(findings: Finding[], meta: { scripts: number; instances: number; truncated?: boolean; limit?: number }): string {
  const limit = meta.limit ?? 60;
  const count = (s: Severity) => findings.filter((f) => f.severity === s).length;
  const out = [
    `Diagnóstico de ${meta.scripts} script(s) e ${meta.instances} instância(s): ${count("erro")} erro(s), ${count("aviso")} aviso(s), ${count("info")} informação(ões).`,
  ];
  if (meta.truncated) out.push("Atenção: o lugar é grande e a lista de instâncias foi cortada; as verificações de referência foram puladas.");
  if (!findings.length) out.push("Nenhum problema encontrado pelas verificações estáticas. (Elas não substituem jogar: studio_run_playtest / studio_play.)");
  const icon: Record<Severity, string> = { erro: "✗", aviso: "⚠", info: "ℹ" };
  for (const f of findings.slice(0, limit)) {
    const where = f.script ? `${f.script}${f.line ? `:${f.line}` : ""}` : "";
    out.push(`${icon[f.severity]} [${f.check}] ${where ? `${where} — ` : ""}${f.message}${f.fix ? `\n    → ${f.fix}` : ""}`);
  }
  if (findings.length > limit) out.push(`… e mais ${findings.length - limit} (use scope ou checks para filtrar).`);
  return out.join("\n");
}

// ---------------------------------------------------------------- visão geral de um script

export function overviewOf(script: ScriptSource, data: PlaceData): string {
  const code = stripComments(script.source);
  const blanked = blank(script.source);
  const lines = script.source.split("\n").length;
  const uniq = (list: string[]) => [...new Set(list)];
  const top = script.path.split("/")[0];
  const where = script.className === "LocalScript" ? "cliente (LocalScript)" : script.className === "ModuleScript" ? "módulo (roda no lado de quem o requer)" : isClientPath(script.path) ? "script em pasta de cliente" : "servidor (Script)";
  const out: string[] = [`${script.path} — ${script.className}, ${lines} linhas, executa em: ${where} (${top}).`];

  const services = uniq([...code.matchAll(/GetService\(\s*["'](\w+)["']\s*\)/g)].map((m) => m[1]));
  if (services.length) out.push(`Serviços: ${services.join(", ")}.`);

  const requires = uniq([...code.matchAll(/\brequire\(\s*([^)\n]+?)\s*\)/g)].map((m) => m[1]));
  if (requires.length) out.push(`Módulos usados (require): ${requires.join("; ")}.`);

  const functions: string[] = [];
  for (const m of blanked.matchAll(/(?:^|\n)[ \t]*(?:local\s+)?function\s+([\w.:]+)\s*\(([^)]*)\)|(?:^|\n)[ \t]*(?:local\s+)?([\w.]+)\s*=\s*function\s*\(([^)]*)\)/g)) {
    const name = m[1] ?? m[3];
    const params = (m[2] ?? m[4] ?? "").trim();
    functions.push(`${name}(${params}) — linha ${lineOf(script.source, m.index! + (m[0].startsWith("\n") ? 1 : 0))}`);
  }
  if (functions.length) out.push(`Funções (${functions.length}):`, ...functions.slice(0, 40).map((f) => `  - ${f}`));

  const connections = uniq([...code.matchAll(/([\w.:()"' ]+?)\s*[.:]\s*(Touched|TouchEnded|Changed|Activated|MouseButton1Click|PlayerAdded|PlayerRemoving|CharacterAdded|Heartbeat|RenderStepped|Stepped|Triggered|Died|ChildAdded|ChildRemoved|OnServerEvent|OnClientEvent|InputBegan|InputEnded|Event)\s*:\s*(?:Connect|Once)\s*\(/g)].map((m) => `${m[2]} de ${m[1].trim().split(/\s+/).pop()}`));
  if (connections.length) out.push(`Eventos conectados: ${connections.slice(0, 25).join("; ")}.`);

  const fireNames = (re: RegExp) => uniq([...code.matchAll(re)].map((m) => m[1]));
  const remotes: string[] = [];
  const handled = fireNames(/["']?(\w+)["']?\s*\)?\s*\.\s*(?:OnServerEvent|OnServerInvoke|OnClientEvent|OnClientInvoke)\b/g);
  const fired = fireNames(/(\w+)\s*:\s*(?:FireServer|InvokeServer|FireClient|FireAllClients|FireClients)\s*\(/g);
  if (handled.length) remotes.push(`escuta ${handled.join(", ")}`);
  if (fired.length) remotes.push(`dispara ${fired.join(", ")}`);
  if (remotes.length) out.push(`Remotes: ${remotes.join("; ")}.`);

  const tags = uniq([...code.matchAll(/(?:GetTagged|HasTag|AddTag|RemoveTag|GetInstanceAddedSignal)\(\s*(?:[\w.]+\s*,\s*)?["']([^"']+)["']/g)].map((m) => m[1]));
  if (tags.length) out.push(`Tags: ${tags.join(", ")}.`);
  const attributes = uniq([...code.matchAll(/(?:GetAttribute|SetAttribute|GetAttributeChangedSignal)\(\s*["']([^"']+)["']/g)].map((m) => m[1]));
  if (attributes.length) out.push(`Atributos: ${attributes.join(", ")}.`);
  if (/GetDataStore|DataStoreService/.test(code)) out.push("Usa DataStore (salva dados dos jogadores).");
  if (/PathfindingService/.test(code)) out.push("Usa PathfindingService (NPCs que andam por caminhos).");
  if (/TweenService/.test(code)) out.push("Usa TweenService (animações).");
  if (/\bwhile\b[^\n]*\bdo\b/.test(blanked)) out.push("Tem laços while/for (veja se algum precisa de task.wait).");

  const config = [...script.source.matchAll(/^\s*(?:Config\.)?([A-Z][A-Z0-9_]+)\s*=\s*([^\n]+?)\s*(?:--@option[^\n]*)?$/gm)].slice(0, 12).map((m) => `${m[1]} = ${m[2]}`);
  if (config.length) out.push(`Constantes/configuração: ${config.join("; ")}.`);

  const findings = analyzePlace(data, { scope: script.path });
  if (findings.length) {
    out.push(`Pontos de atenção (${findings.length}):`, ...findings.slice(0, 8).map((f) => `  - ${f.line ? `linha ${f.line}: ` : ""}${f.message}`));
  }
  return out.join("\n");
}
