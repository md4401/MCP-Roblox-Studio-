-- Configuração do kit Pets.
local Config = {}

Config.DATA_KEY = "Pets" --@option Chave usada no kit Dados
Config.EGG_TAG = "OvoPet" --@option Tag das peças/modelos de ovo no mapa
Config.MAX_PETS = 50 --@option Quantos pets um jogador pode guardar
Config.EQUIP_MAX = 3 --@option Quantos pets podem ficar equipados ao mesmo tempo
Config.AUTO_EQUIP = true --@option Equipar o pet chocado se houver espaço
Config.HATCH_COOLDOWN = 1 --@option Segundos entre chocar dois ovos
Config.FOLLOW_DISTANCE = 5 --@option Distância dos pets atrás do jogador
Config.SHOW_DEFAULT_UI = true --@option Mostrar o botão e a janela de pets (tecla P)

return Config
