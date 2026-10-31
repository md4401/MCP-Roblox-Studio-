import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { DOC_SECTIONS, ProjectStore, ROLES, TASK_STATUSES, formatTaskLine } from "../project/store.js";
import { json, safe, text } from "./util.js";

// Papéis: lead, designer, world (mundos), programmer, ui, tester, fixer (correções).
const role = z.enum(ROLES);
const section = z.enum(DOC_SECTIONS);

export function registerProjectTools(server: McpServer, store: ProjectStore): void {
  server.registerTool(
    "project_init",
    {
      title: "Iniciar projeto",
      description: "Cria a memória do projeto (.roblox-ai/) com nome, gênero e ideia.",
      inputSchema: { name: z.string().min(1), genre: z.string(), pitch: z.string(), overwrite: z.boolean().default(false) },
    },
    safe(async (args) => {
      const { data, archivedTo } = await store.init(args);
      return text(`Projeto "${data.name}" criado.${archivedTo ? ` Anterior arquivado em ${archivedTo}.` : ""}`);
    }),
  );

  server.registerTool(
    "project_get_context",
    {
      title: "Contexto do projeto",
      description:
        "Memória do projeto: ideia, documentos, decisões e tarefas abertas. Filtre com sections e role para ler só o necessário.",
      inputSchema: {
        sections: z.array(section).optional().describe("design, world, systems, ui, notes (padrão: todas)"),
        role: role.optional().describe("Só as tarefas deste papel"),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => text(await store.getContext(args))),
  );

  server.registerTool(
    "project_read_doc",
    {
      title: "Ler documento",
      description: "Lê um documento inteiro do projeto.",
      inputSchema: { section },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ section: name }) => {
      await store.load();
      return text((await store.readDoc(name)) || "(vazio)");
    }),
  );

  server.registerTool(
    "project_update_doc",
    {
      title: "Atualizar documento",
      description: "Escreve (replace) ou acrescenta (append) Markdown a um documento do projeto.",
      inputSchema: { section, content: z.string(), mode: z.enum(["replace", "append"]).default("append") },
    },
    safe(async ({ section: name, content, mode }) => {
      const doc = await store.updateDoc(name, content, mode);
      return text(`${name}: ${doc.length} caracteres.`);
    }),
  );

  server.registerTool(
    "project_log_decision",
    {
      title: "Registrar decisão",
      description: "Registra uma decisão importante e o motivo.",
      inputSchema: { title: z.string(), rationale: z.string() },
    },
    safe(async ({ title, rationale }) => {
      await store.logDecision(title, rationale);
      return text("Decisão registrada.");
    }),
  );

  server.registerTool(
    "task_create",
    {
      title: "Criar tarefa",
      description: "Adiciona uma tarefa ao quadro (papéis: designer, world, programmer, ui, tester, fixer, lead).",
      inputSchema: {
        title: z.string(),
        description: z.string().default(""),
        role,
        dependsOn: z.array(z.string()).default([]).describe('IDs, ex.: ["T-001"]'),
      },
    },
    safe(async (args) => text(`Criada ${formatTaskLine(await store.createTask(args))}`)),
  );

  server.registerTool(
    "task_update",
    {
      title: "Atualizar tarefa",
      description: "Muda status e/ou adiciona nota de progresso a uma tarefa.",
      inputSchema: {
        id: z.string(),
        status: z.enum(TASK_STATUSES).optional(),
        note: z.string().optional(),
        title: z.string().optional(),
        description: z.string().optional(),
        role: role.optional(),
      },
    },
    safe(async ({ id, ...changes }) => {
      const { task, warnings } = await store.updateTask(id, changes);
      return text([formatTaskLine(task), ...warnings.map((w) => `Aviso: ${w}`)].join("\n"));
    }),
  );

  server.registerTool(
    "task_list",
    {
      title: "Listar tarefas",
      description: "Tarefas com filtros; ready=true só as que podem começar. verbose inclui descrição e notas.",
      inputSchema: {
        status: z.enum(TASK_STATUSES).optional(),
        role: role.optional(),
        ready: z.boolean().default(false),
        verbose: z.boolean().default(false),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ status, role: r, ready, verbose }) => {
      let tasks = await store.listTasks({ status, role: r });
      if (ready) {
        const readyIds = new Set(ProjectStore.readyTasks(await store.load()).map((t) => t.id));
        tasks = tasks.filter((t) => readyIds.has(t.id));
      }
      if (verbose) return json(tasks);
      return text(tasks.length ? tasks.map(formatTaskLine).join("\n") : "(nenhuma tarefa)");
    }),
  );
}
