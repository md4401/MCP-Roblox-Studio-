import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface CommandStep {
  cmd: string;
  args: string[];
  /** Se falhar, segue para o próximo passo (ex.: trazer o Studio para a frente). */
  optional?: boolean;
}

export interface CaptureOptions {
  /** Traz o Roblox Studio para a frente e (no Windows) recorta só a janela dele. */
  focus?: boolean;
  /** Lado maior da imagem. */
  maxSide?: number;
  /**
   * Nome do lugar aberto na janela do Studio que deve ser capturada. Com várias janelas do Studio abertas, sem isto
   * a captura pegaria a primeira que o sistema listar, que pode ser a de outro jogo.
   */
  window?: string;
}

/** Nome do lugar pronto para procurar no título da janela: sem caracteres de controle e com tamanho limitado. */
export function windowHint(name: string | undefined): string | undefined {
  // eslint-disable-next-line no-control-regex
  const clean = (name ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120);
  return clean.length >= 2 ? clean : undefined;
}

/** Função que captura a tela e devolve o PNG em base64 (injetável nos testes). */
export type CaptureFn = (opts?: CaptureOptions) => Promise<string>;

/** Lado maior da imagem: suficiente para a IA entender a cena, sem gastar tokens à toa. */
export const MAX_SIDE = 1280;

/** Quantos prints ficam guardados em .roblox-ai/screenshots (os mais novos). */
export const KEEP_SCREENSHOTS = 60;

export const SCREENSHOT_BLOCKED =
  "capturas de tela estão bloqueadas: peça ao usuário para ligar 'Capturas de tela pela IA' no painel do plugin (aba Plugins → Painel)";

/** C# usado pelo script do Windows (chamadas ao user32 para achar, focar e medir a janela). */
const WINDOWS_NATIVE = `using System;
using System.Runtime.InteropServices;
public static class RagbWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
}`;

/**
 * Script do Windows que traz o Roblox Studio para a frente e captura só a janela dele (com reconhecimento de DPI,
 * para o recorte não sair deslocado em telas com escala 125%+). Falha (exit != 0) se não achar a janela: a
 * alternativa seguinte captura a tela principal inteira.
 */
export function windowsFocusScript(file: string, maxSide: number, window?: string): string {
  const escaped = file.replace(/'/g, "''");
  // Texto entre aspas simples do PowerShell: a única sequência especial é a própria aspa, que se dobra.
  const wanted = (windowHint(window) ?? "").replace(/'/g, "''");
  return [
    "$ErrorActionPreference = 'Stop'",
    // DPI primeiro: antes de qualquer tipo do WinForms ser carregado.
    `Add-Type -TypeDefinition @'\n${WINDOWS_NATIVE}\n'@`,
    "[void][RagbWin]::SetProcessDPIAware()",
    "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
    "$procs = @(Get-Process -Name RobloxStudioBeta -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })",
    // Várias janelas do Studio: a do lugar pedido primeiro (o título da janela traz o nome do lugar).
    `$wanted = '${wanted}'`,
    "$p = $null",
    "if ($wanted) { $p = $procs | Where-Object { $_.MainWindowTitle.IndexOf($wanted, [StringComparison]::OrdinalIgnoreCase) -ge 0 } | Select-Object -First 1 }",
    "if (-not $p) { $p = $procs | Where-Object { $_.MainWindowTitle -like '*Studio*' } | Select-Object -First 1 }",
    "if (-not $p) { $p = $procs | Select-Object -First 1 }",
    "if (-not $p) { throw 'janela do Roblox Studio não encontrada' }",
    "$h = $p.MainWindowHandle",
    "if ([RagbWin]::IsIconic($h)) { [void][RagbWin]::ShowWindow($h, 9) }",
    "[void][RagbWin]::SetForegroundWindow($h)",
    "Start-Sleep -Milliseconds 450",
    "$r = New-Object 'RagbWin+RECT'",
    "if (-not [RagbWin]::GetWindowRect($h, [ref]$r)) { throw 'GetWindowRect falhou' }",
    "$w = $r.Right - $r.Left",
    "$ht = $r.Bottom - $r.Top",
    "if ($w -lt 200 -or $ht -lt 150) { throw 'janela pequena demais' }",
    "$bmp = New-Object System.Drawing.Bitmap $w, $ht",
    "$g = [System.Drawing.Graphics]::FromImage($bmp)",
    "$g.CopyFromScreen($r.Left, $r.Top, 0, 0, (New-Object System.Drawing.Size $w, $ht))",
    `$scale = [Math]::Min(1, ${maxSide} / [Math]::Max($w, $ht))`,
    "$out = New-Object System.Drawing.Bitmap $bmp, ([int]($w * $scale)), ([int]($ht * $scale))",
    `$out.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png)`,
  ].join("\n");
}

/** powershell -EncodedCommand evita todo problema de aspas ao passar um script de várias linhas. */
function powershellEncoded(script: string): CommandStep {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return { cmd: "powershell", args: ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded] };
}

/**
 * Passos para capturar a tela e reduzir a imagem, por sistema operacional. Função pura (testável);
 * a execução fica em takeScreenshot. Cada item da lista externa é uma alternativa: a primeira que funcionar vale.
 */
export function screenshotSteps(platform: NodeJS.Platform, file: string, maxSide = MAX_SIDE, focus = false, window?: string): CommandStep[][] {
  if (platform === "darwin") {
    const capture: CommandStep[] = [
      { cmd: "screencapture", args: ["-x", "-t", "png", file] },
      { cmd: "sips", args: ["-Z", String(maxSide), file] },
    ];
    const activate: CommandStep = {
      cmd: "osascript",
      args: ["-e", 'tell application "RobloxStudio" to activate', "-e", "delay 0.7"],
      optional: true,
    };
    const wanted = windowHint(window);
    // Com o nome do lugar, levanta a janela dele (precisa da permissão de Acessibilidade; se falhar, segue como antes).
    const raise: CommandStep | null = wanted
      ? {
          cmd: "osascript",
          args: [
            "-e",
            `tell application "System Events" to tell process "RobloxStudio" to perform action "AXRaise" of (first window whose name contains "${wanted.replace(/[\\"]/g, "\\$&")}")`,
            "-e",
            "delay 0.3",
          ],
          optional: true,
        }
      : null;
    return [focus ? [activate, ...(raise ? [raise] : []), ...capture] : capture];
  }
  if (platform === "win32") {
    const escaped = file.replace(/'/g, "''");
    const script = [
      "Add-Type -AssemblyName System.Windows.Forms, System.Drawing",
      "$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds",
      "$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height",
      "$g = [System.Drawing.Graphics]::FromImage($bmp)",
      "$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size)",
      `$scale = [Math]::Min(1, ${maxSide} / [Math]::Max($b.Width, $b.Height))`,
      "$out = New-Object System.Drawing.Bitmap $bmp, ([int]($b.Width * $scale)), ([int]($b.Height * $scale))",
      `$out.Save('${escaped}', [System.Drawing.Imaging.ImageFormat]::Png)`,
    ].join("; ");
    const fullScreen: CommandStep[] = [{ cmd: "powershell", args: ["-NoProfile", "-NonInteractive", "-Command", script] }];
    return focus ? [[powershellEncoded(windowsFocusScript(file, maxSide, window))], fullScreen] : [fullScreen];
  }
  if (platform === "linux") {
    // Alternativas, na ordem: ImageMagick e depois gnome-screenshot (sem redução).
    return [
      [
        { cmd: "import", args: ["-window", "root", file] },
        { cmd: "convert", args: [file, "-resize", `${maxSide}x${maxSide}>`, file] },
      ],
      [{ cmd: "gnome-screenshot", args: ["-f", file] }],
    ];
  }
  throw new Error(`captura de tela não suportada neste sistema (${platform}); use studio_view mode map`);
}

/** Executa passos em ordem; um passo opcional que falha é ignorado. Devolve o erro do primeiro passo obrigatório que falhar. */
export async function runSteps(
  steps: CommandStep[],
  exec: (cmd: string, args: string[]) => Promise<unknown>,
): Promise<void> {
  for (const step of steps) {
    try {
      await exec(step.cmd, step.args);
    } catch (err) {
      if (!step.optional) throw err;
    }
  }
}

/** Captura a tela e devolve o PNG em base64. Tenta cada alternativa até uma funcionar. */
export async function takeScreenshot(
  opts: CaptureOptions = {},
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ragb-shot-"));
  const file = join(dir, "studio.png");
  const errors: string[] = [];
  try {
    for (const steps of screenshotSteps(platform, file, opts.maxSide ?? MAX_SIDE, opts.focus ?? false, opts.window)) {
      try {
        await runSteps(steps, (cmd, args) => run(cmd, args, { timeout: 30_000, windowsHide: true }));
        return (await readFile(file)).toString("base64");
      } catch (err) {
        errors.push(`${steps.find((s) => !s.optional)?.cmd ?? steps[0].cmd}: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`);
      }
    }
    throw new Error(`não foi possível capturar a tela (${errors.join("; ")})`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function stamp(ms: number): string {
  const d = new Date(ms);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

/** Grava o PNG em <dir>/<rótulo>-<hora>.png e mantém só os `keep` mais novos. Devolve o caminho do arquivo. */
export async function saveScreenshot(
  dir: string,
  label: string,
  base64: string,
  now: number = Date.now(),
  keep = KEEP_SCREENSHOTS,
): Promise<string> {
  await mkdir(dir, { recursive: true });
  const safeLabel = label.replace(/[^a-z0-9_-]+/gi, "-").slice(0, 40) || "print";
  const file = join(dir, `${safeLabel}-${stamp(now)}.png`);
  await writeFile(file, Buffer.from(base64, "base64"));
  const entries = await Promise.all(
    (await readdir(dir))
      .filter((f) => f.endsWith(".png"))
      .map(async (f) => ({ f, t: (await stat(join(dir, f))).mtimeMs })),
  );
  entries.sort((a, b) => b.t - a.t || b.f.localeCompare(a.f));
  await Promise.all(entries.slice(keep).map((e) => unlink(join(dir, e.f)).catch(() => undefined)));
  return file;
}
