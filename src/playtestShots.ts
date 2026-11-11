import type { CaptureFn } from "./screenshot.js";
import { ShotTaker } from "./shotCheck.js";

/** Máximo de prints por playtest (cada imagem custa tokens). */
export const MAX_PLAYTEST_SHOTS = 6;
/** Distância mínima entre dois prints: a captura do Windows leva ~1–2 s. */
export const MIN_SHOT_GAP_SECONDS = 2;
/** Prints automáticos do explore quando a IA não escolhe os instantes. */
export const EXPLORE_SHOT_TIMES = [10, 15, 20, 25, 30];
/** Lado maior dos prints do playtest. */
export const PLAYTEST_SHOT_SIDE = 1024;

export interface Shot {
  /** 1, 2, 3… na ordem em que foram tirados. */
  index: number;
  /** Instante pedido, em segundos desde que o comando foi enviado (prints pedidos pelo jogo: undefined). */
  requestedSec?: number;
  /** Nome dado pelo jogo (ctx.shot) ou pela marca (ctx.mark com shotOnMark). */
  label?: string;
  /** Avisos do print (preto, de uma cor só, igual ao anterior, recorte que falhou). */
  warnings?: string[];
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
 * Tira os prints do playtest: em instantes pré-definidos (start) e quando o próprio jogo pede (shootNow, via ctx.shot).
 * As capturas são sequenciais (nunca duas ao mesmo tempo), no máximo MAX_PLAYTEST_SHOTS, e stop() cancela as que
 * ainda não começaram. Cada print passa pelo recorte da viewport e pela conferência (preto, igual ao anterior).
 */
export class ShotScheduler {
  private readonly shots: Shot[] = [];
  private readonly timers: NodeJS.Timeout[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  private stopped = false;
  private reserved = 0;
  private readonly taker: ShotTaker;

  constructor(
    capture: CaptureFn,
    private readonly now: () => number = Date.now,
    private readonly opts: { markers?: boolean; retryBlankMs?: number; window?: string } = {},
  ) {
    this.taker = new ShotTaker(capture, opts.retryBlankMs ?? 0);
  }

  start(times: number[]): void {
    for (const sec of times) {
      const timer = setTimeout(() => {
        this.enqueue({ requestedSec: sec });
      }, sec * 1000);
      this.timers.push(timer);
    }
  }

  /** Cancela os prints por tempo que ainda não saíram (o jogo passou a pedir os prints na hora certa). */
  cancelTimers(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers.length = 0;
  }

  /** Print pedido pelo jogo agora: espera a captura e devolve o print (ou o motivo de não ter tirado). */
  async shootNow(label: string): Promise<Shot | { error: string }> {
    if (this.stopped) return { error: "o teste já terminou" };
    const shot = this.enqueue({ label: label.slice(0, 80) });
    if (!shot) return { error: `limite de ${MAX_PLAYTEST_SHOTS} prints por teste` };
    return (await shot) ?? { error: "o teste terminou antes do print" };
  }

  private enqueue(info: { requestedSec?: number; label?: string }): Promise<Shot | undefined> | undefined {
    if (this.stopped || this.reserved >= MAX_PLAYTEST_SHOTS) return undefined;
    this.reserved += 1;
    const next = this.chain.then(() => this.take(info));
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async take(info: { requestedSec?: number; label?: string }): Promise<Shot | undefined> {
    if (this.stopped) return undefined;
    const index = this.shots.length + 1;
    try {
      const shot = await this.taker.take({ focus: true, maxSide: PLAYTEST_SHOT_SIDE, markers: this.opts.markers, window: this.opts.window });
      // O print sai quase no fim da captura (depois de trazer o Studio para a frente).
      const done: Shot = { index, ...info, capturedAtMs: this.now() - 200, data: shot.data, warnings: shot.warnings.length ? shot.warnings : undefined };
      this.shots.push(done);
      return done;
    } catch (err) {
      const failed: Shot = { index, ...info, capturedAtMs: this.now(), error: err instanceof Error ? err.message : String(err) };
      this.shots.push(failed);
      return failed;
    }
  }

  /** Cancela o que não começou, espera a captura em andamento e devolve os prints na ordem. */
  async stop(): Promise<Shot[]> {
    this.stopped = true;
    this.cancelTimers();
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
  const warn = shot.warnings?.length ? ` · ⚠ ${shot.warnings.join("; ")}` : "";
  const when = (): string => {
    if (!startedWall) return shot.requestedSec !== undefined ? `pedido aos ${shot.requestedSec} s` : "pedido pelo jogo";
    const t = (shot.capturedAtMs - startedWall) / 1000;
    if (t < 0) return `antes do jogo abrir (${Math.abs(Math.round(t))} s antes do início) — o Play ainda carregava`;
    if (durationSeconds !== undefined && t > durationSeconds + 2) return "depois do fim do teste";
    if (shot.label) return `≈ ${Math.round(t)} s do Play`;
    const before = timeline.filter((m) => m.wall <= shot.capturedAtMs);
    const mark = before.length ? before[before.length - 1] : undefined;
    return `≈ ${Math.round(t)} s do Play${mark ? ` · ${mark.label}` : ""}`;
  };
  return `print ${shot.index} · ${when()}${shot.label ? ` · 📷 ${shot.label}` : ""}${warn}`;
}
