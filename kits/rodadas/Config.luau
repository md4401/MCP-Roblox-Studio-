-- Configuração do kit Rodadas.
local Config = {}

Config.MIN_PLAYERS = 1 --@option Jogadores necessários para começar uma rodada
Config.INTERMISSION_SECONDS = 15 --@option Duração do intervalo entre rodadas
Config.ROUND_SECONDS = 120 --@option Duração máxima de uma rodada
Config.ARENA_SPAWN_TAG = "ArenaSpawn" --@option Tag das peças onde os jogadores aparecem na arena
Config.LAST_STANDING = true --@option Com 2+ jogadores, a rodada acaba quando sobra um só (último sobrevivente)

return Config
