import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { StudioLink } from "../bridge/link.js";
import { GameRegistry, hasProject, projectNotes, syncSessionIdentity } from "../project/registry.js";
import { DOC_SECTIONS, ProjectStore, ROLES, TASK_STATUSES, formatTaskLine } from "../project/store.js";
import { json, safe, text } from "./util.js";

// Papéis: lead, designer, world (mundos), programmer, ui, tester, fixer (correções).
const role = z.enum(ROLES);
const section = z.enum(DOC_SECTIONS);

export function registerProjectTools(server: McpServer, store: ProjectStore, bridge?: StudioLink): void {
  /** Marca o jogo atual como aberto agora na lista global (sem travar a ferramenta se falhar). */
  const touch = async () => {
    const data = await store.tryLoad().catch(() => null);
    if (!data) return;
    const place = data.studio ? { placeId: data.studio.placeId, gameId: data.studio.gameId, placeName: data.studio.placeName } : undefined;
    await new GameRegistry().upsert({ dir: store.root, name: data.name, genre: data.genre, place }).catch(() => undefined);
  };
  const identity = async () => {
    if (bridge) await syncSessionIdentity(store, bridge).catch(() => undefined);
  };

  server.registerTool(
    "project_init",
    {
      title: "Iniciar projeto",
      description: "Cria a memória do projeto (.roblox-ai/) com nome, gênero e ideia.",
      inputSchema: { name: z.string().min(1), genre: z.string(), pitch: z.string(), overwrite: z.boolean().default(false) },
    },
    safe(async (args) => {
      const { data, archivedTo } = await store.init(args);
      await touch();
      await identity();
      return text(`Projeto "${data.name}" criado em ${store.root}.${archivedTo ? ` Anterior arquivado em ${archivedTo}.` : ""}`);
    }),
  );

  server.registerTool(
    "project_get_context",
    {
      title: "Contexto do projeto",
      description:
        "Memória do projeto: ideia, documentos, decisões e tarefas abertas. Filtre com sections e role para ler só o necessário.",
      inputSchema: {
        sections: z.array(section).optional(),
        role: role.optional(),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => {
      // Sem projeto aqui, mas o lugar aberto no Studio é de um projeto conhecido: diz qual, em vez de só "nenhum projeto".
      const window = bridge ? (await bridge.status().catch(() => undefined))?.window : undefined;
      if (!(await store.exists())) {
        const hint = bridge ? await projectNotes(store, bridge, window).catch(() => undefined) : undefined;
        if (hint) throw new Error(hint);
      }
      const context = await store.getContext(args);
      await touch();
      const note = bridge ? await projectNotes(store, bridge, window).catch(() => undefined) : undefined;
      return text(note ? `${note}\n\n${context}` : context);
    }),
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
        dependsOn: z.array(z.string()).default([]),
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

  server.registerTool(
    "project_games",
    {
      title: "Seus jogos",
      description:
        'Seus jogos (projetos) em todas as pastas. list: pasta, lugar do Studio ligado e última abertura. open: troca o projeto desta sessão (project: nome ou pasta) sem reabrir o Claude. link: liga o projeto ao lugar aberto no Studio (com várias janelas, a sessão usa a dele); unlink desfaz.',
      inputSchema: {
        action: z.enum(["list", "open", "link", "unlink"]),
        project: z.string().max(400).optional().describe("open: nome do jogo (como na lista) ou caminho da pasta"),
      },
    },
    safe(async ({ action, project }) => {
      const registry = new GameRegistry();
      if (action === "list") {
        await touch();
        const games = await registry.list();
        if (!games.length) return text("Nenhum jogo na lista ainda: crie um com project_init (ou project_from_template).");
        const lines = games.map((g) => {
          const here = resolve(g.dir) === store.root ? " ← esta sessão" : "";
          const place = g.place ? ` · lugar "${g.place.placeName ?? "?"}"${g.place.placeId ? ` (placeId ${g.place.placeId})` : ""}` : " · sem lugar ligado";
          const missing = hasProject(g.dir) ? "" : " · (pasta sem projeto: apagada ou movida?)";
          return `- ${g.name}${g.genre ? ` (${g.genre})` : ""} — ${g.dir}${place} · aberto em ${g.lastOpenedAt.slice(0, 16).replace("T", " ")}${missing}${here}`;
        });
        return text(["Seus jogos (mais recente primeiro):", ...lines].join("\n"));
      }
      if (action === "open") {
        if (!project) throw new Error("informe project: o nome do jogo (project_games list) ou o caminho da pasta");
        const found = await registry.find(project);
        const dir = found?.dir ?? resolve(project);
        if (!existsSync(dir) || !statSync(dir).isDirectory()) {
          throw new Error(`não achei o jogo "${project}" na lista nem uma pasta com esse caminho (veja project_games list)`);
        }
        store.setRoot(dir);
        await touch();
        await identity();
        const data = await store.tryLoad().catch(() => null);
        return text(
          data
            ? `Esta sessão agora usa o jogo "${data.name}" em ${store.root}: memória, prints, testes salvos, referências e studio-src passam a ser desta pasta. Leia o contexto com project_get_context.`
            : `Esta sessão agora usa a pasta ${store.root}, que ainda não tem projeto: crie com project_init.`,
        );
      }
      const data = await store.load();
      if (action === "unlink") {
        await store.linkStudio(null);
        await registry.upsert({ dir: store.root, name: data.name, genre: data.genre, place: null }).catch(() => undefined);
        await identity();
        return text(`O projeto "${data.name}" não está mais ligado a um lugar do Studio.`);
      }
      // link
      if (!bridge) throw new Error("sem ponte com o Studio nesta sessão");
      const st = await bridge.status();
      if (!st.window) throw new Error(`não sei qual janela do Studio ligar: ${st.windowProblem ?? "nenhuma conectada"}`);
      const place = {
        ...(st.window.placeId ? { placeId: st.window.placeId } : {}),
        ...(st.window.gameId ? { gameId: st.window.gameId } : {}),
        ...(st.window.placeName ? { placeName: st.window.placeName } : {}),
      };
      await store.linkStudio(place);
      await registry.upsert({ dir: store.root, name: data.name, genre: data.genre, place }).catch(() => undefined);
      await identity();
      const unpublished = !st.window.placeId;
      return text(
        `Projeto "${data.name}" ligado ao lugar "${st.window.placeName ?? "?"}"${st.window.placeId ? ` (placeId ${st.window.placeId})` : ""}.` +
          (unpublished ? " O lugar não é publicado: a ligação é pelo nome do arquivo; não renomeie, ou publique para ligar pelo placeId." : ""),
      );
    }),
  );
}
