-- Configuração do kit Roubo.
local Config = {}

Config.DATA_KEY = "Roubo" --@option Chave usada no kit Dados (itens da base)
Config.BASE_TAG = "BaseRoubo" --@option Tag dos Models de base
Config.SPAWN_TAG = "SpawnRoubo" --@option Tag das peças onde os itens à venda aparecem
Config.SPAWN_INTERVAL = 5 --@option Segundos entre o aparecimento de itens à venda
Config.MAX_SPAWNED = 8 --@option Itens à venda ao mesmo tempo
Config.ITEM_LIFETIME = 45 --@option Segundos até um item à venda sumir
Config.INCOME_INTERVAL = 1 --@option Segundos entre pagamentos da renda dos itens
Config.STEAL_HOLD = 1.5 --@option Segundos segurando o prompt para roubar
Config.CARRY_SPEED_FACTOR = 0.6 --@option Fração da velocidade de quem carrega um item roubado
Config.CARRY_TIMEOUT = 60 --@option Segundos máximos carregando antes de o item voltar
Config.RETURN_DISTANCE = 6 --@option Distância em que o dono recupera o item do ladrão
Config.LOCK_SECONDS = 30 --@option Segundos que a base fica trancada
Config.LOCK_COOLDOWN = 60 --@option Segundos de espera depois de destrancar para trancar de novo
Config.DOOR_KILLS = false --@option Porta trancada elimina invasores (senão só bloqueia)
Config.SELL_FRACTION = 0.5 --@option Fração do preço devolvida ao vender um item

return Config
