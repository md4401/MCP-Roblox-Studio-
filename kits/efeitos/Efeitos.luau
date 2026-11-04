--[[
	Kit Efeitos — API compartilhada (servidor e cliente). require(ReplicatedStorage.Efeitos.Efeitos)

	Mundo (servidor ou cliente; no servidor todos veem):
	  Efeitos.Tocar(nome, onde, opcoes?)        rajada ou efeito por Duracao; onde = Instance | Vector3 | CFrame; limpa sozinho
	  Efeitos.Anexar(alvo, nome, opcoes?)       efeito fixo num objeto -> { Destroy = function }
	  Efeitos.Raio(de, para, nome, opcoes?)     raio entre dois pontos (Instance ou Vector3)
	  Efeitos.Anel(onde, cor?, raio?)           anel neon que se expande (onda de choque)
	  Efeitos.Numero(onde, texto, cor?)         número/texto flutuando e sumindo
	  Efeitos.Aura(personagem, nome)            aura no corpo ("" remove)
	  Efeitos.Trilha(personagem, nome)          trilha no corpo ("" remove)
	  Efeitos.Clima(nome, intensidade?)         só no servidor: chuva, neve, neblina... ("" desliga)
	Opções: Cor, Cor2 (Color3 ou "#RRGGBB"), Escala, Intensidade, Vida, Duracao, Quantidade.

	Tela e interface (cliente):
	  Efeitos.Tela.Flash / Vinheta / Tremer / Borrar / Transicao / NivelAcima
	  Efeitos.Interface.Confete / Brilho / Aviso
	  Servidor: Efeitos.TelaPara(jogador, "Flash", ...) e Efeitos.TelaParaTodos("Flash", ...)
]]

local Debris = game:GetService("Debris")
local Lighting = game:GetService("Lighting")
local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local TweenService = game:GetService("TweenService")

local Catalogo = require(script.Parent.Catalogo)
local pasta = script.Parent

local Efeitos = {}
Efeitos.Catalogo = Catalogo.Efeitos

local QUALIDADES = { baixa = 0.3, media = 0.6, alta = 1 }
local MAX_TAXA = 500

function Efeitos.Qualidade(): number
	local nome = pasta:GetAttribute("Qualidade")
	return QUALIDADES[if type(nome) == "string" then nome else "alta"] or 1
end

local function maxAtivos(): number
	local valor = pasta:GetAttribute("MaxAtivos")
	return if type(valor) == "number" then valor else 40
end

-- ---------------------------------------------------------------- conversão dos valores do catálogo

local function paraCor3(valor: any): Color3
	if typeof(valor) == "Color3" then
		return valor
	end
	return Color3.fromHex(valor)
end

local function paraSequenciaCor(valor: any): ColorSequence
	if typeof(valor) == "ColorSequence" then
		return valor
	end
	if typeof(valor) == "Color3" or type(valor) == "string" then
		return ColorSequence.new(paraCor3(valor))
	end
	local pontos = {}
	for i, ponto in valor do
		if type(ponto) == "table" and type(ponto[1]) == "number" then
			table.insert(pontos, ColorSequenceKeypoint.new(ponto[1], paraCor3(ponto[2])))
		else
			table.insert(pontos, ColorSequenceKeypoint.new((i - 1) / math.max(#valor - 1, 1), paraCor3(ponto)))
		end
	end
	return ColorSequence.new(pontos)
end

local function paraSequenciaNumero(valor: any): NumberSequence
	if type(valor) == "number" then
		return NumberSequence.new(valor)
	end
	local pontos = {}
	for _, ponto in valor do
		table.insert(pontos, NumberSequenceKeypoint.new(ponto[1], ponto[2]))
	end
	return NumberSequence.new(pontos)
end

local function converter(tipo: string, valor: any): any
	if tipo == "ColorSequence" then
		return paraSequenciaCor(valor)
	elseif tipo == "NumberSequence" then
		return paraSequenciaNumero(valor)
	elseif tipo == "NumberRange" then
		return NumberRange.new(valor[1], valor[2] or valor[1])
	elseif tipo == "Vector2" then
		return Vector2.new(valor[1], valor[2])
	elseif tipo == "Vector3" then
		return Vector3.new(valor[1], valor[2], valor[3])
	elseif tipo == "Color3" then
		return paraCor3(valor)
	elseif string.sub(tipo, 1, 5) == "Enum." then
		local enumeracao = (Enum :: any)[string.sub(tipo, 6)]
		return enumeracao[valor]
	end
	return valor
end

local function substituir(valor: any, c1: string, c2: string): any
	if valor == "$c1" then
		return c1
	elseif valor == "$c2" then
		return c2
	end
	if type(valor) == "table" then
		local novo = {}
		for chave, item in valor do
			novo[chave] = substituir(item, c1, c2)
		end
		return novo
	end
	return valor
end

local function escalar(valor: any, k: number): any
	if type(valor) == "number" then
		return valor * k
	end
	if type(valor) == "table" then
		local novo = {}
		if #valor > 0 and type(valor[1]) == "table" then
			for i, par in valor do
				novo[i] = { par[1], if type(par[2]) == "number" then par[2] * k else par[2], par[3] }
			end
		else
			for i, item in valor do
				novo[i] = if type(item) == "number" then item * k else item
			end
		end
		return novo
	end
	return valor
end

local function hexDe(cor: any, padrao: string): string
	if typeof(cor) == "Color3" then
		return "#" .. cor:ToHex()
	elseif type(cor) == "string" then
		return cor
	end
	return padrao
end

-- Cria as instâncias do efeito (sem pai). Devolve { { instancia, classe, noAlvo, peso } }.
local function criarComponentes(def: any, nome: string, opcoes: any)
	local c1 = hexDe(opcoes.Cor, def.cor)
	local c2 = hexDe(opcoes.Cor2, def.cor2)
	local escala = opcoes.Escala or 1
	local intensidade = (opcoes.Intensidade or 1) * Efeitos.Qualidade()
	local lista = {}
	for _, comp in def.componentes do
		local props = {}
		for chave, bruto in comp.props do
			local valor = substituir(bruto, c1, c2)
			if escala ~= 1 and table.find(comp.escalar, chave) then
				valor = escalar(valor, escala)
			end
			props[chave] = valor
		end
		local peso = 0
		if comp.classe == "ParticleEmitter" then
			peso = if type(props.Rate) == "number" then props.Rate else 1
			if type(props.Rate) == "number" then
				props.Rate = math.min(MAX_TAXA, props.Rate * intensidade)
			end
			if opcoes.Vida then
				props.Lifetime = { opcoes.Vida * 0.8, opcoes.Vida }
			end
		end
		local instancia = Instance.new(comp.classe)
		instancia.Name = comp.nome
		local tipos = Catalogo.Tipos[comp.classe] or {}
		for chave, valor in props do
			local ok, erro = pcall(function()
				(instancia :: any)[chave] = converter(tipos[chave] or "", valor)
			end)
			if not ok then
				warn(("[Efeitos] %s.%s: %s"):format(nome, chave, tostring(erro)))
			end
		end
		table.insert(lista, { instancia = instancia, classe = comp.classe, noAlvo = comp.noAlvo, peso = peso })
	end
	return lista
end

local function pecaDe(alvo: Instance): Instance?
	if alvo:IsA("BasePart") or alvo:IsA("Attachment") then
		return alvo
	elseif alvo:IsA("Model") then
		return alvo:FindFirstChild("HumanoidRootPart")
			or (alvo :: Model).PrimaryPart
			or alvo:FindFirstChildWhichIsA("BasePart", true)
	elseif alvo:IsA("Tool") then
		return alvo:FindFirstChild("Handle") or alvo:FindFirstChildWhichIsA("BasePart", true)
	end
	return alvo:FindFirstChildWhichIsA("BasePart", true)
end

local function posicaoDe(onde: any): Vector3
	if typeof(onde) == "Vector3" then
		return onde
	elseif typeof(onde) == "CFrame" then
		return onde.Position
	elseif typeof(onde) == "Instance" then
		if onde:IsA("Attachment") then
			return onde.WorldPosition
		elseif onde:IsA("BasePart") then
			return onde.Position
		elseif onde:IsA("Model") then
			return onde:GetPivot().Position
		end
	end
	error("Efeitos: 'onde' deve ser uma Instance, um Vector3 ou um CFrame", 3)
end

local function pecaTemporaria(posicao: Vector3): Part
	local peca = Instance.new("Part")
	peca.Name = "EfeitoTemporario"
	peca.Anchored = true
	peca.CanCollide = false
	peca.CanTouch = false
	peca.CanQuery = false
	peca.CastShadow = false
	peca.Transparency = 1
	peca.Size = Vector3.one
	peca.Position = posicao
	peca.Parent = workspace
	return peca
end

-- ---------------------------------------------------------------- mundo

-- Efeito fixo num objeto. Devolve { Objetos = {...}, Componentes = {...}, Destroy = function }.
function Efeitos.Anexar(alvo: Instance, nome: string, opcoes: any?)
	opcoes = opcoes or {}
	local def = Catalogo.Efeitos[nome]
	if not def or #def.componentes == 0 then
		error(
			("Efeitos: o efeito '%s' não existe ou só funciona pela API de tela/interface"):format(tostring(nome)),
			2
		)
	end
	local peca = pecaDe(alvo)
	if not peca then
		error(("Efeitos: '%s' não tem nenhuma peça para prender o efeito"):format(alvo:GetFullName()), 2)
	end
	local pai = if peca:IsA("Attachment") then peca.Parent else peca
	local componentes = criarComponentes(def, nome, opcoes)
	local objetos = {}

	local function novoAnexo(sufixo: string, y: number): Attachment
		local anexo = Instance.new("Attachment")
		anexo.Name = "Efeito_" .. nome .. sufixo
		anexo.Position = Vector3.new(0, y, 0)
		anexo.Parent = pai
		table.insert(objetos, anexo)
		return anexo
	end

	if def.posicao == "trilha" then
		local altura = if peca:IsA("BasePart") then (peca :: BasePart).Size.Y else 2
		local meio = math.max(0.3, altura * 0.4)
		local a0 = novoAnexo("_A", meio)
		local a1 = novoAnexo("_B", -meio)
		for _, comp in componentes do
			if comp.classe == "Trail" then
				local trilha = comp.instancia :: Trail
				trilha.Attachment0 = a0
				trilha.Attachment1 = a1
				trilha.Parent = a0
				table.insert(objetos, trilha)
			end
		end
	else
		local ponto = novoAnexo("", 0)
		for _, comp in componentes do
			comp.instancia.Parent = if comp.noAlvo then alvo else ponto
			table.insert(objetos, comp.instancia)
		end
	end

	local manipulador = { Objetos = objetos, Componentes = componentes }
	function manipulador.Destroy()
		for _, objeto in objetos do
			if objeto.Parent then
				objeto:Destroy()
			end
		end
	end
	return manipulador
end

local ativos = 0

-- Rajada (efeitos "unico") ou efeito por Duracao segundos; apaga tudo no fim.
function Efeitos.Tocar(nome: string?, onde: any, opcoes: any?)
	if nome == nil or nome == "" then
		return nil
	end
	opcoes = opcoes or {}
	local def = Catalogo.Efeitos[nome]
	if not def or #def.componentes == 0 then
		warn(("[Efeitos] efeito '%s' não existe no catálogo"):format(nome))
		return nil
	end
	if ativos >= maxAtivos() then
		return nil
	end
	local temporaria: Part? = nil
	local alvo: Instance
	if typeof(onde) == "Instance" then
		alvo = onde
	else
		temporaria = pecaTemporaria(posicaoDe(onde))
		alvo = temporaria :: Part
	end

	-- Anexar pode falhar (ex.: alvo sem peça): sem o pcall, o contador de ativos subia e nunca descia, e depois de
	-- MAX_ATIVOS erros nenhum efeito tocava mais.
	local okAnexar, manipulador = pcall(Efeitos.Anexar, alvo, nome, opcoes)
	if not okAnexar then
		if temporaria then
			temporaria:Destroy()
		end
		warn(("[Efeitos] não foi possível tocar '%s': %s"):format(nome, tostring(manipulador)))
		return nil
	end
	ativos += 1
	local duracao = opcoes.Duracao or def.duracao
	local total = 0
	for _, comp in manipulador.Componentes do
		total += comp.peso
	end
	local quantidade = (opcoes.Quantidade or def.rajada) * Efeitos.Qualidade() * (opcoes.Intensidade or 1)
	local vidaMaxima = 0
	for _, comp in manipulador.Componentes do
		local objeto = comp.instancia
		if comp.classe == "ParticleEmitter" then
			local emissor = objeto :: ParticleEmitter
			vidaMaxima = math.max(vidaMaxima, emissor.Lifetime.Max)
			if def.unico then
				emissor.Rate = 0
				local parte = if total > 0 then comp.peso / total else 1
				emissor:Emit(math.max(1, math.floor(quantidade * parte + 0.5)))
			end
		elseif objeto:IsA("Light") then
			TweenService:Create(objeto, TweenInfo.new(math.min(duracao, 1.5)), { Brightness = 0 }):Play()
		end
	end
	if not def.unico then
		task.delay(duracao, function()
			for _, objeto in manipulador.Objetos do
				if objeto:IsA("ParticleEmitter") or objeto:IsA("Trail") or objeto:IsA("Beam") then
					(objeto :: any).Enabled = false
				end
			end
		end)
	end
	local vida = (if def.unico then 1.5 else duracao) + vidaMaxima + 0.5
	task.delay(vida, function()
		manipulador.Destroy()
		if temporaria then
			temporaria:Destroy()
		end
		ativos -= 1
	end)
	return manipulador
end

-- Reserva uma vaga no limite de efeitos simultâneos (MAX_ATIVOS) por `segundos`; false = limite atingido.
-- Tocar já reserva por conta própria; Raio, Anel e Numero usam esta.
local function reservar(segundos: number): boolean
	if ativos >= maxAtivos() then
		return false
	end
	ativos += 1
	task.delay(segundos, function()
		ativos -= 1
	end)
	return true
end

function Efeitos.Raio(de: any, para: any, nome: string, opcoes: any?)
	opcoes = opcoes or {}
	local def = Catalogo.Efeitos[nome]
	if not def or def.posicao ~= "raio" then
		error(("Efeitos: '%s' não é um raio (raio_eletrico, laser, corrente_de_energia)"):format(tostring(nome)), 2)
	end
	if not reservar((opcoes.Duracao or def.duracao) :: number) then
		return {}
	end
	local temporarias = {}
	local function ponta(valor: any): Instance
		if typeof(valor) == "Vector3" or typeof(valor) == "CFrame" then
			local peca = pecaTemporaria(posicaoDe(valor))
			table.insert(temporarias, peca)
			return peca
		end
		local peca = pecaDe(valor)
		if not peca then
			error("Efeitos.Raio: ponta sem peça", 3)
		end
		return peca
	end
	local pecaA, pecaB = ponta(de), ponta(para)
	local anexoA = Instance.new("Attachment")
	anexoA.Name = "Efeito_" .. nome .. "_A"
	anexoA.Parent = if pecaA:IsA("Attachment") then pecaA.Parent else pecaA
	local anexoB = Instance.new("Attachment")
	anexoB.Name = "Efeito_" .. nome .. "_B"
	anexoB.Parent = if pecaB:IsA("Attachment") then pecaB.Parent else pecaB
	local objetos: { Instance } = { anexoA, anexoB }
	for _, comp in criarComponentes(def, nome, opcoes) do
		if comp.classe == "Beam" then
			local feixe = comp.instancia :: Beam
			feixe.Attachment0 = anexoA
			feixe.Attachment1 = anexoB
			feixe.Parent = anexoA
			table.insert(objetos, feixe)
		end
	end
	local duracao = opcoes.Duracao or def.duracao
	task.delay(duracao, function()
		for _, objeto in objetos do
			objeto:Destroy()
		end
		for _, peca in temporarias do
			peca:Destroy()
		end
	end)
	return objetos
end

function Efeitos.Anel(onde: any, cor: any?, raio: number?)
	if not reservar(0.8) then
		return nil
	end
	local posicao = posicaoDe(onde)
	local anel = Instance.new("Part")
	anel.Name = "EfeitoAnel"
	anel.Shape = Enum.PartType.Cylinder
	anel.Material = Enum.Material.Neon
	anel.Color = if cor then paraCor3(cor) else Color3.fromRGB(125, 211, 252)
	anel.Anchored = true
	anel.CanCollide = false
	anel.CanTouch = false
	anel.CanQuery = false
	anel.CastShadow = false
	anel.Transparency = 0.2
	anel.Size = Vector3.new(0.4, 2, 2)
	anel.CFrame = CFrame.new(posicao) * CFrame.Angles(0, 0, math.pi / 2)
	anel.Parent = workspace
	local diametro = (raio or 14) * 2
	TweenService:Create(
		anel,
		TweenInfo.new(0.6, Enum.EasingStyle.Quad, Enum.EasingDirection.Out),
		{ Size = Vector3.new(0.4, diametro, diametro), Transparency = 1 }
	):Play()
	Debris:AddItem(anel, 0.8)
	return anel
end

function Efeitos.Numero(onde: any, texto: any, cor: any?)
	if not reservar(1.2) then
		return nil
	end
	local base = pecaTemporaria(posicaoDe(onde))
	local tela = Instance.new("BillboardGui")
	tela.Size = UDim2.fromOffset(180, 56)
	tela.StudsOffset = Vector3.new(0, 2, 0)
	tela.AlwaysOnTop = true
	tela.Adornee = base
	tela.Parent = base
	local rotulo = Instance.new("TextLabel")
	rotulo.BackgroundTransparency = 1
	rotulo.Size = UDim2.fromScale(1, 1)
	rotulo.Text = tostring(texto)
	rotulo.TextColor3 = if cor then paraCor3(cor) else Color3.new(1, 1, 1)
	rotulo.FontFace = Font.fromEnum(Enum.Font.GothamBlack)
	rotulo.TextScaled = true
	rotulo.TextStrokeTransparency = 0.3
	rotulo.Parent = tela
	local info = TweenInfo.new(1, Enum.EasingStyle.Quad, Enum.EasingDirection.Out)
	TweenService:Create(tela, info, { StudsOffset = Vector3.new(0, 5, 0) }):Play()
	TweenService:Create(rotulo, info, { TextTransparency = 1, TextStrokeTransparency = 1 }):Play()
	Debris:AddItem(base, 1.2)
	return base
end

-- ---------------------------------------------------------------- aura e trilha dos jogadores

local porPersonagem = setmetatable({}, { __mode = "k" })

local function cosmetico(personagem: Model, nome: string?, tipo: string)
	local registro = porPersonagem[personagem]
	if not registro then
		registro = {}
		porPersonagem[personagem] = registro
	end
	if registro[tipo] then
		registro[tipo].Destroy()
		registro[tipo] = nil
	end
	if nome == nil or nome == "" then
		return nil
	end
	local def = Catalogo.Efeitos[nome]
	local esperado = if tipo == "aura" then "corpo" else "trilha"
	if not def or def.posicao ~= esperado then
		warn(("[Efeitos] '%s' não é uma %s válida"):format(tostring(nome), tipo))
		return nil
	end
	local alvo = personagem:FindFirstChild("HumanoidRootPart") or personagem
	local manipulador = Efeitos.Anexar(alvo, nome)
	registro[tipo] = manipulador
	return manipulador
end

function Efeitos.Aura(personagem: Model, nome: string?)
	return cosmetico(personagem, nome, "aura")
end

function Efeitos.Trilha(personagem: Model, nome: string?)
	return cosmetico(personagem, nome, "trilha")
end

-- ---------------------------------------------------------------- clima

function Efeitos.Clima(nome: string?, intensidade: number?)
	if RunService:IsClient() and not RunService:IsServer() then
		warn("[Efeitos] Efeitos.Clima deve ser chamado no servidor")
		return
	end
	pasta:SetAttribute("Clima", nome or "")
	pasta:SetAttribute("ClimaIntensidade", intensidade or 1)
end

-- ---------------------------------------------------------------- servidor -> cliente

function Efeitos.TelaPara(jogador: Player, nome: string, ...)
	local remoto = pasta:FindFirstChild("Tela")
	if remoto and remoto:IsA("RemoteEvent") then
		remoto:FireClient(jogador, nome, ...)
	end
end

function Efeitos.TelaParaTodos(nome: string, ...)
	local remoto = pasta:FindFirstChild("Tela")
	if remoto and remoto:IsA("RemoteEvent") then
		remoto:FireAllClients(nome, ...)
	end
end

-- ---------------------------------------------------------------- tela (cliente)

local Tela = {}
Efeitos.Tela = Tela
local Interface = {}
Efeitos.Interface = Interface

local telaGui: ScreenGui? = nil

local function guiTela(): ScreenGui
	if telaGui and telaGui.Parent then
		return telaGui
	end
	local jogador = Players.LocalPlayer
	if not jogador then
		error("Efeitos.Tela e Efeitos.Interface só funcionam no cliente (no servidor use Efeitos.TelaPara)", 3)
	end
	local gui = Instance.new("ScreenGui")
	gui.Name = "EfeitosTela"
	gui.ResetOnSpawn = false
	gui.IgnoreGuiInset = true
	gui.DisplayOrder = 100
	gui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
	gui.Parent = jogador:WaitForChild("PlayerGui")
	telaGui = gui
	return gui
end

local function quadro(cor: Color3, transparencia: number): Frame
	local q = Instance.new("Frame")
	q.BackgroundColor3 = cor
	q.BackgroundTransparency = transparencia
	q.BorderSizePixel = 0
	q.Size = UDim2.fromScale(1, 1)
	q.Parent = guiTela()
	return q
end

function Tela.Flash(cor: Color3?, tempo: number?)
	tempo = tempo or 0.5
	local q = quadro(cor or Color3.new(1, 1, 1), 0.25)
	TweenService:Create(
		q,
		TweenInfo.new(tempo :: number, Enum.EasingStyle.Quad, Enum.EasingDirection.Out),
		{ BackgroundTransparency = 1 }
	):Play()
	Debris:AddItem(q, (tempo :: number) + 0.2)
end

function Tela.Vinheta(cor: Color3?, tempo: number?)
	tempo = tempo or 0.8
	local cor3 = cor or Color3.fromRGB(185, 28, 28)
	local lados = {
		{ UDim2.new(1, 0, 0.3, 0), UDim2.fromScale(0, 0), 90 },
		{ UDim2.new(1, 0, 0.3, 0), UDim2.fromScale(0, 0.7), 270 },
		{ UDim2.new(0.22, 0, 1, 0), UDim2.fromScale(0, 0), 0 },
		{ UDim2.new(0.22, 0, 1, 0), UDim2.fromScale(0.78, 0), 180 },
	}
	for _, lado in lados do
		local q = Instance.new("Frame")
		q.BackgroundColor3 = cor3
		q.BackgroundTransparency = 0.15
		q.BorderSizePixel = 0
		q.Size = lado[1]
		q.Position = lado[2]
		q.Parent = guiTela()
		local degrade = Instance.new("UIGradient")
		degrade.Rotation = lado[3]
		degrade.Transparency =
			NumberSequence.new({ NumberSequenceKeypoint.new(0, 0), NumberSequenceKeypoint.new(1, 1) })
		degrade.Parent = q
		TweenService:Create(
			q,
			TweenInfo.new(tempo :: number, Enum.EasingStyle.Quad, Enum.EasingDirection.Out),
			{ BackgroundTransparency = 1 }
		):Play()
		Debris:AddItem(q, (tempo :: number) + 0.2)
	end
end

-- Um tremor por vez: chamadas sobrepostas somam (o mais forte e o mais longo valem) em vez de uma zerar a câmera
-- enquanto a outra ainda treme.
local tremor: { fim: number, intensidade: number, duracao: number, conexao: RBXScriptConnection? } =
	{ fim = 0, intensidade = 0, duracao = 0 }

function Tela.Tremer(forca: number?, tempo: number?)
	local jogador = Players.LocalPlayer
	local personagem = jogador and jogador.Character
	local humanoide = personagem and personagem:FindFirstChildOfClass("Humanoid")
	if not humanoide then
		return
	end
	local agora = os.clock()
	local duracao = tempo or 0.5
	tremor.intensidade = if agora < tremor.fim then math.max(tremor.intensidade, forca or 0.6) else (forca or 0.6)
	tremor.fim = math.max(tremor.fim, agora + duracao)
	tremor.duracao = tremor.fim - agora
	if tremor.conexao then
		return
	end
	tremor.conexao = RunService.RenderStepped:Connect(function()
		local resta = tremor.fim - os.clock()
		if resta <= 0 or not humanoide.Parent then
			if tremor.conexao then
				tremor.conexao:Disconnect()
				tremor.conexao = nil
			end
			humanoide.CameraOffset = Vector3.zero
			return
		end
		local f = tremor.intensidade * math.clamp(resta / math.max(tremor.duracao, 0.01), 0, 1)
		humanoide.CameraOffset = Vector3.new((math.random() - 0.5) * 2 * f, (math.random() - 0.5) * 2 * f, 0)
	end)
end

function Tela.Borrar(forca: number?, tempo: number?)
	local duracao = tempo or 1
	local existente = Lighting:FindFirstChild("EfeitosBorrar")
	local desfoque: BlurEffect
	if existente and existente:IsA("BlurEffect") then
		desfoque = existente
	else
		desfoque = Instance.new("BlurEffect")
		desfoque.Name = "EfeitosBorrar"
		desfoque.Size = 0
		desfoque.Parent = Lighting
	end
	TweenService:Create(desfoque, TweenInfo.new(duracao * 0.3), { Size = (forca or 1) * 20 }):Play()
	task.delay(duracao * 0.6, function()
		if desfoque.Parent then
			TweenService:Create(desfoque, TweenInfo.new(duracao * 0.4), { Size = 0 }):Play()
		end
	end)
end

function Tela.Transicao(cor: Color3?, tempo: number?, noMeio: (() -> ())?)
	local duracao = tempo or 1
	task.spawn(function()
		local q = quadro(cor or Color3.new(0, 0, 0), 1)
		q.ZIndex = 50
		local entrar = TweenService:Create(q, TweenInfo.new(duracao / 2), { BackgroundTransparency = 0 })
		entrar:Play()
		entrar.Completed:Wait()
		if noMeio then
			pcall(noMeio)
		end
		local sair = TweenService:Create(q, TweenInfo.new(duracao / 2), { BackgroundTransparency = 1 })
		sair:Play()
		sair.Completed:Wait()
		q:Destroy()
	end)
end

function Tela.NivelAcima(nivel: number?)
	Tela.Flash(Color3.fromRGB(255, 214, 90), 0.9)
	local jogador = Players.LocalPlayer
	local raiz = jogador and jogador.Character and jogador.Character:FindFirstChild("HumanoidRootPart")
	if raiz then
		Efeitos.Anel(raiz, Color3.fromRGB(255, 214, 90), 12)
	end
	if nivel then
		Interface.Aviso("Nível " .. tostring(nivel) .. "!", Color3.fromRGB(255, 214, 90))
	end
end

-- ---------------------------------------------------------------- interface (cliente)

local CORES_CONFETE = {
	Color3.fromRGB(248, 113, 113),
	Color3.fromRGB(250, 204, 21),
	Color3.fromRGB(74, 222, 128),
	Color3.fromRGB(56, 189, 248),
	Color3.fromRGB(192, 132, 252),
}

function Interface.Confete(quantidade: number?)
	local gui = guiTela()
	for _ = 1, math.clamp(quantidade or 50, 1, 150) do
		local pedaco = Instance.new("Frame")
		pedaco.BorderSizePixel = 0
		pedaco.BackgroundColor3 = CORES_CONFETE[math.random(#CORES_CONFETE)]
		pedaco.Size = UDim2.fromOffset(math.random(6, 12), math.random(10, 18))
		pedaco.Position = UDim2.fromScale(math.random(), -0.05)
		pedaco.Rotation = math.random(0, 360)
		pedaco.Parent = gui
		local tempo = 1.6 + math.random() * 1.4
		TweenService:Create(pedaco, TweenInfo.new(tempo, Enum.EasingStyle.Quad, Enum.EasingDirection.In), {
			Position = UDim2.fromScale(math.random(), 1.05),
			Rotation = pedaco.Rotation + math.random(-540, 540),
		}):Play()
		Debris:AddItem(pedaco, tempo + 0.1)
	end
end

function Interface.Brilho(objeto: GuiObject, cor: Color3?)
	objeto.ClipsDescendants = true
	local faixa = Instance.new("Frame")
	faixa.Name = "EfeitoBrilho"
	faixa.AnchorPoint = Vector2.new(0.5, 0.5)
	faixa.BackgroundColor3 = cor or Color3.new(1, 1, 1)
	faixa.BackgroundTransparency = 0.65
	faixa.BorderSizePixel = 0
	faixa.Rotation = 20
	faixa.Size = UDim2.new(0.22, 0, 2, 0)
	faixa.Position = UDim2.fromScale(-0.2, 0.5)
	faixa.ZIndex = objeto.ZIndex + 5
	faixa.Parent = objeto
	TweenService:Create(faixa, TweenInfo.new(0.7, Enum.EasingStyle.Quad), { Position = UDim2.fromScale(1.2, 0.5) })
		:Play()
	Debris:AddItem(faixa, 0.8)
end

function Interface.Aviso(texto: string, cor: Color3?)
	local aviso = Instance.new("TextLabel")
	aviso.AnchorPoint = Vector2.new(0.5, 0)
	aviso.Position = UDim2.new(0.5, 0, -0.12, 0)
	aviso.Size = UDim2.new(0.5, 0, 0.07, 0)
	aviso.BackgroundColor3 = Color3.fromRGB(20, 20, 28)
	aviso.BackgroundTransparency = 0.15
	aviso.BorderSizePixel = 0
	aviso.TextColor3 = cor or Color3.new(1, 1, 1)
	aviso.TextScaled = true
	aviso.FontFace = Font.fromEnum(Enum.Font.GothamBold)
	aviso.Text = texto
	aviso.Parent = guiTela()
	local canto = Instance.new("UICorner")
	canto.CornerRadius = UDim.new(0.3, 0)
	canto.Parent = aviso
	local limite = Instance.new("UITextSizeConstraint")
	limite.MaxTextSize = 34
	limite.Parent = aviso
	task.spawn(function()
		local entrar = TweenService:Create(
			aviso,
			TweenInfo.new(0.35, Enum.EasingStyle.Back),
			{ Position = UDim2.new(0.5, 0, 0.05, 0) }
		)
		entrar:Play()
		entrar.Completed:Wait()
		task.wait(2)
		local sair = TweenService:Create(aviso, TweenInfo.new(0.3), { Position = UDim2.new(0.5, 0, -0.12, 0) })
		sair:Play()
		sair.Completed:Wait()
		aviso:Destroy()
	end)
end

return Efeitos
