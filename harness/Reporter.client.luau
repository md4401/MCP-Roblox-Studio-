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

-- ------------------------------------------------------------------ interface (passo ui, ctx.uiReport, checkUi)
local GuiService = game:GetService("GuiService")
local MAX_UI_ISSUES = 30

local function guiPath(inst: Instance): string
	local parts = {}
	local current: Instance? = inst
	while current and current.Name ~= "PlayerGui" and current ~= game do
		table.insert(parts, 1, current.Name)
		current = current.Parent
	end
	return table.concat(parts, "/")
end

-- Visível de verdade: o próprio objeto e todos os GuiObjects acima com Visible, e a ScreenGui habilitada.
local function reallyVisible(object: GuiObject, screen: ScreenGui): boolean
	local current: Instance? = object
	while current and current ~= screen do
		if current:IsA("GuiObject") and not (current :: GuiObject).Visible then
			return false
		end
		current = current.Parent
	end
	return screen.Enabled
end

local function insideScrolling(object: Instance, screen: Instance): boolean
	local current = object.Parent
	while current and current ~= screen do
		if current:IsA("ScrollingFrame") then
			return true
		end
		current = current.Parent
	end
	return false
end

local function rectOf(object: GuiObject, screen: ScreenGui, inset: Vector2): (Vector2, Vector2)
	local position = object.AbsolutePosition
	if not screen.IgnoreGuiInset then
		position += inset
	end
	return position, object.AbsoluteSize
end

local function overlapArea(aPos: Vector2, aSize: Vector2, bPos: Vector2, bSize: Vector2): number
	local w = math.min(aPos.X + aSize.X, bPos.X + bSize.X) - math.max(aPos.X, bPos.X)
	local h = math.min(aPos.Y + aSize.Y, bPos.Y + bSize.Y) - math.max(aPos.Y, bPos.Y)
	return if w > 0 and h > 0 then w * h else 0
end

-- Problemas que o jogador veria: texto que não cabe, elemento fora da tela ou cortado, botões sobrepostos,
-- texto ou botão pequenos demais. Ignora a interface do próprio teste.
function actions.ui(_: any): any
	local playerGui = player:FindFirstChildOfClass("PlayerGui")
	local camera = workspace.CurrentCamera
	if not playerGui or not camera then
		error("sem PlayerGui ou câmera", 0)
	end
	local screenSize = camera.ViewportSize
	local inset = GuiService:GetGuiInset()
	local issues = {}
	local count = 0
	local buttons = {}
	local function add(object: Instance, reason: string)
		if #issues < MAX_UI_ISSUES then
			table.insert(issues, { path = guiPath(object), reason = reason })
		end
	end
	for _, screen in playerGui:GetChildren() do
		if not screen:IsA("ScreenGui") or string.sub(screen.Name, 1, 7) == "__RAGB_" or not screen.Enabled then
			continue
		end
		for _, object in screen:GetDescendants() do
			if not object:IsA("GuiObject") or not reallyVisible(object, screen) then
				continue
			end
			local position, size = rectOf(object, screen, inset)
			if size.X < 1 or size.Y < 1 then
				continue
			end
			count += 1
			local scrolled = insideScrolling(object, screen)
			-- Fora da tela (inteiro ou boa parte).
			if not scrolled then
				local visibleArea = overlapArea(position, size, Vector2.zero, screenSize)
				local area = size.X * size.Y
				if visibleArea <= 0 then
					add(object, "fora da tela")
				elseif visibleArea < area * 0.85 then
					add(
						object,
						("cortado pela borda da tela (%d%% visível)"):format(math.floor(visibleArea / area * 100))
					)
				end
				-- Cortado por um pai com ClipsDescendants.
				local parent = object.Parent
				if parent and parent:IsA("GuiObject") and (parent :: GuiObject).ClipsDescendants then
					local parentPos, parentSize = rectOf(parent :: GuiObject, screen, inset)
					local inside = overlapArea(position, size, parentPos, parentSize)
					if inside < area * 0.85 then
						add(object, ("cortado por %s (ClipsDescendants)"):format(parent.Name))
					end
				end
			end
			-- Texto.
			if object:IsA("TextLabel") or object:IsA("TextButton") or object:IsA("TextBox") then
				local textObject = object :: any
				local content = tostring(textObject.Text)
				if content ~= "" and not textObject.TextFits then
					add(object, ('texto não cabe: "%s"'):format(string.sub(content, 1, 40)))
				end
				if content ~= "" and not textObject.TextScaled and textObject.TextSize < 12 then
					add(object, ("texto pequeno demais (%d px)"):format(math.floor(textObject.TextSize)))
				end
			end
			-- Botões.
			if object:IsA("GuiButton") then
				if size.X < 32 or size.Y < 32 then
					add(
						object,
						("botão pequeno para tocar (%dx%d px; o mínimo confortável é 32)"):format(
							math.floor(size.X),
							math.floor(size.Y)
						)
					)
				end
				table.insert(buttons, { object = object, position = position, size = size })
			end
		end
	end
	-- Botões sobrepostos (um tampa o outro): conta só pares que não são pai e filho.
	for i = 1, #buttons do
		for j = i + 1, #buttons do
			local a, b = buttons[i], buttons[j]
			if a.object:IsAncestorOf(b.object) or b.object:IsAncestorOf(a.object) then
				continue
			end
			local smaller = math.min(a.size.X * a.size.Y, b.size.X * b.size.Y)
			if overlapArea(a.position, a.size, b.position, b.size) > smaller * 0.3 then
				add(b.object, ("botão sobreposto a %s"):format(guiPath(a.object)))
			end
		end
	end
	return {
		elements = count,
		issues = issues,
		screen = { math.floor(screenSize.X + 0.5), math.floor(screenSize.Y + 0.5) },
	}
end

-- ------------------------------------------------------------------ desempenho do cliente
-- Quadros por segundo (contados no RenderStepped) e memória, enviados ao servidor do teste a cada 2 s.
do
	local Stats = game:GetService("Stats")
	local frames = 0
	local fpsBatch = {}
	RunService.RenderStepped:Connect(function()
		frames += 1
	end)
	task.spawn(function()
		local seconds = 0
		while true do
			task.wait(1)
			table.insert(fpsBatch, frames)
			frames = 0
			seconds += 1
			if seconds % 2 == 0 then
				local okMemory, memory = pcall(Stats.GetTotalMemoryUsageMb, Stats)
				report:FireServer("perf", { fps = fpsBatch, mem = if okMemory then memory else nil })
				fpsBatch = {}
			end
		end
	end)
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
function ctx.uiReport(): any
	return actions.ui(nil)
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
