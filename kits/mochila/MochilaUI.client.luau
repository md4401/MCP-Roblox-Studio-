-- Kit Mochila — HUD à esquerda ("Mochila 12/50") e avisos (mochila cheia, venda).
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local shared = ReplicatedStorage:WaitForChild("Mochila")
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent
local player = Players.LocalPlayer

local deadline = os.clock() + 10
while shared:GetAttribute("MostrarInterface") == nil and os.clock() < deadline do
	task.wait(0.2)
end
if shared:GetAttribute("MostrarInterface") == false then
	return
end

local gui = Instance.new("ScreenGui")
gui.Name = "MochilaUI"
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")

local frame = Instance.new("Frame")
frame.Name = "Carga"
frame.Position = UDim2.new(0, 12, 0.5, -130)
frame.Size = UDim2.fromOffset(150, 44)
frame.BackgroundColor3 = Color3.fromRGB(25, 25, 35)
frame.Parent = gui
Instance.new("UICorner").Parent = frame

local fill = Instance.new("Frame")
fill.Size = UDim2.fromScale(0, 1)
fill.BackgroundColor3 = Color3.fromRGB(90, 190, 110)
fill.Parent = frame
Instance.new("UICorner").Parent = fill

local label = Instance.new("TextLabel")
label.Size = UDim2.fromScale(1, 1)
label.BackgroundTransparency = 1
label.TextColor3 = Color3.new(1, 1, 1)
label.TextStrokeTransparency = 0.5
label.FontFace = Font.fromEnum(Enum.Font.GothamBold)
label.TextSize = 16
label.ZIndex = 2
label.Parent = frame

local function refresh()
	local total = player:GetAttribute("MochilaTotal") or 0
	local capacity = math.max(1, player:GetAttribute("MochilaCapacidade") or 1)
	local ratio = math.clamp(total / capacity, 0, 1)
	fill.BackgroundColor3 = if ratio >= 1 then Color3.fromRGB(210, 70, 60) else Color3.fromRGB(90, 190, 110)
	TweenService:Create(fill, TweenInfo.new(0.2), { Size = UDim2.fromScale(ratio, 1) }):Play()
	label.Text = ("Mochila %d/%d"):format(total, capacity)
end

player:GetAttributeChangedSignal("MochilaTotal"):Connect(refresh)
player:GetAttributeChangedSignal("MochilaCapacidade"):Connect(refresh)
refresh()

local toast = Instance.new("TextLabel")
toast.AnchorPoint = Vector2.new(0.5, 0)
toast.Position = UDim2.new(0.5, 0, 0, 110)
toast.Size = UDim2.fromOffset(420, 36)
toast.BackgroundTransparency = 1
toast.TextColor3 = Color3.fromRGB(255, 220, 90)
toast.TextStrokeTransparency = 0.3
toast.FontFace = Font.fromEnum(Enum.Font.GothamBold)
toast.TextSize = 22
toast.Text = ""
toast.Parent = gui

noticeRemote.OnClientEvent:Connect(function(text: string)
	toast.Text = tostring(text)
	toast.TextTransparency = 0
	local shown = toast.Text
	task.delay(2, function()
		if toast.Text == shown then
			TweenService:Create(toast, TweenInfo.new(0.4), { TextTransparency = 1 }):Play()
		end
	end)
end)
