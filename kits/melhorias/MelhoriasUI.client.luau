-- Kit Melhorias — janela padrão (tecla U ou o botão à esquerda): nível, valor e preço de cada melhoria.
local ContextActionService = game:GetService("ContextActionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local shared = ReplicatedStorage:WaitForChild("Melhorias")
local Catalog = require(shared:WaitForChild("Catalogo"))
local Formulas = require(shared:WaitForChild("Formulas"))
local buyRemote = shared:WaitForChild("Comprar") :: RemoteFunction
local player = Players.LocalPlayer

local deadline = os.clock() + 10
while shared:GetAttribute("MostrarInterface") == nil and os.clock() < deadline do
	task.wait(0.2)
end
if shared:GetAttribute("MostrarInterface") == false then
	return
end

local gui = Instance.new("ScreenGui")
gui.Name = "MelhoriasUI"
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")

local function button(parent: Instance, text: string, color: Color3): TextButton
	local b = Instance.new("TextButton")
	b.BackgroundColor3 = color
	b.TextColor3 = Color3.new(1, 1, 1)
	b.FontFace = Font.fromEnum(Enum.Font.GothamBold)
	b.TextSize = 16
	b.Text = text
	b.Parent = parent
	Instance.new("UICorner").Parent = b
	return b
end

local toggleButton = button(gui, "Melhorias (U)", Color3.fromRGB(40, 40, 52))
toggleButton.Name = "Abrir"
toggleButton.Position = UDim2.new(0, 12, 0.5, -78)
toggleButton.Size = UDim2.fromOffset(150, 44)

local window = Instance.new("Frame")
window.Name = "Janela"
window.AnchorPoint = Vector2.new(0.5, 0.5)
window.Position = UDim2.fromScale(0.5, 0.5)
window.Size = UDim2.fromOffset(420, 70 + #Catalog * 62)
window.BackgroundColor3 = Color3.fromRGB(28, 28, 36)
window.Visible = false
window.Parent = gui
Instance.new("UICorner").Parent = window

local title = Instance.new("TextLabel")
title.Size = UDim2.new(1, 0, 0, 40)
title.BackgroundTransparency = 1
title.TextColor3 = Color3.new(1, 1, 1)
title.FontFace = Font.fromEnum(Enum.Font.GothamBlack)
title.TextSize = 22
title.Text = "Melhorias"
title.Parent = window

local status = Instance.new("TextLabel")
status.AnchorPoint = Vector2.new(0, 1)
status.Position = UDim2.new(0, 12, 1, -6)
status.Size = UDim2.new(1, -24, 0, 22)
status.BackgroundTransparency = 1
status.TextColor3 = Color3.fromRGB(255, 220, 90)
status.FontFace = Font.fromEnum(Enum.Font.Gotham)
status.TextSize = 15
status.Text = ""
status.Parent = window

local rows: { [string]: { label: TextLabel, buy: TextButton } } = {}

for index, item in Catalog do
	local row = Instance.new("Frame")
	row.Position = UDim2.new(0, 12, 0, 44 + (index - 1) * 62)
	row.Size = UDim2.new(1, -24, 0, 56)
	row.BackgroundColor3 = Color3.fromRGB(46, 46, 60)
	row.Parent = window
	Instance.new("UICorner").Parent = row

	local label = Instance.new("TextLabel")
	label.Position = UDim2.fromOffset(10, 0)
	label.Size = UDim2.new(1, -150, 1, 0)
	label.BackgroundTransparency = 1
	label.TextColor3 = Color3.new(1, 1, 1)
	label.TextXAlignment = Enum.TextXAlignment.Left
	label.TextWrapped = true
	label.FontFace = Font.fromEnum(Enum.Font.Gotham)
	label.TextSize = 14
	label.Parent = row

	local buy = button(row, "", Color3.fromRGB(60, 150, 90))
	buy.AnchorPoint = Vector2.new(1, 0.5)
	buy.Position = UDim2.new(1, -8, 0.5, 0)
	buy.Size = UDim2.fromOffset(130, 40)
	buy.Activated:Connect(function()
		local ok, result = pcall(buyRemote.InvokeServer, buyRemote, item.id)
		status.Text = if ok and type(result) == "table" then tostring(result.message) else "Erro ao comprar."
	end)
	rows[item.id] = { label = label, buy = buy }
end

local function refresh()
	for _, item in Catalog do
		local row = rows[item.id]
		local level = player:GetAttribute("Melhoria_" .. item.id) or 0
		row.label.Text = ("%s  ·  nível %d/%d\n%s: %s"):format(
			item.name,
			level,
			item.max,
			item.description,
			tostring(Formulas.Value(item, level))
		)
		if level >= item.max then
			row.buy.Text = "Máximo"
			row.buy.AutoButtonColor = false
		else
			-- Depois de um renascimento o nível volta: o botão volta a reagir ao clique.
			row.buy.AutoButtonColor = true
			row.buy.Text = ("%d moedas"):format(Formulas.Cost(item, level))
		end
	end
end

for _, item in Catalog do
	player:GetAttributeChangedSignal("Melhoria_" .. item.id):Connect(refresh)
end
refresh()

local function toggle()
	window.Visible = not window.Visible
	status.Text = ""
end
toggleButton.Activated:Connect(toggle)
ContextActionService:BindAction("MelhoriasAbrir", function(_, state)
	if state == Enum.UserInputState.Begin then
		toggle()
	end
	return Enum.ContextActionResult.Pass
end, false, Enum.KeyCode.U)
