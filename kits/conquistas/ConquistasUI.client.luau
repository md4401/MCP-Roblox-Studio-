-- Kit Conquistas — avisos de conquista desbloqueada e de recompensa diária.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local shared = ReplicatedStorage:WaitForChild("Conquistas")
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent

local deadline = os.clock() + 10
while shared:GetAttribute("MostrarInterface") == nil and os.clock() < deadline do
	task.wait(0.2)
end
if shared:GetAttribute("MostrarInterface") == false then
	return
end

local gui = Instance.new("ScreenGui")
gui.Name = "ConquistasUI"
gui.ResetOnSpawn = false
gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")

local stack = Instance.new("Frame")
stack.AnchorPoint = Vector2.new(0, 1)
stack.Position = UDim2.new(0, 12, 1, -90)
stack.Size = UDim2.new(0.3, 0, 0.4, 0)
stack.BackgroundTransparency = 1
stack.Parent = gui
local layout = Instance.new("UIListLayout")
layout.VerticalAlignment = Enum.VerticalAlignment.Bottom
layout.Padding = UDim.new(0, 6)
layout.Parent = stack

noticeRemote.OnClientEvent:Connect(function(message: string)
	local toast = Instance.new("TextLabel")
	toast.Size = UDim2.new(1, 0, 0, 44)
	toast.BackgroundColor3 = Color3.fromRGB(120, 80, 20)
	toast.TextColor3 = Color3.fromRGB(255, 235, 170)
	toast.TextWrapped = true
	toast.TextSize = 16
	toast.FontFace = Font.fromEnum(Enum.Font.GothamBold)
	toast.Text = "🏆 " .. message
	toast.Parent = stack
	Instance.new("UICorner").Parent = toast
	task.delay(4, function()
		local tween =
			TweenService:Create(toast, TweenInfo.new(0.5), { BackgroundTransparency = 1, TextTransparency = 1 })
		tween:Play()
		tween.Completed:Wait()
		toast:Destroy()
	end)
end)
