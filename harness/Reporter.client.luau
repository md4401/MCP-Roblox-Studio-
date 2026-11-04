--[[
	Harness do studio_run_playtest — lado do cliente.
	Inserido temporariamente pelo plugin AI Game Builder em StarterPlayerScripts/__RAGB_Playtest.
	Envia ao servidor do teste o Output e os erros do cliente e roda as verificações do cliente (se houver).
]]

local HttpService = game:GetService("HttpService")
local LogService = game:GetService("LogService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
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
local argsValue = shared:FindFirstChild("Args")
local okArgs, decodedArgs = pcall(function()
	return HttpService:JSONDecode((argsValue :: StringValue).Value)
end)
local args = if okArgs and type(decodedArgs) == "table" then decodedArgs else {}

-- Quadradinhos magenta nos cantos da tela: o servidor MCP os acha nos prints e recorta só a área do jogo.
local MARKER_GUI = "__RAGB_Marcadores"
local function showMarkers()
	local playerGui = player:WaitForChild("PlayerGui", 20)
	if not playerGui or playerGui:FindFirstChild(MARKER_GUI) then
		return
	end
	local gui = Instance.new("ScreenGui")
	gui.Name = MARKER_GUI
	gui.IgnoreGuiInset = true
	gui.ResetOnSpawn = false
	gui.DisplayOrder = 100000
	pcall(function()
		(gui :: any).ScreenInsets = Enum.ScreenInsets.None
	end)
	for _, corner in { Vector2.new(0, 0), Vector2.new(1, 0), Vector2.new(0, 1), Vector2.new(1, 1) } do
		local square = Instance.new("Frame")
		square.AnchorPoint = corner
		square.Position = UDim2.fromScale(corner.X, corner.Y)
		square.Size = UDim2.fromOffset(10, 10)
		square.BackgroundColor3 = Color3.fromRGB(255, 0, 255)
		square.BorderSizePixel = 0
		square.Parent = gui
	end
	gui.Parent = playerGui
end
if args.markers == true then
	task.spawn(showMarkers)
end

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

-- ------------------------------------------------------------------ andar e câmera (studio_play)
-- Quem anda é o cliente (dono do personagem): Humanoid:Move a cada quadro, DEPOIS dos controles do jogador
-- (prioridade Last), então o movimento vence o "sem teclas apertadas" dos controles padrão.
local rig = { active = false, yaw = 0, pitch = -0.25, distance = 14, height = 3 }

local function characterParts(): (BasePart?, Humanoid?)
	local current = player.Character
	if not current then
		return nil, nil
	end
	return current:FindFirstChild("HumanoidRootPart") :: BasePart?, current:FindFirstChildOfClass("Humanoid")
end

local function unbindStep(name: string)
	pcall(RunService.UnbindFromRenderStep, RunService, name)
end

-- Para onde a câmera aponta: 0 = norte (-Z), 90 = leste (+X); pitch positivo = olhando para cima.
local function cameraHeading(): (number, number)
	local camera = workspace.CurrentCamera
	if not camera then
		return 0, 0
	end
	local look = camera.CFrame.LookVector
	return math.deg(math.atan2(look.X, -look.Z)) % 360, math.deg(math.asin(math.clamp(look.Y, -1, 1)))
end

-- Liga a câmera "orbital" controlada por script (segue o personagem; yaw/pitch mudam só por comando).
local function startRig()
	if rig.active then
		return
	end
	local camera = workspace.CurrentCamera
	if not camera then
		error("sem câmera", 0)
	end
	local look = camera.CFrame.LookVector
	rig.yaw = math.atan2(-look.X, -look.Z)
	rig.pitch = math.asin(math.clamp(look.Y, -1, 1))
	local rootPart = characterParts()
	if rootPart then
		rig.distance = math.clamp((camera.CFrame.Position - rootPart.Position).Magnitude, 6, 40)
	end
	rig.active = true
	camera.CameraType = Enum.CameraType.Scriptable
	unbindStep("RAGBRig")
	RunService:BindToRenderStep("RAGBRig", Enum.RenderPriority.Camera.Value + 1, function()
		local cam = workspace.CurrentCamera
		local part = characterParts()
		if not cam or not part then
			return
		end
		local focus = part.Position + Vector3.new(0, rig.height, 0)
		cam.CFrame = CFrame.new(focus)
			* CFrame.Angles(0, rig.yaw, 0)
			* CFrame.Angles(rig.pitch, 0, 0)
			* CFrame.new(0, 0, rig.distance)
	end)
end

local function stopRig()
	unbindStep("RAGBRig")
	rig.active = false
	local camera = workspace.CurrentCamera
	if camera then
		camera.CameraType = Enum.CameraType.Custom
	end
end

local function describeHeading(): string
	local heading, pitch = cameraHeading()
	return ("câmera para %d° (pitch %d°)"):format(math.floor(heading + 0.5), math.floor(pitch + 0.5))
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
		stopRig()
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

-- payload = { waypoints = { Vector3… }, jumps = { bool… }, timeout = s }. Devolve { reached, distance, blocked }.
function actions.walk(payload: any): any
	local points = if type(payload) == "table" then payload.waypoints else nil
	if type(points) ~= "table" or #points == 0 then
		error("sem pontos para andar", 0)
	end
	local jumps = payload.jumps or {}
	local rootPart, humanoid = characterParts()
	if not rootPart or not humanoid then
		error("sem personagem", 0)
	end
	local deadline = os.clock() + math.clamp(tonumber(payload.timeout) or 20, 1, 90)
	local index = 1
	local steering = true
	local blocked = false
	unbindStep("RAGBWalk")
	RunService:BindToRenderStep("RAGBWalk", Enum.RenderPriority.Last.Value, function()
		if not steering then
			return
		end
		local target = points[index]
		local current = characterParts()
		if not target or not current then
			return
		end
		local delta = target - current.Position
		local flat = Vector3.new(delta.X, 0, delta.Z)
		humanoid:Move(if flat.Magnitude > 0.2 then flat.Unit else Vector3.zero, false)
	end)
	local lastPosition, lastProgress, stuckJumps = rootPart.Position, os.clock(), 0
	while os.clock() < deadline and index <= #points do
		task.wait(0.05)
		local current = characterParts()
		if not current then
			break
		end
		local target = points[index]
		local delta = target - current.Position
		local flat = Vector3.new(delta.X, 0, delta.Z).Magnitude
		local isLast = index == #points
		if flat < (if isLast then 3.5 else 2.5) and math.abs(delta.Y) < 8 then
			if jumps[index] then
				humanoid.Jump = true
			end
			index += 1
			lastPosition, lastProgress, stuckJumps = current.Position, os.clock(), 0
		else
			if jumps[index] and flat < 6 then
				humanoid.Jump = true
			end
			if (current.Position - lastPosition).Magnitude > 0.8 then
				lastPosition, lastProgress = current.Position, os.clock()
			elseif os.clock() - lastProgress > 1.2 then
				-- Parado: tenta pular um obstáculo; se continuar, desiste.
				stuckJumps += 1
				if stuckJumps > 3 then
					blocked = true
					break
				end
				humanoid.Jump = true
				lastProgress = os.clock()
			end
		end
	end
	steering = false
	unbindStep("RAGBWalk")
	humanoid:Move(Vector3.zero, false)
	local finalRoot = characterParts()
	local last = points[#points]
	local distance = -1
	if finalRoot then
		distance = (Vector3.new(last.X, 0, last.Z) - Vector3.new(finalRoot.Position.X, 0, finalRoot.Position.Z)).Magnitude
	end
	return { reached = index > #points, distance = math.floor(distance * 10 + 0.5) / 10, blocked = blocked }
end

-- payload = { dir = "forward"|"back"|"left"|"right", seconds = n }: anda na direção da câmera.
function actions.move(payload: any): string
	local rootPart, humanoid = characterParts()
	if not rootPart or not humanoid then
		error("sem personagem", 0)
	end
	local dirName = tostring(type(payload) == "table" and payload.dir or "forward")
	if dirName ~= "forward" and dirName ~= "back" and dirName ~= "left" and dirName ~= "right" then
		error("direção inválida: " .. dirName, 0)
	end
	local seconds = math.clamp(tonumber(type(payload) == "table" and payload.seconds or 1) or 1, 0.1, 10)
	local startPosition = rootPart.Position
	local steering = true
	unbindStep("RAGBMove")
	RunService:BindToRenderStep("RAGBMove", Enum.RenderPriority.Last.Value, function()
		if not steering then
			return
		end
		local camera = workspace.CurrentCamera
		local look = if camera then camera.CFrame.LookVector else Vector3.new(0, 0, -1)
		local forward = Vector3.new(look.X, 0, look.Z)
		forward = if forward.Magnitude < 0.05 then Vector3.new(0, 0, -1) else forward.Unit
		local right = Vector3.new(-forward.Z, 0, forward.X)
		local direction = forward
		if dirName == "back" then
			direction = -forward
		elseif dirName == "left" then
			direction = -right
		elseif dirName == "right" then
			direction = right
		end
		humanoid:Move(direction, false)
	end)
	local started = os.clock()
	while os.clock() - started < seconds do
		task.wait(0.05)
	end
	steering = false
	unbindStep("RAGBMove")
	humanoid:Move(Vector3.zero, false)
	local finalRoot = characterParts()
	local moved = if finalRoot then (finalRoot.Position - startPosition).Magnitude else 0
	return ("andou %d studs para %s"):format(math.floor(moved + 0.5), dirName)
end

-- payload = { degrees = n }: positivo vira para a direita.
function actions.turn(payload: any): string
	startRig()
	rig.yaw -= math.rad(tonumber(type(payload) == "table" and payload.degrees or 0) or 0)
	task.wait(0.1)
	return describeHeading()
end

-- payload = { degrees = n }: positivo olha para cima.
function actions.pitch(payload: any): string
	startRig()
	rig.pitch =
		math.clamp(rig.pitch + math.rad(tonumber(type(payload) == "table" and payload.degrees or 0) or 0), -1.35, 1.35)
	task.wait(0.1)
	return describeHeading()
end

-- payload = { at = Vector3 }: aponta a câmera para um ponto.
function actions.look(payload: any): string
	if type(payload) ~= "table" or typeof(payload.at) ~= "Vector3" then
		error("look precisa de at (Vector3)", 0)
	end
	startRig()
	local rootPart = characterParts()
	local focus = if rootPart
		then rootPart.Position + Vector3.new(0, rig.height, 0)
		else workspace.CurrentCamera.CFrame.Position
	local delta = (payload.at :: Vector3) - focus
	if delta.Magnitude < 0.5 then
		error("o ponto está em cima do jogador", 0)
	end
	rig.yaw = math.atan2(-delta.X, -delta.Z)
	rig.pitch = math.clamp(math.asin(math.clamp(delta.Y / delta.Magnitude, -1, 1)), -1.2, 1.2)
	task.wait(0.1)
	return describeHeading()
end

function actions.state(_: any): any
	local heading, pitch = cameraHeading()
	return { heading = heading, pitch = pitch, rig = rig.active }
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
			-- Tabelas (ex.: { reached = true }) vão como estão; o resto vira texto.
			local sent = detail
			if type(detail) ~= "table" then
				sent = if detail ~= nil then tostring(detail) else nil
			end
			send("act", { id = id, ok = ok, detail = sent })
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
