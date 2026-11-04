-- Kit Renascimento — botão padrão à esquerda; o primeiro clique pede confirmação.
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")

local shared = ReplicatedStorage:WaitForChild("Renascimento")
local rebirthRemote = shared:WaitForChild("Renascer") :: RemoteFunction
local player = Players.LocalPlayer

local deadline = os.clock() + 10
while shared:GetAttribute("MostrarInterface") == nil and os.clock() < deadline do
	task.wait(0.2)
end
if shared:GetAttribute("MostrarInterface") == false then
	return
end

local gui = Instance.new("ScreenGui")
gui.Name = "RenascimentoUI"
gui.ResetOnSpawn = false
gui.Parent = player:WaitForChild("PlayerGui")

local button = Instance.new("TextButton")
button.Name = "Renascer"
button.Position = UDim2.new(0, 12, 0.5, -26)
button.Size = UDim2.fromOffset(150, 44)
button.BackgroundColor3 = Color3.fromRGB(120, 60, 160)
button.TextColor3 = Color3.new(1, 1, 1)
button.FontFace = Font.fromEnum(Enum.Font.GothamBold)
button.TextSize = 14
button.TextWrapped = true
button.Parent = gui
Instance.new("UICorner").Parent = button

local confirming = false
local message: string? = nil

local function refresh()
	if message then
		button.Text = message
	elseif confirming then
		button.Text = "Confirmar? Zera suas moedas"
	else
		button.Text = ("Renascer (%d)\n×%s moedas"):format(
			player:GetAttribute("CustoRenascer") or 0,
			tostring(player:GetAttribute("Multiplicador") or 1)
		)
	end
end

local function flash(text: string)
	message = text
	refresh()
	task.delay(2.5, function()
		if message == text then
			message = nil
			refresh()
		end
	end)
end

-- Cada pedido de confirmação ganha um número: o prazo de 4 s de um clique antigo não cancela uma confirmação nova.
local confirmToken = 0

button.Activated:Connect(function()
	if not confirming then
		confirming = true
		confirmToken += 1
		local token = confirmToken
		refresh()
		task.delay(4, function()
			if confirmToken == token and confirming then
				confirming = false
				refresh()
			end
		end)
		return
	end
	confirming = false
	local ok, result = pcall(rebirthRemote.InvokeServer, rebirthRemote)
	flash(if ok and type(result) == "table" then tostring(result.message) else "Erro ao renascer.")
end)

for _, attribute in { "CustoRenascer", "Multiplicador", "Renascimentos" } do
	player:GetAttributeChangedSignal(attribute):Connect(refresh)
end
refresh()
