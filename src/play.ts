/**
 * Jogar o jogo passo a passo (studio_play): a IA escreve passos curtos em texto ("walk Workspace/Loja",
 * "turn right 90", "shot"…); aqui eles viram comandos estruturados para o harness e o resultado vira texto.
 */

export type Target = string | [number, number, number];

export type PlayStep =
  | { op: "walk"; to: Target; timeout: number }
  | { op: "move"; dir: "forward" | "back" | "left" | "right"; seconds: number }
  | { op: "turn"; degrees: number }
  | { op: "pitch"; degrees: number }
  | { op: "look"; at?: Target; reset?: boolean }
  | { op: "jump" }
  | { op: "use"; times: number }
  | { op: "prompt"; target: string }
  | { op: "equip"; name?: string }
  | { op: "touch"; to: Target }
  | { op: "teleport"; to: Target }
  | { op: "wait"; seconds: number }
  | { op: "around"; radius: number }
  | { op: "state" }
  | { op: "ui" }
  | { op: "perf" }
  | { op: "shot" };

/** Comandos que o harness executa (tudo menos "shot", que o servidor MCP faz). */
export const HARNESS_OPS = [
  "walk",
  "move",
  "turn",
  "pitch",
  "look",
  "jump",
  "use",
  "prompt",
  "equip",
  "touch",
  "teleport",
  "wait",
  "around",
  "state",
  "ui",
  "perf",
] as const;

export const MAX_STEPS = 12;
export const MAX_SHOTS_PER_CALL = 4;
const MAX_WAIT = 15;
const MAX_MOVE = 10;
const DEFAULT_WALK_TIMEOUT = 25;

const DIRECTIONS: Record<string, "forward" | "back" | "left" | "right"> = {
  forward: "forward",
  frente: "forward",
  f: "forward",
  back: "back",
  tras: "back",
  trás: "back",
  voltar: "back",
  left: "left",
  esquerda: "left",
  right: "right",
  direita: "right",
};

/** Separa por espaços respeitando aspas ("Workspace/Minha Loja"). */
export function tokenize(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const m of line.matchAll(re)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

const num = (s: string | undefined): number | undefined => {
  if (s === undefined || s.trim() === "") return undefined;
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) ? n : undefined;
};

/** Lê um alvo: 3 números (x y z) ou um nome/caminho/tag. Devolve também quantos tokens consumiu. */
function readTarget(tokens: string[]): { target: Target; used: number } | undefined {
  if (tokens.length === 0) return undefined;
  const [x, y, z] = [num(tokens[0]), num(tokens[1]), num(tokens[2])];
  if (x !== undefined && y !== undefined && z !== undefined) return { target: [x, y, z], used: 3 };
  return { target: tokens[0], used: 1 };
}

function parseStep(line: string): PlayStep | string {
  const tokens = tokenize(line.trim());
  const verb = (tokens.shift() ?? "").toLowerCase();
  const rest = tokens;
  switch (verb) {
    case "walk":
    case "andar":
    case "ir": {
      const t = readTarget(rest);
      if (!t) return `"${line}": informe o destino (walk Workspace/Loja, walk x y z, walk NomeDaPeça)`;
      const timeout = num(rest[t.used]) ?? DEFAULT_WALK_TIMEOUT;
      return { op: "walk", to: t.target, timeout: Math.min(Math.max(timeout, 1), 60) };
    }
    case "move": {
      const dir = DIRECTIONS[(rest[0] ?? "").toLowerCase()];
      if (!dir) return `"${line}": direção inválida (forward, back, left, right)`;
      const seconds = num(rest[1]) ?? 1;
      return { op: "move", dir, seconds: Math.min(Math.max(seconds, 0.1), MAX_MOVE) };
    }
    case "turn":
    case "virar": {
      let sign = 1;
      let value = rest[0];
      const side = (value ?? "").toLowerCase();
      if (side === "left" || side === "esquerda") {
        sign = -1;
        value = rest[1];
      } else if (side === "right" || side === "direita") {
        value = rest[1];
      }
      const degrees = num(value);
      if (degrees === undefined) return `"${line}": informe os graus (turn 90, turn left 45)`;
      return { op: "turn", degrees: sign * degrees };
    }
    case "pitch":
    case "inclinar": {
      let sign = 1;
      let value = rest[0];
      const side = (value ?? "").toLowerCase();
      if (side === "down" || side === "baixo") {
        sign = -1;
        value = rest[1];
      } else if (side === "up" || side === "cima") {
        value = rest[1];
      }
      const degrees = num(value);
      if (degrees === undefined) return `"${line}": informe os graus (pitch up 20, pitch down 10)`;
      return { op: "pitch", degrees: sign * degrees };
    }
    case "look":
    case "olhar": {
      if ((rest[0] ?? "").toLowerCase() === "reset") return { op: "look", reset: true };
      const t = readTarget(rest);
      if (!t) return `"${line}": informe para onde olhar (look Workspace/Loja, look x y z, look reset)`;
      return { op: "look", at: t.target };
    }
    case "jump":
    case "pular":
      return { op: "jump" };
    case "use":
    case "usar":
      return { op: "use", times: Math.min(Math.max(Math.round(num(rest[0]) ?? 1), 1), 10) };
    case "prompt":
    case "apertar":
      return rest[0] ? { op: "prompt", target: rest[0] } : `"${line}": informe o prompt ou a peça que o contém`;
    case "equip":
    case "equipar":
      return { op: "equip", ...(rest[0] ? { name: rest[0] } : {}) };
    case "touch":
    case "tocar": {
      const t = readTarget(rest);
      return t ? { op: "touch", to: t.target } : `"${line}": informe a peça`;
    }
    case "teleport":
    case "tp": {
      const t = readTarget(rest);
      return t ? { op: "teleport", to: t.target } : `"${line}": informe o destino`;
    }
    case "wait":
    case "esperar":
      return { op: "wait", seconds: Math.min(Math.max(num(rest[0]) ?? 1, 0.1), MAX_WAIT) };
    case "around":
    case "ver":
      return { op: "around", radius: Math.min(Math.max(num(rest[0]) ?? 60, 5), 300) };
    case "state":
    case "estado":
      return { op: "state" };
    case "ui":
    case "interface":
      return { op: "ui" };
    case "perf":
    case "desempenho":
      return { op: "perf" };
    case "shot":
    case "print":
      return { op: "shot" };
    default:
      return `"${line}": passo desconhecido "${verb}" (walk, move, turn, pitch, look, jump, use, prompt, equip, touch, teleport, wait, around, state, ui, perf, shot)`;
  }
}

export function parseSteps(lines: string[]): { steps: PlayStep[]; errors: string[] } {
  const steps: PlayStep[] = [];
  const errors: string[] = [];
  if (lines.length > MAX_STEPS) errors.push(`no máximo ${MAX_STEPS} passos por chamada (recebi ${lines.length})`);
  for (const line of lines.slice(0, MAX_STEPS)) {
    if (!line.trim()) continue;
    const parsed = parseStep(line);
    if (typeof parsed === "string") errors.push(parsed);
    else steps.push(parsed);
  }
  if (steps.filter((s) => s.op === "shot").length > MAX_SHOTS_PER_CALL) {
    errors.push(`no máximo ${MAX_SHOTS_PER_CALL} prints por chamada`);
  }
  return { steps, errors };
}

/** Quebra os passos em blocos para o harness separados pelos prints (o print é tirado por fora, entre os blocos). */
export function splitAtShots(steps: PlayStep[]): ({ kind: "run"; steps: PlayStep[] } | { kind: "shot" })[] {
  const out: ({ kind: "run"; steps: PlayStep[] } | { kind: "shot" })[] = [];
  let current: PlayStep[] = [];
  for (const step of steps) {
    if (step.op === "shot") {
      if (current.length) out.push({ kind: "run", steps: current });
      current = [];
      out.push({ kind: "shot" });
    } else {
      current.push(step);
    }
  }
  if (current.length) out.push({ kind: "run", steps: current });
  return out;
}

/** Tempo máximo (ms) que o jogo pode levar para executar os passos. */
export function stepsTimeoutMs(steps: PlayStep[]): number {
  let seconds = 10;
  for (const s of steps) {
    if (s.op === "walk") seconds += s.timeout + 4;
    else if (s.op === "move" || s.op === "wait") seconds += s.seconds + 2;
    else if (s.op === "use") seconds += s.times * 0.8;
    else if (s.op === "ui") seconds += 9;
    else seconds += 3;
  }
  return Math.round(seconds * 1000);
}

// ---------------------------------------------------------------- resultado

export interface PlayStepResult {
  op: string;
  ok: boolean;
  detail?: string;
}

export interface PlayState {
  pos?: [number, number, number];
  /** Para onde a câmera aponta, em graus (0 = norte (-Z), 90 = leste (+X)). */
  heading?: number;
  pitch?: number;
  health?: number;
  maxHealth?: number;
  tool?: string;
  /** O que mudou desde o último estado (placar, atributos). */
  changes?: string[];
  nearby?: string[];
  errorCount?: number;
  newErrors?: string[];
}

export interface PlayResult {
  results?: PlayStepResult[];
  state?: PlayState;
}

const COMPASS = ["norte", "nordeste", "leste", "sudeste", "sul", "sudoeste", "oeste", "noroeste"];

export function compass(heading: number): string {
  const h = ((heading % 360) + 360) % 360;
  return COMPASS[Math.round(h / 45) % 8];
}

export function describeStep(step: PlayStep): string {
  switch (step.op) {
    case "walk":
      return `walk ${Array.isArray(step.to) ? step.to.join(" ") : step.to}`;
    case "move":
      return `move ${step.dir} ${step.seconds}s`;
    case "turn":
      return `turn ${step.degrees}`;
    case "pitch":
      return `pitch ${step.degrees}`;
    case "look":
      return step.reset ? "look reset" : `look ${Array.isArray(step.at) ? step.at?.join(" ") : step.at}`;
    case "use":
      return `use x${step.times}`;
    case "prompt":
      return `prompt ${step.target}`;
    case "equip":
      return `equip${step.name ? ` ${step.name}` : ""}`;
    case "touch":
    case "teleport":
      return `${step.op} ${Array.isArray(step.to) ? step.to.join(" ") : step.to}`;
    case "wait":
      return `wait ${step.seconds}s`;
    case "around":
      return `around ${step.radius}`;
    default:
      return step.op;
  }
}

export function formatState(state: PlayState | undefined): string[] {
  if (!state) return [];
  const out: string[] = [];
  const bits: string[] = [];
  if (state.pos) bits.push(`posição (${state.pos.map((n) => Math.round(n)).join(", ")})`);
  if (state.heading !== undefined) bits.push(`câmera para ${compass(state.heading)} (${Math.round(state.heading)}°)${state.pitch !== undefined && Math.abs(state.pitch) > 5 ? `, ${state.pitch > 0 ? "olhando para cima" : "olhando para baixo"} ${Math.abs(Math.round(state.pitch))}°` : ""}`);
  if (state.health !== undefined) bits.push(`vida ${Math.round(state.health)}${state.maxHealth ? `/${Math.round(state.maxHealth)}` : ""}`);
  if (state.tool) bits.push(`na mão: ${state.tool}`);
  if (bits.length) out.push(`Estado: ${bits.join(" · ")}`);
  if (state.changes?.length) out.push(`Mudou: ${state.changes.join(", ")}`);
  if (state.nearby?.length) out.push("Por perto:", ...state.nearby.map((n) => `- ${n}`));
  if (state.newErrors?.length) out.push(`Erros novos (${state.errorCount ?? state.newErrors.length} no total):`, ...state.newErrors.map((e) => `- ${e}`));
  return out;
}

/** Texto de uma execução: um ✓/✗ por passo e o estado do jogo no final. */
export function formatPlay(steps: PlayStep[], result: PlayResult): string {
  const out: string[] = [];
  const results = result.results ?? [];
  steps.forEach((step, i) => {
    const r = results[i];
    const mark = r === undefined ? "·" : r.ok ? "✓" : "✗";
    out.push(`${mark} ${describeStep(step)}${r?.detail ? ` — ${r.detail}` : r === undefined ? " — não executado" : ""}`);
  });
  out.push(...formatState(result.state));
  return out.join("\n");
}
