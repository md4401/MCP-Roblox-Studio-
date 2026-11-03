-- Configuração do kit Efeitos.
local Config = {}

Config.QUALIDADE = "alta" --@option Qualidade das partículas: baixa (30%), media (60%) ou alta (100%)
Config.MAX_ATIVOS = 40 --@option Máximo de efeitos de rajada ao mesmo tempo (o excesso é ignorado)
Config.DISTANCIA_ANIMACAO = 200 --@option Distância máxima da câmera (studs) para animar objetos por tag
Config.LIGACOES = true --@option Ligar efeitos aos outros kits instalados (abate, nível, coleta, compra...)
Config.AURA_PADRAO = "" --@option Aura de todos os jogadores (nome do catálogo, ex.: aura_luz; vazio = nenhuma)
Config.TRILHA_PADRAO = "" --@option Trilha de todos os jogadores (ex.: trilha_neon; vazio = nenhuma)
Config.CLIMA_PADRAO = "" --@option Clima inicial: chuva, neve, neblina, folhas, vagalumes, poeira_no_ar ou cinzas (vazio = nenhum)
Config.CLIMA_INTENSIDADE = 1 --@option Intensidade do clima (0.2 a 3)
Config.CICLO_DIA_MINUTOS = 0 --@option Minutos reais para um dia inteiro (0 = a hora do dia não muda)
Config.EFEITO_ABATE = "explosao" --@option Efeito ao derrotar um inimigo (kit Combate)
Config.EFEITO_NIVEL = "estrelas" --@option Efeito ao subir de nível (kit Níveis)
Config.EFEITO_COLETA = "brilho" --@option Efeito ao coletar (kits Coleta e Inventário)
Config.EFEITO_COMPRA = "moedas" --@option Efeito ao comprar (kits Loja, Melhorias e Roubo)
Config.EFEITO_VITORIA = "confete" --@option Efeito ao concluir missão, conquista ou renascer
Config.EFEITO_PET = "estrelas" --@option Efeito ao chocar um pet (kit Pets)

return Config
