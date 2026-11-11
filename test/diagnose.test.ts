import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { analyzePlace, blank, blockEnd, formatFindings, overviewOf, stripComments, type Finding, type PlaceData, type ScriptSource } from "../src/diagnose.js";
import { loadKits, renderKit, type BuildNode } from "../src/kits.js";
import { ProjectStore } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { HELP_TOPICS } from "../src/tools/help.js";
import { FakePlugin } from "./fakePlugin.js";

const INDEX = [
  "ReplicatedStorage|ReplicatedStorage",
  "ReplicatedStorage/Remotes|Folder",
  "ReplicatedStorage/Remotes/Comprar|RemoteEvent",
  "ReplicatedStorage/Remotes/Pedir|RemoteFunction",
  "ReplicatedStorage/Remotes/Aviso|RemoteEvent",
  "ReplicatedStorage/Shared|Folder",
  "ReplicatedStorage/Shared/Config|ModuleScript",
  "ServerScriptService|ServerScriptService",
  "ServerScriptService/Loja|Folder",
  "ServerScriptService/Loja/LojaServer|Script",
  "ServerScriptService/Loja/Catalogo|ModuleScript",
  "StarterPlayer|StarterPlayer",
  "StarterPlayer/StarterPlayerScripts|StarterPlayerScripts",
  "Workspace|Workspace",
  "Lighting|Lighting",
];

const script = (path: string, className: string, source: string): ScriptSource => ({ path, className, source });
const place = (scripts: ScriptSource[], extra: Partial<PlaceData> = {}): PlaceData => ({ scripts, index: INDEX, ...extra });
const msgs = (f: Finding[], check?: string) => f.filter((x) => !check || x.check === check).map((x) => `${x.severity}: ${x.message}`);
const has = (f: Finding[], severity: string, text: string) => f.some((x) => x.severity === severity && x.message.includes(text));

describe("texto Luau", () => {
  it("apaga comentários e strings sem mexer nas posições", () => {
    const src = 'local a = "x -- y" -- comentário\n--[[ bloco\nwait() ]] local b = [[long\nstring]]\n';
    const noComments = stripComments(src);
    expect(noComments).toHaveLength(src.length);
    expect(noComments).toContain('"x -- y"');
    expect(noComments).not.toContain("comentário");
    expect(noComments).not.toContain("wait()");
    const blanked = blank(src);
    expect(blanked).toHaveLength(src.length);
    expect(blanked).not.toContain("x -- y");
    expect(blanked.split("\n")).toHaveLength(src.split("\n").length);
  });

  it("acha o fim do bloco certo, mesmo com if/for/while aninhados", () => {
    const src = 'local f = function()\n  if x then\n    for i = 1, 3 do\n      y()\n    end\n  elseif z then\n    w()\n  end\nend\nnext()';
    const start = src.indexOf("function");
    const end = blockEnd(src, start);
    expect(src.slice(end).trim()).toBe("next()");
  });
});

describe("referências", () => {
  it("WaitForChild que não existe vira erro no servidor (com sugestão), aviso no cliente", () => {
    const server = script("ServerScriptService/Loja/LojaServer", "Script", 'local RS = game:GetService("ReplicatedStorage")\nlocal r = RS:WaitForChild("Remotes"):WaitForChild("Compar")\n');
    const client = script("StarterPlayer/StarterPlayerScripts/Hud", "LocalScript", 'local RS = game:GetService("ReplicatedStorage")\nlocal r = RS:WaitForChild("Remotes"):WaitForChild("Avisos")\n');
    const f = analyzePlace(place([server, client]), { checks: ["referencias"] });
    const s = f.find((x) => x.script === server.path)!;
    expect(s.severity).toBe("erro");
    expect(s.line).toBe(2);
    expect(s.message).toContain('"Compar"');
    expect(s.fix).toContain("Comprar");
    expect(f.find((x) => x.script === client.path)!.severity).toBe("aviso");
  });

  it("acesso por ponto, variáveis intermediárias e script.Parent", () => {
    const src = [
      'local RS = game:GetService("ReplicatedStorage")',
      "local remotes = RS.Remotes",
      "local ok = remotes.Comprar",
      "local nope = remotes.Inexistente",
      "local cfg = require(script.Parent.Catalogo)",
      "local bad = require(script.Parent.Catalogo.Nada)",
      "local folder = require(RS.Remotes)",
    ].join("\n");
    const f = analyzePlace(place([script("ServerScriptService/Loja/LojaServer", "Script", src)]), { checks: ["referencias"] });
    expect(msgs(f).join("\n")).toContain('"Inexistente" não existe em ReplicatedStorage/Remotes');
    expect(has(f, "erro", 'require("ReplicatedStorage/Remotes"): é Folder, não ModuleScript')).toBe(true);
    expect(msgs(f).join("\n")).not.toContain("Comprar");
    expect(msgs(f).join("\n")).not.toContain('"Catalogo"');
  });

  it("FindFirstChild solto é opcional; encadeado vira aviso", () => {
    const src = 'local RS = game:GetService("ReplicatedStorage")\nlocal a = RS:FindFirstChild("Nada")\nlocal b = RS:FindFirstChild("Nada"):FindFirstChild("Outro")\n';
    const f = analyzePlace(place([script("ServerScriptService/Loja/LojaServer", "Script", src)]), { checks: ["referencias"] });
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("aviso");
    expect(f[0].line).toBe(3);
  });

  it("não acusa o que o próprio código cria, propriedades, eventos, Players nem código comentado", () => {
    const src = [
      'local RS = game:GetService("ReplicatedStorage")',
      'local pasta = Instance.new("Folder")',
      'pasta.Name = "Dinamico"',
      "pasta.Parent = RS",
      'local d = RS:WaitForChild("Dinamico")',
      'local lt = game:GetService("Lighting")',
      "lt.ClockTime = 12",
      "RS.Remotes.AttributeChanged:Connect(function() end)",
      'local p = game:GetService("Players").LocalPlayer:WaitForChild("PlayerGui")',
      '-- RS:WaitForChild("Fantasma")',
      'local texto = "RS:WaitForChild(\\"Outro\\")"',
      'local cam = workspace.CurrentCamera',
    ].join("\n");
    const f = analyzePlace(place([script("ServerScriptService/Loja/LojaServer", "Script", src)]), { checks: ["referencias"] });
    expect(msgs(f)).toEqual([]);
  });

  it("lista de instâncias cortada ou vazia pula a verificação", () => {
    const src = 'game:GetService("ReplicatedStorage"):WaitForChild("Nada")';
    const s = script("ServerScriptService/Loja/LojaServer", "Script", src);
    expect(analyzePlace(place([s], { indexTruncated: true }), { checks: ["referencias"] })).toEqual([]);
    expect(analyzePlace({ scripts: [s], index: [] }, { checks: ["referencias"] })).toEqual([]);
  });
});

describe("remotes", () => {
  const server = script(
    "ServerScriptService/Loja/LojaServer",
    "Script",
    ['local RS = game:GetService("ReplicatedStorage")', 'local comprar = RS.Remotes.Comprar', "comprar.OnServerEvent:Connect(function(player, item) end)", 'RS.Remotes.Aviso:FireClient(player, "oi")'].join("\n"),
  );

  it("cliente dispara sem ouvinte no servidor, ouvinte sem disparo e servidor sem ouvinte no cliente", () => {
    const client = script(
      "StarterPlayer/StarterPlayerScripts/Hud",
      "LocalScript",
      ['local RS = game:GetService("ReplicatedStorage")', 'RS.Remotes.Comprar:FireServer("espada")', 'RS.Remotes:WaitForChild("Pedir"):InvokeServer("x")'].join("\n"),
    );
    const f = analyzePlace(place([server, client]), { checks: ["remotes"] });
    expect(has(f, "erro", 'O cliente dispara "Pedir", mas nenhum script de servidor escuta')).toBe(true);
    expect(has(f, "aviso", 'O servidor dispara "Aviso" para o cliente, mas nenhum LocalScript escuta')).toBe(true);
    expect(msgs(f).join("\n")).not.toContain('"Comprar"');
  });

  it("remote que não existe e classe errada (FireServer em RemoteFunction)", () => {
    const client = script(
      "StarterPlayer/StarterPlayerScripts/Hud",
      "LocalScript",
      ['local RS = game:GetService("ReplicatedStorage")', 'RS.Remotes.Pedir:FireServer(1)', 'RS.Remotes.Fantasma:FireServer(1)'].join("\n"),
    );
    const handler = script("ServerScriptService/Loja/Pedidos", "Script", 'local r = game.ReplicatedStorage.Remotes.Pedir\nr.OnServerInvoke = function(player) return 1 end\ngame.ReplicatedStorage.Remotes.Fantasma.OnServerEvent:Connect(function() end)');
    const f = analyzePlace(place([client, handler]), { checks: ["remotes"] });
    expect(has(f, "erro", 'FireServer em "Pedir", que é RemoteFunction')).toBe(true);
    expect(has(f, "erro", 'remote "Fantasma"')).toBe(true);
  });

  it("entende pcall(remote.InvokeServer, remote, ...)", () => {
    const client = script("StarterPlayer/StarterPlayerScripts/Hud", "LocalScript", 'local pedir = game.ReplicatedStorage.Remotes.Pedir\nlocal ok = pcall(pedir.InvokeServer, pedir, 1)');
    const f = analyzePlace(place([client]), { checks: ["remotes"] });
    expect(has(f, "erro", 'O cliente dispara "Pedir"')).toBe(true);
  });
});

describe("segurança", () => {
  const wrap = (body: string) => script("ServerScriptService/Loja/LojaServer", "Script", `local R = game.ReplicatedStorage.Remotes.Comprar\nR.OnServerEvent:Connect(function(player, quantidade, item)\n${body}\nend)\n`);

  it("argumento do cliente sem validar vira aviso; validado não", () => {
    const sem = analyzePlace(place([wrap("print(quantidade, item)")]), { checks: ["seguranca"] });
    expect(has(sem, "aviso", '"quantidade" vem do cliente')).toBe(true);
    expect(has(sem, "aviso", '"item" vem do cliente')).toBe(true);
    const com = analyzePlace(place([wrap('if typeof(quantidade) ~= "number" or quantidade < 1 then return end\nif not Catalogo[item] then return end\nprint(quantidade, item)')]), { checks: ["seguranca"] });
    expect(com).toEqual([]);
  });

  it("valor do cliente aplicado direto em moeda, vida ou placar é erro", () => {
    const f = analyzePlace(place([wrap('local stat = player.leaderstats.Moedas\nstat.Value += quantidade\nif quantidade > 0 then end')]), { checks: ["seguranca"] });
    expect(has(f, "erro", 'o valor "quantidade" enviado pelo cliente é aplicado direto')).toBe(true);
    const dano = analyzePlace(place([wrap('player.Character.Humanoid:TakeDamage(quantidade)\nassert(type(quantidade) == "number")')]), { checks: ["seguranca"] });
    expect(has(dano, "erro", "aplicado direto")).toBe(true);
  });

  it("require(número), loadstring e getfenv são suspeitos", () => {
    const f = analyzePlace(place([script("ServerScriptService/Loja/LojaServer", "Script", "require(123456789)\nloadstring(x)()\n")]), { checks: ["seguranca"] });
    expect(f.filter((x) => x.severity === "aviso")).toHaveLength(2);
  });
});

describe("onde o script roda e qualidade", () => {
  it("scripts no lugar errado", () => {
    const f = analyzePlace(
      place([
        script("ServerScriptService/Loja/Hud", "LocalScript", "print(1)"),
        script("ReplicatedStorage/Shared/Logica", "Script", "print(1)"),
        script("ServerScriptService/Loja/Teclas", "Script", 'local UIS = game:GetService("UserInputService")\nprint(game.Players.LocalPlayer)'),
        script("StarterPlayer/StarterPlayerScripts/Dono", "LocalScript", 'local s = game:GetService("ServerStorage")'),
      ]),
      { checks: ["execucao"] },
    );
    const text = msgs(f).join("\n");
    expect(text).toContain("LocalScript em ServerScriptService não executa");
    expect(text).toContain("Script comum em ReplicatedStorage não executa");
    expect(text).toContain("Script de servidor usa API de cliente");
    expect(text).toContain("LocalScript usa API de servidor");
  });

  it("laço infinito sem espera, wait() antigo, DataStore sem pcall e Instance.new com pai", () => {
    const bad = script(
      "ServerScriptService/Loja/LojaServer",
      "Script",
      ["while true do", "  x += 1", "end", "wait(1)", "local v = store:GetAsync(key)", 'local p = Instance.new("Part", workspace)'].join("\n"),
    );
    const good = script(
      "ServerScriptService/Loja/Outro",
      "Script",
      ["while true do", "  task.wait(1)", "end", "local ok, v = pcall(function() return store:GetAsync(key) end)"].join("\n"),
    );
    const f = analyzePlace(place([bad, good]), { checks: ["qualidade"] });
    expect(has(f, "erro", "sem task.wait")).toBe(true);
    expect(f.filter((x) => x.severity === "erro" && x.script === good.path)).toHaveLength(0);
    expect(has(f, "aviso", "DataStore GetAsync sem pcall")).toBe(true);
    expect(f.filter((x) => x.script === good.path && x.severity !== "info")).toHaveLength(0);
    expect(msgs(f).join("\n")).toContain("wait() é antigo");
    expect(msgs(f).join("\n")).toContain("Instance.new com pai");
  });
});

describe("casos que o diagnóstico errava (handler com nome, validação fraca, laços, DataStore, ouvintes por laço)", () => {
  const RS = 'local RS = game:GetService("ReplicatedStorage")\n';
  const server = (source: string) => script("ServerScriptService/Loja/LojaServer", "Script", source);
  const client = (source: string) => script("StarterPlayer/StarterPlayerScripts/Cliente", "LocalScript", source);
  const problems = (f: Finding[]) => f.filter((x) => x.severity !== "info");

  it("acha o valor do cliente aplicado direto quando o handler é uma função com nome", () => {
    for (const declaration of ["local function aoComprar(player, quantidade)", "local aoComprar = function(player, quantidade)", "function aoComprar(player, quantidade)"]) {
      const f = analyzePlace(place([server(`${RS}${declaration}\n\tplayer.leaderstats.Moedas.Value += quantidade\nend\nRS.Remotes.Comprar.OnServerEvent:Connect(aoComprar)`)]), { checks: ["seguranca"] });
      expect(has(f, "erro", '"quantidade" enviado pelo cliente é aplicado direto'), declaration).toBe(true);
    }
    const invoke = analyzePlace(place([server(`${RS}local function pedir(player, valor)\n\tplayer:SetAttribute("Vida", valor)\nend\nRS.Remotes.Pedir.OnServerInvoke = pedir`)]), { checks: ["seguranca"] });
    expect(has(invoke, "erro", '"valor" enviado pelo cliente é aplicado direto')).toBe(true);
  });

  it('"if x then" não conta como validação, e o valor repassado por uma variável continua sendo do cliente', () => {
    const f = analyzePlace(
      place([server(`${RS}RS.Remotes.Comprar.OnServerEvent:Connect(function(player, quantidade)\n\tif quantidade then\n\t\tlocal n = tonumber(quantidade)\n\t\tplayer.leaderstats.Moedas.Value += n\n\tend\nend)`)]),
      { checks: ["seguranca"] },
    );
    expect(has(f, "erro", "aplicado direto")).toBe(true); // tonumber converte, mas não limita
    const plain = analyzePlace(
      place([server(`${RS}RS.Remotes.Comprar.OnServerEvent:Connect(function(player, quantidade)\n\tif quantidade then\n\t\tlocal n = quantidade\n\t\tplayer.leaderstats.Moedas.Value += n\n\tend\nend)`)]),
      { checks: ["seguranca"] },
    );
    expect(has(plain, "erro", "aplicado direto")).toBe(true);
    expect(has(plain, "aviso", "usado sem validar")).toBe(true);
  });

  it("não acusa o valor limitado nem o preço consultado numa tabela pelo argumento", () => {
    const limited = `${RS}RS.Remotes.Comprar.OnServerEvent:Connect(function(player, quantidade)\n\tif typeof(quantidade) ~= "number" then return end\n\tquantidade = math.clamp(quantidade, 1, 10)\n\tplayer.leaderstats.Moedas.Value += quantidade\nend)`;
    const lookup = `${RS}local Precos = { espada = 10 }\nRS.Remotes.Comprar.OnServerEvent:Connect(function(player, item)\n\tlocal preco = Precos[item]\n\tif not preco then return end\n\tplayer.leaderstats.Moedas.Value -= preco\nend)`;
    for (const source of [limited, lookup]) expect(problems(analyzePlace(place([server(source)]), { checks: ["seguranca"] }))).toEqual([]);
  });

  it("servidor que liga os remotes por laço ou parâmetro não vira erro de 'ninguém escuta'", () => {
    const loop = `${RS}local handlers = { Comprar = function(player, item) end }\nfor _, remote in RS.Remotes:GetChildren() do\n\tremote.OnServerEvent:Connect(function(player, ...)\n\t\thandlers[remote.Name](player, ...)\n\tend)\nend`;
    const f = analyzePlace(place([server(loop), client(`${RS}RS.Remotes.Comprar:FireServer("espada")`)]), { checks: ["remotes"] });
    expect(problems(f)).toEqual([]);
    expect(has(f, "info", "ouvintes ligados por variável")).toBe(true);
    // Um envio genérico (função que recebe o remote) também não é "remote que não existe".
    const wrapper = analyzePlace(place([client(`local function enviar(remote, ...)\n\tremote:FireServer(...)\nend`)]), { checks: ["remotes"] });
    expect(problems(wrapper)).toEqual([]);
    // Sem nada dinâmico, o erro continua.
    const plain = analyzePlace(place([client(`${RS}RS.Remotes.Comprar:FireServer("espada")`)]), { checks: ["remotes"] });
    expect(has(plain, "erro", "nenhum script de servidor escuta")).toBe(true);
  });

  it("laços: break e return não são travamento; espera ocupada e repeat until false são", () => {
    const fine = [
      "while true do\n\tlocal item = table.remove(fila)\n\tif not item then\n\t\tbreak\n\tend\n\tprint(item)\nend",
      "while true do\n\tevento.Event:Wait()\nend",
      "while i < 10 do\n\ti += 1\nend",
      "repeat\n\ttask.wait()\nuntil false",
      "repeat\n\ti += 1\nuntil i > 10",
      "while not carregou() do end",
      "while true do\n\tlocal dados = store:GetAsync(chave)\nend",
    ];
    for (const source of fine) expect(problems(analyzePlace(place([server(source)]), { checks: ["qualidade"] })).filter((x) => !x.message.includes("DataStore")), source).toEqual([]);
    const stuck: [string, string][] = [
      ["while true do\n\tcontador += 1\nend", '"while true do" sem task.wait'],
      ["while (true) do\n\tcontador += 1\nend", '"while true do" sem task.wait'],
      ["local pronto = false\nwhile not pronto do end", "espera ocupada"],
      ["repeat\n\tcontador += 1\nuntil false", '"repeat ... until false" sem task.wait'],
      ["repeat until pronto", "espera ocupada"],
    ];
    for (const [source, message] of stuck) expect(has(analyzePlace(place([server(source)]), { checks: ["qualidade"] }), "erro", message), source).toBe(true);
  });

  it("DataStore: só conta a proteção de verdade (pcall ou ajudante de tentativas em volta), não uma palavra parecida por perto", () => {
    const head = 'local store = game:GetService("DataStoreService"):GetDataStore("x")\n';
    const unprotected = [
      "local function retrieveData(player)\n\treturn store:GetAsync(player.UserId)\nend",
      "local ok = pcall(print, 1)\nstore:SetAsync(chave, valor)",
      "task.spawn(function()\n\tstore:UpdateAsync(chave, function(v) return v end)\nend)",
    ];
    for (const source of unprotected) expect(has(analyzePlace(place([server(head + source)]), { checks: ["qualidade"] }), "aviso", "sem pcall"), source).toBe(true);
    const guarded = [
      "local ok, dados = pcall(function()\n\treturn store:GetAsync(chave)\nend)",
      "local function ler(chave)\n\treturn store:GetAsync(chave)\nend\nlocal ok, dados = pcall(ler, chave)",
      "local function ler(chave)\n\treturn store:GetAsync(chave)\nend\nlocal ok = pcall(function()\n\tdados = ler(chave)\nend)",
      "local ok = withRetries(function()\n\tstore:UpdateAsync(chave, function(v)\n\t\treturn v\n\tend)\nend)",
      "xpcall(function()\n\tstore:SetAsync(chave, valor)\nend, warn)",
    ];
    for (const source of guarded) expect(problems(analyzePlace(place([server(head + source)]), { checks: ["qualidade"] })), source).toEqual([]);
  });
});

describe("filtros e saída", () => {
  const a = script("ServerScriptService/Loja/LojaServer", "Script", 'game.ReplicatedStorage:WaitForChild("Nada1")');
  const b = script("ServerScriptService/Outro/Outro", "Script", 'game.ReplicatedStorage:WaitForChild("Nada2")');

  it("scope filtra os achados e checks escolhe as verificações", () => {
    expect(analyzePlace(place([a, b]), { scope: "ServerScriptService/Loja" }).map((f) => f.script)).toEqual([a.path]);
    expect(analyzePlace(place([a, b]), { checks: ["remotes"] })).toEqual([]);
  });

  it("o texto mostra contagem, ícone, script:linha e correção, e limita a lista", () => {
    const many = Array.from({ length: 5 }, (_, i) => script(`ServerScriptService/Loja/S${i}`, "Script", `game.ReplicatedStorage:WaitForChild("Nada${i}")`));
    const f = analyzePlace(place(many), { checks: ["referencias"] });
    const out = formatFindings(f, { scripts: 5, instances: INDEX.length, limit: 3 });
    expect(out).toContain("5 erro(s)");
    expect(out).toContain("✗ [referencias] ServerScriptService/Loja/S0:1");
    expect(out).toContain("→ Crie");
    expect(out).toContain("… e mais 2");
    expect(formatFindings([], { scripts: 1, instances: 1 })).toContain("Nenhum problema");
  });
});

describe("visão geral de um script", () => {
  it("resume serviços, funções, eventos, remotes, tags e atributos", () => {
    const src = [
      'local Players = game:GetService("Players")',
      'local CollectionService = game:GetService("CollectionService")',
      'local Config = require(script.Parent.Config)',
      "local function dar(player, n)",
      '  player:SetAttribute("Moedas", n)',
      "end",
      "function Modulo.somar(a, b) return a + b end",
      'for _, p in CollectionService:GetTagged("Coletavel") do',
      "  p.Touched:Connect(function() end)",
      "end",
      'game.ReplicatedStorage.Remotes.Comprar.OnServerEvent:Connect(function(player, item) end)',
      "Config.PRECO = 10 --@option preço",
    ].join("\n");
    const s = script("ServerScriptService/Loja/LojaServer", "Script", src);
    const out = overviewOf(s, place([s]));
    expect(out).toContain("Serviços: Players, CollectionService");
    expect(out).toContain("require");
    expect(out).toContain("dar(player, n) — linha 4");
    expect(out).toContain("Modulo.somar(a, b)");
    expect(out).toContain("Touched");
    expect(out).toContain("escuta Comprar");
    expect(out).toContain("Tags: Coletavel");
    expect(out).toContain("Atributos: Moedas");
    expect(out).toContain("PRECO = 10");
  });
});

describe("auto-teste: os kits do projeto passam limpos", () => {
  function kitsPlace(): PlaceData {
    const index = ["Workspace|Workspace", "ReplicatedStorage|ReplicatedStorage", "ServerScriptService|ServerScriptService", "StarterPlayer|StarterPlayer", "StarterPlayer/StarterPlayerScripts|StarterPlayerScripts", "StarterGui|StarterGui", "StarterPack|StarterPack", "ServerStorage|ServerStorage", "Lighting|Lighting", "SoundService|SoundService"];
    const scripts: ScriptSource[] = [];
    const walk = (parent: string, nodes: BuildNode[]) => {
      for (const n of nodes) {
        const path = `${parent}/${n.name ?? n.className}`;
        index.push(`${path}|${n.className}`);
        if (n.source !== undefined) scripts.push({ path, className: n.className, source: n.source });
        if (n.children) walk(path, n.children);
      }
    };
    for (const kit of loadKits().values()) for (const t of renderKit(kit)) walk(t.parent, t.nodes);
    return { scripts, index };
  }

  it("nenhum erro nem aviso nos scripts de todos os kits instalados juntos", () => {
    const data = kitsPlace();
    expect(data.scripts.length).toBeGreaterThan(60);
    const f = analyzePlace(data).filter((x) => x.severity !== "info");
    expect(msgs(f)).toEqual([]);
  });

  it("e um erro plantado em um kit é achado", () => {
    const data = kitsPlace();
    const target = data.scripts.find((s) => s.path.endsWith("LojaServer"))!;
    target.source += '\nlocal quebrado = game:GetService("ReplicatedStorage"):WaitForChild("Loja"):WaitForChild("Comprarr")\n';
    const f = analyzePlace(data, { scope: target.path });
    expect(has(f, "erro", 'WaitForChild("Comprarr")')).toBe(true);
    expect(f.find((x) => x.message.includes("Comprarr"))!.fix).toContain("Comprar");
  });
});

describe("studio_diagnose (ferramenta)", () => {
  let dir: string;
  let bridge: StudioBridge;
  let client: Client;
  let plugin: FakePlugin | null = null;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ragb-diag-"));
    bridge = new StudioBridge({ port: 0, pollTimeoutMs: 300, defaultCallTimeoutMs: 3000 });
    await bridge.start();
    const server = createMcpServer(bridge, new ProjectStore(dir));
    const [x, y] = InMemoryTransport.createLinkedPair();
    await server.connect(y);
    client = new Client({ name: "teste", version: "0" });
    await client.connect(x);
    plugin = new FakePlugin(`http://127.0.0.1:${bridge.port}`, {
      list_scripts: () => ({
        scripts: [
          { path: "ServerScriptService/Loja/LojaServer", className: "Script", source: 'game.ReplicatedStorage.Remotes.Comprar.OnServerEvent:Connect(function(player, q) player.leaderstats.Moedas.Value += q end)\nlocal x = game.ReplicatedStorage:WaitForChild("Falta")' },
          { path: "StarterPlayer/StarterPlayerScripts/Hud", className: "LocalScript", source: 'game.ReplicatedStorage.Remotes.Comprar:FireServer(5)' },
        ],
      }),
      place_index: () => ({ entries: INDEX, truncated: false }),
    });
    await plugin.hello();
    plugin.start();
  });

  afterEach(async () => {
    await plugin?.stop();
    await client.close();
    await bridge.stop();
    await rm(dir, { recursive: true, force: true });
  });

  const run = async (args: Record<string, unknown>) => {
    const r = await client.callTool({ name: "studio_diagnose", arguments: args });
    return { isError: r.isError === true, text: (r.content as { text: string }[]).map((c) => c.text).join("\n") };
  };

  it("check devolve os achados com script, linha e correção", async () => {
    const r = await run({});
    expect(r.isError).toBe(false);
    expect(r.text).toContain("2 script(s)");
    expect(r.text).toContain('WaitForChild("Falta")');
    expect(r.text).toContain("aplicado direto");
    const only = await run({ checks: ["remotes"] });
    expect(only.text).not.toContain("WaitForChild");
    const scoped = await run({ scope: "StarterPlayer" });
    expect(scoped.text).not.toContain("LojaServer");
  });

  it("overview resume um script e erra com clareza se não existe", async () => {
    const r = await run({ action: "overview", script: "ServerScriptService/Loja/LojaServer" });
    expect(r.text).toContain("Script, 2 linhas");
    expect(r.text).toContain("escuta Comprar");
    expect((await run({ action: "overview" })).text).toContain("script");
    const missing = await run({ action: "overview", script: "ServerScriptService/Loja/LojaServe" });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain("não encontrado");
  });
});

describe("plugin e ajuda", () => {
  it("o plugin tem place_index e a ajuda existe", () => {
    const plugin = readFileSync(join(import.meta.dirname, "..", "plugin", "RobloxAIGameBuilder.server.luau"), "utf8");
    expect(plugin).toContain("handlers.place_index = function");
    expect(HELP_TOPICS.diagnostico).toContain("studio_diagnose");
  });
});
