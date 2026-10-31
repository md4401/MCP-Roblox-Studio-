import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  DOC_SECTIONS,
  DOC_TITLES,
  ProjectStore,
  ROLES,
  TASK_STATUSES,
  formatTaskLine,
} from "../project/store.js";
import { json, safe, text } from "./util.js";

const roleHelp =
  "Papel responsável: lead (coordenação), designer (Game Designer), world (Construtor de Mundos), " +
  "programmer (Programador), ui (Designer de Interface), tester (Testador), fixer (Especialista em Correções).";

const sectionHelp = DOC_SECTIONS.map((s) => `${s}: ${DOC_TITLES[s]}`).join("; ");

export function registerProjectTools(server: McpServer, store: ProjectStore): void {
  server.registerTool(
    "project_init",
    {
      title: "Iniciar projeto de jogo",
      description:
        "Cria a memória do projeto (.roblox-ai/) com nome, gênero e a ideia do jogo. Use no início de um jogo novo.",
      inputSchema: {
        name: z.string().min(1),
        genre: z.string().describe("Ex.: RPG, simulador, tycoon, obby, aventura, sobrevivência, competitivo."),
        pitch: z.string().describe("A ideia do jogo em linguagem natural, como o usuário descreveu."),
        overwrite: z.boolean().default(false),
      },
    },
    safe(async (args) => {
      const { data, archivedTo } = await store.init(args);
      const archived = archivedTo ? `O projeto anterior foi arquivado em ${archivedTo}.\n` : "";
      return text(
        `Projeto "${data.name}" criado em ${store.dir}.\n` +
          archived +
          "Próximos passos: detalhar o design com project_update_doc, quebrar o trabalho em tarefas com task_create e começar a construir.",
      );
    }),
  );

  server.registerTool(
    "project_get_context",
    {
      title: "Contexto do projeto",
      description:
        "Retorna a memória completa do projeto: ideia, documentos de design, decisões recentes e tarefas abertas. " +
        "Chame ao iniciar ou retomar o trabalho para lembrar do que já foi feito.",
      annotations: { readOnlyHint: true },
    },
    safe(async () => text(await store.getContext())),
  );

  server.registerTool(
    "project_read_doc",
    {
      title: "Ler documento do projeto",
      description: `Lê um documento completo do projeto. Seções: ${sectionHelp}.`,
      inputSchema: { section: z.enum(DOC_SECTIONS) },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ section }) => {
      await store.load();
      return text((await store.readDoc(section)) || "(vazio)");
    }),
  );

  server.registerTool(
    "project_update_doc",
    {
      title: "Atualizar documento do projeto",
      description: `Escreve (replace) ou acrescenta (append) Markdown a um documento do projeto. Seções: ${sectionHelp}.`,
      inputSchema: {
        section: z.enum(DOC_SECTIONS),
        content: z.string(),
        mode: z.enum(["replace", "append"]).default("append"),
      },
    },
    safe(async ({ section, content, mode }) => {
      const doc = await store.updateDoc(section, content, mode);
      return text(`Documento "${section}" atualizado (${doc.length} caracteres).`);
    }),
  );

  server.registerTool(
    "project_log_decision",
    {
      title: "Registrar decisão",
      description: "Registra uma decisão importante (arquitetura, design, escopo) e o motivo, para manter a coerência ao longo do projeto.",
      inputSchema: { title: z.string(), rationale: z.string() },
    },
    safe(async ({ title, rationale }) => json(await store.logDecision(title, rationale))),
  );

  server.registerTool(
    "task_create",
    {
      title: "Criar tarefa",
      description: "Adiciona uma tarefa ao quadro do projeto. " + roleHelp,
      inputSchema: {
        title: z.string(),
        description: z.string().default(""),
        role: z.enum(ROLES).describe(roleHelp),
        dependsOn: z.array(z.string()).default([]).describe('IDs de tarefas que precisam terminar antes, ex.: ["T-001"].'),
      },
    },
    safe(async (args) => json(await store.createTask(args))),
  );

  server.registerTool(
    "task_update",
    {
      title: "Atualizar tarefa",
      description: "Muda o status de uma tarefa e/ou adiciona uma nota de progresso (o que foi feito, problemas, próximos passos).",
      inputSchema: {
        id: z.string(),
        status: z.enum(TASK_STATUSES).optional(),
        note: z.string().optional(),
        title: z.string().optional(),
        description: z.string().optional(),
        role: z.enum(ROLES).optional(),
      },
    },
    safe(async ({ id, ...changes }) => {
      const { task, warnings } = await store.updateTask(id, changes);
      return json(warnings.length ? { task, warnings } : { task });
    }),
  );

  server.registerTool(
    "task_list",
    {
      title: "Listar tarefas",
      description: "Lista as tarefas do projeto, com filtros opcionais. `ready=true` mostra só as que podem começar agora.",
      inputSchema: {
        status: z.enum(TASK_STATUSES).optional(),
        role: z.enum(ROLES).optional(),
        ready: z.boolean().default(false),
        verbose: z.boolean().default(false).describe("Inclui descrição e todas as notas."),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async ({ status, role, ready, verbose }) => {
      let tasks = await store.listTasks({ status, role });
      if (ready) {
        const readyIds = new Set(ProjectStore.readyTasks(await store.load()).map((t) => t.id));
        tasks = tasks.filter((t) => readyIds.has(t.id));
      }
      if (verbose) return json(tasks);
      return text(tasks.length ? tasks.map(formatTaskLine).join("\n") : "(nenhuma tarefa)");
    }),
  );
}
