-- Kit Diálogos — caixa de diálogo com o nome do NPC, o texto e as opções.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local shared = ReplicatedStorage:WaitForChild("Dialogos")
local Catalog = require(shared:WaitForChild("Dialogos"))
local openRemote = shared:WaitForChild("Abrir") :: RemoteEvent
local chooseRemote = shared:WaitForChild("Escolher") :: RemoteEvent
local closeRemote = shared:WaitForChild("Fechar") :: RemoteEvent

local gui = Instance.new("ScreenGui")
gui.Name = "DialogosUI"
gui.ResetOnSpawn = false
gui.Enabled = false
gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")

local box = Instance.new("Frame")
box.AnchorPoint = Vector2.new(0.5, 1)
box.Position = UDim2.new(0.5, 0, 1, -90)
box.Size = UDim2.new(0.6, 0, 0, 0)
box.AutomaticSize = Enum.AutomaticSize.Y
box.BackgroundColor3 = Color3.fromRGB(22, 22, 30)
box.BackgroundTransparency = 0.1
box.Parent = gui
Instance.new("UICorner").Parent = box
local padding = Instance.new("UIPadding")
padding.PaddingTop = UDim.new(0, 12)
padding.PaddingBottom = UDim.new(0, 12)
padding.PaddingLeft = UDim.new(0, 14)
padding.PaddingRight = UDim.new(0, 14)
padding.Parent = box
local layout = Instance.new("UIListLayout")
layout.Padding = UDim.new(0, 6)
layout.SortOrder = Enum.SortOrder.LayoutOrder
layout.Parent = box

local function textLabel(order: number, size: number, bold: boolean, color: Color3): TextLabel
	local label = Instance.new("TextLabel")
	label.LayoutOrder = order
	label.Size = UDim2.new(1, 0, 0, 0)
	label.AutomaticSize = Enum.AutomaticSize.Y
	label.BackgroundTransparency = 1
	label.TextColor3 = color
	label.TextXAlignment = Enum.TextXAlignment.Left
	label.TextWrapped = true
	label.TextSize = size
	label.FontFace = Font.fromEnum(if bold then Enum.Font.GothamBold else Enum.Font.Gotham)
	label.Parent = box
	return label
end

local nameLabel = textLabel(1, 18, true, Color3.fromRGB(255, 210, 120))
local bodyLabel = textLabel(2, 16, false, Color3.new(1, 1, 1))

-- Cada abertura ganha um número: um fechamento atrasado (a mensagem fica 1,8 s na tela) não esconde um diálogo novo.
local openToken = 0

-- Sair da conversa a qualquer momento.
local leaveButton = Instance.new("TextButton")
leaveButton.Name = "SairDaConversa"
leaveButton.LayoutOrder = 1000
leaveButton.Size = UDim2.new(1, 0, 0, 32)
leaveButton.BackgroundColor3 = Color3.fromRGB(70, 40, 40)
leaveButton.TextColor3 = Color3.new(1, 1, 1)
leaveButton.TextSize = 14
leaveButton.FontFace = Font.fromEnum(Enum.Font.GothamMedium)
leaveButton.Text = "Sair da conversa"
leaveButton.Parent = box
Instance.new("UICorner").Parent = leaveButton
leaveButton.Activated:Connect(function()
	openToken += 1
	gui.Enabled = false
	closeRemote:FireServer()
end)

local function clearOptions()
	for _, child in box:GetChildren() do
		if child:IsA("TextButton") and child ~= leaveButton then
			child:Destroy()
		end
	end
end

local function show(dialogId: string, nodeId: string, notice: string?)
	local dialog = Catalog[dialogId]
	local node = dialog and dialog.nodes[nodeId]
	if not node then
		return
	end
	openToken += 1
	clearOptions()
	leaveButton.Visible = true
	nameLabel.Text = dialog.npc
	-- Recompensa de uma opção que leva a outro nó ("Você recebeu …") aparece antes do texto seguinte.
	bodyLabel.Text = if notice then ("%s\n\n%s"):format(notice, node.text) else node.text
	for index, option in node.options do
		local button = Instance.new("TextButton")
		button.LayoutOrder = 10 + index
		button.Size = UDim2.new(1, 0, 0, 40)
		button.BackgroundColor3 = Color3.fromRGB(48, 48, 64)
		button.TextColor3 = Color3.new(1, 1, 1)
		button.TextSize = 15
		button.FontFace = Font.fromEnum(Enum.Font.GothamMedium)
		button.Text = ("%d. %s"):format(index, option.text)
		button.Parent = box
		Instance.new("UICorner").Parent = button
		button.Activated:Connect(function()
			clearOptions()
			chooseRemote:FireServer(dialogId, nodeId, index)
		end)
	end
	gui.Enabled = true
end

openRemote.OnClientEvent:Connect(show)
closeRemote.OnClientEvent:Connect(function(message: string?)
	openToken += 1
	local token = openToken
	clearOptions()
	if message then
		leaveButton.Visible = false
		nameLabel.Text = ""
		bodyLabel.Text = message
		task.wait(1.8)
	end
	-- Se outro diálogo abriu durante a espera, ele fica na tela.
	if token == openToken then
		gui.Enabled = false
	end
end)

-- Fechar ao morrer ou renascer.
Players.LocalPlayer.CharacterAdded:Connect(function()
	if gui.Enabled then
		gui.Enabled = false
		closeRemote:FireServer()
	end
end)
