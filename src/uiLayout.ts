import type { BuildNode } from "./kits.js";

/**
 * Interface a partir de uma imagem de referência (studio_ui): a IA mede cada elemento da imagem em FRAÇÕES
 * (x, y, w, h de 0 a 1 em relação ao pai) e este módulo monta a ScreenGui com UDim2 em escala, cantos
 * arredondados, contorno, degradê e texto. Uma moldura com UIAspectRatioConstraint mantém a proporção da referência.
 */

export interface UiElement {
  type?: "frame" | "text" | "button" | "image" | "bar";
  name?: string;
  /** Canto superior esquerdo (ou o centro, com anchor "center"), em fração do pai. */
  x: number;
  y: number;
  w: number;
  h: number;
  anchor?: "topleft" | "center";
  color?: string;
  /** Opacidade do fundo (0–1, padrão 1). */
  alpha?: number;
  /** Raio dos cantos em pixels da imagem de referência. */
  radius?: number;
  stroke?: string;
  strokeWidth?: number;
  gradient?: [string, string];
  gradientAngle?: number;
  text?: string;
  textColor?: string;
  font?: string;
  align?: "left" | "center" | "right";
  /** image: rbxassetid://123. */
  image?: string;
  /** bar: quanto está cheia (0–1) e a cor do preenchimento. */
  fill?: number;
  fillColor?: string;
  rotation?: number;
  children?: UiElement[];
}

export interface UiRequest {
  name: string;
  /** Tamanho em pixels da imagem de referência: [largura, altura]. */
  refSize: [number, number];
  elements: UiElement[];
  /** false = estica na tela inteira em vez de manter a proporção da referência. */
  keepAspect?: boolean;
}

const MAX_NODES = 150;
const round = (n: number, places = 4) => Math.round(n * 10 ** places) / 10 ** places;

export function parseElements(value: unknown): UiElement[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error("elements: lista de elementos {x,y,w,h,...}");
  return value.map((v, i) => {
    if (typeof v !== "object" || v === null) throw new Error(`elements[${i}] deve ser um objeto`);
    return v as UiElement;
  });
}

function check(e: UiElement, path: string): void {
  for (const k of ["x", "y", "w", "h"] as const) {
    if (typeof e[k] !== "number" || !Number.isFinite(e[k])) throw new Error(`${path}: ${k} deve ser um número (fração do pai, 0–1)`);
  }
  if (e.w <= 0 || e.h <= 0 || e.w > 2 || e.h > 2) throw new Error(`${path}: w e h devem ser frações entre 0 e 2 (recebi ${e.w}, ${e.h})`);
  if (e.x < -1 || e.x > 2 || e.y < -1 || e.y > 2) throw new Error(`${path}: x e y devem ser frações do pai (recebi ${e.x}, ${e.y})`);
}

interface Ctx {
  /** Contador compartilhado entre pai e filhos (limite de elementos). */
  counter: { n: number };
  /** Tamanho do pai em pixels da referência. */
  parentW: number;
  parentH: number;
}

function elementNode(e: UiElement, ctx: Ctx, path: string): BuildNode {
  check(e, path);
  ctx.counter.n += 1;
  if (ctx.counter.n > MAX_NODES) throw new Error(`no máximo ${MAX_NODES} elementos por chamada (divida em duas telas)`);
  const type = e.type ?? "frame";
  const wPx = e.w * ctx.parentW;
  const hPx = e.h * ctx.parentH;
  const center = e.anchor === "center";
  const className = type === "text" ? "TextLabel" : type === "button" ? "TextButton" : type === "image" ? "ImageLabel" : "Frame";
  const properties: Record<string, unknown> = {
    AnchorPoint: center ? [0.5, 0.5] : [0, 0],
    Position: [round(e.x), 0, round(e.y), 0],
    Size: [round(e.w), 0, round(e.h), 0],
    BorderSizePixel: 0,
    BackgroundTransparency: e.color === undefined && type !== "button" ? 1 : round(1 - (e.alpha ?? 1), 3),
  };
  if (e.color !== undefined) properties.BackgroundColor3 = e.color;
  else if (type === "button") properties.BackgroundColor3 = "#3a3a3a";
  if (e.rotation) properties.Rotation = e.rotation;
  if (type === "text" || type === "button") {
    properties.Text = e.text ?? "";
    properties.TextColor3 = e.textColor ?? "#ffffff";
    properties.FontFace = e.font ?? "GothamBold";
    properties.TextScaled = true;
    properties.TextXAlignment = e.align === "left" ? "Left" : e.align === "right" ? "Right" : "Center";
    if (type === "button") properties.AutoButtonColor = true;
  }
  if (type === "image") {
    properties.Image = e.image ?? "";
  }

  const children: BuildNode[] = [];
  if ((e.radius ?? 0) > 0) {
    const scale = Math.min(0.5, (e.radius as number) / Math.max(1, Math.min(wPx, hPx)));
    children.push({ className: "UICorner", properties: { CornerRadius: [round(scale, 3), 0] } });
  }
  if (e.stroke) {
    children.push({
      className: "UIStroke",
      properties: { Color: e.stroke, Thickness: Math.max(1, e.strokeWidth ?? 2), ApplyStrokeMode: type === "text" ? "Contextual" : "Border" },
    });
  }
  if (e.gradient && type !== "bar") {
    children.push({
      className: "UIGradient",
      properties: { Color: [[0, e.gradient[0]], [1, e.gradient[1]]], Rotation: e.gradientAngle ?? 90 },
    });
  }
  if (type === "text" || type === "button") {
    children.push({ className: "UITextSizeConstraint", properties: { MaxTextSize: Math.max(8, Math.round(hPx * 0.9)), MinTextSize: 4 } });
  }
  if (type === "bar") {
    const fill = Math.min(1, Math.max(0, e.fill ?? 1));
    ctx.counter.n += 1;
    const fillChildren: BuildNode[] = [];
    if ((e.radius ?? 0) > 0) {
      fillChildren.push({
        className: "UICorner",
        properties: { CornerRadius: [round(Math.min(0.5, (e.radius as number) / Math.max(1, Math.min(wPx * fill, hPx))), 3), 0] },
      });
    }
    if (e.gradient) {
      fillChildren.push({ className: "UIGradient", properties: { Color: [[0, e.gradient[0]], [1, e.gradient[1]]], Rotation: e.gradientAngle ?? 90 } });
    }
    children.push({
      className: "Frame",
      name: "Preenchimento",
      properties: { Size: [round(fill), 0, 1, 0], BorderSizePixel: 0, BackgroundColor3: e.fillColor ?? "#4caf50" },
      children: fillChildren,
    });
  }
  (e.children ?? []).forEach((child, i) => {
    children.push(elementNode(child, { counter: ctx.counter, parentW: wPx, parentH: hPx }, `${path}.children[${i}]`));
  });
  return { className, name: e.name ?? defaultName(type, e), properties, children };
}

function defaultName(type: string, e: UiElement): string {
  const label = e.text ? e.text.replace(/[^\p{L}\p{N}]+/gu, "").slice(0, 16) : "";
  const names: Record<string, string> = { frame: "Quadro", text: "Texto", button: "Botao", image: "Imagem", bar: "Barra" };
  return `${names[type] ?? "Elemento"}${label}`;
}

export function uiNodes(req: UiRequest): BuildNode[] {
  const [refW, refH] = req.refSize;
  if (!(refW > 0 && refH > 0)) throw new Error("refSize: largura e altura em pixels da imagem de referência, ex.: [1920, 1080]");
  const ctx: Ctx = { counter: { n: 0 }, parentW: refW, parentH: refH };
  const items = req.elements.map((e, i) => elementNode(e, ctx, `elements[${i}]`));
  const root: BuildNode = {
    className: "Frame",
    name: "Tela",
    properties: { AnchorPoint: [0.5, 0.5], Position: [0.5, 0, 0.5, 0], Size: [1, 0, 1, 0], BackgroundTransparency: 1, BorderSizePixel: 0 },
    children: [
      ...(req.keepAspect === false
        ? []
        : [{ className: "UIAspectRatioConstraint", properties: { AspectRatio: round(refW / refH, 4), AspectType: "FitWithinMaxSize", DominantAxis: "Width" } }]),
      ...items,
    ],
  };
  return [
    {
      className: "ScreenGui",
      name: req.name,
      properties: { ResetOnSpawn: false, ZIndexBehavior: "Sibling", IgnoreGuiInset: true },
      children: [root],
    },
  ];
}

export const UI_HELP = `studio_ui — monta uma ScreenGui a partir das medidas de uma imagem de referência
Parâmetros: name (ScreenGui em StarterGui; substitui a de mesmo nome), refSize [largura, altura] em pixels da imagem, elements.
A tela fica numa moldura com a proporção da referência, centralizada.
Cada elemento (objeto): x, y, w, h = FRAÇÕES (0–1) do PAI (da imagem inteira, ou do elemento de fora se estiver em children).
  x,y = canto superior esquerdo (anchor "center" = centro). Medir: x = pixel_x / largura, w = largura_do_elemento / largura.
  type: frame (padrão) | text | button | image | bar.   color "#RRGGBB" (sem color o fundo é transparente), alpha 0–1.
  radius = raio dos cantos em pixels DA IMAGEM; stroke "#RRGGBB" + strokeWidth; gradient ["#cima","#baixo"] + gradientAngle (90 = vertical).
  text, textColor, font (GothamBold, GothamMedium, FredokaOne, LuckiestGuy, SourceSansBold...), align left|center|right.
    O texto se ajusta à altura h do elemento (use h = altura da linha de texto).
  image "rbxassetid://ID" (sem ID use frame com color).   bar: fill 0–1 e fillColor (o gradient vale para o preenchimento).
  rotation (graus), name, children (mesma forma; coordenadas relativas ao elemento).
Ordem da lista = camadas (o último fica por cima). Máximo 150 elementos por chamada.
Fluxo: studio_reference analyze (paleta/horizonte da imagem), meça região por região, studio_ui, depois jogue (studio_play shot)
ou studio_view screen e compare com studio_reference compare. Lógica (botões que fazem algo) continua em LocalScripts.`;
