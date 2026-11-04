--[[
	Kit Efeitos — cliente: efeitos de tela e interface pedidos pelo servidor, animação de objetos por tag
	(Girar, Flutuar, Pulsar, Balancar, BrilhoPulsante) e clima que segue a câmera.
]]

local CollectionService = game:GetService("CollectionService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")

local pasta = ReplicatedStorage:WaitForChild("Efeitos")
local Efeitos = require(pasta:WaitForChild("Efeitos"))
local remoto = pasta:WaitForChild("Tela") :: RemoteEvent

-- ---------------------------------------------------------------- efeitos de tela pedidos pelo servidor

-- Só estes nomes são aceitos (nunca executa nada que o servidor mandar por texto).
local permitidos: { [string]: (...any) -> () } = {
	Flash = Efeitos.Tela.Flash,
	Vinheta = Efeitos.Tela.Vinheta,
	Tremer = Efeitos.Tela.Tremer,
	Borrar = Efeitos.Tela.Borrar,
	NivelAcima = Efeitos.Tela.NivelAcima,
	Confete = Efeitos.Interface.Confete,
	Aviso = Efeitos.Interface.Aviso,
}

remoto.OnClientEvent:Connect(function(nome: any, ...)
	local funcao = type(nome) == "string" and permitidos[nome]
	if funcao then
		local ok, erro = pcall(funcao, ...)
		if not ok then
			warn("[Efeitos] " .. tostring(erro))
		end
	end
end)

-- ---------------------------------------------------------------- animação por tag

local TAGS = { "Girar", "Flutuar", "Pulsar", "Balancar", "BrilhoPulsante" }

local function pivo(inst: Instance): CFrame
	if inst:IsA("BasePart") then
		return inst.CFrame
	end
	return (inst :: Model):GetPivot()
end

local function mover(inst: Instance, cf: CFrame)
	if inst:IsA("BasePart") then
		inst.CFrame = cf
	else
		(inst :: Model):PivotTo(cf)
	end
end

local function atributo(inst: Instance, nome: string, padrao: number): number
	local valor = inst:GetAttribute(nome)
	return if type(valor) == "number" then valor else padrao
end

local animadores: { [string]: (Instance, any, number) -> () } = {
	Girar = function(inst, estado, t)
		local angulo = math.rad(atributo(inst, "Velocidade", 90) * t)
		local eixo = inst:GetAttribute("Eixo")
		local giro = if eixo == "X"
			then CFrame.Angles(angulo, 0, 0)
			elseif eixo == "Z" then CFrame.Angles(0, 0, angulo)
			else CFrame.Angles(0, angulo, 0)
		mover(inst, estado.base * giro)
	end,
	Flutuar = function(inst, estado, t)
		local altura = atributo(inst, "Altura", 2)
		local deslocamento = math.sin(t * atributo(inst, "Velocidade", 1) * math.pi * 2) * altura / 2
		mover(inst, estado.base + Vector3.new(0, deslocamento, 0))
	end,
	Balancar = function(inst, estado, t)
		local angulo =
			math.rad(math.sin(t * atributo(inst, "Velocidade", 0.8) * math.pi * 2) * atributo(inst, "Angulo", 8))
		mover(inst, estado.base * CFrame.Angles(0, 0, angulo))
	end,
	Pulsar = function(inst, estado, t)
		local maximo = atributo(inst, "Escala", 1.15)
		local fator = 1 + (maximo - 1) * (0.5 + 0.5 * math.sin(t * atributo(inst, "Velocidade", 1.5) * math.pi * 2))
		if inst:IsA("BasePart") then
			inst.Size = estado.tamanho * fator
		elseif math.abs(fator - (estado.ultimoFator or 0)) > 0.01 then
			-- ScaleTo em modelo é caro: só quando a escala muda de verdade (passos de 1%).
			estado.ultimoFator = fator;
			(inst :: Model):ScaleTo(estado.escala * fator)
		end
	end,
	BrilhoPulsante = function(inst, estado, t)
		local k = 0.5 + 0.5 * math.sin(t * atributo(inst, "Velocidade", 1.5) * math.pi * 2)
		if inst:IsA("BasePart") and estado.neon then
			inst.Transparency = estado.transparencia + (1 - estado.transparencia) * 0.5 * (1 - k)
		end
		for luz, brilho in estado.luzes do
			if luz.Parent then
				luz.Brightness = brilho * (0.4 + 0.6 * k)
			end
		end
	end,
}

local ativos: { [string]: { [Instance]: any } } = {}

local function registrar(tag: string, inst: Instance)
	if not (inst:IsA("BasePart") or inst:IsA("Model")) then
		return
	end
	local estado: any = { base = pivo(inst), luzes = {} }
	if inst:IsA("BasePart") then
		estado.tamanho = inst.Size
		estado.transparencia = inst.Transparency
		estado.neon = inst.Material == Enum.Material.Neon
	else
		estado.escala = (inst :: Model):GetScale()
	end
	for _, d in inst:GetDescendants() do
		if d:IsA("Light") then
			estado.luzes[d] = d.Brightness
		end
	end
	ativos[tag][inst] = estado
end

for _, tag in TAGS do
	ativos[tag] = {}
	for _, inst in CollectionService:GetTagged(tag) do
		registrar(tag, inst)
	end
	CollectionService:GetInstanceAddedSignal(tag):Connect(function(inst)
		registrar(tag, inst)
	end)
	CollectionService:GetInstanceRemovedSignal(tag):Connect(function(inst)
		ativos[tag][inst] = nil
	end)
end

RunService.Heartbeat:Connect(function()
	local camera = workspace.CurrentCamera
	if not camera then
		return
	end
	local origem = camera.CFrame.Position
	local distancia = pasta:GetAttribute("DistanciaAnimacao")
	local maxima = if type(distancia) == "number" then distancia else 200
	local t = os.clock()
	for tag, conjunto in ativos do
		local animar = animadores[tag]
		for inst, estado in conjunto do
			if not inst.Parent then
				conjunto[inst] = nil
			elseif (estado.base.Position - origem).Magnitude <= maxima then
				animar(inst, estado, t)
			end
		end
	end
end)

-- ---------------------------------------------------------------- clima que segue a câmera

local climaPeca: Part? = nil
local climaEfeito: any = nil
local climaAltura = 40

local function limparClima()
	if climaEfeito then
		climaEfeito.Destroy()
		climaEfeito = nil
	end
	if climaPeca then
		climaPeca:Destroy()
		climaPeca = nil
	end
end

local function aplicarClima()
	limparClima()
	local nome = pasta:GetAttribute("Clima")
	if type(nome) ~= "string" or nome == "" then
		return
	end
	local def = Efeitos.Catalogo[nome]
	if not def or def.posicao ~= "area" then
		warn(
			("[Efeitos] clima '%s' não existe (chuva, neve, neblina, folhas, vagalumes, poeira_no_ar, cinzas)"):format(
				nome
			)
		)
		return
	end
	local intensidade = pasta:GetAttribute("ClimaIntensidade")
	local peca = Instance.new("Part")
	peca.Name = "ClimaCamera"
	peca.Anchored = true
	peca.CanCollide = false
	peca.CanTouch = false
	peca.CanQuery = false
	peca.CastShadow = false
	peca.Transparency = 1
	peca.Size = Vector3.new(def.area.tamanho[1], def.area.tamanho[2], def.area.tamanho[3])
	peca.Parent = workspace
	climaPeca = peca
	climaAltura = def.area.altura
	climaEfeito = Efeitos.Anexar(peca, nome, { Intensidade = if type(intensidade) == "number" then intensidade else 1 })
end

-- RenderStepped (depois de a câmera andar): no Heartbeat a região de clima ficava um quadro atrasada e tremia.
RunService.RenderStepped:Connect(function()
	local camera = workspace.CurrentCamera
	if climaPeca and camera then
		climaPeca.Position = camera.CFrame.Position + Vector3.new(0, climaAltura, 0)
	end
end)

-- Efeitos.Clima muda dois atributos de uma vez: junta as duas mudanças numa reconstrução só.
local climaPendente = false
local function agendarClima()
	if climaPendente then
		return
	end
	climaPendente = true
	task.defer(function()
		climaPendente = false
		aplicarClima()
	end)
end
pasta:GetAttributeChangedSignal("Clima"):Connect(agendarClima)
pasta:GetAttributeChangedSignal("ClimaIntensidade"):Connect(agendarClima)
aplicarClima()
