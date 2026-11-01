-- Kit Coleta — cliente: golpeia com Tools que têm o atributo FerramentaColeta e mostra avisos.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local shared = ReplicatedStorage:WaitForChild("Coleta")
local hitRemote = shared:WaitForChild("Golpear") :: RemoteEvent
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent
local player = Players.LocalPlayer
local mouse = player:GetMouse()

local lastSwing = 0

local function swing(tool: Tool)
	local now = os.clock()
	if now - lastSwing < (shared:GetAttribute("Intervalo") or 0.4) then
		return
	end
	lastSwing = now
	-- O servidor valida tudo; o alvo sob o cursor é só uma sugestão (sem alvo, ele escolhe o mais próximo).
	hitRemote:FireServer(mouse.Target)
	local grip = tool.Grip
	tool.Grip = grip * CFrame.Angles(math.rad(-70), 0, 0)
	task.delay(0.15, function()
		tool.Grip = grip
	end)
end

local function watchTool(tool: Instance)
	if
		tool:IsA("Tool")
		and tool:GetAttribute("FerramentaColeta") == true
		and not tool:GetAttribute("_ColetaLigada")
	then
		tool:SetAttribute("_ColetaLigada", true)
		tool.Activated:Connect(function()
			swing(tool)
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
	watchContainer(character)
	watchContainer(player:WaitForChild("Backpack"))
end)
if player.Character then
	watchContainer(player.Character)
end

local gui = Instance.new("ScreenGui")
gui.Name = "ColetaAvisos"
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")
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
