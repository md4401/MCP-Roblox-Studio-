-- Kit Habilidades — cliente: atalhos (teclas e botões de toque), barra com recargas, investida e efeitos.
local ContextActionService = game:GetService("ContextActionService")
local Debris = game:GetService("Debris")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local shared = ReplicatedStorage:WaitForChild("Habilidades")
local Catalog = require(shared:WaitForChild("Catalogo"))
local useRemote = shared:WaitForChild("Usar") :: RemoteEvent
local cooldownRemote = shared:WaitForChild("Recarga") :: RemoteEvent
local dashRemote = shared:WaitForChild("Investida") :: RemoteEvent
local effectRemote = shared:WaitForChild("Efeito") :: RemoteEvent
local player = Players.LocalPlayer

for _, ability in Catalog do
	local ok, keyCode = pcall(function()
		return (Enum.KeyCode :: any)[ability.key]
	end)
	if not ok or not keyCode then
		warn(("[Habilidades] tecla inválida '%s' na habilidade %s"):format(tostring(ability.key), ability.id))
		continue
	end
	local actionName = "Habilidade_" .. ability.id
	ContextActionService:BindAction(actionName, function(_, state)
		if state == Enum.UserInputState.Begin then
			useRemote:FireServer(ability.id)
		end
		return Enum.ContextActionResult.Pass
	end, true, keyCode)
	ContextActionService:SetTitle(actionName, ability.name)
end

dashRemote.OnClientEvent:Connect(function(speed: number)
	local character = player.Character
	local root = character and character:FindFirstChild("HumanoidRootPart") :: BasePart?
	if root then
		root.AssemblyLinearVelocity = root.CFrame.LookVector * speed + Vector3.new(0, 15, 0)
	end
end)

effectRemote.OnClientEvent:Connect(function(kind: string, position: Vector3, radius: number)
	local sphere = Instance.new("Part")
	sphere.Shape = Enum.PartType.Ball
	sphere.Anchored = true
	sphere.CanCollide = false
	sphere.CanQuery = false
	sphere.CanTouch = false
	sphere.Material = Enum.Material.Neon
	sphere.Color = if kind == "heal" then Color3.fromRGB(90, 255, 140) else Color3.fromRGB(255, 170, 60)
	sphere.Transparency = 0.4
	sphere.Size = Vector3.new(1, 1, 1)
	sphere.Position = position
	sphere.Parent = workspace
	TweenService:Create(sphere, TweenInfo.new(0.35), { Size = Vector3.one * radius * 2, Transparency = 1 }):Play()
	Debris:AddItem(sphere, 0.4)
end)

local deadline = os.clock() + 10
while shared:GetAttribute("MostrarInterface") == nil and os.clock() < deadline do
	task.wait(0.2)
end
if shared:GetAttribute("MostrarInterface") == false then
	return
end

local gui = Instance.new("ScreenGui")
gui.Name = "HabilidadesUI"
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")

local barFrame = Instance.new("Frame")
barFrame.AnchorPoint = Vector2.new(0.5, 1)
barFrame.Position = UDim2.new(0.5, 0, 1, -36)
barFrame.Size = UDim2.fromOffset(#Catalog * 76, 68)
barFrame.BackgroundTransparency = 1
barFrame.Parent = gui
local layout = Instance.new("UIListLayout")
layout.FillDirection = Enum.FillDirection.Horizontal
layout.HorizontalAlignment = Enum.HorizontalAlignment.Center
layout.Padding = UDim.new(0, 8)
layout.Parent = barFrame

local overlays: { [string]: TextLabel } = {}
for index, ability in Catalog do
	local slot = Instance.new("Frame")
	slot.Name = ability.id
	slot.LayoutOrder = index
	slot.Size = UDim2.fromOffset(68, 68)
	slot.BackgroundColor3 = Color3.fromRGB(35, 35, 48)
	slot.Parent = barFrame
	Instance.new("UICorner").Parent = slot

	local title = Instance.new("TextLabel")
	title.Size = UDim2.fromScale(1, 1)
	title.BackgroundTransparency = 1
	title.TextColor3 = Color3.new(1, 1, 1)
	title.TextWrapped = true
	title.TextSize = 13
	title.FontFace = Font.fromEnum(Enum.Font.GothamBold)
	title.Text = ("[%s]\n%s"):format(ability.key, ability.name)
	title.Parent = slot

	local overlay = Instance.new("TextLabel")
	overlay.Size = UDim2.fromScale(1, 1)
	overlay.BackgroundColor3 = Color3.new(0, 0, 0)
	overlay.BackgroundTransparency = 0.35
	overlay.TextColor3 = Color3.new(1, 1, 1)
	overlay.TextSize = 22
	overlay.FontFace = Font.fromEnum(Enum.Font.GothamBlack)
	overlay.Visible = false
	overlay.ZIndex = 2
	overlay.Parent = slot
	Instance.new("UICorner").Parent = overlay
	overlays[ability.id] = overlay
end

cooldownRemote.OnClientEvent:Connect(function(abilityId: string, seconds: number, reason: string?)
	local overlay = overlays[abilityId]
	if not overlay then
		return
	end
	if type(reason) == "string" then
		-- Uso recusado (ex.: nível baixo): mostra o motivo por um instante.
		overlay.Text = reason
		overlay.TextSize = 13
		overlay.Visible = true
		task.delay(1.2, function()
			overlay.TextSize = 22
			overlay.Visible = false
		end)
		return
	end
	local endsAt = os.clock() + seconds
	overlay.Visible = true
	task.spawn(function()
		while os.clock() < endsAt do
			overlay.Text = tostring(math.ceil(endsAt - os.clock()))
			task.wait(0.1)
		end
		overlay.Visible = false
	end)
end)
