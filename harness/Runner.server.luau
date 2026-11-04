--[[
	Harness do studio_run_playtest — lado do servidor.
	Inserido temporariamente pelo plugin AI Game Builder em ServerScriptService/__RAGB_Playtest e removido
	quando o teste termina. Não edite: é gerado a cada playtest.

	1. Espera o jogador e o personagem.
	2. Roda as verificações do servidor (ModuleScript Checks, se houver).
	3. Observa o jogo pelo tempo pedido, coletando Output e erros do servidor e do cliente.
	4. Espera as verificações do cliente e encerra com StudioTestService:EndTest(resultado em JSON).
]]

local CollectionService = game:GetService("CollectionService")
local HttpService = game:GetService("HttpService")
local LogService = game:GetService("LogService")
local PathfindingService = game:GetService("PathfindingService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local ScriptContext = game:GetService("ScriptContext")
local StudioTestService = game:GetService("StudioTestService")

if not RunService:IsStudio() or RunService:IsEdit() then
	return
end

local MAX_OUTPUT = 300
local MESSAGE_TYPES = {
	[Enum.MessageType.MessageOutput] = "output",
	[Enum.MessageType.MessageInfo] = "info",
	[Enum.MessageType.MessageWarning] = "warning",
	[Enum.MessageType.MessageError] = "error",
}

local shared = ReplicatedStorage:WaitForChild("__RAGB_Playtest")
local args = HttpService:JSONDecode((shared:WaitForChild("Args") :: StringValue).Value)
local report = shared:WaitForChild("Report") :: RemoteEvent

local startedAt = os.clock()
local output = {}
local errors = {}
local checks = {}
local notes = {}
local clientChecksDone = 0
local expectedPlayers = math.max(1, args.players or 1)
-- Linha do tempo com hora de parede (ms): o servidor MCP cruza com a hora dos prints tirados do lado de fora.
local startedWall = DateTime.now().UnixTimestampMillis
local timeline = {}
local extra = {}
local actResults = {}
local MAX_MARKS = 80

local function elapsed(): number
	return math.floor((os.clock() - startedAt) * 10 + 0.5) / 10
end

local function pathOf(inst: Instance?): string?
	if not inst then
		return nil
	end
	local parts = {}
	local current: Instance? = inst
	while current and current ~= game do
		table.insert(parts, 1, current.Name)
		current = current.Parent
	end
	return table.concat(parts, "/")
end

local function parseLine(...: string?): number?
	for i = 1, select("#", ...) do
		local text = select(i, ...)
		if type(text) == "string" then
			local n = string.match(text, ":(%d+):")
				or string.match(text, ":(%d+)%s*$")
				or string.match(text, "[Ll]ine (%d+)")
			if n then
				return tonumber(n)
			end
		end
	end
	return nil
end

local function addOutput(source: string, kind: string, message: string)
	if #output >= MAX_OUTPUT then
		table.remove(output, 1)
	end
	table.insert(output, { source = source, type = kind, message = message, t = elapsed() })
end

local function addError(source: string, message: string, path: string?, line: number?, stack: string?)
	table.insert(errors, { source = source, message = message, path = path, line = line, stack = stack, t = elapsed() })
end

local function addCheck(source: string, name: any, passed: boolean, detail: any)
	table.insert(checks, {
		source = source,
		name = tostring(name),
		passed = passed,
		detail = if detail ~= nil then tostring(detail) else nil,
	})
end

-- Desempenho durante o jogo: quadros por segundo do cliente (enviados pelo Reporter), Heartbeat e memória do
-- servidor a cada 1 s, instâncias e peças soltas no Workspace a cada 5 s.
local perf = {
	clientFps = {},
	clientMem = {},
	serverHz = {},
	serverMem = {},
	instances = {},
	unanchored = {},
}
local MAX_PERF_SAMPLES = 400

local function pushSample(list: { number }, value: any)
	if type(value) == "number" and value == value and #list < MAX_PERF_SAMPLES then
		table.insert(list, value)
	end
end

local function addClientPerf(payload: any)
	if type(payload.fps) == "table" then
		for _, value in payload.fps do
			pushSample(perf.clientFps, value)
		end
	end
	pushSample(perf.clientMem, payload.mem)
end

local function countWorld(): (number, number)
	local total, loose = 0, 0
	for _, descendant in workspace:GetDescendants() do
		total += 1
		if descendant:IsA("BasePart") and not descendant.Anchored then
			-- Personagens não contam como "peças soltas".
			local model = descendant:FindFirstAncestorOfClass("Model")
			if not (model and model:FindFirstChildOfClass("Humanoid")) then
				loose += 1
			end
		end
	end
	return total, loose
end

task.spawn(function()
	local Stats = game:GetService("Stats")
	local beats = 0
	RunService.Heartbeat:Connect(function()
		beats += 1
	end)
	local seconds = 0
	while true do
		task.wait(1)
		pushSample(perf.serverHz, beats)
		beats = 0
		local okMemory, memory = pcall(Stats.GetTotalMemoryUsageMb, Stats)
		if okMemory then
			pushSample(perf.serverMem, memory)
		end
		if seconds % 5 == 0 then
			local total, loose = countWorld()
			pushSample(perf.instances, total)
			pushSample(perf.unanchored, loose)
		end
		seconds += 1
	end
end)

-- Resumo de cada série: mínimo, média, máximo, primeiro e último valor; segundos com FPS do cliente abaixo de 30.
local function summarize(list: { number }): any
	if #list == 0 then
		return nil
	end
	local low, high, sum = math.huge, -math.huge, 0
	for _, value in list do
		low = math.min(low, value)
		high = math.max(high, value)
		sum += value
	end
	local function r(n: number): number
		return math.floor(n * 10 + 0.5) / 10
	end
	return { min = r(low), avg = r(sum / #list), max = r(high), first = r(list[1]), last = r(list[#list]), n = #list }
end

local function perfSummary(): any
	-- O primeiro segundo do cliente é o carregamento: não conta para "FPS baixo".
	local lowSeconds = 0
	for i, value in perf.clientFps do
		if i > 1 and value < 30 then
			lowSeconds += 1
		end
	end
	return {
		clientFps = summarize(perf.clientFps),
		clientMem = summarize(perf.clientMem),
		serverHz = summarize(perf.serverHz),
		serverMem = summarize(perf.serverMem),
		instances = summarize(perf.instances),
		unanchored = summarize(perf.unanchored),
		lowFpsSeconds = lowSeconds,
	}
end

LogService.MessageOut:Connect(function(message, messageType)
	addOutput("server", MESSAGE_TYPES[messageType] or "output", message)
end)

ScriptContext.Error:Connect(function(message, stackTrace, script)
	addError("server", message, pathOf(script), parseLine(message, stackTrace), stackTrace)
end)

report.OnServerEvent:Connect(function(_player, kind, payload)
	if type(payload) ~= "table" then
		return
	end
	if kind == "log" then
		addOutput("client", tostring(payload.type), tostring(payload.message))
	elseif kind == "error" then
		addError(
			"client",
			tostring(payload.message),
			if type(payload.path) == "string" then payload.path else nil,
			if type(payload.line) == "number" then payload.line else nil,
			if type(payload.stack) == "string" then payload.stack else nil
		)
	elseif kind == "check" then
		addCheck("client", payload.name, payload.passed == true, payload.detail)
	elseif kind == "act" then
		if type(payload.id) == "number" then
			actResults[payload.id] = payload
		end
	elseif kind == "checksDone" then
		clientChecksDone += 1
	elseif kind == "perf" then
		addClientPerf(payload)
	end
end)

local function waitFor<T>(getter: () -> T?, timeout: number): T?
	local deadline = os.clock() + timeout
	local value = getter()
	while value == nil and os.clock() < deadline do
		task.wait(0.1)
		value = getter()
	end
	return value
end

local function finish()
	local failedChecks = 0
	for _, check in checks do
		if not check.passed then
			failedChecks += 1
		end
	end
	local result = {
		ok = #errors == 0 and failedChecks == 0,
		startedWall = startedWall,
		timeline = timeline,
		explore = extra.explore,
		perf = perfSummary(),
		durationSeconds = elapsed(),
		players = #Players:GetPlayers(),
		errorCount = #errors,
		failedChecks = failedChecks,
		errors = errors,
		checks = checks,
		notes = notes,
		output = output,
	}
	local okEncode, encoded = pcall(HttpService.JSONEncode, HttpService, result)
	if not okEncode then
		encoded = HttpService:JSONEncode({
			ok = false,
			notes = { "não foi possível converter o resultado do playtest para JSON: " .. tostring(encoded) },
		})
	end
	StudioTestService:EndTest(encoded)
end

-- Jogadores e personagem (em testes multiplayer espera todos entrarem).
local player = waitFor(function()
	return Players:GetPlayers()[1]
end, 30)
if not player then
	table.insert(notes, "nenhum jogador entrou em 30s")
	finish()
	return
end
if
	expectedPlayers > 1
	and not waitFor(function()
		return if #Players:GetPlayers() >= expectedPlayers then true else nil
	end, 45)
then
	table.insert(notes, ("só %d de %d jogadores entraram em 45s"):format(#Players:GetPlayers(), expectedPlayers))
end
local character = waitFor(function()
	return player.Character
end, 20)
if not character then
	table.insert(notes, "o personagem do jogador não apareceu em 20s")
end
task.wait(1) -- deixa os scripts do jogo terminarem de iniciar

-- Verificações do servidor.
local function resolvePath(path: string): Instance?
	local current: Instance? = game
	for segment in string.gmatch(path, "[^/]+") do
		if current == game and segment == "game" then
			continue
		end
		local child = (current :: Instance):FindFirstChild(segment)
		if not child and current == game then
			local ok, service = pcall(game.GetService, game, segment)
			child = if ok then service else nil
		end
		if not child then
			return nil
		end
		current = child
	end
	return current
end

local function toPosition(target: any): Vector3
	if typeof(target) == "Vector3" then
		return target
	elseif typeof(target) == "Instance" and target:IsA("BasePart") then
		return target.Position + Vector3.new(0, target.Size.Y / 2 + 3, 0)
	elseif typeof(target) == "Instance" and target:IsA("Model") then
		return target:GetPivot().Position + Vector3.new(0, 3, 0)
	elseif type(target) == "string" then
		local inst = resolvePath(target)
		if not inst then
			error("instância não encontrada: " .. target, 2)
		end
		return toPosition(inst)
	elseif type(target) == "table" then
		return Vector3.new(target[1] or 0, target[2] or 0, target[3] or 0)
	end
	error("alvo inválido (use Vector3, {x,y,z}, uma peça/modelo ou um caminho)", 2)
end

local ctx = {}
ctx.player = player
ctx.players = Players:GetPlayers()
ctx.character = player.Character
ctx.humanoid = if player.Character then player.Character:FindFirstChildOfClass("Humanoid") else nil
function ctx.check(name: any, condition: any, detail: any): boolean
	addCheck("server", name, condition and true or false, detail)
	return condition and true or false
end
function ctx.log(...: any)
	local parts = {}
	for i = 1, select("#", ...) do
		parts[i] = tostring((select(i, ...)))
	end
	addOutput("server", "check", table.concat(parts, " "))
end
ctx.wait = task.wait
ctx.find = resolvePath
function ctx.teleport(target: any)
	local current = player.Character
	if current then
		current:PivotTo(CFrame.new(toPosition(target)))
	end
end
local function legacyMoveTo(target: any, timeout: number?): boolean
	local humanoid = player.Character and player.Character:FindFirstChildOfClass("Humanoid")
	if not humanoid then
		return false
	end
	local reached = false
	local done = false
	local connection = humanoid.MoveToFinished:Connect(function(success)
		reached = success
		done = true
	end)
	humanoid:MoveTo(toPosition(target))
	local deadline = os.clock() + (timeout or 8)
	while not done and os.clock() < deadline do
		task.wait(0.1)
	end
	connection:Disconnect()
	return reached
end
function ctx.touch(target: any)
	ctx.teleport(target)
	task.wait(0.5)
end

-- Canal HTTP com a ponte do servidor MCP (studio_play e prints pedidos pelo jogo). Só existe com args.token.
local bridgeBase = ("http://127.0.0.1:%d/play"):format(tonumber(args.port) or 44877)
local bridgeQuery = "?token=" .. HttpService:UrlEncode(tostring(args.token))
local function bridgeRequest(method: string, route: string, body: any?): (boolean, any)
	return pcall(function()
		return HttpService:RequestAsync({
			Url = bridgeBase .. route .. bridgeQuery,
			Method = method,
			Headers = { ["Content-Type"] = "application/json" },
			Body = if body ~= nil then HttpService:JSONEncode(body) else nil,
		})
	end)
end
local shotChannel = false -- a ponte respondeu ao olá: ctx.shot funciona

local function addMark(label: string)
	if #timeline < MAX_MARKS then
		table.insert(timeline, { t = elapsed(), wall = DateTime.now().UnixTimestampMillis, label = label })
	end
end

-- Pede um print AGORA ao servidor MCP (a resposta só volta depois da captura). Devolve (tirou, detalhe).
function ctx.shot(label: any): (boolean, string?)
	local name = if label ~= nil then tostring(label) else "print"
	addMark("📷 " .. name)
	if not shotChannel then
		return false, "prints pelo jogo indisponíveis (sem permissão de captura ou sem conexão com a ponte)"
	end
	local ok, response = bridgeRequest("POST", "/shot", { label = name })
	if not ok then
		return false, tostring(response)
	end
	local okDecode, body = pcall(HttpService.JSONDecode, HttpService, response.Body)
	if not okDecode or type(body) ~= "table" then
		return false, ("resposta inválida da ponte (HTTP %d)"):format(response.StatusCode)
	end
	if body.ok ~= true then
		return false, tostring(body.error)
	end
	return true, ("print %s"):format(tostring(body.index))
end
function ctx.shotsEnabled(): boolean
	return shotChannel
end

-- Marca um momento do teste (aparece na "linha do tempo" e é cruzado com os prints). Com shotOnMark, tira um print.
function ctx.mark(label: any)
	if args.shotOnMark == true and shotChannel then
		ctx.shot(label)
	else
		addMark(tostring(label))
	end
end
function ctx.timeLeft(): number
	return math.max(0, (args.durationSeconds or 10) - elapsed() - 1)
end
function ctx.errorCount(): number
	return #errors
end
-- Guarda dados para o relatório (ex.: o resumo da exploração).
function ctx.report(key: string, value: any)
	extra[key] = value
end

-- Equipa uma Tool da mochila (a primeira, ou a de nome dado). Devolve false se não houver.
function ctx.equip(name: string?): boolean
	local current = player.Character
	local humanoid = current and current:FindFirstChildOfClass("Humanoid")
	local backpack = player:FindFirstChildOfClass("Backpack")
	if not current or not humanoid then
		return false
	end
	local tool = nil
	if name then
		tool = (backpack and backpack:FindFirstChild(name)) or current:FindFirstChild(name)
	else
		tool = (backpack and backpack:FindFirstChildWhichIsA("Tool")) or current:FindFirstChildWhichIsA("Tool")
	end
	if not tool or not tool:IsA("Tool") then
		return false
	end
	if tool.Parent ~= current then
		humanoid:EquipTool(tool)
	end
	return true
end

-- Ações do jogador executadas no cliente (o servidor pede, o Reporter faz): prompt, activate, jump, camera.
-- Experimental: depende de APIs do cliente; o resultado diz quando algo não funcionou.
local actEvent = shared:FindFirstChild("Act")
local actSeq = 0
function ctx.act(op: string, payload: any?, timeout: number?): (boolean, any)
	if not actEvent or not actEvent:IsA("RemoteEvent") then
		return false, "o plugin é antigo e não criou o RemoteEvent Act: rode npm run install-plugin"
	end
	actSeq += 1
	local id = actSeq
	actEvent:FireClient(player, id, op, payload)
	local result = waitFor(function()
		return actResults[id]
	end, timeout or 6)
	if not result then
		return false, "o cliente não respondeu"
	end
	-- Tabelas (ex.: { reached = true } do walk) vêm como estão; o resto vira texto.
	if type(result.detail) == "table" then
		return result.ok == true, result.detail
	end
	return result.ok == true, if result.detail ~= nil then tostring(result.detail) else nil
end

local function findPrompt(target: any): ProximityPrompt?
	local inst = target
	if type(target) == "string" then
		inst = resolvePath(target)
	end
	if typeof(inst) ~= "Instance" then
		return nil
	end
	if inst:IsA("ProximityPrompt") then
		return inst
	end
	return inst:FindFirstChildWhichIsA("ProximityPrompt", true)
end

-- Aperta um ProximityPrompt como o jogador (segura o tempo do prompt). Devolve (disparou, motivo).
function ctx.prompt(target: any): (boolean, string?)
	local prompt = findPrompt(target)
	if not prompt then
		return false, "ProximityPrompt não encontrado"
	end
	local triggered = false
	local connection = prompt.Triggered:Connect(function()
		triggered = true
	end)
	local ok, detail = ctx.act("prompt", prompt, prompt.HoldDuration + 6)
	if ok then
		waitFor(function()
			return if triggered then true else nil
		end, 1.5)
	end
	connection:Disconnect()
	if not ok then
		return false, detail
	end
	if triggered then
		return true, nil
	end
	return false, "o prompt não disparou (fora de alcance, desabilitado ou bloqueado por uma condição do jogo)"
end

-- ------------------------------------------------------------------ andar, olhar e jogar passo a passo
-- Usado pelo studio_play (sessão interativa) e por ctx.walk/turn/look/move nas verificações.
local TARGET_TAGS = {
	"Checkpoint",
	"ObjetivoMissao",
	"PontoDeVenda",
	"Coletavel",
	"Recurso",
	"OvoPet",
	"NPCDialogo",
	"SpawnRoubo",
	"Inimigo",
}

local function playerPosition(): Vector3
	local current = player.Character
	local rootPart = current and current:FindFirstChild("HumanoidRootPart") :: BasePart?
	return if rootPart then rootPart.Position else Vector3.zero
end

local function positionOfInstance(inst: Instance): Vector3?
	if inst:IsA("BasePart") then
		return inst.Position
	elseif inst:IsA("Model") then
		return inst:GetPivot().Position
	elseif inst:IsA("Attachment") then
		return inst.WorldPosition
	end
	return nil
end

-- Caminho com desvio de obstáculos (PathfindingService); sem caminho, linha reta até o destino.
local function computeWaypoints(destination: Vector3): ({ Vector3 }, { boolean })
	local points: { Vector3 } = {}
	local jumps: { boolean } = {}
	local current = player.Character
	local rootPart = current and current:FindFirstChild("HumanoidRootPart") :: BasePart?
	if rootPart then
		local okPath, path = pcall(function()
			local created = PathfindingService:CreatePath({ AgentRadius = 2, AgentHeight = 5, AgentCanJump = true })
			created:ComputeAsync(rootPart.Position, destination)
			return created
		end)
		if okPath and path.Status == Enum.PathStatus.Success then
			for _, waypoint in path:GetWaypoints() do
				table.insert(points, waypoint.Position)
				table.insert(jumps, waypoint.Action == Enum.PathWaypointAction.Jump)
			end
		end
	end
	if #points == 0 then
		points = { destination }
		jumps = { false }
	end
	return points, jumps
end

-- Anda até a posição. Quem anda é o CLIENTE (Humanoid:Move a cada quadro); se ele não responder, cai para MoveTo.
-- Devolve (chegou, { reached, distance, blocked } ou nil).
local function walkToPosition(destination: Vector3, timeout: number?): (boolean, any)
	local limit = timeout or 20
	local points, jumps = computeWaypoints(destination)
	local ok, info = ctx.act("walk", { waypoints = points, jumps = jumps, timeout = limit }, limit + 6)
	if ok and type(info) == "table" then
		return info.reached == true, info
	end
	return legacyMoveTo(destination, math.min(limit, 12)), nil
end

function ctx.moveTo(target: any, timeout: number?): boolean
	local reached = walkToPosition(toPosition(target), timeout)
	return reached
end

-- Procura uma instância por caminho, tag (a mais perto), nome exato ou parte do nome (a mais perto).
local function findByName(name: string): Instance?
	local byPath = resolvePath(name)
	if byPath then
		return byPath
	end
	local lower = string.lower(name)
	if lower == "spawn" then
		for _, descendant in workspace:GetDescendants() do
			if descendant:IsA("SpawnLocation") then
				return descendant
			end
		end
	end
	local origin = playerPosition()
	local function nearest(list: { Instance }): Instance?
		local best, bestDistance = nil, math.huge
		for _, inst in list do
			local position = positionOfInstance(inst)
			if position and inst:IsDescendantOf(workspace) then
				local distance = (position - origin).Magnitude
				if distance < bestDistance then
					best, bestDistance = inst, distance
				end
			end
		end
		return best
	end
	local tagged = nearest(CollectionService:GetTagged(name))
	if tagged then
		return tagged
	end
	local exact, partial = {}, {}
	for _, inst in workspace:GetDescendants() do
		if inst:IsA("BasePart") or inst:IsA("Model") then
			local lowered = string.lower(inst.Name)
			if lowered == lower then
				table.insert(exact, inst)
			elseif string.find(lowered, lower, 1, true) then
				table.insert(partial, inst)
			end
		end
	end
	return nearest(exact) or nearest(partial)
end

-- Alvo -> posição (e a instância, quando veio de um nome/caminho). Aceita Vector3, {x,y,z}, caminho, tag ou nome.
local function resolveTarget(spec: any): (Vector3?, Instance?)
	if typeof(spec) == "Vector3" then
		return spec, nil
	elseif type(spec) == "table" then
		return Vector3.new(spec[1] or 0, spec[2] or 0, spec[3] or 0), nil
	elseif type(spec) == "string" then
		local inst = findByName(spec)
		if not inst then
			return nil, nil
		end
		return toPosition(inst), inst
	end
	return nil, nil
end

-- Onde está o ponto em relação a para onde a câmera aponta (heading: 0 = norte (-Z), 90 = leste (+X)).
local function relativeTo(from: Vector3, to: Vector3, heading: number?): string
	local delta = to - from
	local targetHeading = math.deg(math.atan2(delta.X, -delta.Z))
	local diff = ((targetHeading - (heading or 0) + 540) % 360) - 180
	if math.abs(diff) <= 30 then
		return "à frente"
	elseif diff > 30 and diff < 150 then
		return "à direita"
	elseif diff < -30 and diff > -150 then
		return "à esquerda"
	end
	return "atrás"
end

-- O que há por perto: peças com as tags dos kits e prompts, do mais perto ao mais longe (até 10).
local function describeNearby(radius: number, heading: number?): { string }
	local origin = playerPosition()
	local found = {}
	local seen = {}
	local function consider(label: string, kind: string, inst: Instance)
		if seen[inst] or not inst:IsDescendantOf(workspace) then
			return
		end
		local ancestor = inst.Parent
		while ancestor and ancestor ~= workspace do
			if seen[ancestor] then
				return
			end
			ancestor = ancestor.Parent
		end
		local position = positionOfInstance(inst)
		if not position then
			return
		end
		local distance = (position - origin).Magnitude
		if distance > radius then
			return
		end
		seen[inst] = true
		table.insert(found, { label = label, kind = kind, distance = distance, position = position })
	end
	for _, tag in TARGET_TAGS do
		for _, inst in CollectionService:GetTagged(tag) do
			consider(inst.Name, tag, inst)
		end
	end
	local scanned = 0
	for _, descendant in workspace:GetDescendants() do
		if descendant:IsA("ProximityPrompt") and descendant.Enabled and descendant.Parent then
			consider(descendant.Parent.Name, "prompt " .. descendant.ActionText, descendant.Parent)
			scanned += 1
			if scanned >= 80 then
				break
			end
		end
	end
	table.sort(found, function(a, b)
		return a.distance < b.distance
	end)
	local lines = {}
	for i = 1, math.min(#found, 10) do
		local item = found[i]
		table.insert(
			lines,
			("%s (%s) a %d studs %s"):format(
				item.label,
				item.kind,
				math.floor(item.distance + 0.5),
				relativeTo(origin, item.position, heading)
			)
		)
	end
	return lines
end

-- Placar e atributos do jogador, para mostrar o que mudou depois de cada chamada.
local function snapshotPlayer(): { [string]: string }
	local data = {}
	local leaderstats = player:FindFirstChild("leaderstats")
	if leaderstats then
		for _, value in leaderstats:GetChildren() do
			if value:IsA("ValueBase") then
				data["placar " .. value.Name] = tostring((value :: any).Value)
			end
		end
	end
	for name, value in player:GetAttributes() do
		local kind = type(value)
		if (kind == "number" or kind == "string" or kind == "boolean") and not string.find(name, "^_") then
			data["@" .. name] = tostring(value)
		end
	end
	return data
end

local lastSnapshot: { [string]: string }? = nil
local reportedErrors = 0

local function buildState(radius: number): { [string]: any }
	local current = player.Character
	local rootPart = current and current:FindFirstChild("HumanoidRootPart") :: BasePart?
	local humanoid = current and current:FindFirstChildOfClass("Humanoid")
	local state: { [string]: any } = {}
	if rootPart then
		local p = rootPart.Position
		state.pos =
			{ math.floor(p.X * 10 + 0.5) / 10, math.floor(p.Y * 10 + 0.5) / 10, math.floor(p.Z * 10 + 0.5) / 10 }
	end
	local okCamera, camera = ctx.act("state", nil, 3)
	if okCamera and type(camera) == "table" then
		state.heading = camera.heading
		state.pitch = camera.pitch
	end
	if humanoid then
		state.health = humanoid.Health
		state.maxHealth = humanoid.MaxHealth
	end
	local tool = current and current:FindFirstChildWhichIsA("Tool")
	if tool then
		state.tool = tool.Name
	end
	local now = snapshotPlayer()
	if lastSnapshot then
		local changes = {}
		for key, value in now do
			if (lastSnapshot :: any)[key] ~= value then
				table.insert(changes, ("%s %s→%s"):format(key, (lastSnapshot :: any)[key] or "-", value))
			end
		end
		table.sort(changes)
		state.changes = changes
	end
	lastSnapshot = now
	state.nearby = describeNearby(radius, state.heading)
	state.errorCount = #errors
	local fresh = {}
	for i = reportedErrors + 1, math.min(#errors, reportedErrors + 5) do
		table.insert(fresh, string.sub(("%s: %s"):format(errors[i].source, errors[i].message), 1, 200))
	end
	reportedErrors = #errors
	state.newErrors = fresh
	return state
end

-- Passos do studio_play: cada um devolve (deu certo, detalhe).
local ops: { [string]: (any) -> (boolean, string?) } = {}
local aroundRadius = 40

ops.walk = function(step)
	local destination = resolveTarget(step.to)
	if not destination then
		return false, "alvo não encontrado: " .. tostring(step.to)
	end
	local reached, info = walkToPosition(destination, tonumber(step.timeout))
	if reached then
		return true, "chegou"
	end
	if type(info) == "table" then
		if info.blocked then
			return false, ("bloqueado por um obstáculo (faltam ~%s studs)"):format(tostring(info.distance))
		end
		return false, ("tempo esgotado (faltam ~%s studs)"):format(tostring(info.distance))
	end
	return false, "não chegou"
end

ops.move = function(step)
	local ok, detail = ctx.act("move", { dir = step.dir, seconds = step.seconds }, (tonumber(step.seconds) or 1) + 5)
	return ok, if ok then tostring(detail) else tostring(detail)
end

ops.turn = function(step)
	local ok, detail = ctx.act("turn", { degrees = step.degrees }, 5)
	return ok, tostring(detail)
end

ops.pitch = function(step)
	local ok, detail = ctx.act("pitch", { degrees = step.degrees }, 5)
	return ok, tostring(detail)
end

ops.look = function(step)
	if step.reset then
		local ok, detail = ctx.act("camera", { reset = true }, 4)
		return ok, tostring(detail)
	end
	local position = resolveTarget(step.at)
	if not position then
		return false, "alvo não encontrado: " .. tostring(step.at)
	end
	local ok, detail = ctx.act("look", { at = position }, 5)
	return ok, tostring(detail)
end

ops.jump = function(_)
	local ok, detail = ctx.act("jump", nil, 4)
	return ok, tostring(detail)
end

ops.use = function(step)
	local current = player.Character
	if not (current and current:FindFirstChildWhichIsA("Tool")) then
		if not ctx.equip() then
			return false, "nenhuma Tool na mochila"
		end
		task.wait(0.4)
	end
	local count = 0
	for _ = 1, math.clamp(tonumber(step.times) or 1, 1, 10) do
		local ok, detail = ctx.act("activate", nil, 4)
		if not ok then
			return false, tostring(detail)
		end
		count += 1
		task.wait(0.35)
	end
	return true, ("usou %d vez(es)"):format(count)
end

-- Aperta um ProximityPrompt; se estiver longe, anda até ele antes.
ops.prompt = function(step)
	local inst = if type(step.target) == "string" then findByName(step.target) else nil
	local prompt = findPrompt(inst or step.target)
	if not prompt then
		return false, "ProximityPrompt não encontrado em " .. tostring(step.target)
	end
	local holder = prompt.Parent
	local position = if holder then positionOfInstance(holder) else nil
	if position and (position - playerPosition()).Magnitude > prompt.MaxActivationDistance - 1 then
		walkToPosition(position, 15)
	end
	local triggered, detail = ctx.prompt(prompt)
	return triggered, if triggered then "disparou" else detail
end

ops.equip = function(step)
	local ok = ctx.equip(step.name)
	return ok, if ok then nil else "Tool não encontrada na mochila"
end

ops.touch = function(step)
	local position, inst = resolveTarget(step.to)
	if not position then
		return false, "alvo não encontrado: " .. tostring(step.to)
	end
	ctx.touch(inst or position)
	return true, "encostou"
end

ops.teleport = function(step)
	local position, inst = resolveTarget(step.to)
	if not position then
		return false, "alvo não encontrado: " .. tostring(step.to)
	end
	ctx.teleport(inst or position)
	task.wait(0.3)
	return true, "teleportado"
end

ops.wait = function(step)
	task.wait(math.clamp(tonumber(step.seconds) or 1, 0.1, 15))
	return true, nil
end

ops.around = function(step)
	aroundRadius = math.clamp(tonumber(step.radius) or 60, 5, 300)
	return true, nil
end

ops.state = function(_)
	return true, nil
end

ops.ui = function(_)
	local ok, result = ctx.act("ui", nil, 8)
	if not ok or type(result) ~= "table" then
		return false, "não consegui ler a interface: " .. tostring(result)
	end
	local issues = result.issues or {}
	if #issues == 0 then
		return true, ("%d elemento(s) visível(is), sem problemas"):format(result.elements or 0)
	end
	local lines = { ("%d problema(s) em %d elemento(s) visível(is):"):format(#issues, result.elements or 0) }
	for i = 1, math.min(#issues, 15) do
		table.insert(lines, ("  - %s: %s"):format(tostring(issues[i].path), tostring(issues[i].reason)))
	end
	return false, table.concat(lines, "\n")
end

ops.perf = function(_)
	local summary = perfSummary()
	local fps, hz, mem = summary.clientFps, summary.serverHz, summary.serverMem
	local bits = {}
	if fps then
		table.insert(bits, ("FPS do cliente %s/%s/%s (mín/média/máx)"):format(fps.min, fps.avg, fps.max))
	end
	if summary.lowFpsSeconds > 0 then
		table.insert(bits, ("%d s abaixo de 30 FPS"):format(summary.lowFpsSeconds))
	end
	if hz then
		table.insert(bits, ("servidor %s Hz em média"):format(hz.avg))
	end
	if mem then
		table.insert(bits, ("memória do servidor %s→%s MB"):format(mem.first, mem.last))
	end
	if summary.unanchored then
		table.insert(bits, ("%s peça(s) solta(s)"):format(summary.unanchored.last))
	end
	return true, if #bits > 0 then table.concat(bits, " · ") else "ainda sem amostras (espere 2 s)"
end

local function runStep(step: any): (boolean, string?)
	local op = ops[tostring(step.op)]
	if not op then
		return false, "passo desconhecido: " .. tostring(step.op)
	end
	local ok, success, detail = pcall(op, step)
	if not ok then
		return false, tostring(success)
	end
	return success == true, detail
end

-- Atalhos para as verificações (serverChecks): devolvem (ok, detalhe).
function ctx.walk(target: any, timeout: number?): (boolean, string?)
	return runStep({ op = "walk", to = target, timeout = timeout })
end
function ctx.turn(degrees: number): (boolean, string?)
	return runStep({ op = "turn", degrees = degrees })
end
function ctx.look(target: any): (boolean, string?)
	return runStep({ op = "look", at = target })
end
function ctx.move(direction: string, seconds: number?): (boolean, string?)
	return runStep({ op = "move", dir = direction, seconds = seconds or 1 })
end
-- Problemas da interface que o jogador está vendo agora: { elements, issues = { { path, reason } } }, ou nil e o motivo.
function ctx.uiReport(): (any, any)
	local ok, result = ctx.act("ui", nil, 8)
	if ok and type(result) == "table" then
		return result, nil
	end
	return nil, result
end
-- Resumo do desempenho até agora (FPS do cliente, Heartbeat e memória do servidor, instâncias, peças soltas).
function ctx.perf(): any
	return perfSummary()
end

local function doSteps(steps: any): any
	local results = {}
	aroundRadius = 40
	if type(steps) == "table" then
		for _, step in steps do
			local ok, detail = runStep(step)
			table.insert(results, { op = tostring(step.op), ok = ok, detail = detail })
		end
	end
	return { results = results, state = buildState(aroundRadius) }
end

-- Sessão interativa: o jogo fica conectado à ponte do servidor MCP (HttpService) e executa os passos que a IA manda.
local function interactiveLoop()
	local request = bridgeRequest

	local connected, lastError = false, "sem resposta"
	for _ = 1, 6 do
		local ok, response = request("POST", "/hello", {})
		if ok and response.Success then
			connected = true
			break
		end
		lastError = if ok then ("HTTP %d"):format(response.StatusCode) else tostring(response)
		task.wait(1.5)
	end
	if not connected then
		table.insert(
			notes,
			("o jogo não conseguiu falar com a ponte em 127.0.0.1:%s (%s): o HttpService precisa estar habilitado no jogo e a ponte aberta"):format(
				tostring(args.port),
				lastError
			)
		)
		finish()
		return
	end

	shotChannel = false -- no studio_play os prints são pedidos pela IA (passo shot)
	addMark("sessão interativa conectada")
	lastSnapshot = snapshotPlayer()
	local idleLimit = tonumber(args.idleSeconds) or 300
	local lastCommandAt = os.clock()
	local failures = 0
	while true do
		if os.clock() - lastCommandAt > idleLimit then
			table.insert(notes, ("sem comandos por %d s: o jogo foi encerrado"):format(idleLimit))
			break
		end
		local ok, response = request("GET", "/poll")
		if not ok then
			failures += 1
			if failures >= 5 then
				table.insert(notes, "perdi a conexão com a ponte: " .. tostring(response))
				break
			end
			task.wait(1)
		elseif response.StatusCode == 200 then
			failures = 0
			lastCommandAt = os.clock()
			local okDecode, command = pcall(HttpService.JSONDecode, HttpService, response.Body)
			if okDecode and type(command) == "table" then
				local finishing = command.op == "finish"
				local result
				if finishing then
					result = { ok = true, data = { finishing = true } }
				elseif command.op == "do" then
					local steps = if type(command.args) == "table" then command.args.steps else nil
					local okRun, data = pcall(doSteps, steps)
					result = if okRun then { ok = true, data = data } else { ok = false, error = tostring(data) }
				else
					result = { ok = false, error = "comando desconhecido: " .. tostring(command.op) }
				end
				request(
					"POST",
					"/result",
					{ id = command.id, ok = result.ok, data = result.data, error = result.error }
				)
				lastCommandAt = os.clock()
				if finishing then
					break
				end
			end
		elseif response.StatusCode == 204 then
			failures = 0
		elseif response.StatusCode == 403 or response.StatusCode == 404 then
			table.insert(notes, "a ponte encerrou a sessão")
			break
		else
			failures += 1
			if failures >= 5 then
				table.insert(notes, ("a ponte respondeu HTTP %d repetidamente"):format(response.StatusCode))
				break
			end
			task.wait(1)
		end
	end
	finish()
end

-- Roda um módulo de verificações/exploração com o ctx; erros viram verificações que falham.
local function runModule(label: string, moduleScript: Instance)
	local okRequire, moduleFn = pcall(require, moduleScript)
	if not okRequire then
		addCheck("server", ("(erro ao carregar %s)"):format(label), false, moduleFn)
		return
	end
	local okRun, err = pcall(moduleFn, ctx)
	if not okRun then
		addCheck("server", ("(erro em %s)"):format(label), false, err)
	end
end

if args.interactive then
	interactiveLoop()
	return
end

-- Prints pedidos pelo jogo (ctx.shot): avisa a ponte que o teste começou. Sem resposta, o teste segue sem eles.
if type(args.token) == "string" then
	for attempt = 1, 3 do
		local ok, response = bridgeRequest("POST", "/hello", {})
		if ok and response.Success then
			shotChannel = true
			break
		end
		if attempt == 3 then
			table.insert(
				notes,
				"prints pelo jogo indisponíveis: o teste não conseguiu falar com a ponte ("
					.. tostring(if ok then ("HTTP %d"):format(response.StatusCode) else response)
					.. ")"
			)
		else
			task.wait(1)
		end
	end
end

local serverChecks = script.Parent:FindFirstChild("Checks")
if serverChecks then
	runModule("verificações do servidor", serverChecks)
end
local explorer = if args.explore then script.Parent:FindFirstChild("Explore") else nil
if explorer then
	addMark("início da exploração")
	runModule("exploração automática", explorer)
	addMark("fim da exploração")
end

-- Observa o jogo pelo tempo restante.
local remaining = (args.durationSeconds or 10) - elapsed()
if remaining > 0 then
	task.wait(remaining)
end

-- Interface conferida no fim (checkUi): cada problema vira uma verificação que falha.
if args.checkUi == true then
	local result, problem = ctx.uiReport()
	if not result then
		addCheck("client", "interface: não consegui ler a interface", false, problem)
	elseif #(result.issues or {}) == 0 then
		addCheck(
			"client",
			("interface: %d elemento(s) visível(is), sem problemas"):format(result.elements or 0),
			true,
			nil
		)
	else
		for i = 1, math.min(#result.issues, 15) do
			local issue = result.issues[i]
			addCheck("client", "interface: " .. tostring(issue.path), false, issue.reason)
		end
	end
end

if
	args.hasClientChecks
	and not waitFor(function()
		return if clientChecksDone >= #Players:GetPlayers() then true else nil
	end, 15)
then
	table.insert(
		notes,
		("verificações do cliente terminaram em %d de %d clientes"):format(clientChecksDone, #Players:GetPlayers())
	)
end

finish()
