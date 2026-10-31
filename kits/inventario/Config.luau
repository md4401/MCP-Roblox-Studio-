-- Configuração do kit Inventário.
local Config = {}

Config.DATA_KEY = "Inventory" --@option Chave usada no kit Dados
Config.MAX_SLOTS = 20 --@option Quantidade máxima de tipos de item diferentes
Config.PICKUP_TAG = "Coletavel" --@option Tag das peças coletáveis (atributos "Item" e "Quantidade")
Config.PICKUP_RESPAWN_SECONDS = 30 --@option Tempo para um coletável reaparecer (0 = some para sempre)
Config.SHOW_DEFAULT_UI = true --@option Criar a janela de inventário padrão (tecla I ou botão na tela)
Config.USE_COOLDOWN = 0.3 --@option Intervalo mínimo entre usos de item pelo mesmo jogador

return Config
