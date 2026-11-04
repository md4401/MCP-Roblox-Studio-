--[[
	Catálogo de diálogos (compartilhado: o cliente mostra os textos, o servidor valida as escolhas).
	  [id] = { npc = nome exibido, start = nó inicial, nodes = { [nó] = { text, options } } }
	  option = { text, next? = próximo nó, action?, id? }
	    id: nome fixo da opção. Use nas opções que dão item/moedas: a recompensa "uma vez por jogador" fica ligada a
	    ele, e reordenar as opções não a libera de novo (sem id vale a posição da opção no nó).
	  action:
	    { type = "missao", id = "..." }        inicia uma missão (kit Missões)
	    { type = "item", id = "...", n = 1 }   dá um item uma única vez por jogador (kit Inventário)
	    { type = "moedas", n = 10 }            dá moedas uma única vez por jogador (kit Moedas)
	    { type = "fim" }                       encerra a conversa
	  Uma opção sem "next" encerra a conversa depois da ação.
]]
return {
	ferreiro = {
		npc = "Ferreiro",
		start = "inicio",
		nodes = {
			inicio = {
				text = "Olá, viajante! Precisa de alguma coisa?",
				options = {
					{ text = "Tem algum trabalho para mim?", next = "trabalho" },
					{ text = "Pode me dar uma poção?", next = "pocao" },
					{ text = "Até mais!", action = { type = "fim" } },
				},
			},
			trabalho = {
				text = "Goblins andam roubando minha madeira. Derrote três deles!",
				options = {
					{ text = "Pode deixar.", action = { type = "missao", id = "cacador" } },
					{ text = "Agora não.", action = { type = "fim" } },
				},
			},
			pocao = {
				text = "Tome, mas é só uma!",
				options = {
					{ text = "Obrigado!", action = { type = "item", id = "pocao", n = 1 } },
				},
			},
		},
	},
}
