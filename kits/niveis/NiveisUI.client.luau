-- Kit Níveis — barra de XP (parte de baixo da tela) e aviso de subida de nível.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local shared = ReplicatedStorage:WaitForChild("Niveis")
local levelUpRemote = shared:WaitForChild("SubiuDeNivel") :: RemoteEvent
local player = Players.LocalPlayer

local deadline = os.clock() + 10
while shared:GetAttribute("MostrarInterface") == nil and os.clock() < deadline do
	task.wait(0.2)
end
if shared:GetAttribute("MostrarInterface") == false then
	return
end

local gui = Instance.new("ScreenGui")
gui.Name = "NiveisUI"
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")

local bar = Instance.new("Frame")
bar.Name = "BarraXP"
bar.AnchorPoint = Vector2.new(0.5, 1)
bar.Position = UDim2.new(0.5, 0, 1, -8)
bar.Size = UDim2.new(0.4, 0, 0, 18)
bar.BackgroundColor3 = Color3.fromRGB(25, 25, 35)
bar.Parent = gui
Instance.new("UICorner").Parent = bar

local fill = Instance.new("Frame")
fill.Size = UDim2.fromScale(0, 1)
fill.BackgroundColor3 = Color3.fromRGB(90, 170, 255)
fill.Parent = bar
Instance.new("UICorner").Parent = fill

local label = Instance.new("TextLabel")
label.Size = UDim2.fromScale(1, 1)
label.BackgroundTransparency = 1
label.TextColor3 = Color3.new(1, 1, 1)
label.TextStrokeTransparency = 0.5
label.TextScaled = true
label.FontFace = Font.fromEnum(Enum.Font.GothamBold)
label.ZIndex = 2
label.Parent = bar

local function refresh()
	local level = player:GetAttribute("Nivel") or 1
	local xp = player:GetAttribute("XP") or 0
	local start = player:GetAttribute("XPNivel") or 0
	local nextXp = player:GetAttribute("XPProximo") or 1
	local span = math.max(1, nextXp - start)
	local ratio = math.clamp((xp - start) / span, 0, 1)
	TweenService:Create(fill, TweenInfo.new(0.3), { Size = UDim2.fromScale(ratio, 1) }):Play()
	label.Text = ("Nível %d  ·  %d / %d XP"):format(level, xp - start, span)
end

for _, attribute in { "Nivel", "XP", "XPNivel", "XPProximo" } do
	player:GetAttributeChangedSignal(attribute):Connect(refresh)
end
refresh()

levelUpRemote.OnClientEvent:Connect(function(level: number)
	local toast = Instance.new("TextLabel")
	toast.AnchorPoint = Vector2.new(0.5, 0.5)
	toast.Position = UDim2.fromScale(0.5, 0.35)
	toast.Size = UDim2.new(0.35, 0, 0, 60)
	toast.BackgroundTransparency = 1
	toast.TextColor3 = Color3.fromRGB(255, 220, 90)
	toast.TextStrokeTransparency = 0.2
	toast.TextScaled = true
	toast.FontFace = Font.fromEnum(Enum.Font.GothamBlack)
	toast.Text = ("Nível %d!"):format(level)
	toast.Parent = gui
	task.delay(1.5, function()
		local tween =
			TweenService:Create(toast, TweenInfo.new(0.5), { TextTransparency = 1, TextStrokeTransparency = 1 })
		tween:Play()
		tween.Completed:Wait()
		toast:Destroy()
	end)
end)
