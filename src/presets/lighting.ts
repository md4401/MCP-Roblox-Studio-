/**
 * Presets de iluminação aplicados com o comando `batch` do plugin (Lighting + Atmosphere + efeitos).
 * Os efeitos têm nomes próprios (RAGB_Cor, RAGB_Bloom) para serem trocados sem mexer nos do usuário.
 */
export interface LightingPreset {
  description: string;
  lighting: Record<string, unknown>;
  atmosphere: Record<string, unknown>;
  colorCorrection: Record<string, unknown>;
  bloom: Record<string, unknown>;
}

export const LIGHTING_PRESETS: Record<string, LightingPreset> = {
  dia: {
    description: "sol alto, cores naturais",
    lighting: { ClockTime: 14, Brightness: 3, Ambient: [70, 70, 70], OutdoorAmbient: [128, 128, 128], GlobalShadows: true },
    atmosphere: { Density: 0.3, Offset: 0.25, Color: "#c7c7c7", Decay: "#6a7086", Glare: 0, Haze: 0 },
    colorCorrection: { Brightness: 0, Contrast: 0.05, Saturation: 0.05, TintColor: [255, 255, 255] },
    bloom: { Intensity: 0.4, Size: 24, Threshold: 0.95 },
  },
  entardecer: {
    description: "sol baixo, tons quentes",
    lighting: { ClockTime: 17.8, Brightness: 2, Ambient: [70, 55, 50], OutdoorAmbient: [150, 110, 90], GlobalShadows: true },
    atmosphere: { Density: 0.35, Offset: 0.2, Color: "#ffb27a", Decay: "#6b3b5c", Glare: 0.6, Haze: 1.5 },
    colorCorrection: { Brightness: 0, Contrast: 0.08, Saturation: 0.15, TintColor: [255, 235, 215] },
    bloom: { Intensity: 0.8, Size: 28, Threshold: 0.9 },
  },
  noite: {
    description: "lua, azulado e escuro",
    lighting: { ClockTime: 0, Brightness: 0.6, Ambient: [30, 30, 45], OutdoorAmbient: [60, 70, 100], GlobalShadows: true },
    atmosphere: { Density: 0.35, Offset: 0.1, Color: "#20283a", Decay: "#0b0f1a", Glare: 0, Haze: 0.5 },
    colorCorrection: { Brightness: -0.02, Contrast: 0.1, Saturation: -0.1, TintColor: [200, 210, 255] },
    bloom: { Intensity: 1, Size: 24, Threshold: 0.8 },
  },
  nublado: {
    description: "luz difusa e cinza",
    lighting: { ClockTime: 13, Brightness: 1.5, Ambient: [80, 80, 85], OutdoorAmbient: [140, 140, 150], GlobalShadows: true },
    atmosphere: { Density: 0.45, Offset: 0.1, Color: "#b8bcc2", Decay: "#8d9096", Glare: 0, Haze: 2 },
    colorCorrection: { Brightness: 0, Contrast: 0, Saturation: -0.25, TintColor: [245, 245, 250] },
    bloom: { Intensity: 0.2, Size: 24, Threshold: 1 },
  },
  neblina: {
    description: "névoa densa, mistério",
    lighting: { ClockTime: 9, Brightness: 1.2, Ambient: [90, 90, 95], OutdoorAmbient: [150, 155, 160], GlobalShadows: true },
    atmosphere: { Density: 0.7, Offset: 0, Color: "#c9d1d8", Decay: "#9aa3ab", Glare: 0, Haze: 3 },
    colorCorrection: { Brightness: 0, Contrast: -0.05, Saturation: -0.15, TintColor: [240, 245, 250] },
    bloom: { Intensity: 0.3, Size: 24, Threshold: 1 },
  },
  neon: {
    description: "noite cyberpunk, roxo e rosa",
    lighting: { ClockTime: 21, Brightness: 0.8, Ambient: [40, 20, 60], OutdoorAmbient: [80, 40, 120], GlobalShadows: true },
    atmosphere: { Density: 0.4, Offset: 0.1, Color: "#3b1f5c", Decay: "#ff2bd6", Glare: 0.3, Haze: 1 },
    colorCorrection: { Brightness: 0, Contrast: 0.15, Saturation: 0.35, TintColor: [230, 200, 255] },
    bloom: { Intensity: 1.5, Size: 30, Threshold: 0.75 },
  },
};

/** Operações do studio_batch que aplicam um preset. */
export function lightingOps(name: string): Record<string, unknown>[] {
  const preset = LIGHTING_PRESETS[name];
  if (!preset) throw new Error(`preset "${name}" não existe. Disponíveis: ${Object.keys(LIGHTING_PRESETS).join(", ")}`);
  return [
    { op: "set", paths: ["Lighting"], properties: preset.lighting },
    {
      op: "build",
      parent: "Lighting",
      replaceExisting: true,
      nodes: [
        { className: "Atmosphere", name: "Atmosphere", properties: preset.atmosphere },
        { className: "ColorCorrectionEffect", name: "RAGB_Cor", properties: preset.colorCorrection },
        { className: "BloomEffect", name: "RAGB_Bloom", properties: preset.bloom },
      ],
    },
  ];
}
