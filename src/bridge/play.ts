import type { IncomingMessage, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";

/**
 * Canal ao vivo com o JOGO em execução (o servidor do Play), usado pelo studio_play.
 * O harness injetado no playtest conversa com a ponte por HTTP (long-poll, como o plugin):
 *   POST /play/hello?token=   -> o jogo avisa que está pronto
 *   GET  /play/poll?token=    -> próximo comando (200) ou nada (204)
 *   POST /play/result?token=  -> resultado de um comando
 *   POST /play/shot?token=    -> o jogo pede um print agora (ctx.shot); a resposta sai quando o print foi tirado
 * O token é sorteado a cada sessão e só o harness (que o recebe do plugin) o conhece.
 */

export interface PlayCommand {
  id: string;
  op: string;
  args: Record<string, unknown>;
}

type Reader = (req: IncomingMessage, maxBytes: number) => Promise<unknown>;

interface PendingCommand {
  resolve: (data: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class PlayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlayError";
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(data) });
  res.end(data);
}

/** Rotas do canal de jogo e o método de cada uma (qualquer outro método responde 405). */
const PLAY_ROUTES: Record<string, string> = { "/play/hello": "POST", "/play/poll": "GET", "/play/result": "POST", "/play/shot": "POST" };

/** Quem tira o print quando o jogo pede (studio_run_playtest). Devolve o que vai na resposta ao jogo. */
export type ShotRequestHandler = (request: { label: string }) => Promise<{ ok: boolean; index?: number; error?: string; warnings?: string[] }>;

export class PlayChannel {
  private token: string | null = null;
  private ready = false;
  private queue: PlayCommand[] = [];
  private waiter: { res: ServerResponse; timer: NodeJS.Timeout } | null = null;
  private pending = new Map<string, PendingCommand>();
  private helloWaiter: { resolve: () => void; reject: (err: Error) => void; timer: NodeJS.Timeout } | null = null;
  private lastSeen = 0;
  private onShot: ShotRequestHandler | null = null;
  private helloPromise: Promise<void> | null = null;

  constructor(
    private readonly pollTimeoutMs: number,
    private readonly maxBodyBytes: number,
  ) {}

  /** Há uma sessão aberta (aguardando ou já com o jogo conectado). */
  get active(): boolean {
    return this.token !== null;
  }

  /** O jogo já avisou que está pronto. */
  get connected(): boolean {
    return this.ready;
  }

  /** O token é o da sessão aberta (o run_playtest dessa sessão pode passar pela ponte). */
  matches(token: unknown): boolean {
    return this.token !== null && token === this.token;
  }

  /**
   * Abre uma sessão e espera o jogo dizer olá (ou falha em `timeoutMs`). Devolve o token a entregar ao harness.
   * `onShot` atende os prints pedidos pelo jogo (sem ele, /play/shot responde que não há prints nesta sessão).
   */
  open(timeoutMs: number, opts: { onShot?: ShotRequestHandler; token?: string } = {}): { token: string; hello: Promise<void> } {
    if (this.token) throw new PlayError("já existe uma sessão de jogo aberta: encerre com action stop");
    const token = opts.token ?? randomUUID();
    this.token = token;
    this.onShot = opts.onShot ?? null;
    this.ready = false;
    this.queue = [];
    const hello = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.helloWaiter = null;
        reject(new PlayError(`o jogo não se conectou à ponte em ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.helloWaiter = { resolve, reject, timer };
    });
    // Evita aviso de promessa rejeitada sem tratamento se ninguém aguardar.
    hello.catch(() => undefined);
    this.helloPromise = hello;
    return { token, hello };
  }

  /** Espera o jogo dizer olá (a mesma promessa devolvida pelo open). */
  waitHello(): Promise<void> {
    if (this.ready) return Promise.resolve();
    return this.helloPromise ?? Promise.reject(new PlayError("sessão de jogo encerrada"));
  }

  /** Envia um comando ao jogo e espera o resultado. */
  send(op: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<unknown> {
    if (!this.token || !this.ready) return Promise.reject(new PlayError("não há jogo conectado: inicie com action start"));
    const command: PlayCommand = { id: randomUUID(), op, args };
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(command.id);
        this.queue = this.queue.filter((c) => c.id !== command.id);
        reject(new PlayError(`o jogo não respondeu a "${op}" em ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.pending.set(command.id, { resolve, reject, timer });
      this.queue.push(command);
      this.flush();
    });
  }

  /** Encerra a sessão: rejeita o que estava pendente e libera o poll. */
  close(reason = "sessão encerrada"): void {
    if (this.helloWaiter) {
      clearTimeout(this.helloWaiter.timer);
      this.helloWaiter.reject(new PlayError(reason));
      this.helloWaiter = null;
    }
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new PlayError(reason));
    }
    this.pending.clear();
    this.queue = [];
    if (this.waiter) {
      clearTimeout(this.waiter.timer);
      if (!this.waiter.res.writableEnded && !this.waiter.res.destroyed) this.waiter.res.writeHead(204).end();
      this.waiter = null;
    }
    this.token = null;
    this.ready = false;
    this.onShot = null;
  }

  /** Há quanto tempo (ms) o jogo não aparece; Infinity se nunca. */
  silentForMs(): number {
    return this.lastSeen ? Date.now() - this.lastSeen : Infinity;
  }

  private flush(): void {
    if (!this.waiter || this.queue.length === 0) return;
    const { res, timer } = this.waiter;
    clearTimeout(timer);
    this.waiter = null;
    if (res.writableEnded || res.destroyed) return;
    sendJson(res, 200, this.queue.shift());
  }

  /** Trata /play/*. Devolve false se a rota não for deste canal. */
  async handle(route: string, url: URL, req: IncomingMessage, res: ServerResponse, read: Reader): Promise<boolean> {
    const method = PLAY_ROUTES[url.pathname];
    if (!method) return false;
    if (route !== `${method} ${url.pathname}`) {
      sendJson(res, 405, { error: `use ${method} ${url.pathname}` });
      return true;
    }
    const token = url.searchParams.get("token");
    if (!this.token || token !== this.token) {
      sendJson(res, 403, { error: "token inválido ou sessão de jogo encerrada" });
      return true;
    }
    this.lastSeen = Date.now();

    if (route === "POST /play/hello") {
      this.ready = true;
      if (this.helloWaiter) {
        clearTimeout(this.helloWaiter.timer);
        this.helloWaiter.resolve();
        this.helloWaiter = null;
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (route === "GET /play/poll") {
      const next = this.queue.shift();
      if (next) {
        sendJson(res, 200, next);
        return true;
      }
      // Um poll novo substitui o anterior (o jogo reconectou).
      if (this.waiter) {
        clearTimeout(this.waiter.timer);
        if (!this.waiter.res.writableEnded && !this.waiter.res.destroyed) this.waiter.res.writeHead(204).end();
      }
      const timer = setTimeout(() => {
        if (this.waiter?.res === res) this.waiter = null;
        if (!res.writableEnded && !res.destroyed) res.writeHead(204).end();
      }, this.pollTimeoutMs);
      res.on("close", () => {
        clearTimeout(timer);
        if (this.waiter?.res === res) this.waiter = null;
      });
      this.waiter = { res, timer };
      return true;
    }

    if (route === "POST /play/shot") {
      const body = (await read(req, 4096)) as { label?: unknown };
      if (!this.onShot) {
        sendJson(res, 200, { ok: false, error: "esta sessão não tira prints (ligue 'Capturas de tela pela IA' e peça prints no teste)" });
        return true;
      }
      const label = typeof body.label === "string" && body.label.trim() ? body.label.trim() : "print";
      try {
        sendJson(res, 200, await this.onShot({ label }));
      } catch (err) {
        sendJson(res, 200, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
      return true;
    }

    // POST /play/result
    const body = (await read(req, this.maxBodyBytes)) as { id?: unknown; ok?: unknown; data?: unknown; error?: unknown };
    const pending = typeof body.id === "string" ? this.pending.get(body.id) : undefined;
    if (!pending || typeof body.id !== "string") {
      sendJson(res, 404, { error: "comando desconhecido ou expirado" });
      return true;
    }
    clearTimeout(pending.timer);
    this.pending.delete(body.id);
    if (body.ok === true) pending.resolve(body.data ?? null);
    else pending.reject(new PlayError(typeof body.error === "string" ? body.error : "erro no jogo"));
    sendJson(res, 200, { ok: true });
    return true;
  }
}

interface PlayEntry {
  channel: PlayChannel;
  /** Sessão do Claude que abriu o jogo. */
  owner: string;
  /** Janela do Studio onde o jogo roda (definida quando o run_playtest com este token é enviado). */
  windowId?: string;
}

/**
 * Todas as sessões de jogo abertas na ponte, uma por token: cada sessão do Claude pode ter a sua, em janelas
 * diferentes do Studio. As rotas /play/* são entregues ao canal do token da requisição.
 */
export class PlayRegistry {
  private readonly entries = new Map<string, PlayEntry>();

  constructor(
    private readonly pollTimeoutMs: number,
    private readonly maxBodyBytes: number,
  ) {}

  private prune(): void {
    for (const [token, entry] of this.entries) if (!entry.channel.active) this.entries.delete(token);
  }

  open(owner: string, timeoutMs: number, opts: { onShot?: ShotRequestHandler; token?: string } = {}): { token: string; hello: Promise<void> } {
    this.prune();
    if (opts.token && this.entries.has(opts.token)) throw new PlayError("token de jogo repetido");
    const channel = new PlayChannel(this.pollTimeoutMs, this.maxBodyBytes);
    const opened = channel.open(timeoutMs, opts);
    this.entries.set(opened.token, { channel, owner });
    return opened;
  }

  channel(token: unknown): PlayChannel | undefined {
    if (typeof token !== "string") return undefined;
    const entry = this.entries.get(token);
    return entry && entry.channel.active ? entry.channel : undefined;
  }

  has(token: unknown): boolean {
    return this.channel(token) !== undefined;
  }

  /** O run_playtest com este token foi para esta janela: a partir daí ela fica "dentro do jogo". */
  bind(token: string, windowId: string): void {
    const entry = this.entries.get(token);
    if (entry) entry.windowId = windowId;
  }

  /** Há jogo rodando nesta janela? */
  playingIn(windowId: string): boolean {
    this.prune();
    return [...this.entries.values()].some((e) => e.windowId === windowId);
  }

  /** A sessão do Claude abriu um jogo que ainda não foi para nenhuma janela (o run_playtest vem a seguir). */
  startingFor(owner: string): boolean {
    this.prune();
    return [...this.entries.values()].some((e) => e.owner === owner && !e.windowId);
  }

  close(token: string | null | undefined, reason?: string): void {
    if (!token) return;
    const entry = this.entries.get(token);
    if (!entry) return;
    this.entries.delete(token);
    entry.channel.close(reason);
  }

  /** Fecha tudo (a ponte vai parar) ou só o que é de uma sessão do Claude que saiu. */
  closeAll(reason: string, owner?: string): void {
    for (const [token, entry] of [...this.entries]) if (!owner || entry.owner === owner) this.close(token, reason);
  }

  /** Trata /play/*: entrega ao canal do token. Devolve false se a rota não for de jogo. */
  async handle(route: string, url: URL, req: IncomingMessage, res: ServerResponse, read: Reader): Promise<boolean> {
    const method = PLAY_ROUTES[url.pathname];
    if (!method) return false;
    if (route !== `${method} ${url.pathname}`) {
      sendJson(res, 405, { error: `use ${method} ${url.pathname}` });
      return true;
    }
    const channel = this.channel(url.searchParams.get("token"));
    if (!channel) {
      sendJson(res, 403, { error: "token inválido ou sessão de jogo encerrada" });
      return true;
    }
    return channel.handle(route, url, req, res, read);
  }
}

/** A sessão de jogo de UMA sessão do Claude, num registro local (o hub, ou testes). */
export class LocalPlayLink {
  private token: string | null = null;

  constructor(
    private readonly registry: PlayRegistry,
    private readonly owner: string,
  ) {}

  get active(): boolean {
    return this.registry.has(this.token);
  }

  /** O jogo já disse olá (compatibilidade com o PlayChannel). */
  get connected(): boolean {
    return this.registry.channel(this.token)?.connected ?? false;
  }

  open(timeoutMs: number, opts: { onShot?: ShotRequestHandler } = {}): { token: string; hello: Promise<void> } {
    if (this.active) throw new PlayError("já existe uma sessão de jogo aberta: encerre com action stop");
    const opened = this.registry.open(this.owner, timeoutMs, opts);
    this.token = opened.token;
    return opened;
  }

  send(op: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<unknown> {
    const channel = this.registry.channel(this.token);
    if (!channel) return Promise.reject(new PlayError("não há jogo conectado: inicie com action start"));
    return channel.send(op, args, timeoutMs);
  }

  close(reason = "sessão encerrada"): void {
    this.registry.close(this.token, reason);
    this.token = null;
  }

  matches(token: unknown): boolean {
    return this.token !== null && token === this.token && this.active;
  }
}
