--[[
	Casos que EXECUTAM o plugin de verdade (plugin/RobloxAIGameBuilder.server.luau) sobre o mock do Studio
	(test/luau/studio.luau). `Mock`, `Studio` e `PLUGIN` (o código do plugin) são definidos antes deste trecho por
	test/pluginLuau.test.ts. Saída no mesmo formato de cases.luau: "ok <nome>", "falhou <nome>: <motivo>" e
	"RESULTADO <ok> <falhas>".
]]

-- Acrescentado ao fim do plugin: devolve os locais do topo do arquivo que os casos usam.
local EXPORT = [[
return {
	handlers = handlers,
	status = function()
		return statusText
	end,
	disconnect = function()
		setConnected(false)
	end,
}
]]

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

-- Ponte falsa: responde às requisições HTTP do plugin como o servidor MCP (hello, long-poll e resultado).
local function fakeBridge()
	local bridge = { hellos = {}, results = {}, polls = 0, queue = {}, helloStatus = 200 }
	function bridge.request(req: any)
		local route = string.match(req.Url, "^http://127%.0%.0%.1:%d+(/%a+)")
		local body = if req.Body then Studio.jsonDecode(req.Body) else nil
		if route == "/hello" then
			table.insert(bridge.hellos, body)
			if bridge.helloStatus ~= 200 then
				return {
					Success = false,
					StatusCode = bridge.helloStatus,
					Body = Studio.jsonEncode({ ok = false, reason = "pairing" }),
				}
			end
			return {
				Success = true,
				StatusCode = 200,
				Body = Studio.jsonEncode({ ok = true, sessionId = "sessao-1", protocolVersion = 4 }),
			}
		elseif route == "/poll" then
			bridge.polls += 1
			local command = table.remove(bridge.queue, 1)
			if command then
				return { Success = true, StatusCode = 200, Body = Studio.jsonEncode(command) }
			end
			Mock.task.wait(1) -- long-poll sem comando
			return { Success = true, StatusCode = 204, Body = "" }
		elseif route == "/result" then
			table.insert(
				bridge.results,
				{ at = Mock.now(), id = body.id, ok = body.ok, data = body.data, error = body.error }
			)
			return { Success = true, StatusCode = 200, Body = "{}" }
		end
		return { Success = false, StatusCode = 404, Body = "{}" }
	end
	return bridge
end

local function connected(bridge)
	local studio = Studio.new({ settings = { RAGB_AutoConnect = true }, request = bridge.request })
	return studio, Studio.load(studio, PLUGIN, EXPORT)
end

-- ------------------------------------------------------------------ carga
case("plugin: carrega inteiro (painel e chat inclusive) e registra os handlers", function()
	local studio = Studio.new()
	local plugin = Studio.load(studio, PLUGIN, EXPORT)
	for _, name in { "status", "build", "terrain", "run_playtest", "chat_append", "get_output", "screenshot_check" } do
		check(type(plugin.handlers[name]) == "function", "sem handler " .. name)
	end
	check(studio.buttons["Conectar"] ~= nil and studio.buttons["Chat"] ~= nil, "os botões da barra não foram criados")
	check(plugin.status() == "Desconectado", "status inicial: " .. plugin.status())
	check(#studio.output == 0, "o plugin escreveu no Output ao carregar: " .. table.concat(studio.output, " | "))
	local status = plugin.handlers.status()
	check(status.placeName == "Lugar de teste", "status não devolveu o nome do lugar")
	check(plugin.handlers.screenshot_check().allowed == false, "capturas de tela deveriam vir desligadas")
end)

-- ------------------------------------------------------------------ terreno
-- Colunas (x, z) do que o plugin mandou preencher: topo e fundo do chão e fundo da água.
local function terrainColumns(fills: { any })
	local columns = {}
	for _, fill in fills do
		local position = fill.cframe.Position
		local key = ("%g:%g"):format(position.X, position.Z)
		local column = columns[key]
		if not column then
			column = {
				solidTop = -math.huge,
				solidBottom = math.huge,
				waterBottom = nil :: number?,
				waterTop = nil :: number?,
			}
			columns[key] = column
		end
		local top, bottom = position.Y + fill.size.Y / 2, position.Y - fill.size.Y / 2
		check(fill.size.Y > 0, ("bloco de terreno com altura %g na coluna %s"):format(fill.size.Y, key))
		if fill.material.Name == "Water" then
			column.waterBottom, column.waterTop = bottom, top
		else
			column.solidTop = math.max(column.solidTop, top)
			column.solidBottom = math.min(column.solidBottom, bottom)
		end
	end
	return columns
end

case("plugin: o terreno gerado tem chão sob toda a água (ilha, lago, montanhas e mapa de alturas)", function()
	local requests = {
		{ action = "generate", kind = "island", size = { 256 }, height = 60, seed = 3 },
		{ action = "generate", kind = "lake", size = { 256 }, height = 60, seed = 5 },
		{ action = "generate", kind = "island", size = { 128 }, height = 200, seed = 9, position = { 40, 30, -20 } },
		{ action = "generate", kind = "mountains", size = { 128 }, height = 80, seed = 1 },
		{ action = "heightmap", size = { 128 }, heights = { { -40, -20 }, { 0, 10 } }, waterLevel = 2 },
	}
	for _, request in requests do
		local label = request.kind or request.action
		local studio = Studio.new()
		local plugin = Studio.load(studio, PLUGIN, EXPORT)
		local result = plugin.handlers.terrain(request)
		check(result.columns > 0, label .. ": nenhuma coluna")
		local total, withWater = 0, 0
		for key, column in terrainColumns(studio.terrainFills) do
			total += 1
			check(column.solidTop > -math.huge, ("%s: coluna %s só tem água, sem chão"):format(label, key))
			check(
				column.solidTop - column.solidBottom >= 8 - 0.001,
				("%s: chão com %g studs na coluna %s"):format(label, column.solidTop - column.solidBottom, key)
			)
			if column.waterBottom then
				withWater += 1
				check(
					math.abs(column.waterBottom - column.solidTop) < 0.001,
					("%s: a água da coluna %s começa em y=%g e o chão termina em y=%g"):format(
						label,
						key,
						column.waterBottom,
						column.solidTop
					)
				)
			end
		end
		check(
			total == result.columns,
			("%s: %d colunas preenchidas, %d informadas"):format(label, total, result.columns)
		)
		if label ~= "mountains" then
			check(withWater > 0, label .. ": deveria ter água")
		end
		check(#studio.recordings == 1, label .. ": o terreno deveria ser um Ctrl+Z só")
	end
end)

-- ------------------------------------------------------------------ conexão e pareamento
case("plugin: o /hello leva o código de pareamento, a janela e o protocolo", function()
	local token = string.rep("ab", 24)
	local bridge = fakeBridge()
	local studio = Studio.new({ settings = { RAGB_AutoConnect = true }, request = bridge.request, placeName = "Obby" })
	local source, replaced =
		string.gsub(PLUGIN, 'local PAIRING_TOKEN = ""', ('local PAIRING_TOKEN = "%s"'):format(token), 1)
	check(replaced == 1, "o plugin não tem a linha do código de pareamento")
	local plugin = Studio.load(studio, source, EXPORT)
	check(
		waitUntil(function()
			return #bridge.hellos == 1 and bridge.polls > 0
		end, 5),
		"o plugin não conectou"
	)
	local hello = bridge.hellos[1]
	check(hello.token == token, "o /hello não levou o código de pareamento")
	check(hello.protocolVersion == 4, "protocolo " .. tostring(hello.protocolVersion))
	check(hello.placeName == "Obby", "nome do lugar errado no /hello")
	check(type(hello.windowId) == "string" and #hello.windowId > 0, "o /hello não levou a janela")
	check(string.find(plugin.status(), "Conectado", 1, true) ~= nil, "status: " .. plugin.status())
	plugin.disconnect()
end)

case("plugin: recusado por falta do código de pareamento, o painel diz como resolver", function()
	local bridge = fakeBridge()
	bridge.helloStatus = 401
	local _, plugin = connected(bridge)
	check(
		waitUntil(function()
			return #bridge.hellos >= 1
		end, 5),
		"o plugin não tentou conectar"
	)
	Mock.task.wait(0.2)
	check(string.find(plugin.status(), "npm run install-plugin", 1, true) ~= nil, "status: " .. plugin.status())
	check(bridge.polls == 0, "o plugin fez poll sem ter sessão")
	plugin.disconnect()
end)

-- ------------------------------------------------------------------ comandos leves e pesados
case("plugin: comandos leves são atendidos no meio de um pesado; os pesados rodam um por vez, em ordem", function()
	local bridge = fakeBridge()
	local studio, plugin = connected(bridge)
	local running, maxRunning = 0, 0
	plugin.handlers.teste_lento = function(p)
		running += 1
		maxRunning = math.max(maxRunning, running)
		Mock.task.wait(p.seconds)
		running -= 1
		return { terminou = p.name }
	end
	check(
		waitUntil(function()
			return bridge.polls > 0
		end, 5),
		"o plugin não conectou"
	)
	local started = Mock.now()
	table.insert(
		bridge.queue,
		{ id = "a", type = "teste_lento", params = { seconds = 10, name = "a" }, origin = "Sessão A" }
	)
	table.insert(bridge.queue, { id = "leve", type = "screenshot_check", params = {}, origin = "Sessão B" })
	table.insert(bridge.queue, { id = "b", type = "teste_lento", params = { seconds = 5, name = "b" } })
	table.insert(bridge.queue, { id = "saida", type = "get_output", params = {} })
	check(
		waitUntil(function()
			return #bridge.results == 4
		end, 60),
		("só %d de 4 resultados chegaram"):format(#bridge.results)
	)
	local byId, order = {}, {}
	for _, result in bridge.results do
		byId[result.id] = result
		table.insert(order, result.id)
	end
	check(table.concat(order, ",") == "leve,saida,a,b", "ordem dos resultados: " .. table.concat(order, ","))
	check(byId.leve.ok and byId.leve.data.allowed == false, "o comando leve não respondeu direito")
	check(byId.leve.at - started < 3, ("o comando leve esperou %g s atrás do pesado"):format(byId.leve.at - started))
	check(byId.saida.at - started < 3, "o get_output esperou atrás do pesado")
	check(byId.a.ok and byId.a.data.terminou == "a", "o primeiro pesado falhou")
	check(byId.a.at - started >= 10, "o primeiro pesado terminou cedo demais")
	check(byId.b.at - byId.a.at >= 5 - 0.001, "o segundo pesado começou antes de o primeiro terminar")
	check(maxRunning == 1, ("%d comandos pesados rodaram ao mesmo tempo"):format(maxRunning))
	plugin.disconnect()
	local _ = studio
end)

case("plugin: um erro num comando vira resultado com a mensagem, e o plugin segue atendendo", function()
	local bridge = fakeBridge()
	local _, plugin = connected(bridge)
	plugin.handlers.teste_quebra = function()
		error("deu ruim", 0)
	end
	table.insert(bridge.queue, { id = "x", type = "teste_quebra", params = {} })
	table.insert(bridge.queue, { id = "y", type = "comando_que_nao_existe", params = {} })
	table.insert(bridge.queue, { id = "z", type = "status", params = {} })
	check(
		waitUntil(function()
			return #bridge.results == 3
		end, 30),
		"os resultados não chegaram"
	)
	local byId = {}
	for _, result in bridge.results do
		byId[result.id] = result
	end
	check(byId.x.ok == false and string.find(byId.x.error, "deu ruim", 1, true) ~= nil, "erro do handler perdido")
	check(
		byId.y.ok == false and string.find(byId.y.error, "comando desconhecido", 1, true) ~= nil,
		"comando desconhecido"
	)
	check(byId.z.ok == true, "o status não respondeu depois dos erros")
	plugin.disconnect()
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
