/**
 * Paletas de estilo: cada estilo escolhe materiais e cores coerentes para estruturas (studio_structure).
 * Servem também de guia para a IA ao replicar uma referência: escolha o estilo mais perto e ajuste as cores.
 */
export interface Surface {
  color: string;
  material: string;
}

export interface Palette {
  description: string;
  wall: Surface;
  trim: Surface;
  roof: Surface;
  floor: Surface;
  glass: Surface;
  door: Surface;
}

export const PALETTES: Record<string, Palette> = {
  medieval: {
    description: "pedra cinza, telhado vermelho-escuro, madeira",
    wall: { color: "#8c8c86", material: "Cobblestone" },
    trim: { color: "#5f5f5a", material: "Slate" },
    roof: { color: "#7a3b2e", material: "Slate" },
    floor: { color: "#8b6b43", material: "WoodPlanks" },
    glass: { color: "#9fc5d6", material: "Glass" },
    door: { color: "#5c3f25", material: "Wood" },
  },
  rustico: {
    description: "madeira, telhado marrom, janelas quentes",
    wall: { color: "#9c6b3f", material: "WoodPlanks" },
    trim: { color: "#5c3f25", material: "Wood" },
    roof: { color: "#4f3a25", material: "Wood" },
    floor: { color: "#7a5532", material: "WoodPlanks" },
    glass: { color: "#f0d9a0", material: "Glass" },
    door: { color: "#4a321d", material: "Wood" },
  },
  moderno: {
    description: "concreto claro, vidro, linhas retas, teto plano escuro",
    wall: { color: "#d9d9d9", material: "Concrete" },
    trim: { color: "#2b2b2b", material: "Metal" },
    roof: { color: "#3a3a3a", material: "Concrete" },
    floor: { color: "#bfbfbf", material: "Concrete" },
    glass: { color: "#7fb4d8", material: "Glass" },
    door: { color: "#2b2b2b", material: "Metal" },
  },
  cartoon: {
    description: "cores vivas e lisas (plástico), telhado vermelho",
    wall: { color: "#f6d58e", material: "SmoothPlastic" },
    trim: { color: "#ffffff", material: "SmoothPlastic" },
    roof: { color: "#e0584b", material: "SmoothPlastic" },
    floor: { color: "#c9a15f", material: "SmoothPlastic" },
    glass: { color: "#8fd3ff", material: "Glass" },
    door: { color: "#7b4b2a", material: "SmoothPlastic" },
  },
  scifi: {
    description: "metal claro, detalhes neon ciano, vidro azul",
    wall: { color: "#cfd8e3", material: "Metal" },
    trim: { color: "#00e5ff", material: "Neon" },
    roof: { color: "#8895a7", material: "Metal" },
    floor: { color: "#5b6677", material: "DiamondPlate" },
    glass: { color: "#4fc3f7", material: "Glass" },
    door: { color: "#3a4452", material: "Metal" },
  },
  deserto: {
    description: "arenito, telhado de barro, tons quentes",
    wall: { color: "#d8b987", material: "Sandstone" },
    trim: { color: "#b98f5c", material: "Sandstone" },
    roof: { color: "#b98f5c", material: "Sandstone" },
    floor: { color: "#c9a870", material: "Sandstone" },
    glass: { color: "#cfe3ea", material: "Glass" },
    door: { color: "#6b4a2b", material: "Wood" },
  },
};
