import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export interface CommandStep {
  cmd: string;
  args: string[];
}

/** Lado maior da imagem: suficiente para a IA entender a cena, sem gastar tokens à toa. */
export const MAX_SIDE = 1280;

/**
 * Passos para capturar a tela e reduzir a imagem, por sistema operacional. Função pura (testável);
 * a execução fica em takeScreenshot.
 */
export function screenshotSteps(platform: NodeJS.Platform, file: string, maxSide = MAX_SIDE): CommandStep[][] {
  if (platform === "darwin") {
    return [
      [
        { cmd: "screencapture", args: ["-x", "-t", "png", file] },
        { cmd: "sips", args: ["-Z", String(maxSide), file] },
      ],
    ];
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
    return [[{ cmd: "powershell", args: ["-NoProfile", "-NonInteractive", "-Command", script] }]];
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

/** Captura a tela e devolve o PNG em base64. Tenta cada alternativa até uma funcionar. */
export async function takeScreenshot(platform: NodeJS.Platform = process.platform): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "ragb-shot-"));
  const file = join(dir, "studio.png");
  const errors: string[] = [];
  try {
    for (const steps of screenshotSteps(platform, file)) {
      try {
        for (const step of steps) await run(step.cmd, step.args, { timeout: 20_000, windowsHide: true });
        return (await readFile(file)).toString("base64");
      } catch (err) {
        errors.push(`${steps[0].cmd}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    throw new Error(`não foi possível capturar a tela (${errors.join("; ")})`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
