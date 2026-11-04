-- Kit Inventário — janela padrão (tecla I, ou o botão "Mochila" no canto). Clique num item para usá-lo.
local ContextActionService = game:GetService("ContextActionService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local shared = ReplicatedStorage:WaitForChild("Inventario")
local Catalog = require(shared:WaitForChild("Itens"))
local getRemote = shared:WaitForChild("Obter") :: RemoteFunction
local useRemote = shared:WaitForChild("Usar") :: RemoteEvent
local updatedRemote = shared:WaitForChild("Atualizado") :: RemoteEvent
local deadline = os.clock() + 10
while shared:GetAttribute("MostrarInterface") == nil and os.clock() < deadline do
	task.wait(0.2)
end
if shared:GetAttribute("MostrarInterface") == false then
	return
end

local itemsById = {}
for _, item in Catalog do
	itemsById[item.id] = item
end

local gui = Instance.new("ScreenGui")
gui.Name = "InventarioUI"
gui.ResetOnSpawn = false
gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")

local toggleButton = Instance.new("TextButton")
toggleButton.Name = "Abrir"
-- Na coluna da esquerda, junto com Melhorias (-78), Renascer (-26) e Pets (+26): no canto inferior direito ele cobria
-- o botão de pulo e os botões de habilidade no celular.
toggleButton.Position = UDim2.new(0, 12, 0.5, 78)
toggleButton.Size = UDim2.fromOffset(150, 44)
toggleButton.BackgroundColor3 = Color3.fromRGB(40, 40, 52)
toggleButton.TextColor3 = Color3.new(1, 1, 1)
toggleButton.FontFace = Font.fromEnum(Enum.Font.GothamBold)
toggleButton.TextSize = 18
toggleButton.Text = "Mochila (I)"
toggleButton.Parent = gui
Instance.new("UICorner").Parent = toggleButton

local window = Instance.new("Frame")
window.Name = "Janela"
window.AnchorPoint = Vector2.new(0.5, 0.5)
window.Position = UDim2.fromScale(0.5, 0.5)
window.Size = UDim2.fromScale(0.4, 0.5)
window.BackgroundColor3 = Color3.fromRGB(28, 28, 36)
window.Visible = false
window.Parent = gui
Instance.new("UICorner").Parent = window
local aspect = Instance.new("UIAspectRatioConstraint")
aspect.AspectRatio = 1.4
aspect.Parent = window
local padding = Instance.new("UIPadding")
padding.PaddingTop = UDim.new(0, 12)
padding.PaddingBottom = UDim.new(0, 12)
padding.PaddingLeft = UDim.new(0, 12)
padding.PaddingRight = UDim.new(0, 12)
padding.Parent = window

-- Fechar: no celular não há tecla I, e no controle o ButtonY abre mas não havia como fechar tocando.
local closeButton = Instance.new("TextButton")
closeButton.Name = "Fechar"
closeButton.AnchorPoint = Vector2.new(1, 0)
closeButton.Position = UDim2.new(1, 0, 0, 0)
closeButton.Size = UDim2.fromOffset(32, 32)
closeButton.BackgroundColor3 = Color3.fromRGB(150, 55, 55)
closeButton.TextColor3 = Color3.new(1, 1, 1)
closeButton.FontFace = Font.fromEnum(Enum.Font.GothamBold)
closeButton.TextSize = 18
closeButton.Text = "X"
closeButton.ZIndex = 2
closeButton.Parent = window
Instance.new("UICorner").Parent = closeButton
closeButton.Activated:Connect(function()
	window.Visible = false
end)

local grid = Instance.new("ScrollingFrame")
-- Espaço no topo para o botão de fechar.
grid.Position = UDim2.fromOffset(0, 40)
grid.Size = UDim2.new(1, 0, 1, -40)
grid.BackgroundTransparency = 1
grid.ScrollBarThickness = 6
grid.AutomaticCanvasSize = Enum.AutomaticSize.Y
grid.CanvasSize = UDim2.new()
grid.Parent = window
local layout = Instance.new("UIGridLayout")
layout.CellSize = UDim2.fromOffset(96, 96)
layout.CellPadding = UDim2.fromOffset(8, 8)
layout.SortOrder = Enum.SortOrder.LayoutOrder
layout.Parent = grid

local function render(inventory: { [string]: number })
	for _, child in grid:GetChildren() do
		if child:IsA("GuiButton") then
			child:Destroy()
		end
	end
	for index, item in Catalog do
		local count = inventory[item.id]
		if count and count > 0 then
			local slot = Instance.new("TextButton")
			slot.Name = item.id
			slot.LayoutOrder = index
			slot.BackgroundColor3 = Color3.fromRGB(52, 52, 66)
			slot.TextColor3 = Color3.new(1, 1, 1)
			slot.TextWrapped = true
			slot.TextSize = 14
			slot.FontFace = Font.fromEnum(Enum.Font.Gotham)
			slot.Text = ("%s\nx%d"):format(item.name, count)
			slot.Parent = grid
			Instance.new("UICorner").Parent = slot
			slot.Activated:Connect(function()
				useRemote:FireServer(item.id)
			end)
		end
	end
end

local function toggle()
	window.Visible = not window.Visible
end

toggleButton.Activated:Connect(toggle)
ContextActionService:BindAction("InventarioAbrir", function(_, state)
	if state == Enum.UserInputState.Begin then
		toggle()
	end
	return Enum.ContextActionResult.Pass
end, false, Enum.KeyCode.I, Enum.KeyCode.ButtonY)

updatedRemote.OnClientEvent:Connect(render)
local ok, inventory = pcall(getRemote.InvokeServer, getRemote)
if ok and type(inventory) == "table" then
	render(inventory)
end
