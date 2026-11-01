--[[
	Harness do studio_run_playtest — lado do cliente.
	Inserido temporariamente pelo plugin AI Game Builder em StarterPlayerScripts/__RAGB_Playtest.
	Envia ao servidor do teste o Output e os erros do cliente e roda as verificações do cliente (se houver).
]]

local LogService = game:GetService("LogService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local ScriptContext = game:GetService("ScriptContext")

local MAX_MESSAGES = 300
local MESSAGE_TYPES = {
	[Enum.MessageType.MessageOutput] = "output",
	[Enum.MessageType.MessageInfo] = "info",
	[Enum.MessageType.MessageWarning] = "warning",
	[Enum.MessageType.MessageError] = "error",
}

local shared = ReplicatedStorage:WaitForChild("__RAGB_Playtest")
local report = shared:WaitForChild("Report") :: RemoteEvent
local player = Players.LocalPlayer
local sent = 0

local function send(kind: string, payload: { [string]: any })
	if kind == "log" then
		if sent >= MAX_MESSAGES then
			return
		end
		sent += 1
	end
	report:FireServer(kind, payload)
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

LogService.MessageOut:Connect(function(message, messageType)
	send("log", { type = MESSAGE_TYPES[messageType] or "output", message = message })
end)

ScriptContext.Error:Connect(function(message, stackTrace, script)
	send(
		"error",
		{ message = message, path = pathOf(script), line = parseLine(message, stackTrace), stack = stackTrace }
	)
end)

local clientChecks = shared:FindFirstChild("ClientChecks")
local actEvent = shared:FindFirstChild("Act")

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

-- Ações do jogador (pedidas pelo servidor do teste via RemoteEvent Act, ou chamadas direto nas verificações do
-- cliente). Experimental: usam APIs do cliente do Roblox; cada uma explica por que não funcionou.
local actions: { [string]: (any) -> any } = {}

function actions.prompt(prompt: any): any
	if typeof(prompt) ~= "Instance" or not prompt:IsA("ProximityPrompt") then
		error("o alvo não é um ProximityPrompt", 0)
	end
	if not prompt.Enabled then
		error("o prompt está desabilitado", 0)
	end
	local current = player.Character
	local root = current and current:FindFirstChild("HumanoidRootPart")
	local holder = prompt.Parent
	local position = nil
	if holder and holder:IsA("BasePart") then
		position = holder.Position
	elseif holder and holder:IsA("Attachment") then
		position = holder.WorldPosition
	end
	if root and position then
		local distance = ((root :: BasePart).Position - position).Magnitude
		if distance > prompt.MaxActivationDistance + 2 then
			error(
				("fora de alcance (%d studs; o prompt alcança %d)"):format(distance, prompt.MaxActivationDistance),
				0
			)
		end
	end
	prompt:InputHoldBegin()
	task.wait(math.max(prompt.HoldDuration, 0) + 0.15)
	prompt:InputHoldEnd()
	return "segurou o prompt"
end

function actions.activate(_: any): any
	local current = player.Character
	local tool = current and current:FindFirstChildWhichIsA("Tool")
	if not tool then
		error("nenhuma Tool equipada (use ctx.equip no servidor)", 0)
	end
	tool:Activate()
	task.wait(0.15)
	return "ativou " .. tool.Name
end

function actions.jump(_: any): any
	local current = player.Character
	local humanoid = current and current:FindFirstChildOfClass("Humanoid")
	if not humanoid then
		error("sem Humanoid", 0)
	end
	humanoid.Jump = true
	task.wait(0.3)
	return "pulou"
end

-- payload = { position = Vector3, lookAt = Vector3 } aponta a câmera (para os prints); { reset = true } volta ao normal.
function actions.camera(payload: any): any
	local camera = workspace.CurrentCamera
	if not camera then
		error("sem câmera", 0)
	end
	if type(payload) == "table" and payload.reset then
		camera.CameraType = Enum.CameraType.Custom
		return "câmera normal"
	end
	if type(payload) ~= "table" or typeof(payload.position) ~= "Vector3" or typeof(payload.lookAt) ~= "Vector3" then
		error("camera precisa de position e lookAt (Vector3)", 0)
	end
	camera.CameraType = Enum.CameraType.Scriptable
	camera.CFrame = CFrame.lookAt(payload.position, payload.lookAt)
	return "câmera apontada"
end

if actEvent and actEvent:IsA("RemoteEvent") then
	actEvent.OnClientEvent:Connect(function(id: any, op: any, payload: any)
		task.spawn(function()
			local fn = actions[tostring(op)]
			local ok, detail
			if fn then
				ok, detail = pcall(fn, payload)
			else
				ok, detail = false, "ação desconhecida: " .. tostring(op)
			end
			send("act", { id = id, ok = ok, detail = if detail ~= nil then tostring(detail) else nil })
		end)
	end)
end

if not clientChecks then
	return
end

local character = player.Character or player.CharacterAdded:Wait()
task.wait(1.5) -- deixa a interface e os scripts do cliente iniciarem

local playerGui = player:WaitForChild("PlayerGui")
local ctx = {}
ctx.player = player
ctx.character = character
ctx.gui = playerGui
function ctx.check(name: any, condition: any, detail: any): boolean
	send("check", {
		name = tostring(name),
		passed = condition and true or false,
		detail = if detail ~= nil then tostring(detail) else nil,
	})
	return condition and true or false
end
function ctx.log(...: any)
	local parts = {}
	for i = 1, select("#", ...) do
		parts[i] = tostring((select(i, ...)))
	end
	send("log", { type = "check", message = table.concat(parts, " ") })
end
ctx.wait = task.wait
ctx.find = resolvePath
function ctx.findGui(name: string): Instance?
	return playerGui:FindFirstChild(name, true)
end
function ctx.invoke(remotePath: string, ...: any): any
	local remote = resolvePath(remotePath)
	if not remote or not remote:IsA("RemoteFunction") then
		error("RemoteFunction não encontrada: " .. remotePath, 2)
	end
	return remote:InvokeServer(...)
end
function ctx.fire(remotePath: string, ...: any)
	local remote = resolvePath(remotePath)
	if not remote or not remote:IsA("RemoteEvent") then
		error("RemoteEvent não encontrado: " .. remotePath, 2)
	end
	remote:FireServer(...)
end
-- Ações do jogador: devolvem (ok, detalhe) em vez de dar erro.
function ctx.prompt(target: any): (boolean, string?)
	local inst = target
	if type(target) == "string" then
		inst = resolvePath(target)
	end
	if typeof(inst) == "Instance" and not inst:IsA("ProximityPrompt") then
		inst = inst:FindFirstChildWhichIsA("ProximityPrompt", true)
	end
	local ok, detail = pcall(actions.prompt, inst)
	return ok, if ok then nil else tostring(detail)
end
function ctx.activate(): (boolean, string?)
	local ok, detail = pcall(actions.activate, nil)
	return ok, if ok then nil else tostring(detail)
end
function ctx.jump(): (boolean, string?)
	local ok, detail = pcall(actions.jump, nil)
	return ok, if ok then nil else tostring(detail)
end
function ctx.camera(position: Vector3, lookAt: Vector3): (boolean, string?)
	local ok, detail = pcall(actions.camera, { position = position, lookAt = lookAt })
	return ok, if ok then nil else tostring(detail)
end

local okRequire, checkFn = pcall(require, clientChecks)
if not okRequire then
	ctx.check("(erro ao carregar as verificações do cliente)", false, checkFn)
else
	local okRun, err = pcall(checkFn, ctx)
	if not okRun then
		ctx.check("(erro nas verificações do cliente)", false, err)
	end
end
send("checksDone", {})
