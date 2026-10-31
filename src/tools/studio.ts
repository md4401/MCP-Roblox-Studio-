import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { PROTOCOL_VERSION } from "../bridge/protocol.js";
import { SERVER_VERSION } from "../version.js";
import type { StudioBridge } from "../bridge/server.js";
import { loadHarness, wrapChecks } from "../harness.js";
import { json, safe, text } from "./util.js";

const PATH_HELP =
  'Caminho separado por "/" a partir do serviço, ex.: "Workspace/Map/Tree" ou "ServerScriptService/Combat". Use "game" para a raiz.';

const VALUE_HELP =
  "Mapa propriedade -> valor. Formatos: Vector3/Vector2 [x,y,(z)], Color3 [r,g,b] (0-1) ou \"#rrggbb\", " +
  "CFrame [x,y,z] ou 12 números, UDim2 [escalaX,offsetX,escalaY,offsetY], UDim [escala,offset], " +
  'Enum pelo nome ("Neon"), BrickColor pelo nome ("Bright red"), NumberRange [min,max], ' +
  'referência a Instance pelo caminho ("Workspace/Spawn"). Atributos: use a chave "@NomeDoAtributo". ' +
  'Tags do CollectionService: chave "$tags" com lista de strings.';

const properties = z.record(z.string(), z.any()).describe(VALUE_HELP);

const scriptType = z.enum(["Script", "LocalScript", "ModuleScript"]);

const buildNodeDescription =
  "Nó: { className, name?, properties?, source? (para scripts), children?: [nós...] }.";

export function registerStudioTools(server: McpServer, bridge: StudioBridge): void {
  const call = (type: string, params: Record<string, unknown> = {}, timeoutMs?: number) =>
    bridge.call(type, params, timeoutMs);

  server.registerTool(
    "studio_status",
    {
      title: "Estado da conexão com o Studio",
      description:
        "Mostra se o Roblox Studio está conectado, qual lugar está aberto e a versão do plugin. Chame primeiro se outras ferramentas studio_* falharem.",
      annotations: { readOnlyHint: true },
    },
    safe(async () => {
      const base = {
        bridgePort: bridge.port,
        bridgeError: bridge.startError,
        connected: bridge.isConnected(),
        session: bridge.session,
      };
      if (!base.connected) {
        return json({
          ...base,
          hint: "Abra o Roblox Studio, instale o plugin (npm run install-plugin) e clique em Conectar na aba Plugins.",
        });
      }
      const studio = await call("status", {}, 10_000).catch((e: Error) => ({ error: e.message }));
      const pluginProtocol = base.session?.protocolVersion;
      const pluginVersion = base.session?.pluginVersion;
      let warning: string | undefined;
      if (pluginProtocol !== PROTOCOL_VERSION) {
        warning = `O plugin usa o protocolo ${pluginProtocol ?? "?"} e o servidor o ${PROTOCOL_VERSION}. Atualize o plugin com npm run install-plugin e reinicie o Studio.`;
      } else if (pluginVersion && pluginVersion !== SERVER_VERSION) {
        warning = `O plugin está na versão ${pluginVersion} e o servidor na ${SERVER_VERSION}; ferramentas novas podem falhar. Atualize o plugin com npm run install-plugin e reinicie o Studio.`;
      }
      return json({ ...base, studio, warning });
    }),
  );

  server.registerTool(
    "studio_summarize_place",
    {
      title: "Resumo do lugar",
      description:
        "Visão geral do lugar aberto: quantidade de instâncias por serviço, lista de scripts (caminho, tipo, linhas) e principais pastas/modelos. Bom para entender um projeto existente.",
      annotations: { readOnlyHint: true },
    },
    safe(async () => json(await call("summarize_place", {}, 60_000))),
  );

  server.registerTool(
    "studio_get_tree",
    {
      title: "Ler árvore de instâncias",
      description: "Lista a hierarquia de instâncias (nome, classe, nº de filhos) a partir de um caminho.",
      inputSchema: {
        path: z.string().default("game").describe(PATH_HELP),
        depth: z.number().int().min(0).max(10).default(2),
        maxNodes: z.number().int().min(1).max(2000).default(300),
        classFilter: z.string().optional().describe("Se informado, retorna uma lista plana dos descendentes que são (IsA) esta classe, em vez da árvore."),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => json(await call("get_tree", args))),
  );

  server.registerTool(
    "studio_find",
    {
      title: "Procurar instâncias",
      description: "Procura descendentes por classe (IsA), trecho do nome, tag ou atributo.",
      inputSchema: {
        root: z.string().default("game").describe(PATH_HELP),
        className: z.string().optional(),
        nameContains: z.string().optional(),
        tag: z.string().optional(),
        attribute: z.string().optional().describe("Nome de atributo que a instância precisa ter."),
        limit: z.number().int().min(1).max(1000).default(100),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => json(await call("find", args))),
  );

  server.registerTool(
    "studio_get_properties",
    {
      title: "Ler propriedades",
      description:
        "Lê propriedades, atributos e tags de uma instância. Sem `properties`, retorna um conjunto comum para a classe.",
      inputSchema: {
        path: z.string().describe(PATH_HELP),
        properties: z.array(z.string()).optional(),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => json(await call("get_properties", args))),
  );

  server.registerTool(
    "studio_create_instance",
    {
      title: "Criar instância",
      description: "Cria uma instância (Part, Model, Folder, ScreenGui, etc.) com propriedades. Pode ser desfeito com Ctrl+Z.",
      inputSchema: {
        className: z.string(),
        parent: z.string().describe(PATH_HELP),
        name: z.string().optional(),
        properties: properties.optional(),
      },
    },
    safe(async (args) => json(await call("create_instance", args))),
  );

  server.registerTool(
    "studio_set_properties",
    {
      title: "Alterar propriedades",
      description: "Altera propriedades/atributos/tags de uma ou várias instâncias.",
      inputSchema: {
        paths: z.array(z.string()).min(1).describe("Uma ou mais instâncias. " + PATH_HELP),
        properties,
      },
    },
    safe(async (args) => json(await call("set_properties", args))),
  );

  server.registerTool(
    "studio_delete_instance",
    {
      title: "Apagar instâncias",
      description: "Apaga (Destroy) instâncias. Pode ser desfeito com Ctrl+Z.",
      inputSchema: { paths: z.array(z.string()).min(1).describe(PATH_HELP) },
      annotations: { destructiveHint: true },
    },
    safe(async (args) => json(await call("delete_instance", args))),
  );

  server.registerTool(
    "studio_move_instance",
    {
      title: "Mover/renomear instância",
      description: "Muda o Parent e/ou o nome de uma instância.",
      inputSchema: {
        path: z.string().describe(PATH_HELP),
        newParent: z.string().optional(),
        newName: z.string().optional(),
      },
    },
    safe(async (args) => json(await call("move_instance", args))),
  );

  server.registerTool(
    "studio_clone_instance",
    {
      title: "Clonar instância",
      description: "Clona uma instância (com descendentes), opcionalmente várias vezes, com deslocamento entre as cópias.",
      inputSchema: {
        path: z.string().describe(PATH_HELP),
        newParent: z.string().optional(),
        newName: z.string().optional(),
        count: z.number().int().min(1).max(200).default(1),
        offset: z
          .array(z.number())
          .length(3)
          .optional()
          .describe("Deslocamento [x,y,z] acumulado aplicado a cada cópia (Model via PivotTo, BasePart via CFrame)."),
      },
    },
    safe(async (args) => json(await call("clone_instance", args))),
  );

  server.registerTool(
    "studio_get_script_source",
    {
      title: "Ler código de script",
      description: "Retorna o código-fonte de um Script, LocalScript ou ModuleScript.",
      inputSchema: { path: z.string().describe(PATH_HELP) },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => {
      const r = (await call("get_script_source", args)) as { path: string; className: string; source: string };
      return text(`-- ${r.path} (${r.className})\n${r.source}`);
    }),
  );

  server.registerTool(
    "studio_set_script_source",
    {
      title: "Escrever script",
      description:
        "Define o código de um script. Se o caminho não existir, cria o script (tipo definido por scriptType) no pai indicado pelo caminho.",
      inputSchema: {
        path: z.string().describe(PATH_HELP + " O último segmento é o nome do script."),
        source: z.string(),
        scriptType: scriptType.default("Script").describe("Usado apenas ao criar."),
      },
    },
    safe(async (args) => json(await call("set_script_source", args))),
  );

  server.registerTool(
    "studio_edit_script",
    {
      title: "Editar trechos de um script",
      description:
        "Substitui trechos exatos de um script sem reenviar o arquivo inteiro (mais barato e não apaga o resto do código). " +
        "Cada `old` precisa aparecer exatamente uma vez (ou use replaceAll); copie o trecho com os mesmos espaços/tabs. " +
        "As edições são aplicadas em ordem e tudo vira uma única ação desfazível. Para criar um script novo, use studio_set_script_source.",
      inputSchema: {
        path: z.string().describe(PATH_HELP),
        edits: z
          .array(
            z.object({
              old: z.string().min(1).describe("Trecho atual, exatamente como está no script."),
              new: z.string().describe("Texto que substitui o trecho."),
              replaceAll: z.boolean().default(false).describe("Substitui todas as ocorrências."),
            }),
          )
          .min(1),
      },
    },
    safe(async (args) => json(await call("edit_script", args))),
  );

  server.registerTool(
    "studio_search_scripts",
    {
      title: "Buscar nos scripts",
      description:
        "Procura um texto em todos os scripts e devolve caminho, número da linha e a linha encontrada. " +
        "Use para achar onde uma função, RemoteEvent, atributo ou tag é usado antes de editar.",
      inputSchema: {
        pattern: z.string().min(1),
        root: z.string().default("game").describe(PATH_HELP),
        plain: z.boolean().default(true).describe("false = interpretar como padrão Lua (string.find)."),
        caseSensitive: z
          .boolean()
          .default(false)
          .describe("Só vale para busca literal (plain=true); padrões Lua são sempre sensíveis a maiúsculas."),
        maxResults: z.number().int().min(1).max(1000).default(100),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => json(await call("search_scripts", args, 60_000))),
  );

  server.registerTool(
    "studio_build",
    {
      title: "Construir hierarquia",
      description:
        "Operação de alto nível: cria uma hierarquia inteira (modelos, peças, GUIs, scripts e filhos) em uma única ação desfazível. " +
        "Ideal para montar mapas, NPCs, interfaces e sistemas de uma vez. " +
        buildNodeDescription,
      inputSchema: {
        parent: z.string().describe(PATH_HELP),
        nodes: z.array(z.record(z.string(), z.any())).min(1).describe(buildNodeDescription + " " + VALUE_HELP),
        replaceExisting: z
          .boolean()
          .default(false)
          .describe("Se true, apaga filhos de mesmo nome no pai antes de criar os nós do nível superior."),
      },
    },
    safe(async (args) => json(await call("build", args, 120_000))),
  );

  server.registerTool(
    "studio_run_luau",
    {
      title: "Executar Luau",
      description:
        "Executa código Luau no contexto do plugin (modo edição) e retorna o que foi impresso e os valores retornados. " +
        "Útil para operações em massa, geração procedural e inspeção. Mudanças podem ser desfeitas com Ctrl+Z.",
      inputSchema: {
        code: z.string(),
        timeoutSeconds: z.number().int().min(1).max(300).default(30),
      },
    },
    safe(async (args) =>
      json(await call("run_luau", { code: args.code }, args.timeoutSeconds * 1000 + 5_000)),
    ),
  );

  server.registerTool(
    "studio_get_output",
    {
      title: "Ler saída (Output)",
      description:
        "Lê as mensagens recentes da janela Output (print, warn, erros), inclusive durante simulação. Use sinceId para ler só as novas. " +
        "O campo `errors` traz os erros de script estruturados: mensagem, caminho do script, linha e stack.",
      inputSchema: {
        sinceId: z.number().int().min(0).default(0),
        maxEntries: z.number().int().min(1).max(1000).default(200),
        types: z
          .array(z.enum(["output", "info", "warning", "error"]))
          .optional()
          .describe("Filtra pelo tipo de mensagem."),
      },
      annotations: { readOnlyHint: true },
    },
    safe(async (args) => json(await call("get_output", args))),
  );

  server.registerTool(
    "studio_clear_output",
    {
      title: "Limpar buffer de saída",
      description: "Esvazia o buffer de mensagens guardado pelo plugin (não apaga a janela Output do Studio).",
    },
    safe(async () => json(await call("clear_output"))),
  );

  server.registerTool(
    "studio_start_simulation",
    {
      title: "Iniciar simulação",
      description:
        "Inicia a simulação do servidor (equivale a Run/F8: scripts rodam, sem jogador). Depois use studio_get_output para ver erros e studio_stop_simulation para parar.",
      inputSchema: {
        durationSeconds: z
          .number()
          .min(0)
          .max(120)
          .default(0)
          .describe("Se > 0, para automaticamente depois desse tempo e retorna a saída produzida."),
      },
    },
    safe(async (args) =>
      json(await call("start_simulation", args, (args.durationSeconds + 20) * 1000)),
    ),
  );

  server.registerTool(
    "studio_run_playtest",
    {
      title: "Playtest com jogador",
      description:
        "Roda um teste no modo Play (com jogador, personagem, LocalScripts e interface) e devolve os erros e o Output " +
        "do servidor E do cliente, mais o resultado das verificações. Diferente de studio_start_simulation (modo Run, " +
        "sem jogador). Verificações são corpos de função Luau que recebem `ctx`:\n" +
        "- servidor (serverChecks): ctx.player, ctx.character, ctx.humanoid, ctx.check(nome, condição, detalhe?), " +
        "ctx.find(caminho), ctx.teleport(alvo), ctx.moveTo(alvo, timeout?) -> bool, ctx.touch(peça|caminho), ctx.wait(s), ctx.log(...);\n" +
        "- cliente (clientChecks): ctx.player, ctx.gui (PlayerGui), ctx.findGui(nome), ctx.invoke(caminhoRemoteFunction, ...), " +
        "ctx.fire(caminhoRemoteEvent, ...), ctx.check, ctx.find, ctx.wait, ctx.log.\n" +
        "Alvos aceitam Vector3, {x,y,z}, uma peça/modelo ou um caminho. Exemplo de serverChecks: " +
        "'ctx.check(\"tem placar\", ctx.player:FindFirstChild(\"leaderstats\") ~= nil)'. " +
        "Exemplo de clientChecks: 'local r = ctx.invoke(\"ReplicatedStorage/Loja/Comprar\", \"espada\") ctx.check(\"compra responde\", r ~= nil, r and r.message)'. " +
        "Requer Studio recente (StudioTestService). Enquanto roda, o Studio fica em modo Play.",
      inputSchema: {
        durationSeconds: z
          .number()
          .min(2)
          .max(120)
          .default(10)
          .describe("Tempo total observando o jogo (as verificações rodam dentro desse tempo)."),
        serverChecks: z.string().optional().describe("Corpo Luau das verificações no servidor (usa ctx)."),
        clientChecks: z.string().optional().describe("Corpo Luau das verificações no cliente (usa ctx)."),
      },
    },
    safe(async ({ durationSeconds, serverChecks, clientChecks }) => {
      const timeoutSeconds = durationSeconds + 75;
      const result = await call(
        "run_playtest",
        {
          harness: loadHarness(),
          durationSeconds,
          timeoutSeconds,
          ...(serverChecks ? { serverChecks: wrapChecks(serverChecks) } : {}),
          ...(clientChecks ? { clientChecks: wrapChecks(clientChecks) } : {}),
        },
        (timeoutSeconds + 15) * 1000,
      );
      return json(result);
    }),
  );

  server.registerTool(
    "studio_stop_simulation",
    {
      title: "Parar simulação",
      description: "Para a simulação iniciada por studio_start_simulation e restaura o modo edição.",
    },
    safe(async () => json(await call("stop_simulation", {}, 20_000))),
  );

  server.registerTool(
    "studio_get_selection",
    {
      title: "Ler seleção",
      description: "Retorna as instâncias selecionadas pelo usuário no Studio.",
      annotations: { readOnlyHint: true },
    },
    safe(async () => json(await call("get_selection"))),
  );

  server.registerTool(
    "studio_set_selection",
    {
      title: "Selecionar instâncias",
      description: "Seleciona instâncias no Studio (útil para mostrar ao usuário o que foi criado).",
      inputSchema: { paths: z.array(z.string()).describe(PATH_HELP) },
    },
    safe(async (args) => json(await call("set_selection", args))),
  );
}
