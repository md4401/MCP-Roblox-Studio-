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
if not clientChecks then
	return
end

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
