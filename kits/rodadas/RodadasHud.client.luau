-- Mostra o estado da rodada no topo da tela (lê os atributos de ReplicatedStorage/Rodadas).
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local state = ReplicatedStorage:WaitForChild("Rodadas")
local playerGui = Players.LocalPlayer:WaitForChild("PlayerGui")

local gui = Instance.new("ScreenGui")
gui.Name = "RodadasHud"
gui.ResetOnSpawn = false
gui.Parent = playerGui

local label = Instance.new("TextLabel")
label.AnchorPoint = Vector2.new(0.5, 0)
label.Position = UDim2.new(0.5, 0, 0, 8)
label.Size = UDim2.new(0.4, 0, 0, 36)
label.BackgroundColor3 = Color3.fromRGB(20, 20, 28)
label.BackgroundTransparency = 0.3
label.TextColor3 = Color3.new(1, 1, 1)
label.TextScaled = true
label.FontFace = Font.fromEnum(Enum.Font.GothamBold)
label.Parent = gui

local corner = Instance.new("UICorner")
corner.CornerRadius = UDim.new(0, 8)
corner.Parent = label

local sizeLimit = Instance.new("UITextSizeConstraint")
sizeLimit.MaxTextSize = 24
sizeLimit.Parent = label

local function refresh()
	local phase = state:GetAttribute("Estado") or "Aguardando"
	local seconds = state:GetAttribute("TempoRestante") or 0
	if phase == "Aguardando" then
		label.Text = "Aguardando jogadores..."
	elseif phase == "Intervalo" then
		label.Text = ("Próxima rodada em %ds"):format(seconds)
	else
		label.Text = ("Rodada %d · %ds · %d vivos"):format(
			state:GetAttribute("Rodada") or 0,
			seconds,
			state:GetAttribute("Vivos") or 0
		)
	end
end

state.AttributeChanged:Connect(refresh)
refresh()
