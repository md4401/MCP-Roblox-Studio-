import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export const DOC_SECTIONS = ["design", "world", "systems", "ui", "notes"] as const;
export type DocSection = (typeof DOC_SECTIONS)[number];

export const TASK_STATUSES = ["todo", "in_progress", "blocked", "done", "failed"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** Papéis da "equipe virtual" descrita na visão do produto. */
export const ROLES = ["lead", "designer", "world", "programmer", "ui", "tester", "fixer"] as const;
export type Role = (typeof ROLES)[number];

export const DOC_TITLES: Record<DocSection, string> = {
  design: "Game Design (mecânicas e experiência do jogador)",
  world: "Mundo e mapas",
  systems: "Sistemas e arquitetura de código",
  ui: "Interface (menus, HUD, telas)",
  notes: "Notas gerais",
};

export interface TaskNote {
  at: string;
  text: string;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  role: Role;
  status: TaskStatus;
  dependsOn: string[];
  notes: TaskNote[];
  createdAt: string;
  updatedAt: string;
}

export interface Decision {
  at: string;
  title: string;
  rationale: string;
}

/** Lugar do Studio ligado ao projeto (para achar a janela certa e avisar quando o Studio está em outro jogo). */
export interface StudioLinkInfo {
  placeId?: number;
  gameId?: number;
  placeName?: string;
  linkedAt: string;
}

export interface ProjectData {
  version: 1;
  name: string;
  pitch: string;
  genre: string;
  createdAt: string;
  updatedAt: string;
  decisions: Decision[];
  tasks: Task[];
  nextTaskNumber: number;
  studio?: StudioLinkInfo;
}

export class ProjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProjectError";
  }
}

/**
 * Memória persistente do projeto, guardada em `<raiz>/.roblox-ai/`:
 *   project.json      metadados, decisões e tarefas
 *   docs/<seção>.md   documentos de design legíveis por humanos
 */
export class ProjectStore {
  private _dir: string;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(rootDir: string) {
    this._dir = join(resolve(rootDir), ".roblox-ai");
  }

  /** Pasta da memória (<projeto>/.roblox-ai). */
  get dir(): string {
    return this._dir;
  }

  /** Troca o projeto desta sessão (project_games open). */
  setRoot(rootDir: string): void {
    this._dir = join(resolve(rootDir), ".roblox-ai");
  }

  /** Pasta do projeto (a que contém .roblox-ai). */
  get root(): string {
    return dirname(this.dir);
  }

  private get projectFile(): string {
    return join(this.dir, "project.json");
  }

  private docFile(section: DocSection): string {
    return join(this.dir, "docs", `${section}.md`);
  }

  /**
   * Serializa operações para evitar escritas concorrentes: em ordem dentro deste processo e, com a trava em
   * arquivo, também entre sessões do Claude que usam o mesmo projeto.
   */
  private serialize<T>(fn: () => Promise<T>): Promise<T> {
    const locked = () => withFileLock(this._dir, fn);
    const run = this.chain.then(locked, locked);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** O projeto, ou null se esta pasta ainda não tem um. */
  async tryLoad(): Promise<ProjectData | null> {
    if (!(await this.exists())) return null;
    return this.load();
  }

  /** Liga (ou desliga, com null) o projeto a um lugar do Studio. */
  linkStudio(place: { placeId?: number; gameId?: number; placeName?: string } | null): Promise<ProjectData> {
    return this.serialize(async () => {
      const data = await this.load();
      if (place) {
        data.studio = {
          ...(place.placeId ? { placeId: place.placeId } : {}),
          ...(place.gameId ? { gameId: place.gameId } : {}),
          ...(place.placeName ? { placeName: place.placeName } : {}),
          linkedAt: new Date().toISOString(),
        };
      } else {
        delete data.studio;
      }
      await this.save(data);
      return data;
    });
  }

  async exists(): Promise<boolean> {
    try {
      await readFile(this.projectFile, "utf8");
      return true;
    } catch {
      return false;
    }
  }

  async load(): Promise<ProjectData> {
    let text: string;
    try {
      text = await readFile(this.projectFile, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ProjectError(
          `Nenhum projeto encontrado em ${this.dir}. Use project_init para criar um.`,
        );
      }
      throw new ProjectError(`Não foi possível ler ${this.projectFile}: ${(err as Error).message}`);
    }
    try {
      return JSON.parse(text) as ProjectData;
    } catch {
      throw new ProjectError(`O arquivo ${this.projectFile} está corrompido (JSON inválido).`);
    }
  }

  private async save(data: ProjectData): Promise<void> {
    data.updatedAt = new Date().toISOString();
    await atomicWrite(this.projectFile, JSON.stringify(data, null, 2) + "\n");
  }

  init(input: {
    name: string;
    pitch: string;
    genre: string;
    overwrite?: boolean;
  }): Promise<{ data: ProjectData; archivedTo?: string }> {
    return this.serialize(async () => {
      let archivedTo: string | undefined;
      if (await this.exists()) {
        if (!input.overwrite) {
          throw new ProjectError(
            `Já existe um projeto em ${this.dir}. Use project_get_context para retomá-lo ou overwrite=true para recomeçar.`,
          );
        }
        archivedTo = await this.archiveCurrent();
      }
      const now = new Date().toISOString();
      const data: ProjectData = {
        version: 1,
        name: input.name,
        pitch: input.pitch,
        genre: input.genre,
        createdAt: now,
        updatedAt: now,
        decisions: [],
        tasks: [],
        nextTaskNumber: 1,
      };
      await mkdir(join(this.dir, "docs"), { recursive: true });
      await this.save(data);
      await atomicWrite(
        this.docFile("design"),
        `# ${input.name}\n\n**Gênero:** ${input.genre}\n\n**Ideia:** ${input.pitch}\n`,
      );
      return { data, archivedTo };
    });
  }

  /** Move o projeto atual (project.json e docs/) para .roblox-ai/archive/<data>/. */
  private async archiveCurrent(): Promise<string> {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const target = join(this.dir, "archive", stamp);
    await mkdir(target, { recursive: true });
    await rename(this.projectFile, join(target, "project.json"));
    const docsDir = join(this.dir, "docs");
    const docs = await readdir(docsDir).catch(() => [] as string[]);
    if (docs.length) await rename(docsDir, join(target, "docs"));
    return target;
  }

  /** Aceita "T-001", "t-1", "1" etc. e devolve o ID canônico. */
  static normalizeTaskId(id: string): string {
    const match = /^\s*(?:t-?)?0*(\d+)\s*$/i.exec(id);
    return match ? `T-${match[1].padStart(3, "0")}` : id.trim();
  }

  async readDoc(section: DocSection): Promise<string> {
    try {
      return await readFile(this.docFile(section), "utf8");
    } catch {
      return "";
    }
  }

  updateDoc(section: DocSection, content: string, mode: "replace" | "append"): Promise<string> {
    return this.serialize(async () => {
      const data = await this.load();
      const current = await this.readDoc(section);
      const next =
        mode === "append" && current ? `${current.replace(/\s+$/, "")}\n\n${content}\n` : `${content}\n`;
      await atomicWrite(this.docFile(section), next);
      await this.save(data);
      return next;
    });
  }

  logDecision(title: string, rationale: string): Promise<Decision> {
    return this.serialize(async () => {
      const data = await this.load();
      const decision: Decision = { at: new Date().toISOString(), title, rationale };
      data.decisions.push(decision);
      await this.save(data);
      return decision;
    });
  }

  createTask(input: {
    title: string;
    description?: string;
    role: Role;
    dependsOn?: string[];
  }): Promise<Task> {
    return this.serialize(async () => {
      const data = await this.load();
      const deps = [...new Set((input.dependsOn ?? []).map(ProjectStore.normalizeTaskId))];
      const missing = deps.filter((d) => !data.tasks.some((t) => t.id === d));
      if (missing.length) throw new ProjectError(`Dependências inexistentes: ${missing.join(", ")}`);
      const now = new Date().toISOString();
      const task: Task = {
        id: `T-${String(data.nextTaskNumber).padStart(3, "0")}`,
        title: input.title,
        description: input.description ?? "",
        role: input.role,
        status: "todo",
        dependsOn: deps,
        notes: [],
        createdAt: now,
        updatedAt: now,
      };
      data.nextTaskNumber += 1;
      data.tasks.push(task);
      await this.save(data);
      return task;
    });
  }

  updateTask(
    id: string,
    changes: { status?: TaskStatus; note?: string; title?: string; description?: string; role?: Role },
  ): Promise<{ task: Task; warnings: string[] }> {
    return this.serialize(async () => {
      const data = await this.load();
      id = ProjectStore.normalizeTaskId(id);
      const task = data.tasks.find((t) => t.id === id);
      if (!task) throw new ProjectError(`Tarefa ${id} não encontrada.`);
      const warnings: string[] = [];
      if (changes.status && (changes.status === "in_progress" || changes.status === "done")) {
        const open = task.dependsOn.filter((d) => data.tasks.find((t) => t.id === d)?.status !== "done");
        if (open.length) warnings.push(`Dependências ainda não concluídas: ${open.join(", ")}`);
      }
      if (changes.status) task.status = changes.status;
      if (changes.title) task.title = changes.title;
      if (changes.description !== undefined) task.description = changes.description;
      if (changes.role) task.role = changes.role;
      const now = new Date().toISOString();
      if (changes.note) task.notes.push({ at: now, text: changes.note });
      task.updatedAt = now;
      await this.save(data);
      return { task, warnings };
    });
  }

  async listTasks(filter: { status?: TaskStatus; role?: Role } = {}): Promise<Task[]> {
    const data = await this.load();
    return data.tasks.filter(
      (t) => (!filter.status || t.status === filter.status) && (!filter.role || t.role === filter.role),
    );
  }

  /** Tarefas "todo" cujas dependências já estão concluídas. */
  static readyTasks(data: ProjectData): Task[] {
    const done = new Set(data.tasks.filter((t) => t.status === "done").map((t) => t.id));
    return data.tasks.filter((t) => t.status === "todo" && t.dependsOn.every((d) => done.has(d)));
  }

  /**
   * Resumo em Markdown para a IA retomar o trabalho.
   * `sections` limita os documentos; `role` limita as tarefas às daquele papel (subagentes leem só o que usam).
   */
  async getContext(
    opts: { maxDocChars?: number; decisions?: number; sections?: DocSection[]; role?: Role } = {},
  ): Promise<string> {
    const maxDocChars = opts.maxDocChars ?? 6000;
    const nDecisions = opts.decisions ?? 15;
    const data = await this.load();
    const lines: string[] = [];
    lines.push(`# Projeto: ${data.name} (${data.genre})`, `Ideia: ${data.pitch}`);
    if (data.studio) {
      const where = data.studio.placeId ? ` (placeId ${data.studio.placeId})` : "";
      lines.push(`Lugar do Studio: ${data.studio.placeName ?? "?"}${where} · pasta ${this.root}`);
    }

    const sections = opts.sections?.length ? opts.sections : [...DOC_SECTIONS];
    const empty: string[] = [];
    for (const section of sections) {
      const doc = (await this.readDoc(section)).trim();
      if (!doc) {
        empty.push(section);
        continue;
      }
      lines.push("", `## ${section} — ${DOC_TITLES[section]}`);
      if (doc.length > maxDocChars) {
        lines.push(doc.slice(0, maxDocChars), `_(truncado: ${doc.length} caracteres; use project_read_doc ${section})_`);
      } else {
        lines.push(doc);
      }
    }
    if (empty.length) lines.push("", `Documentos vazios: ${empty.join(", ")}`);

    const recent = data.decisions.slice(-nDecisions);
    if (recent.length) {
      lines.push("", "## Decisões recentes");
      for (const d of recent) lines.push(`- ${d.title} — ${d.rationale}`);
    }

    const tasks = opts.role ? data.tasks.filter((t) => t.role === opts.role) : data.tasks;
    lines.push("", `## Tarefas${opts.role ? ` (${opts.role})` : ""}`);
    lines.push(TASK_STATUSES.map((s) => `${s}: ${tasks.filter((t) => t.status === s).length}`).join(" · "));
    for (const t of tasks.filter((t) => t.status !== "done")) lines.push(formatTaskLine(t));
    const ready = ProjectStore.readyTasks(data).filter((t) => !opts.role || t.role === opts.role);
    if (ready.length) lines.push(`Prontas para começar: ${ready.map((t) => t.id).join(", ")}`);
    return lines.join("\n");
  }
}

export function formatTaskLine(t: Task): string {
  const deps = t.dependsOn.length ? ` (depende de ${t.dependsOn.join(", ")})` : "";
  const last = t.notes.at(-1);
  const note = last ? ` — última nota: ${last.text}` : "";
  return `- [${t.status}] ${t.id} (${t.role}) ${t.title}${deps}${note}`;
}

async function atomicWrite(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, content, "utf8");
  await rename(tmp, file);
}

const LOCK_STALE_MS = 15_000;
const LOCK_WAIT_MS = 10_000;

/**
 * Trava em arquivo (mkdir é atômico em todos os sistemas): só uma sessão do Claude por vez lê-muda-grava a memória.
 * Uma trava com mais de 15 s é de uma sessão que caiu no meio: é assumida.
 */
export async function withFileLock<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  await mkdir(dir, { recursive: true });
  const lock = join(dir, ".lock");
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const info = await stat(lock).catch(() => null);
      if (info && Date.now() - info.mtimeMs > LOCK_STALE_MS) {
        await rm(lock, { recursive: true, force: true });
        continue;
      }
      if (Date.now() > deadline) {
        throw new ProjectError("a memória do projeto está ocupada por outra sessão do Claude há mais de 10 s; tente de novo");
      }
      await new Promise((r) => setTimeout(r, 20 + Math.random() * 40));
    }
  }
  try {
    return await fn();
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}
