-- Kit Pets — janela padrão (tecla P ou o botão à esquerda) e aviso ao chocar um ovo.
local ContextActionService = game:GetService("ContextActionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local shared = ReplicatedStorage:WaitForChild("Pets")
local Catalog = require(shared:WaitForChild("Catalogo"))
local getRemote = shared:WaitForChild("Obter") :: RemoteFunction
local actionRemote = shared:WaitForChild("Acao") :: RemoteFunction
local updatedRemote = shared:WaitForChild("Atualizado") :: RemoteEvent
local hatchedRemote = shared:WaitForChild("Chocou") :: RemoteEvent
local player = Players.LocalPlayer

local deadline = os.clock() + 10
while shared:GetAttribute("MostrarInterface") == nil and os.clock() < deadline do
	task.wait(0.2)
end
if shared:GetAttribute("MostrarInterface") == false then
	return
end

local gui = Instance.new("ScreenGui")
gui.Name = "PetsUI"
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")

local function button(parent: Instance, text: string, color: Color3): TextButton
	local b = Instance.new("TextButton")
	b.BackgroundColor3 = color
	b.TextColor3 = Color3.new(1, 1, 1)
	b.FontFace = Font.fromEnum(Enum.Font.GothamBold)
	b.TextSize = 15
	b.Text = text
	b.Parent = parent
	Instance.new("UICorner").Parent = b
	return b
end

local toggleButton = button(gui, "Pets (P)", Color3.fromRGB(40, 40, 52))
toggleButton.Name = "Abrir"
toggleButton.Position = UDim2.new(0, 12, 0.5, 26)
toggleButton.Size = UDim2.fromOffset(150, 44)

local window = Instance.new("Frame")
window.Name = "Janela"
window.AnchorPoint = Vector2.new(0.5, 0.5)
window.Position = UDim2.fromScale(0.5, 0.5)
window.Size = UDim2.fromOffset(440, 380)
window.BackgroundColor3 = Color3.fromRGB(28, 28, 36)
window.Visible = false
window.Parent = gui
Instance.new("UICorner").Parent = window

local title = Instance.new("TextLabel")
title.Size = UDim2.new(1, 0, 0, 40)
title.BackgroundTransparency = 1
title.TextColor3 = Color3.new(1, 1, 1)
title.FontFace = Font.fromEnum(Enum.Font.GothamBlack)
title.TextSize = 20
title.Text = "Pets"
title.Parent = window

local list = Instance.new("ScrollingFrame")
list.Position = UDim2.fromOffset(12, 44)
list.Size = UDim2.new(1, -24, 1, -56)
list.BackgroundTransparency = 1
list.ScrollBarThickness = 6
list.AutomaticCanvasSize = Enum.AutomaticSize.Y
list.CanvasSize = UDim2.new()
list.Parent = window
local layout = Instance.new("UIListLayout")
layout.Padding = UDim.new(0, 6)
layout.SortOrder = Enum.SortOrder.LayoutOrder
layout.Parent = list

local equipMax = 3

local function act(action: string, uid: string)
	local ok, result = pcall(actionRemote.InvokeServer, actionRemote, action, uid)
	if ok and type(result) == "table" and not result.ok then
		title.Text = tostring(result.message)
		task.delay(2, function()
			title.Text = "Pets"
		end)
	end
end

local function render(pets: { [string]: { id: string, eq: boolean } })
	for _, child in list:GetChildren() do
		if child:IsA("Frame") then
			child:Destroy()
		end
	end
	local entries = {}
	local equipped = 0
	for uid, entry in pets do
		-- Pet que saiu do catálogo continua aparecendo (com bônus 0) para poder ser apagado: senão ocupa vaga para sempre.
		local pet = Catalog.pets[entry.id]
			or { name = ("%s (removido do jogo)"):format(tostring(entry.id)), rarity = "?", bonus = 0 }
		table.insert(entries, { uid = uid, entry = entry, pet = pet })
		if entry.eq and Catalog.pets[entry.id] then
			equipped += 1
		end
	end
	table.sort(entries, function(a, b)
		if a.entry.eq ~= b.entry.eq then
			return a.entry.eq
		end
		return a.pet.bonus > b.pet.bonus
	end)
	title.Text = ("Pets  ·  %d/%d equipados"):format(equipped, equipMax)
	for order, item in entries do
		local row = Instance.new("Frame")
		row.LayoutOrder = order
		row.Size = UDim2.new(1, -8, 0, 44)
		row.BackgroundColor3 = if item.entry.eq then Color3.fromRGB(50, 70, 55) else Color3.fromRGB(46, 46, 60)
		row.Parent = list
		Instance.new("UICorner").Parent = row
		local label = Instance.new("TextLabel")
		label.Position = UDim2.fromOffset(10, 0)
		label.Size = UDim2.new(1, -170, 1, 0)
		label.BackgroundTransparency = 1
		label.TextColor3 = Color3.new(1, 1, 1)
		label.TextXAlignment = Enum.TextXAlignment.Left
		label.FontFace = Font.fromEnum(Enum.Font.Gotham)
		label.TextSize = 14
		label.Text = ("%s (%s)  +%d%%"):format(item.pet.name, item.pet.rarity, math.floor(item.pet.bonus * 100 + 0.5))
		label.Parent = row
		local equip = button(
			row,
			if item.entry.eq then "Remover" else "Equipar",
			if item.entry.eq then Color3.fromRGB(150, 110, 50) else Color3.fromRGB(60, 150, 90)
		)
		equip.AnchorPoint = Vector2.new(1, 0.5)
		equip.Position = UDim2.new(1, -48, 0.5, 0)
		equip.Size = UDim2.fromOffset(100, 34)
		equip.Activated:Connect(function()
			act(if item.entry.eq then "desequipar" else "equipar", item.uid)
		end)
		local delete = button(row, "X", Color3.fromRGB(170, 60, 60))
		delete.AnchorPoint = Vector2.new(1, 0.5)
		delete.Position = UDim2.new(1, -6, 0.5, 0)
		delete.Size = UDim2.fromOffset(34, 34)
		local armed = false
		delete.Activated:Connect(function()
			if not armed then
				armed = true
				delete.Text = "?"
				task.delay(2, function()
					armed = false
					delete.Text = "X"
				end)
				return
			end
			act("apagar", item.uid)
		end)
	end
end

local function toggle()
	window.Visible = not window.Visible
end
toggleButton.Activated:Connect(toggle)
ContextActionService:BindAction("PetsAbrir", function(_, state)
	if state == Enum.UserInputState.Begin then
		toggle()
	end
	return Enum.ContextActionResult.Pass
end, false, Enum.KeyCode.P)

updatedRemote.OnClientEvent:Connect(render)

local toast = Instance.new("TextLabel")
toast.AnchorPoint = Vector2.new(0.5, 0.5)
toast.Position = UDim2.fromScale(0.5, 0.3)
toast.Size = UDim2.fromOffset(520, 60)
toast.BackgroundTransparency = 1
toast.TextColor3 = Color3.fromRGB(255, 220, 90)
toast.TextStrokeTransparency = 0.2
toast.FontFace = Font.fromEnum(Enum.Font.GothamBlack)
toast.TextScaled = true
toast.Text = ""
toast.Parent = gui

hatchedRemote.OnClientEvent:Connect(function(_petId: string?, message: string)
	toast.Text = tostring(message)
	toast.TextTransparency = 0
	toast.TextStrokeTransparency = 0.2
	local shown = toast.Text
	task.delay(2.5, function()
		if toast.Text == shown then
			TweenService:Create(toast, TweenInfo.new(0.5), { TextTransparency = 1, TextStrokeTransparency = 1 }):Play()
		end
	end)
end)

local ok, result = pcall(getRemote.InvokeServer, getRemote)
if ok and type(result) == "table" then
	equipMax = result.equipMax or equipMax
	render(result.pets or {})
end
