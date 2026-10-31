-- Configuração do kit Checkpoints.
local Config = {}

Config.TAG = "Checkpoint" --@option Tag do CollectionService das peças de checkpoint
Config.ORDER_ATTRIBUTE = "Ordem" --@option Atributo numérico com a ordem do checkpoint (1, 2, 3...)
Config.DATA_KEY = "Stage" --@option Chave usada no kit Dados
Config.ALLOW_SKIP = false --@option Permitir pular checkpoints (tocar no 5 estando no 2)
Config.SHOW_LEADERSTATS = true --@option Mostrar o estágio no placar
Config.STAT_NAME = "Estágio" --@option Nome exibido no placar

return Config
