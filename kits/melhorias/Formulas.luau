--!strict
-- Kit Melhorias — fórmulas compartilhadas, para servidor e interface calcularem igual.
local Formulas = {}

function Formulas.Value(item: any, level: number): number
	return item.base + item.step * level
end

function Formulas.Cost(item: any, level: number): number
	return math.max(1, math.floor(item.cost * item.growth ^ level + 0.5))
end

return Formulas
