-- Configuração do kit Mochila.
local Config = {}

Config.DATA_KEY = "Mochila" --@option Chave usada no kit Dados (conteúdo da mochila)
Config.BASE_CAPACITY = 20 --@option Capacidade sem o kit Melhorias
Config.CAPACITY_ID = "capacidade" --@option Id da melhoria (kit Melhorias) que define a capacidade
Config.SELL_TAG = "PontoDeVenda" --@option Tag das peças que vendem a mochila ao serem tocadas
Config.DEFAULT_PRICE = 1 --@option Preço de um recurso que não está na tabela Precos
Config.SELL_COOLDOWN = 1 --@option Segundos entre vendas do mesmo jogador
Config.SHOW_DEFAULT_UI = true --@option Mostrar o HUD da mochila

return Config
