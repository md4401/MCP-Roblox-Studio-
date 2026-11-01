--[[
	Harness do studio_run_playtest — lado do servidor.
	Inserido temporariamente pelo plugin AI Game Builder em ServerScriptService/__RAGB_Playtest e removido
	quando o teste termina. Não edite: é gerado a cada playtest.

	1. Espera o jogador e o personagem.
	2. Roda as verificações do servidor (ModuleScript Checks, se houver).
	3. Observa o jogo pelo tempo pedido, coletando Output e erros do servidor e do cliente.
	4. Espera as verificações do cliente e encerra com StudioTestService:EndTest(resultado em JSON).
]]

local HttpService = game:GetService("HttpService")
local LogService = game:GetService("LogService")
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
function ctx.moveTo(target: any, timeout: number?): boolean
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

-- Marca um momento do teste (aparece na "linha do tempo" e é cruzado com os prints).
function ctx.mark(label: any)
	if #timeline < MAX_MARKS then
		table.insert(timeline, { t = elapsed(), wall = DateTime.now().UnixTimestampMillis, label = tostring(label) })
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
function ctx.act(op: string, payload: any?, timeout: number?): (boolean, string?)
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

local serverChecks = script.Parent:FindFirstChild("Checks")
if serverChecks then
	runModule("verificações do servidor", serverChecks)
end
local explorer = if args.explore then script.Parent:FindFirstChild("Explore") else nil
if explorer then
	ctx.mark("início da exploração")
	runModule("exploração automática", explorer)
	ctx.mark("fim da exploração")
end

-- Observa o jogo pelo tempo restante.
local remaining = (args.durationSeconds or 10) - elapsed()
if remaining > 0 then
	task.wait(remaining)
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
