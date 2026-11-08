import { request as httpRequest } from "node:http";
import { randomUUID } from "node:crypto";
import { BridgeError } from "./errors.js";
import type { LinkStatus, PlayLink, StudioLink, StudioTarget } from "./link.js";
import { PlayError, type ShotRequestHandler } from "./play.js";
import type { ChatHandler, ChatInbound, StudioSession } from "./protocol.js";

/**
 * Uma sessão do Claude que chegou depois: a porta já é do hub, então tudo passa pelas rotas /relay/* dele
 * (autenticadas pelo segredo do hub.json). As mensagens do chat e os prints pedidos pelo jogo chegam por um
 * long-poll de eventos.
 */

export interface RemoteOptions {
  port: number;
  token: string;
  clientId: string;
  label: string;
  /** Pasta do projeto desta sessão (mostrada às outras sessões e no seletor do chat). */
  projectDir?: () => string | undefined;
  log?: (msg: string) => void;
  /** O hub sumiu (conexão recusada): quem criou decide o que fazer (assumir a porta). */
  onLost?: () => void;
  heartbeatMs?: number;
}

/** Erro de conexão com o hub (não chegou resposta HTTP). */
class HubUnreachable extends Error {}

interface HttpReply {
  status: number;
  body: Record<string, unknown>;
}

/** JSON por HTTP sem o limite de 5 min do fetch (um playtest pode levar meia hora). */
function httpJson(port: number, method: string, path: string, token: string, body: unknown, timeoutMs: number): Promise<HttpReply> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = httpRequest(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          "x-ragb-hub": token,
          ...(data ? { "content-type": "application/json", "content-length": data.length } : {}),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          clearTimeout(timer);
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed: Record<string, unknown> = {};
          try {
            parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          } catch {
            parsed = {};
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
        res.on("error", (err) => reject(new HubUnreachable(err.message)));
      },
    );
    const timer = setTimeout(() => {
      req.destroy(new Error("tempo esgotado"));
    }, timeoutMs);
    req.on("error", (err) => {
      clearTimeout(timer);
      reject(err.message === "tempo esgotado" ? new BridgeError("a ponte compartilhada não respondeu a tempo") : new HubUnreachable(err.message));
    });
    if (data) req.write(data);
    req.end();
  });
}

const LOST_MESSAGE = "a ponte compartilhada com o Studio reiniciou (a sessão do Claude que a abriu fechou): tente de novo em alguns segundos";

export class RemoteBridge implements StudioLink {
  readonly play: RemotePlayLink;
  onChat: ChatHandler | null = null;
  startError: string | null = null;
  private _label: string;
  private _target: StudioTarget = {};
  private running = false;
  private heartbeat: NodeJS.Timeout | null = null;
  private lastStatus: LinkStatus | null = null;
  private lost = false;
  private readonly log: (msg: string) => void;

  constructor(private readonly opts: RemoteOptions) {
    this._label = opts.label;
    this.log = opts.log ?? (() => {});
    this.play = new RemotePlayLink(this);
  }

  get port(): number {
    return this.opts.port;
  }

  get clientId(): string {
    return this.opts.clientId;
  }

  get label(): string {
    return this._label;
  }

  set label(value: string) {
    if (value === this._label) return;
    this._label = value;
    void this.register().catch(() => undefined);
  }

  get target(): StudioTarget {
    return this._target;
  }

  set target(value: StudioTarget) {
    this._target = value;
    void this.register().catch(() => undefined);
  }

  get session(): StudioSession | null {
    const w = this.lastStatus?.window;
    if (!w) return null;
    return {
      sessionId: w.sessionId,
      windowId: w.windowId,
      placeName: w.placeName,
      placeId: w.placeId,
      gameId: w.gameId,
      pluginVersion: w.pluginVersion,
      protocolVersion: w.protocolVersion,
      connectedAt: w.connectedAt,
      ...(w.replacedPrevious ? { replacedPrevious: true } : {}),
    };
  }

  /** Requisição ao hub; conexão recusada marca o hub como perdido. */
  async request(method: string, path: string, body: unknown, timeoutMs: number): Promise<HttpReply> {
    try {
      const reply = await httpJson(this.opts.port, method, path, this.opts.token, body, timeoutMs);
      if (reply.status === 403) throw new BridgeError("a ponte compartilhada recusou o segredo (o hub reiniciou?)");
      return reply;
    } catch (err) {
      if (err instanceof HubUnreachable || (err instanceof BridgeError && /recusou o segredo/.test(err.message))) {
        this.markLost();
        throw new BridgeError(LOST_MESSAGE);
      }
      throw err;
    }
  }

  private markLost(): void {
    if (this.lost) return;
    this.lost = true;
    this.stopLoops();
    this.opts.onLost?.();
  }

  private stopLoops(): void {
    this.running = false;
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  private registerBody(): Record<string, unknown> {
    return {
      clientId: this.opts.clientId,
      label: this._label,
      projectDir: this.opts.projectDir?.(),
      place: this._target.place,
      pin: this._target.pin,
    };
  }

  async register(): Promise<LinkStatus> {
    const reply = await this.request("POST", "/relay/register", this.registerBody(), 10_000);
    if (reply.status !== 200) throw new BridgeError(String(reply.body.error ?? `HTTP ${reply.status}`));
    this.lastStatus = reply.body as unknown as LinkStatus;
    return this.lastStatus;
  }

  /** Registra, liga o heartbeat e o laço de eventos. */
  async connect(): Promise<void> {
    await this.register();
    this.running = true;
    this.lost = false;
    this.heartbeat = setInterval(() => {
      this.register().catch(() => undefined);
    }, this.opts.heartbeatMs ?? 10_000);
    this.heartbeat.unref?.();
    void this.eventLoop();
  }

  private async eventLoop(): Promise<void> {
    while (this.running) {
      let reply: HttpReply;
      try {
        reply = await this.request("GET", `/relay/events?client=${encodeURIComponent(this.opts.clientId)}`, undefined, 30_000);
      } catch {
        if (!this.running) return;
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      if (reply.status === 410) {
        await this.register().catch(() => undefined);
        continue;
      }
      if (reply.status !== 200) continue;
      const events = Array.isArray(reply.body.events) ? (reply.body.events as { id: string; kind: string; payload: unknown }[]) : [];
      for (const event of events) void this.handleEvent(event);
    }
  }

  private async handleEvent(event: { id: string; kind: string; payload: unknown }): Promise<void> {
    let result: { ok: boolean; data?: unknown; error?: string };
    try {
      if (event.kind === "chat") {
        if (!this.onChat) throw new Error("o chat não está ativo nesta sessão do Claude");
        result = { ok: true, data: await this.onChat(event.payload as ChatInbound) };
      } else if (event.kind === "shot") {
        result = { ok: true, data: await this.play.handleShot(event.payload as { token: string; label: string }) };
      } else {
        throw new Error(`evento desconhecido: ${event.kind}`);
      }
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    await this.request("POST", "/relay/reply", { clientId: this.opts.clientId, eventId: event.id, ...result }, 10_000).catch(() => undefined);
  }

  async call<T = unknown>(type: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    if (this.lost) throw new BridgeError(LOST_MESSAGE);
    // O run_playtest de um jogo que esta sessão acabou de abrir só pode sair depois que o hub conhece o token.
    await this.play.opening;
    const budget = (timeoutMs ?? 30_000) + 11 * 60_000; // o hub ainda pode deixar o comando esperar na fila
    let reply = await this.request("POST", "/relay/call", { clientId: this.opts.clientId, type, params, timeoutMs }, budget);
    if (reply.status === 410) {
      await this.register();
      reply = await this.request("POST", "/relay/call", { clientId: this.opts.clientId, type, params, timeoutMs }, budget);
    }
    if (reply.status !== 200) throw new BridgeError(String(reply.body.error ?? `HTTP ${reply.status}`));
    if (reply.body.ok !== true) throw new BridgeError(String(reply.body.error ?? "erro no Studio"));
    return reply.body.data as T;
  }

  async status(): Promise<LinkStatus> {
    try {
      const reply = await this.request("GET", `/relay/status?client=${encodeURIComponent(this.opts.clientId)}`, undefined, 10_000);
      if (reply.status === 410) return await this.register();
      if (reply.status === 200) this.lastStatus = reply.body as unknown as LinkStatus;
    } catch (err) {
      return {
        role: "client",
        port: this.opts.port,
        error: err instanceof Error ? err.message : String(err),
        label: this._label,
        clientId: this.opts.clientId,
        windows: [],
        clients: [],
        windowProblem: LOST_MESSAGE,
      };
    }
    return { ...(this.lastStatus as LinkStatus), role: "client" };
  }

  /** Sai da ponte (a sessão do Claude fechou). */
  async close(): Promise<void> {
    const wasRunning = this.running;
    this.stopLoops();
    this.play.close("a sessão do Claude encerrou");
    if (wasRunning && !this.lost) {
      await httpJson(this.opts.port, "POST", "/relay/bye", this.opts.token, { clientId: this.opts.clientId }, 3000).catch(() => undefined);
    }
  }
}

/** A sessão de jogo desta sessão do Claude, mantida no hub. */
export class RemotePlayLink implements PlayLink {
  private token: string | null = null;
  private onShot: ShotRequestHandler | null = null;
  /** Abertura em andamento: os comandos esperam o hub conhecer o token. */
  opening: Promise<void> = Promise.resolve();

  constructor(private readonly remote: RemoteBridge) {}

  get active(): boolean {
    return this.token !== null;
  }

  open(timeoutMs: number, opts: { onShot?: ShotRequestHandler } = {}): { token: string; hello: Promise<void> } {
    if (this.token) throw new PlayError("já existe uma sessão de jogo aberta: encerre com action stop");
    const token = randomUUID();
    this.token = token;
    this.onShot = opts.onShot ?? null;
    const opened = this.remote
      .request("POST", "/relay/play/open", { clientId: this.remote.clientId, token, timeoutMs, shots: !!opts.onShot }, 10_000)
      .then((reply) => {
        if (reply.body.ok !== true) throw new PlayError(String(reply.body.error ?? "o hub não abriu a sessão de jogo"));
      });
    this.opening = opened.catch(() => undefined);
    const hello = opened.then(async () => {
      const reply = await this.remote.request("POST", "/relay/play/hello", { clientId: this.remote.clientId, token }, timeoutMs + 5000);
      if (reply.body.ok !== true) throw new PlayError(String(reply.body.error ?? "o jogo não se conectou"));
    });
    hello.catch(() => undefined);
    return { token, hello };
  }

  async send(op: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<unknown> {
    if (!this.token) throw new PlayError("não há jogo conectado: inicie com action start");
    const reply = await this.remote.request(
      "POST",
      "/relay/play/send",
      { clientId: this.remote.clientId, token: this.token, op, args, timeoutMs },
      timeoutMs + 10_000,
    );
    if (reply.body.ok === true) return reply.body.data;
    const message = String(reply.body.error ?? "erro no jogo");
    throw reply.body.play === true ? new PlayError(message) : new BridgeError(message);
  }

  close(reason = "sessão encerrada"): void {
    const token = this.token;
    this.token = null;
    this.onShot = null;
    if (!token) return;
    void this.remote.request("POST", "/relay/play/close", { clientId: this.remote.clientId, token, reason }, 5000).catch(() => undefined);
  }

  matches(token: unknown): boolean {
    return this.token !== null && token === this.token;
  }

  /** Print pedido pelo jogo (o hub repassou): quem tira é esta sessão. */
  async handleShot(payload: { token: string; label: string }): Promise<unknown> {
    if (!this.onShot || payload.token !== this.token) return { ok: false, error: "esta sessão não tira prints neste jogo" };
    return this.onShot({ label: payload.label });
  }
}
