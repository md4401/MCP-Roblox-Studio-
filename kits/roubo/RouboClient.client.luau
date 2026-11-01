-- Kit Roubo — cliente: mostra só os prompts que valem para este jogador, deixa o dono passar pela
-- própria porta e mostra o HUD (carregando / base trancada) e os avisos.
local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local TweenService = game:GetService("TweenService")

local shared = ReplicatedStorage:WaitForChild("Roubo")
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent
local player = Players.LocalPlayer

local deadline = os.clock() + 10
while shared:GetAttribute("TagBase") == nil and os.clock() < deadline do
	task.wait(0.2)
end
local BASE_TAG = shared:GetAttribute("TagBase") or "BaseRoubo"

-- ------------------------------------------------------------------ prompts
local function updatePrompt(prompt: Instance)
	if not prompt:IsA("ProximityPrompt") then
		return
	end
	local audience = prompt:GetAttribute("Para")
	local mine = prompt:GetAttribute("Dono") == player.UserId
	if audience == "dono" then
		prompt.Enabled = mine
	elseif audience == "outros" then
		prompt.Enabled = not mine
	else
		prompt.Enabled = true
	end
end

local function watchPrompt(prompt: Instance)
	updatePrompt(prompt)
	prompt:GetAttributeChangedSignal("Dono"):Connect(function()
		updatePrompt(prompt)
	end)
end
for _, prompt in CollectionService:GetTagged("PromptRoubo") do
	watchPrompt(prompt)
end
CollectionService:GetInstanceAddedSignal("PromptRoubo"):Connect(watchPrompt)

-- ------------------------------------------------------------------ portas
local function myBase(): Model?
	for _, base in CollectionService:GetTagged(BASE_TAG) do
		if base:IsA("Model") and base:GetAttribute("Dono") == player.UserId then
			return base
		end
	end
	return nil
end

local function baseOfDoor(door: Instance): Instance?
	local current = door.Parent
	while current and current ~= workspace do
		if CollectionService:HasTag(current, BASE_TAG) then
			return current
		end
		current = current.Parent
	end
	return nil
end

local function updateDoor(door: Instance)
	if not door:IsA("BasePart") then
		return
	end
	local base = baseOfDoor(door)
	if base and base:GetAttribute("Dono") == player.UserId and door.CanCollide then
		door.CanCollide = false -- só neste cliente: o dono atravessa a própria porta trancada
	end
end

local function watchDoor(door: Instance)
	if not door:IsA("BasePart") then
		return
	end
	updateDoor(door)
	door:GetPropertyChangedSignal("CanCollide"):Connect(function()
		updateDoor(door)
	end)
	local base = baseOfDoor(door)
	if base then
		base:GetAttributeChangedSignal("Dono"):Connect(function()
			updateDoor(door)
		end)
	end
end
for _, door in CollectionService:GetTagged("PortaBase") do
	watchDoor(door)
end
CollectionService:GetInstanceAddedSignal("PortaBase"):Connect(watchDoor)

-- ------------------------------------------------------------------ HUD
local gui = Instance.new("ScreenGui")
gui.Name = "RouboUI"
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")

local hud = Instance.new("TextLabel")
hud.AnchorPoint = Vector2.new(0.5, 0)
hud.Position = UDim2.new(0.5, 0, 0, 60)
hud.Size = UDim2.fromOffset(440, 32)
hud.BackgroundColor3 = Color3.fromRGB(25, 25, 35)
hud.BackgroundTransparency = 0.3
hud.TextColor3 = Color3.new(1, 1, 1)
hud.FontFace = Font.fromEnum(Enum.Font.GothamBold)
hud.TextSize = 16
hud.Parent = gui
Instance.new("UICorner").Parent = hud

local elapsed = 0
RunService.Heartbeat:Connect(function(dt)
	elapsed += dt
	if elapsed < 0.25 then
		return
	end
	elapsed = 0
	local carrying = player:GetAttribute("Carregando")
	local base = myBase()
	if carrying then
		hud.Text = ("Carregando %s — leve até a sua base!"):format(tostring(carrying))
		hud.TextColor3 = Color3.fromRGB(255, 200, 80)
	elseif not base then
		hud.Text = "Sem base livre neste servidor"
		hud.TextColor3 = Color3.new(1, 1, 1)
	else
		local now = workspace:GetServerTimeNow()
		local lockedUntil = base:GetAttribute("TrancadaAte") or 0
		local cooldown = base:GetAttribute("TravaLiberaEm") or 0
		if now < lockedUntil then
			hud.Text = ("Base trancada: %d s"):format(math.ceil(lockedUntil - now))
			hud.TextColor3 = Color3.fromRGB(120, 220, 120)
		elseif now < cooldown then
			hud.Text = ("Base aberta — trancar de novo em %d s"):format(math.ceil(cooldown - now))
			hud.TextColor3 = Color3.fromRGB(255, 140, 120)
		else
			hud.Text = "Base aberta — tranque no botão da sua base"
			hud.TextColor3 = Color3.new(1, 1, 1)
		end
	end
end)

local toast = Instance.new("TextLabel")
toast.AnchorPoint = Vector2.new(0.5, 0)
toast.Position = UDim2.new(0.5, 0, 0, 100)
toast.Size = UDim2.fromOffset(480, 34)
toast.BackgroundTransparency = 1
toast.TextColor3 = Color3.fromRGB(255, 230, 120)
toast.TextStrokeTransparency = 0.3
toast.FontFace = Font.fromEnum(Enum.Font.GothamBold)
toast.TextSize = 22
toast.Text = ""
toast.Parent = gui

noticeRemote.OnClientEvent:Connect(function(text: string)
	if text == "" then
		return
	end
	toast.Text = tostring(text)
	toast.TextTransparency = 0
	local shown = toast.Text
	task.delay(2.5, function()
		if toast.Text == shown then
			TweenService:Create(toast, TweenInfo.new(0.4), { TextTransparency = 1 }):Play()
		end
	end)
end)
