-- Kit Limpeza — cliente: limpa enquanto o clique está pressionado, abre barreiras liberadas e mostra o HUD.
local CollectionService = game:GetService("CollectionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local shared = ReplicatedStorage:WaitForChild("Limpeza")
local cleanRemote = shared:WaitForChild("Limpar") :: RemoteEvent
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent
local player = Players.LocalPlayer
local mouse = player:GetMouse()

-- A tag das barreiras vem do Config do servidor (atributo replicado); o padrão é "BarreiraZona".
local deadline = os.clock() + 10
while shared:GetAttribute("TagBarreira") == nil and os.clock() < deadline do
	task.wait(0.2)
end
local BARRIER_TAG = shared:GetAttribute("TagBarreira") or "BarreiraZona"

-- ------------------------------------------------------------------ esfregão
local holding = false

local function startCleaning()
	if holding then
		return
	end
	holding = true
	task.spawn(function()
		while holding do
			-- O servidor valida tudo; o alvo é só uma sugestão (sem alvo, ele escolhe a mancha mais próxima).
			cleanRemote:FireServer(mouse.Target)
			task.wait(0.15)
		end
	end)
end

local function watchTool(tool: Instance)
	if
		tool:IsA("Tool")
		and tool:GetAttribute("FerramentaLimpeza") == true
		and not tool:GetAttribute("_LimpezaLigada")
	then
		tool:SetAttribute("_LimpezaLigada", true)
		tool.Activated:Connect(startCleaning)
		tool.Deactivated:Connect(function()
			holding = false
		end)
		tool.Unequipped:Connect(function()
			holding = false
		end)
	end
end

local function watchContainer(container: Instance)
	for _, child in container:GetChildren() do
		watchTool(child)
	end
	container.ChildAdded:Connect(watchTool)
end

watchContainer(player:WaitForChild("Backpack"))
player.CharacterAdded:Connect(function(character)
	holding = false
	watchContainer(character)
	watchContainer(player:WaitForChild("Backpack"))
end)
if player.Character then
	watchContainer(player.Character)
end

-- ------------------------------------------------------------------ barreiras (só neste cliente)
local original: { [BasePart]: { number | boolean } } = {}

local function updateBarrier(part: Instance)
	if not part:IsA("BasePart") then
		return
	end
	local zone = part:GetAttribute("Zona")
	local unlocked = player:GetAttribute("ZonaLiberada") or 1
	if not original[part] then
		original[part] = { part.Transparency, part.CanCollide }
	end
	if type(zone) == "number" and zone <= unlocked then
		part.CanCollide = false
		part.Transparency = 0.9
	else
		part.Transparency = original[part][1] :: number
		part.CanCollide = original[part][2] :: boolean
	end
end

local function updateBarriers()
	for _, part in CollectionService:GetTagged(BARRIER_TAG) do
		updateBarrier(part)
	end
end
CollectionService:GetInstanceAddedSignal(BARRIER_TAG):Connect(updateBarrier)
player:GetAttributeChangedSignal("ZonaLiberada"):Connect(updateBarriers)
updateBarriers()

-- ------------------------------------------------------------------ HUD
local gui = Instance.new("ScreenGui")
gui.Name = "LimpezaUI"
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")

local hud = Instance.new("TextLabel")
hud.AnchorPoint = Vector2.new(0.5, 0)
hud.Position = UDim2.new(0.5, 0, 0, 60)
hud.Size = UDim2.fromOffset(420, 32)
hud.BackgroundColor3 = Color3.fromRGB(25, 25, 35)
hud.BackgroundTransparency = 0.3
hud.TextColor3 = Color3.new(1, 1, 1)
hud.FontFace = Font.fromEnum(Enum.Font.GothamBold)
hud.TextSize = 16
hud.Parent = gui
Instance.new("UICorner").Parent = hud

local function refresh()
	local zone = player:GetAttribute("ZonaLiberada") or 1
	local progress = player:GetAttribute("ZonaProgresso") or 0
	local goal = player:GetAttribute("ZonaMeta") or 0
	if goal > 0 then
		hud.Text = ("Zona %d  ·  %d/%d manchas para liberar a zona %d"):format(
			zone,
			math.min(progress, goal),
			goal,
			zone + 1
		)
	else
		hud.Text = ("Zona %d  ·  todas as zonas liberadas"):format(zone)
	end
end
for _, attribute in { "ZonaLiberada", "ZonaProgresso", "ZonaMeta" } do
	player:GetAttributeChangedSignal(attribute):Connect(refresh)
end
refresh()

local toast = Instance.new("TextLabel")
toast.AnchorPoint = Vector2.new(0.5, 0)
toast.Position = UDim2.new(0.5, 0, 0, 150)
toast.Size = UDim2.fromOffset(360, 30)
toast.BackgroundTransparency = 1
toast.TextColor3 = Color3.fromRGB(255, 240, 150)
toast.TextStrokeTransparency = 0.3
toast.FontFace = Font.fromEnum(Enum.Font.GothamBold)
toast.TextSize = 20
toast.Text = ""
toast.Parent = gui

noticeRemote.OnClientEvent:Connect(function(text: string)
	toast.Text = tostring(text)
	toast.TextTransparency = 0
	local shown = toast.Text
	task.delay(1.2, function()
		if toast.Text == shown then
			TweenService:Create(toast, TweenInfo.new(0.3), { TextTransparency = 1 }):Play()
		end
	end)
end)
