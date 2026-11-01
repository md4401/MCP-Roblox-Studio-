import type { CaptureFn } from "./screenshot.js";

/** Máximo de prints por playtest (cada imagem custa tokens). */
export const MAX_PLAYTEST_SHOTS = 6;
/** Distância mínima entre dois prints: a captura do Windows leva ~1–2 s. */
export const MIN_SHOT_GAP_SECONDS = 2;
/** Prints automáticos do explore quando a IA não escolhe os instantes. */
export const EXPLORE_SHOT_TIMES = [10, 15, 20, 25, 30];
/** Lado maior dos prints do playtest. */
export const PLAYTEST_SHOT_SIDE = 1024;

export interface Shot {
  /** 1, 2, 3… na ordem pedida. */
  index: number;
  /** Instante pedido, em segundos desde que o comando foi enviado. */
  requestedSec: number;
  /** Quando a imagem foi tirada (ms, relógio do computador; a mesma hora que o harness grava). */
  capturedAtMs: number;
  data?: string;
  error?: string;
}

/** Normaliza os instantes pedidos: ordenados, sem repetir, espaçados, no máximo MAX e dentro do tempo útil do teste. */
export function planShotTimes(times: number[] | undefined, explore: boolean, durationSeconds: number): number[] {
  const raw = times && times.length ? times : explore ? EXPLORE_SHOT_TIMES : [];
  const limit = durationSeconds + 25; // o Play leva alguns segundos para abrir
  const sorted = [...new Set(raw.filter((t) => Number.isFinite(t) && t >= 0 && t <= limit))].sort((a, b) => a - b);
  const out: number[] = [];
  for (const t of sorted) {
    if (out.length >= MAX_PLAYTEST_SHOTS) break;
    if (out.length && t - out[out.length - 1] < MIN_SHOT_GAP_SECONDS) continue;
    out.push(t);
  }
  return out;
}

/**
 * Tira prints em instantes pré-definidos, em paralelo ao playtest. As capturas são sequenciais (nunca duas ao
 * mesmo tempo) e stop() cancela as que ainda não começaram.
 */
export class ShotScheduler {
  private readonly shots: Shot[] = [];
  private readonly timers: NodeJS.Timeout[] = [];
  private chain: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(
    private readonly capture: CaptureFn,
    private readonly now: () => number = Date.now,
  ) {}

  start(times: number[]): void {
    times.forEach((sec, i) => {
      const timer = setTimeout(() => {
        this.chain = this.chain.then(() => this.take(i + 1, sec));
      }, sec * 1000);
      this.timers.push(timer);
    });
  }

  private async take(index: number, requestedSec: number): Promise<void> {
    if (this.stopped) return;
    try {
      const data = await this.capture({ focus: true, maxSide: PLAYTEST_SHOT_SIDE });
      // O print sai quase no fim da captura (depois de trazer o Studio para a frente).
      this.shots.push({ index, requestedSec, capturedAtMs: this.now() - 200, data });
    } catch (err) {
      this.shots.push({ index, requestedSec, capturedAtMs: this.now(), error: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Cancela o que não começou, espera a captura em andamento e devolve os prints na ordem. */
  async stop(): Promise<Shot[]> {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    await this.chain;
    return [...this.shots].sort((a, b) => a.index - b.index);
  }
}

export interface TimelineMark {
  t: number;
  wall: number;
  label: string;
}

/** Texto curto de onde, no teste, cada print foi tirado (cruzando a hora do print com as marcas do harness). */
export function describeShot(shot: Shot, startedWall: number | undefined, timeline: TimelineMark[], durationSeconds?: number): string {
  if (shot.error) return `print ${shot.index} · falhou: ${shot.error}`;
  if (!startedWall) return `print ${shot.index} · pedido aos ${shot.requestedSec} s`;
  const t = (shot.capturedAtMs - startedWall) / 1000;
  if (t < 0) return `print ${shot.index} · antes do jogo abrir (${Math.abs(Math.round(t))} s antes do início) — o Play ainda carregava`;
  if (durationSeconds !== undefined && t > durationSeconds + 2) return `print ${shot.index} · depois do fim do teste`;
  const before = timeline.filter((m) => m.wall <= shot.capturedAtMs);
  const mark = before.length ? before[before.length - 1] : undefined;
  return `print ${shot.index} · ≈ ${Math.round(t)} s do Play${mark ? ` · ${mark.label}` : ""}`;
}
