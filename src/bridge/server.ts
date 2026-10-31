import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_PORT,
  PROTOCOL_VERSION,
  isBridgeResult,
  type BridgeCommand,
  type StudioSession,
} from "./protocol.js";

export interface BridgeOptions {
  port?: number;
  host?: string;
  /** Quanto tempo um GET /poll fica aberto esperando comando. */
  pollTimeoutMs?: number;
  /** Sem poll por esse tempo => plugin considerado desconectado. */
  sessionTimeoutMs?: number;
  /** Timeout padrão de cada comando. */
  defaultCallTimeoutMs?: number;
  /** Tamanho máximo do corpo das requisições. */
  maxBodyBytes?: number;
  log?: (msg: string) => void;
}

interface Pending {
  command: BridgeCommand;
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  delivered: boolean;
}

interface PollWaiter {
  res: ServerResponse;
  timer: NodeJS.Timeout;
}

export class BridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeError";
  }
}

/**
 * Ponte HTTP local entre o servidor MCP e o plugin do Roblox Studio.
 * Os comandos ficam numa fila FIFO; o plugin os busca via long-poll.
 */
export class StudioBridge {
  readonly host: string;
  private _port: number;
  private readonly pollTimeoutMs: number;
  private readonly sessionTimeoutMs: number;
  private readonly defaultCallTimeoutMs: number;
  private readonly maxBodyBytes: number;
  private readonly log: (msg: string) => void;

  private server: Server | null = null;
  private queue: BridgeCommand[] = [];
  private pending = new Map<string, Pending>();
  private waiters: PollWaiter[] = [];
  private _session: StudioSession | null = null;
  private lastSeen = 0;
  /** Erro ao iniciar (ex.: porta em uso), exposto às ferramentas. */
  startError: string | null = null;

  constructor(opts: BridgeOptions = {}) {
    this.host = opts.host ?? "127.0.0.1";
    this._port = opts.port ?? DEFAULT_PORT;
    this.pollTimeoutMs = opts.pollTimeoutMs ?? 20_000;
    this.sessionTimeoutMs = opts.sessionTimeoutMs ?? 45_000;
    this.defaultCallTimeoutMs = opts.defaultCallTimeoutMs ?? 30_000;
    this.maxBodyBytes = opts.maxBodyBytes ?? 20 * 1024 * 1024;
    this.log = opts.log ?? (() => {});
  }

  get port(): number {
    return this._port;
  }

  get session(): StudioSession | null {
    return this.isConnected() ? this._session : null;
  }

  isConnected(): boolean {
    if (!this._session) return false;
    // Um poll aberto, ou um comando sendo executado pelo plugin, conta como presença.
    if (this.waiters.length > 0) return true;
    for (const p of this.pending.values()) if (p.delivered) return true;
    return Date.now() - this.lastSeen < this.sessionTimeoutMs;
  }

  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        this.handle(req, res).catch((err) => {
          this.log(`erro na ponte: ${String(err)}`);
          if (!res.headersSent) sendJson(res, 500, { error: String(err) });
        });
      });
      server.keepAliveTimeout = this.pollTimeoutMs + 10_000;
      server.requestTimeout = 0;
      server.once("error", (err: NodeJS.ErrnoException) => {
        this.startError =
          err.code === "EADDRINUSE"
            ? `A porta ${this._port} já está em uso. Outra instância do servidor está rodando? Defina RAGB_PORT para usar outra porta (e ajuste no plugin).`
            : `Falha ao iniciar a ponte: ${err.message}`;
        reject(new BridgeError(this.startError));
      });
      server.listen(this._port, this.host, () => {
        const addr = server.address();
        if (addr && typeof addr === "object") this._port = addr.port;
        this.server = server;
        this.startError = null;
        resolve(this._port);
      });
    });
  }

  async stop(): Promise<void> {
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      if (!w.res.writableEnded) w.res.writeHead(204).end();
    }
    this.waiters = [];
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new BridgeError("Ponte encerrada."));
    }
    this.pending.clear();
    this.queue = [];
    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }

  /** Envia um comando ao plugin e espera o resultado. */
  call<T = unknown>(type: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    if (this.startError) return Promise.reject(new BridgeError(this.startError));
    if (!this.isConnected()) {
      return Promise.reject(
        new BridgeError(
          `O Roblox Studio não está conectado. Abra o Studio, ative o plugin "AI Game Builder" (botão Conectar) e confirme que ele aponta para a porta ${this._port}.`,
        ),
      );
    }
    const command: BridgeCommand = { id: randomUUID(), type, params };
    const timeout = timeoutMs ?? this.defaultCallTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const p = this.pending.get(command.id);
        if (!p) return;
        this.pending.delete(command.id);
        this.queue = this.queue.filter((c) => c.id !== command.id);
        reject(
          new BridgeError(
            p.delivered
              ? `O Studio não respondeu ao comando "${type}" em ${Math.round(timeout / 1000)}s.`
              : `O comando "${type}" não foi buscado pelo plugin em ${Math.round(timeout / 1000)}s (plugin desconectado?).`,
          ),
        );
      }, timeout);
      this.pending.set(command.id, {
        command,
        resolve: resolve as (d: unknown) => void,
        reject,
        timer,
        delivered: false,
      });
      this.queue.push(command);
      this.flush();
    });
  }

  /** Entrega comandos da fila aos polls em espera. */
  private flush(): void {
    while (this.queue.length > 0 && this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      clearTimeout(waiter.timer);
      if (waiter.res.writableEnded || waiter.res.destroyed) continue;
      const command = this.queue.shift()!;
      const p = this.pending.get(command.id);
      if (p) p.delivered = true;
      sendJson(waiter.res, 200, command);
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Bloqueia navegadores (Origin) e DNS rebinding (Host diferente de localhost).
    if (req.headers.origin) return sendJson(res, 403, { error: "origin not allowed" });
    const host = (req.headers.host ?? "").replace(/:\d+$/, "");
    if (host && !["127.0.0.1", "localhost", "[::1]"].includes(host)) {
      return sendJson(res, 403, { error: "host not allowed" });
    }

    const url = new URL(req.url ?? "/", "http://localhost");
    const route = `${req.method} ${url.pathname}`;

    switch (route) {
      case "GET /health":
        return sendJson(res, 200, {
          ok: true,
          protocolVersion: PROTOCOL_VERSION,
          connected: this.isConnected(),
          session: this.session,
          queued: this.queue.length,
          pending: this.pending.size,
        });

      case "POST /hello": {
        const body = (await readJson(req, this.maxBodyBytes)) as Record<string, unknown>;
        this._session = {
          placeName: typeof body.placeName === "string" ? body.placeName : undefined,
          placeId: typeof body.placeId === "number" ? body.placeId : undefined,
          gameId: typeof body.gameId === "number" ? body.gameId : undefined,
          pluginVersion: typeof body.pluginVersion === "string" ? body.pluginVersion : undefined,
          protocolVersion: typeof body.protocolVersion === "number" ? body.protocolVersion : undefined,
          connectedAt: new Date().toISOString(),
        };
        this.lastSeen = Date.now();
        this.log(`Studio conectado: ${this._session.placeName ?? "?"}`);
        return sendJson(res, 200, { ok: true, protocolVersion: PROTOCOL_VERSION });
      }

      case "GET /poll": {
        this.lastSeen = Date.now();
        if (!this._session) {
          return sendJson(res, 409, { error: "envie POST /hello primeiro" });
        }
        const next = this.queue.shift();
        if (next) {
          const p = this.pending.get(next.id);
          if (p) p.delivered = true;
          return sendJson(res, 200, next);
        }
        const waiter: PollWaiter = {
          res,
          timer: setTimeout(() => {
            this.waiters = this.waiters.filter((w) => w !== waiter);
            this.lastSeen = Date.now();
            if (!res.writableEnded) res.writeHead(204).end();
          }, this.pollTimeoutMs),
        };
        res.on("close", () => {
          clearTimeout(waiter.timer);
          this.waiters = this.waiters.filter((w) => w !== waiter);
          this.lastSeen = Date.now();
        });
        this.waiters.push(waiter);
        return;
      }

      case "POST /result": {
        this.lastSeen = Date.now();
        const body = await readJson(req, this.maxBodyBytes);
        if (!isBridgeResult(body)) return sendJson(res, 400, { error: "resultado inválido" });
        const p = this.pending.get(body.id);
        if (!p) return sendJson(res, 404, { error: "comando desconhecido ou expirado" });
        clearTimeout(p.timer);
        this.pending.delete(body.id);
        if (body.ok) p.resolve(body.data ?? null);
        else p.reject(new BridgeError(body.error));
        return sendJson(res, 200, { ok: true });
      }

      default:
        return sendJson(res, 404, { error: "rota não encontrada" });
    }
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
  });
  res.end(data);
}

function readJson(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new BridgeError("corpo da requisição grande demais"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new BridgeError("JSON inválido"));
      }
    });
    req.on("error", reject);
  });
}
