import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { PlayChannel } from "./play.js";
import {
  DEFAULT_PORT,
  PROTOCOL_VERSION,
  isBridgeResult,
  type BridgeCommand,
  type ChatHandler,
  type ChatInbound,
  type PollConflictReason,
  type SelectionItem,
  type StudioSession,
} from "./protocol.js";

export interface BridgeOptions {
  port?: number;
  host?: string;
  /**
   * Quanto tempo um GET /poll fica aberto esperando comando. Fica abaixo do timeout
   * das requisições HTTP do Studio para que o servidor sempre responda primeiro.
   */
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
  /** Quando entrou na fila (ms): limita a espera total enquanto o plugin está ocupado com outros comandos. */
  queuedAt: number;
  /** Tempo de execução: o relógio recomeça quando o plugin recebe o comando. */
  timeoutMs: number;
  onTimeout: () => void;
}

/** Quanto tempo um comando pode esperar na fila enquanto o plugin executa outros (ex.: um playtest longo). */
const MAX_QUEUE_WAIT_MS = 10 * 60_000;
/** Por quanto tempo lembrar de comandos que expiraram, para aceitar o resultado que chegar atrasado. */
const LATE_RESULT_MEMORY_MS = 15 * 60_000;

interface PollWaiter {
  res: ServerResponse;
  sessionId: string;
  timer: NodeJS.Timeout;
}

export class BridgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BridgeError";
  }
}

/** Erro causado por uma requisição inválida do cliente (HTTP 400). */
class ClientError extends BridgeError {}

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
  /** Comandos que expiraram depois de entregues: id -> tipo e hora em que expiraram. */
  private expired = new Map<string, { type: string; at: number }>();
  /** Erro ao iniciar (ex.: porta em uso), exposto às ferramentas. */
  startError: string | null = null;
  /** Quem recebe as mensagens do painel de chat (definido pelo ChatChannel). */
  onChat: ChatHandler | null = null;
  /** Canal ao vivo com o jogo em execução (studio_play). */
  readonly play: PlayChannel;

  constructor(opts: BridgeOptions = {}) {
    this.host = opts.host ?? "127.0.0.1";
    this._port = opts.port ?? DEFAULT_PORT;
    this.pollTimeoutMs = opts.pollTimeoutMs ?? 15_000;
    this.sessionTimeoutMs = opts.sessionTimeoutMs ?? 45_000;
    this.defaultCallTimeoutMs = opts.defaultCallTimeoutMs ?? 30_000;
    this.maxBodyBytes = opts.maxBodyBytes ?? 20 * 1024 * 1024;
    this.log = opts.log ?? (() => {});
    this.play = new PlayChannel(Math.min(this.pollTimeoutMs, 12_000), 1024 * 1024);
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
    if (this.waiters.some((w) => w.sessionId === this._session?.sessionId)) return true;
    for (const p of this.pending.values()) if (p.delivered) return true;
    return Date.now() - this.lastSeen < this.sessionTimeoutMs;
  }

  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      const fail = (message: string) => {
        this.startError = message;
        reject(new BridgeError(message));
      };
      const server = createServer((req, res) => {
        this.handle(req, res).catch((err: unknown) => {
          const status = err instanceof ClientError ? 400 : 500;
          if (status === 500) this.log(`erro na ponte: ${String(err)}`);
          if (!res.headersSent && !res.destroyed) {
            sendJson(res, status, { error: err instanceof Error ? err.message : String(err) });
          }
        });
      });
      server.keepAliveTimeout = this.pollTimeoutMs + 10_000;
      server.requestTimeout = 0;
      server.once("error", (err: NodeJS.ErrnoException) => {
        fail(
          err.code === "EADDRINUSE"
            ? `A porta ${this._port} já está em uso. Outra instância do servidor está rodando? Defina RAGB_PORT para usar outra porta (e ajuste no plugin).`
            : `Falha ao iniciar a ponte: ${err.message}`,
        );
      });
      try {
        server.listen(this._port, this.host, () => {
          const addr = server.address();
          if (addr && typeof addr === "object") this._port = addr.port;
          this.server = server;
          this.startError = null;
          resolve(this._port);
        });
      } catch (err) {
        // Ex.: porta fora do intervalo válido (erro síncrono do listen).
        fail(`Falha ao iniciar a ponte na porta ${String(this._port)}: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }

  async stop(): Promise<void> {
    this.play.close("Ponte encerrada.");
    for (const w of this.waiters) {
      clearTimeout(w.timer);
      if (!w.res.writableEnded && !w.res.destroyed) w.res.writeHead(204).end();
    }
    this.waiters = [];
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new BridgeError("Ponte encerrada."));
    }
    this.pending.clear();
    this.queue = [];
    this._session = null;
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
    // Durante uma sessão de jogo (studio_play) o plugin está ocupado dentro do run_playtest: um comando novo ficaria preso.
    if (this.play.active && !(type === "run_playtest" && this.play.matches(params.token))) {
      return Promise.reject(
        new BridgeError("O Studio está dentro de uma sessão de jogo (studio_play): encerre com studio_play stop para voltar a editar."),
      );
    }
    if (!this.isConnected()) {
      return Promise.reject(
        new BridgeError(
          `O Roblox Studio não está conectado. Abra o Studio, ative o plugin "AI Game Builder" (botão Conectar) e confirme que ele aponta para a porta ${this._port}.`,
        ),
      );
    }
    const command: BridgeCommand = { id: randomUUID(), type, params };
    const timeout = timeoutMs ?? this.defaultCallTimeoutMs;
    const seconds = Math.round(timeout / 1000);
    return new Promise<T>((resolve, reject) => {
      const expire = () => {
        const p = this.pending.get(command.id);
        if (!p) return;
        const busy = [...this.pending.values()].some((other) => other !== p && other.delivered);
        // O plugin executa um comando por vez: enquanto ele está ocupado (e vivo), quem está na fila continua esperando.
        if (!p.delivered && busy && this.isConnected() && Date.now() - p.queuedAt < MAX_QUEUE_WAIT_MS) {
          p.timer = setTimeout(expire, Math.min(timeout, 5_000));
          return;
        }
        this.pending.delete(command.id);
        this.queue = this.queue.filter((c) => c.id !== command.id);
        let message: string;
        if (p.delivered) {
          this.rememberExpired(command.id, type);
          message =
            `O Studio não respondeu ao comando "${type}" em ${seconds}s. Ele ainda pode estar executando e ` +
            "a mudança pode ser aplicada mesmo assim: confira o estado (studio_get_tree, studio_get_output) antes de repetir.";
        } else if (busy) {
          message = `O comando "${type}" esperou demais na fila: o plugin está ocupado há mais de ${Math.round(MAX_QUEUE_WAIT_MS / 60_000)} min. Se o Studio travou num Play, clique em Stop.`;
        } else {
          message = `O comando "${type}" não foi buscado pelo plugin em ${seconds}s (plugin desconectado?).`;
        }
        reject(new BridgeError(message));
      };
      this.pending.set(command.id, {
        command,
        resolve: resolve as (d: unknown) => void,
        reject,
        timer: setTimeout(expire, timeout),
        delivered: false,
        queuedAt: Date.now(),
        timeoutMs: timeout,
        onTimeout: expire,
      });
      this.queue.push(command);
      this.flush();
    });
  }

  private rememberExpired(id: string, type: string): void {
    const now = Date.now();
    for (const [key, value] of this.expired) if (now - value.at > LATE_RESULT_MEMORY_MS) this.expired.delete(key);
    this.expired.set(id, { type, at: now });
  }

  /** Entrega comandos da fila aos polls em espera. */
  private flush(): void {
    while (this.queue.length > 0 && this.waiters.length > 0) {
      const waiter = this.waiters.shift()!;
      clearTimeout(waiter.timer);
      if (waiter.res.writableEnded || waiter.res.destroyed) continue;
      this.deliver(waiter.res, this.queue.shift()!);
    }
  }

  /**
   * Envia um comando num poll. Se a conexão cair antes da resposta ser escrita por completo,
   * o comando volta para o início da fila em vez de se perder.
   */
  private deliver(res: ServerResponse, command: BridgeCommand): void {
    const p = this.pending.get(command.id);
    if (p) {
      p.delivered = true;
      clearTimeout(p.timer);
      p.timer = setTimeout(p.onTimeout, p.timeoutMs);
    }
    res.once("close", () => {
      if (res.writableFinished) return;
      const still = this.pending.get(command.id);
      if (!still) return;
      still.delivered = false;
      this.queue.unshift(command);
      this.flush();
    });
    sendJson(res, 200, command);
  }

  private conflict(res: ServerResponse, reason: PollConflictReason): void {
    sendJson(res, 409, {
      reason,
      error:
        reason === "superseded"
          ? "outra janela do Studio assumiu a conexão"
          : "sessão desconhecida; envie POST /hello",
    });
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

    if (await this.play.handle(route, url, req, res, readJson)) return;

    switch (route) {
      case "GET /health":
        return sendJson(res, 200, {
          ok: true,
          protocolVersion: PROTOCOL_VERSION,
          connected: this.isConnected(),
          session: this.session,
          queued: this.queue.length,
          pending: this.pending.size,
          chat: this.onChat !== null,
        });

      case "POST /hello": {
        const body = await readJson(req, this.maxBodyBytes);
        if (typeof body !== "object" || body === null || Array.isArray(body)) {
          throw new ClientError("o corpo do /hello deve ser um objeto JSON");
        }
        const b = body as Record<string, unknown>;
        const previous = this._session;
        const previousAlive = previous !== null && this.isConnected();
        this._session = {
          sessionId: randomUUID(),
          placeName: typeof b.placeName === "string" ? b.placeName : undefined,
          placeId: typeof b.placeId === "number" ? b.placeId : undefined,
          gameId: typeof b.gameId === "number" ? b.gameId : undefined,
          pluginVersion: typeof b.pluginVersion === "string" ? b.pluginVersion : undefined,
          protocolVersion: typeof b.protocolVersion === "number" ? b.protocolVersion : undefined,
          connectedAt: new Date().toISOString(),
          ...(previousAlive ? { replacedPrevious: true } : {}),
        };
        this.lastSeen = Date.now();
        // Polls abertos de uma sessão anterior (outra janela do Studio) são encerrados.
        if (previous) {
          for (const w of this.waiters.filter((w) => w.sessionId !== this._session!.sessionId)) {
            clearTimeout(w.timer);
            if (!w.res.writableEnded && !w.res.destroyed) this.conflict(w.res, "superseded");
          }
          this.waiters = [];
        }
        this.log(`Studio conectado: ${this._session.placeName ?? "?"}`);
        return sendJson(res, 200, {
          ok: true,
          sessionId: this._session.sessionId,
          protocolVersion: PROTOCOL_VERSION,
        });
      }

      case "GET /poll": {
        const sessionId = url.searchParams.get("session");
        if (!sessionId) {
          // Plugin de uma versão antiga do protocolo.
          return sendJson(res, 426, {
            error: `plugin desatualizado: atualize o plugin (protocolo ${PROTOCOL_VERSION}) com npm run install-plugin`,
          });
        }
        if (!this._session) return this.conflict(res, "no_session");
        if (sessionId !== this._session.sessionId) return this.conflict(res, "superseded");
        this.lastSeen = Date.now();

        const next = this.queue.shift();
        if (next) return this.deliver(res, next);

        const waiter: PollWaiter = {
          res,
          sessionId,
          timer: setTimeout(() => {
            this.waiters = this.waiters.filter((w) => w !== waiter);
            this.lastSeen = Date.now();
            if (!res.writableEnded && !res.destroyed) res.writeHead(204).end();
          }, this.pollTimeoutMs),
        };
        res.on("close", () => {
          clearTimeout(waiter.timer);
          if (this.waiters.includes(waiter)) {
            this.waiters = this.waiters.filter((w) => w !== waiter);
            this.lastSeen = Date.now();
          }
        });
        this.waiters.push(waiter);
        return;
      }

      case "POST /chat": {
        const sessionId = url.searchParams.get("session");
        if (!this._session) return this.conflict(res, "no_session");
        if (sessionId !== this._session.sessionId) return this.conflict(res, "superseded");
        this.lastSeen = Date.now();
        // Anexos de imagem vêm em base64 (até 8 MB de imagem ≈ 11 MB de texto).
        const input = parseChatInbound(await readJson(req, CHAT_MAX_BODY_BYTES));
        if (!this.onChat) return sendJson(res, 503, { ok: false, error: "o chat não está ativo neste servidor" });
        return sendJson(res, 200, await this.onChat(input));
      }

      case "POST /result": {
        this.lastSeen = Date.now();
        const body = await readJson(req, this.maxBodyBytes);
        if (!isBridgeResult(body)) return sendJson(res, 400, { error: "resultado inválido" });
        const p = this.pending.get(body.id);
        if (!p) {
          const late = this.expired.get(body.id);
          if (late) {
            // Chegou depois do tempo: a ferramenta já respondeu com erro, mas o comando foi executado no Studio.
            this.expired.delete(body.id);
            this.log(`resultado de "${late.type}" chegou depois do tempo (${body.ok ? "executado" : `falhou: ${body.error}`})`);
            return sendJson(res, 200, { ok: true, late: true });
          }
          return sendJson(res, 404, { error: "comando desconhecido ou expirado" });
        }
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

const REQUEST_ID = /^[a-km-z]{5}$/;

function parseChatInbound(body: unknown): ChatInbound {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new ClientError("o corpo do /chat deve ser um objeto JSON");
  }
  const b = body as Record<string, unknown>;
  if (b.kind === "message") {
    if (typeof b.text !== "string") throw new ClientError("text deve ser texto");
    const selection = Array.isArray(b.selection)
      ? b.selection
          .map(parseSelectionItem)
          .filter((p): p is string | SelectionItem => p !== undefined)
          .slice(0, 20)
      : undefined;
    return { kind: "message", text: b.text, selection };
  }
  if (b.kind === "attachment") {
    if (typeof b.name !== "string" || !b.name.trim() || b.name.length > 200) throw new ClientError("name inválido");
    if (typeof b.data !== "string" || !b.data) throw new ClientError("data deve ser a imagem em base64");
    return { kind: "attachment", name: b.name, data: b.data, text: typeof b.text === "string" ? b.text : undefined };
  }
  if (b.kind === "note") {
    if (typeof b.text !== "string" || !b.text.trim()) throw new ClientError("text deve ser texto");
    return { kind: "note", text: b.text.slice(0, 500) };
  }
  if (b.kind === "verdict") {
    if (typeof b.requestId !== "string" || !REQUEST_ID.test(b.requestId)) throw new ClientError("requestId inválido");
    if (b.behavior !== "allow" && b.behavior !== "deny") throw new ClientError("behavior deve ser allow ou deny");
    return { kind: "verdict", requestId: b.requestId, behavior: b.behavior };
  }
  throw new ClientError('kind deve ser "message", "attachment", "note" ou "verdict"');
}

const CHAT_MAX_BODY_BYTES = 12 * 1024 * 1024;

/** Um item da seleção: texto (plugin antigo) ou objeto com caminho e detalhes (números saneados). */
function parseSelectionItem(value: unknown): string | SelectionItem | undefined {
  if (typeof value === "string") return value.slice(0, 300);
  if (typeof value !== "object" || value === null) return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.path !== "string") return undefined;
  const vec = (x: unknown) =>
    Array.isArray(x) && x.length === 3 && x.every((n) => typeof n === "number" && Number.isFinite(n)) ? (x as number[]) : undefined;
  const int = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? Math.round(x) : undefined);
  return {
    path: v.path.slice(0, 300),
    class: typeof v.class === "string" ? v.class.slice(0, 60) : undefined,
    size: vec(v.size),
    position: vec(v.position),
    children: int(v.children),
    lines: int(v.lines),
    preview: typeof v.preview === "string" ? v.preview.slice(0, 300) : undefined,
  };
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
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      if (tooLarge) return;
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        reject(new ClientError("corpo da requisição grande demais"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (tooLarge) return;
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new ClientError("JSON inválido"));
      }
    });
    req.on("error", reject);
  });
}
