--[[
	Casos que EXECUTAM o código real dos kits sobre o mock (test/luau/roblox.luau).
	`Mock` e `KITS` (kit -> alvos de instalação com as fontes) são definidos antes deste trecho por test/luau.test.ts.
	Saída: uma linha "ok <nome>" ou "falhou <nome>: <motivo>" por caso e, no fim, "RESULTADO <ok> <falhas>".
]]

local function install(...: string): { { parent: string, nodes: { any } } }
	local targets = {}
	for _, name in { ... } do
		for _, target in KITS[name] do
			table.insert(targets, target)
		end
	end
	return targets
end

local function check(condition: any, message: string)
	if not condition then
		error(message, 2)
	end
end

local cases: { { name: string, fn: () -> () } } = {}
local function case(name: string, fn: () -> ())
	table.insert(cases, { name = name, fn = fn })
end

local function waitUntil(fn: () -> boolean, seconds: number): boolean
	local deadline = Mock.now() + seconds
	while not fn() do
		if Mock.now() >= deadline then
			return false
		end
		Mock.task.wait(0.1)
	end
	return true
end

-- ------------------------------------------------------------------ dados
case("dados: o fechamento do servidor espera o salvamento de quem acabou de sair", function()
	local ds = Mock.newDataStoreService()
	local server = Mock.newServer(ds, install("dados"))
	local PlayerData = server.require("ServerScriptService/Dados/PlayerData")
	PlayerData.Start()
	local player = server.addPlayer("Ana", 1)
	check(PlayerData.WaitForData(player, 10), "dados não carregaram")
	PlayerData.Set(player, "Coins", 50)
	ds.latency = 3 -- DataStore lento: o salvamento da saída ainda está em andamento quando o servidor fecha
	server.close()
	local saved = ds:GetDataStore("DadosJogadores_v1").data["jogador_1"]
	check(saved and saved.Coins == 50, "o servidor fechou antes de salvar as moedas")
end)

case("dados: salvamentos seguidos do mesmo jogador não se atropelam (vale o último)", function()
	local ds = Mock.newDataStoreService()
	local server = Mock.newServer(ds, install("dados"))
	local PlayerData = server.require("ServerScriptService/Dados/PlayerData")
	PlayerData.Start()
	local player = server.addPlayer("Bia", 2)
	check(PlayerData.WaitForData(player, 10), "dados não carregaram")
	ds.latency = 2
	PlayerData.Set(player, "Coins", 10)
	Mock.task.wait(61) -- autosave começa (lento)
	PlayerData.Set(player, "Coins", 20) -- muda durante o autosave
	server.close()
	local saved = ds:GetDataStore("DadosJogadores_v1").data["jogador_2"]
	check(saved and saved.Coins == 20, ("salvou %s em vez de 20"):format(tostring(saved and saved.Coins)))
end)

case("dados: bloqueio de sessão — o servidor novo espera o antigo liberar e vê os dados dele", function()
	local ds = Mock.newDataStoreService()
	local a = Mock.newServer(ds, install("dados"), "servidor-a")
	local b = Mock.newServer(ds, install("dados"), "servidor-b")
	local dataA = a.require("ServerScriptService/Dados/PlayerData")
	local dataB = b.require("ServerScriptService/Dados/PlayerData")
	dataA.Start()
	dataB.Start()
	local inA = a.addPlayer("Caio", 3)
	check(dataA.WaitForData(inA, 10), "A não carregou")
	dataA.Set(inA, "Coins", 77)
	-- O jogador troca de servidor: entra no B enquanto o A ainda não salvou nem liberou.
	local inB = b.addPlayer("Caio", 3)
	Mock.task.wait(3)
	check(not dataB.IsLoaded(inB), "B carregou com o A ainda segurando os dados")
	a.removePlayer(inA) -- A salva (77) e libera
	check(dataB.WaitForData(inB, 15), "B não carregou depois de o A liberar")
	check(dataB.Get(inB, "Coins") == 77, ("B viu %s moedas em vez de 77"):format(tostring(dataB.Get(inB, "Coins"))))
	check(dataB.Get(inB, "__sessao") == nil, "a chave do bloqueio apareceu no Get")
end)

case("dados: bloqueio velho (servidor que caiu) é assumido sem esperar", function()
	local ds = Mock.newDataStoreService()
	ds:GetDataStore("DadosJogadores_v1").data["jogador_4"] =
		{ Coins = 5, __sessao = { id = "servidor-que-caiu", t = Mock.os.time() - 10000 } }
	local server = Mock.newServer(ds, install("dados"), "servidor-c")
	local PlayerData = server.require("ServerScriptService/Dados/PlayerData")
	PlayerData.Start()
	local started = Mock.now()
	local player = server.addPlayer("Davi", 4)
	check(PlayerData.WaitForData(player, 10), "não carregou")
	check(Mock.now() - started < 5, "esperou um bloqueio velho")
	check(PlayerData.Get(player, "Coins") == 5, "perdeu os dados antigos")
	check(not pcall(PlayerData.Set, player, "__sessao", {}), "Set aceitou a chave reservada")
end)

case("dados: quem sai durante o carregamento não deixa o bloqueio preso para o próximo servidor", function()
	local ds = Mock.newDataStoreService()
	local key = "jogador_9"
	ds:GetDataStore("DadosJogadores_v1").data[key] = { Coins = 12 }
	local a = Mock.newServer(ds, install("dados"), "servidor-a")
	local b = Mock.newServer(ds, install("dados"), "servidor-b")
	local dataA = a.require("ServerScriptService/Dados/PlayerData")
	local dataB = b.require("ServerScriptService/Dados/PlayerData")
	dataA.Start()
	dataB.Start()
	ds.latency = 2 -- DataStore lento: o jogador desiste antes de os dados chegarem
	local inA = a.addPlayer("Eva", 9)
	Mock.task.wait(0.5)
	a.removePlayer(inA)
	Mock.task.wait(6) -- a leitura termina (grava o bloqueio) e o servidor A o solta em seguida
	ds.latency = 0
	local stored = ds:GetDataStore("DadosJogadores_v1").data[key]
	check(stored ~= nil and stored.__sessao == nil, "o bloqueio do servidor A ficou preso nos dados")
	check(stored.Coins == 12, "os dados mudaram só por carregar e sair")
	local started = Mock.now()
	local inB = b.addPlayer("Eva", 9)
	check(dataB.WaitForData(inB, 30), "B não carregou")
	check(Mock.now() - started < 5, ("B esperou %d s por um bloqueio que ninguém usava"):format(Mock.now() - started))
	check(dataB.Get(inB, "Coins") == 12, "B não viu os dados")
end)

case("dados: sair e voltar ao mesmo servidor durante o carregamento não solta o bloqueio da sessão nova", function()
	local ds = Mock.newDataStoreService()
	local key = "jogador_10"
	local server = Mock.newServer(ds, install("dados"), "servidor-a")
	local PlayerData = server.require("ServerScriptService/Dados/PlayerData")
	PlayerData.Start()
	ds.latency = 2
	local first = server.addPlayer("Fabi", 10)
	Mock.task.wait(0.5)
	server.removePlayer(first)
	local second = server.addPlayer("Fabi", 10) -- voltou antes de o primeiro carregamento terminar
	check(PlayerData.WaitForData(second, 30), "a segunda entrada não carregou")
	Mock.task.wait(6)
	ds.latency = 0
	local stored = ds:GetDataStore("DadosJogadores_v1").data[key]
	check(
		stored ~= nil and stored.__sessao ~= nil and stored.__sessao.id == "servidor-a",
		"a sessão nova ficou sem o bloqueio"
	)
end)

case("dados: falha ao ler não deixa salvar dados vazios por cima", function()
	local ds = Mock.newDataStoreService()
	ds:GetDataStore("DadosJogadores_v1").data["jogador_5"] = { Coins = 999 }
	ds.failNext = 10 -- todas as tentativas de leitura falham
	local server = Mock.newServer(ds, install("dados"))
	local PlayerData = server.require("ServerScriptService/Dados/PlayerData")
	PlayerData.Start()
	local player = server.addPlayer("Eva", 5)
	PlayerData.WaitForData(player, 30)
	ds.failNext = 0
	if PlayerData.IsLoaded(player) then
		PlayerData.Set(player, "Coins", 1)
	end
	server.close()
	local saved = ds:GetDataStore("DadosJogadores_v1").data["jogador_5"]
	check(saved.Coins == 999, "dados bons foram sobrescritos depois de uma falha de leitura")
end)

-- ------------------------------------------------------------------ moedas
case("moedas: Add, Spend e AddBoosted com multiplicadores", function()
	local ds = Mock.newDataStoreService()
	local server = Mock.newServer(ds, install("dados", "moedas"))
	local PlayerData = server.require("ServerScriptService/Dados/PlayerData")
	local Currency = server.require("ServerScriptService/Moedas/Currency")
	PlayerData.Start()
	local player = server.addPlayer("Fábio", 6)
	check(PlayerData.WaitForData(player, 10), "não carregou")
	check(Currency.Add(player, 10) == 10, "Add")
	check(Currency.Spend(player, 4) == true and Currency.Get(player) == 6, "Spend")
	check(Currency.Spend(player, 100) == false and Currency.Get(player) == 6, "Spend sem saldo mudou o saldo")
	Currency.RegisterMultiplier(function()
		return 1.5
	end)
	Currency.RegisterMultiplier(function()
		return 0 / 0 -- inválido: ignorado
	end)
	check(Currency.AddBoosted(player, 10) == 15, "AddBoosted 10 × 1.5")
	check(Currency.Get(player) == 21, "saldo final")
	check(not pcall(Currency.Add, player, -5), "Add aceitou negativo")
	check(not pcall(Currency.Add, player, 1.5), "Add aceitou fração")
end)

-- ------------------------------------------------------------------ niveis
case("niveis: XP por nível igual à fórmula original e GetLevel nos limites", function()
	local ds = Mock.newDataStoreService()
	local server = Mock.newServer(ds, install("dados", "niveis"))
	local PlayerData = server.require("ServerScriptService/Dados/PlayerData")
	local Levels = server.require("ServerScriptService/Niveis/Levels")
	local Config = server.require("ServerScriptService/Niveis/Config")
	PlayerData.Start()
	local function reference(level: number): number
		local total = 0
		for current = 1, math.max(1, level) - 1 do
			total += math.floor(Config.XP_BASE * Config.GROWTH ^ (current - 1))
		end
		return total
	end
	for level = 1, Config.MAX_LEVEL + 3 do
		check(Levels.XPForLevel(level) == reference(level), ("XPForLevel(%d)"):format(level))
	end
	local player = server.addPlayer("Gil", 7)
	check(PlayerData.WaitForData(player, 10), "não carregou")
	check(Levels.GetLevel(player) == 1, "nível inicial")
	Levels.AddXP(player, reference(3) - 1)
	check(Levels.GetLevel(player) == 2, "um XP antes do nível 3")
	Levels.AddXP(player, 1)
	check(Levels.GetLevel(player) == 3, "exatamente no nível 3")
	-- Bem acima do XP do nível máximo (com o padrão, o nível 100 pede ~1,57 trilhão): o nível não passa do teto.
	Levels.AddXP(player, Levels.XPForLevel(Config.MAX_LEVEL + 2))
	check(
		Levels.GetLevel(player) == Config.MAX_LEVEL,
		("teto no nível máximo: %d (XP %s)"):format(Levels.GetLevel(player), tostring(Levels.GetXP(player)))
	)
	check(player:GetAttribute("Nivel") == Config.MAX_LEVEL, "atributo Nivel publicado")
end)

-- ------------------------------------------------------------------ inventario
case("inventario: CanAdd respeita vagas e maxStack sem mudar nada", function()
	local ds = Mock.newDataStoreService()
	local server = Mock.newServer(ds, install("dados", "inventario"))
	local PlayerData = server.require("ServerScriptService/Dados/PlayerData")
	local Inventory = server.require("ServerScriptService/Inventario/Inventory")
	PlayerData.Start()
	local player = server.addPlayer("Hana", 8)
	check(PlayerData.WaitForData(player, 10), "não carregou")
	check(Inventory.CanAdd(player, { { id = "pocao", n = 10 } }), "10 poções cabem (maxStack 10)")
	check(not Inventory.CanAdd(player, { { id = "pocao", n = 11 } }), "11 poções não cabem")
	check(not Inventory.CanAdd(player, { { id = "pocao", n = 6 }, { id = "pocao", n = 5 } }), "soma de duas entradas")
	check(not Inventory.CanAdd(player, { { id = "nao_existe" } }), "item desconhecido")
	check(Inventory.Count(player, "pocao") == 0, "CanAdd mudou o inventário")
	check(Inventory.Add(player, "chave", 1), "Add chave")
	check(not Inventory.CanAdd(player, { { id = "chave" } }), "chave tem maxStack 1")
end)

-- ------------------------------------------------------------------ execução
local passed, failed = 0, 0
for _, entry in cases do
	local finished, problem = false, nil
	local errorsBefore = #Mock.errors
	Mock.task.spawn(function()
		local ok, err = pcall(entry.fn)
		if not ok then
			problem = tostring(err)
		end
		finished = true
	end)
	Mock.run(600, function()
		return finished
	end)
	if not finished then
		problem = "não terminou em 600 s de relógio virtual"
	elseif #Mock.errors > errorsBefore then
		problem = ("erro numa tarefa: %s"):format(Mock.errors[errorsBefore + 1])
	end
	if problem then
		failed += 1
		print(("falhou %s: %s"):format(entry.name, problem))
	else
		passed += 1
		print(("ok %s"):format(entry.name))
	end
end
print(("RESULTADO %d %d"):format(passed, failed))
