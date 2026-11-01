/** Relatório de desempenho: números vêm do plugin, as recomendações são calculadas aqui (testáveis). */

export interface PerfData {
  stats: {
    parts: number;
    unanchored: number;
    smallShadow: number;
    meshes: number;
    unions: number;
    lights: number;
    lightsShadow: number;
    emitters: number;
    emitterRate: number;
    soundsPlaying: number;
    decals: number;
  };
  heaviest: { path: string; parts: number }[];
  scripts: number;
  scriptLines: number;
  streaming?: boolean;
}

export function perfRecommendations(d: PerfData): string[] {
  const s = d.stats;
  const tips: string[] = [];
  if (s.parts > 20_000) tips.push(`${s.parts} peças: junte peças pequenas em MeshParts/unions e reduza detalhes distantes.`);
  if (!d.streaming && s.parts > 8_000) tips.push("Ative Workspace.StreamingEnabled: mapas grandes carregam por partes no celular.");
  if (s.smallShadow > 300) tips.push(`${s.smallShadow} peças pequenas projetam sombra: desligue CastShadow nelas.`);
  if (s.lightsShadow > 8) tips.push(`${s.lightsShadow} luzes com Shadows: deixe sombra só nas principais.`);
  if (s.unanchored > 150) tips.push(`${s.unanchored} peças soltas fora de personagens: ancore o cenário (física custa caro).`);
  if (s.emitterRate > 1_500) tips.push(`Partículas somam ${Math.round(s.emitterRate)}/s: reduza Rate ou a quantidade de emissores.`);
  const heavy = d.heaviest.find((h) => h.parts > 3_000);
  if (heavy) tips.push(`${heavy.path} tem ${heavy.parts} peças: simplifique ou divida.`);
  if (d.scriptLines > 15_000) tips.push(`${d.scriptLines} linhas de script: procure código duplicado que poderia virar módulo.`);
  return tips;
}

export function formatPerf(d: PerfData): string {
  const s = d.stats;
  const out = [
    "Desempenho:",
    `- peças ${s.parts} (meshes ${s.meshes}, unions ${s.unions}), soltas ${s.unanchored}, pequenas com sombra ${s.smallShadow}`,
    `- luzes ${s.lights} (com sombra ${s.lightsShadow}), emissores ${s.emitters} (${Math.round(s.emitterRate)}/s), decals ${s.decals}, sons tocando ${s.soundsPlaying}`,
    `- scripts ${d.scripts} (${d.scriptLines} linhas), StreamingEnabled ${d.streaming === undefined ? "?" : d.streaming ? "sim" : "não"}`,
  ];
  if (d.heaviest.length) out.push(`- mais pesados: ${d.heaviest.map((h) => `${h.path} ${h.parts}`).join(", ")}`);
  const tips = perfRecommendations(d);
  out.push(tips.length ? "Recomendações:" : "Sem problemas óbvios de desempenho.", ...tips.map((t) => `- ${t}`));
  return out.join("\n");
}
