-- Kit Missões — rastreador de missões ativas (canto superior direito) e avisos.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local shared = ReplicatedStorage:WaitForChild("Missoes")
local Catalog = require(shared:WaitForChild("Missoes"))
local getRemote = shared:WaitForChild("Obter") :: RemoteFunction
local updatedRemote = shared:WaitForChild("Atualizado") :: RemoteEvent
local noticeRemote = shared:WaitForChild("Aviso") :: RemoteEvent

local deadline = os.clock() + 10
while shared:GetAttribute("MostrarInterface") == nil and os.clock() < deadline do
	task.wait(0.2)
end
if shared:GetAttribute("MostrarInterface") == false then
	return
end

local gui = Instance.new("ScreenGui")
gui.Name = "MissoesUI"
gui.ResetOnSpawn = false
gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")

local tracker = Instance.new("Frame")
tracker.Name = "Rastreador"
tracker.AnchorPoint = Vector2.new(1, 0)
tracker.Position = UDim2.new(1, -12, 0, 60)
tracker.Size = UDim2.new(0.25, 0, 0, 0)
tracker.AutomaticSize = Enum.AutomaticSize.Y
tracker.BackgroundColor3 = Color3.fromRGB(20, 20, 28)
tracker.BackgroundTransparency = 0.35
tracker.Parent = gui
Instance.new("UICorner").Parent = tracker
local list = Instance.new("UIListLayout")
list.Padding = UDim.new(0, 4)
list.SortOrder = Enum.SortOrder.LayoutOrder
list.Parent = tracker
local padding = Instance.new("UIPadding")
padding.PaddingTop = UDim.new(0, 8)
padding.PaddingBottom = UDim.new(0, 8)
padding.PaddingLeft = UDim.new(0, 10)
padding.PaddingRight = UDim.new(0, 10)
padding.Parent = tracker

local function line(text: string, order: number, bold: boolean)
	local label = Instance.new("TextLabel")
	label.LayoutOrder = order
	label.Size = UDim2.new(1, 0, 0, 0)
	label.AutomaticSize = Enum.AutomaticSize.Y
	label.BackgroundTransparency = 1
	label.TextColor3 = Color3.new(1, 1, 1)
	label.TextXAlignment = Enum.TextXAlignment.Left
	label.TextWrapped = true
	label.TextSize = if bold then 16 else 14
	label.FontFace = Font.fromEnum(if bold then Enum.Font.GothamBold else Enum.Font.Gotham)
	label.Text = text
	label.Parent = tracker
end

local function render(state: any)
	for _, child in tracker:GetChildren() do
		if child:IsA("TextLabel") then
			child:Destroy()
		end
	end
	local active = state and state.active or {}
	local order = 0
	for _, quest in Catalog do
		local progress = active[quest.id]
		if progress then
			order += 1
			line(quest.name, order * 2, true)
			line(("%s (%d/%d)"):format(quest.description, progress, quest.objective.amount or 1), order * 2 + 1, false)
		end
	end
	tracker.Visible = order > 0
end

-- Avisos empilhados (um embaixo do outro) em vez de um por cima do outro.
local toasts = Instance.new("Frame")
toasts.Name = "Avisos"
toasts.AnchorPoint = Vector2.new(0.5, 0)
toasts.Position = UDim2.new(0.5, 0, 0, 70)
toasts.Size = UDim2.new(0.4, 0, 0, 0)
toasts.AutomaticSize = Enum.AutomaticSize.Y
toasts.BackgroundTransparency = 1
toasts.Parent = gui
local toastLayout = Instance.new("UIListLayout")
toastLayout.Padding = UDim.new(0, 6)
toastLayout.SortOrder = Enum.SortOrder.LayoutOrder
toastLayout.Parent = toasts
local toastOrder = 0

local function notify(message: string)
	toastOrder += 1
	local toast = Instance.new("TextLabel")
	toast.LayoutOrder = toastOrder
	toast.Size = UDim2.new(1, 0, 0, 40)
	toast.BackgroundColor3 = Color3.fromRGB(30, 110, 60)
	toast.TextColor3 = Color3.new(1, 1, 1)
	toast.TextScaled = true
	toast.FontFace = Font.fromEnum(Enum.Font.GothamBold)
	toast.Text = message
	toast.Parent = toasts
	Instance.new("UICorner").Parent = toast
	local limit = Instance.new("UITextSizeConstraint")
	limit.MaxTextSize = 22
	limit.Parent = toast
	task.delay(2.5, function()
		local tween =
			TweenService:Create(toast, TweenInfo.new(0.4), { BackgroundTransparency = 1, TextTransparency = 1 })
		tween:Play()
		tween.Completed:Wait()
		toast:Destroy()
	end)
end

updatedRemote.OnClientEvent:Connect(render)
noticeRemote.OnClientEvent:Connect(notify)
local ok, state = pcall(getRemote.InvokeServer, getRemote)
render(if ok then state else nil)
