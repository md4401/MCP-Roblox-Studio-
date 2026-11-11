import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { CHAT_MAX_BODY_BYTES, parseChatInbound } from "./chatInbound.js";
import { BridgeError, ClientError } from "./errors.js";
import {
  describeWindows,
  placeMatches,
  resolveWindow,
  type ClientInfo,
  type LinkStatus,
  type PlaceLink,
  type RefusedPlugin,
  type StudioLink,
  type StudioTarget,
  type WindowInfo,
} from "./link.js";
import { samePairingToken } from "./pairing.js";
import { LocalPlayLink, PlayError, PlayRegistry } from "./play.js";
import {
  DEFAULT_PORT,
  LIGHT_COMMANDS,
  LIGHT_LANE_PROTOCOL,
  PAIRING_REQUIRED,
  PROTOCOL_VERSION,
  isBridgeResult,
  type BridgeCommand,
  type ChatHandler,
  type ChatInbound,
  type PollConflictReason,
  type StudioSession,
} from "./protocol.js";

export { BridgeError } from "./errors.js";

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
  /** Liga as rotas /relay/* (ponte compartilhada com outras sessões do Claude) com este segredo. */
  hubToken?: string;
  /**
   * Código de pareamento exigido no /hello do plugin (ver pairing.ts). Sem ele a ponte aceita qualquer /hello:
   * só para testes; o servidor de verdade (SharedBridge) sempre passa o código.
   */
  pluginToken?: string;
  /** Identidade desta sessão do Claude (a que abriu a porta). */
  clientId?: string;
  label?: string;
  /** Sem renovar o registro por este tempo, uma sessão remota sai da lista. */
  clientTimeoutMs?: number;
}

interface Pending {
  command: BridgeCommand;
  /** sessionId da janela que vai executar. */
  window: string;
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
/** Janela de plugin antigo (sem windowId): todas dividem a mesma vaga, como antes. */
const LEGACY_WINDOW = "legacy";

interface PollWaiter {
  res: ServerResponse;
  sessionId: string;
  timer: NodeJS.Timeout;
}

/** Uma janela do Studio conectada: fila, polls abertos e quando foi vista. */
interface StudioWindow {
  session: StudioSession;
  queue: BridgeCommand[];
  waiters: PollWaiter[];
  lastSeen: number;
}

/** Evento do hub para uma sessão remota do Claude (mensagem do chat, print pedido pelo jogo). */
interface RelayEvent {
  id: string;
  kind: "chat" | "shot";
  payload: unknown;
}

interface RelayClient {
  info: ClientInfo;
  target: StudioTarget;
  lastSeen: number;
  events: RelayEvent[];
  waiter: { res: ServerResponse; timer: NodeJS.Timeout } | null;
  /** Janela que falou com esta sessão pelo chat por último: as respostas voltam para ela. */
  lastChatWindow?: string;
}

/** Quem está chamando: esta sessão do Claude (local) ou uma remota pelo relay. */
interface Caller {
  clientId: string;
  label: string;
  target: StudioTarget;
}

/**
 * Ponte HTTP local entre o servidor MCP e o plugin do Roblox Studio.
 * Cada janela do Studio tem a sua fila FIFO; o plugin busca os comandos via long-poll.
 * Com hubToken, a ponte também atende outras sessões do Claude (rotas /relay/*): elas mandam comandos para as
 * janelas e recebem as mensagens do chat endereçadas a elas.
 */
export class StudioBridge implements StudioLink {
  readonly host: string;
  private _port: number;
  private readonly pollTimeoutMs: number;
  private readonly sessionTimeoutMs: number;
  private readonly defaultCallTimeoutMs: number;
  private readonly maxBodyBytes: number;
  private readonly clientTimeoutMs: number;
  private readonly log: (msg: string) => void;
  private readonly hubToken?: string;
  private readonly pluginToken?: string;

  private server: Server | null = null;
  /** Janelas por windowId. */
  private windows = new Map<string, StudioWindow>();
  /** Sessões substituídas (sessionId -> windowId), para responder "superseded" e não "no_session". */
  private retired = new Map<string, string>();
  private pending = new Map<string, Pending>();
  /** Comandos que expiraram depois de entregues: id -> tipo e hora em que expiraram. */
  private expired = new Map<string, { type: string; at: number }>();
  private clients = new Map<string, RelayClient>();
  private pendingEvents = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; clientId: string }>();
  private localLastChatWindow?: string;
  /** Último plugin recusado por falta do código de pareamento (o studio_status explica como resolver). */
  private refusedPlugin?: RefusedPlugin;
  private localLastCommand?: { type: string; at: string };

  /** Erro ao iniciar (ex.: porta em uso), exposto às ferramentas. */
  startError: string | null = null;
  /** Quem recebe as mensagens do painel de chat endereçadas a esta sessão (definido pelo ChatChannel). */
  onChat: ChatHandler | null = null;
  readonly clientId: string;
  label: string;
  /** Janela fixada e lugar do projeto desta sessão. */
  target: StudioTarget = {};
  /** Sessões de jogo abertas (todas as sessões do Claude). */
  readonly plays: PlayRegistry;
  /** A sessão de jogo desta sessão do Claude (studio_play). */
  readonly play: LocalPlayLink;

  constructor(opts: BridgeOptions = {}) {
    this.host = opts.host ?? "127.0.0.1";
    this._port = opts.port ?? DEFAULT_PORT;
    this.pollTimeoutMs = opts.pollTimeoutMs ?? 15_000;
    this.sessionTimeoutMs = opts.sessionTimeoutMs ?? 45_000;
    this.defaultCallTimeoutMs = opts.defaultCallTimeoutMs ?? 30_000;
    this.maxBodyBytes = opts.maxBodyBytes ?? 20 * 1024 * 1024;
    this.clientTimeoutMs = opts.clientTimeoutMs ?? 30_000;
    this.log = opts.log ?? (() => {});
    this.hubToken = opts.hubToken;
    this.pluginToken = opts.pluginToken;
    this.clientId = opts.clientId ?? randomUUID();
    this.label = opts.label ?? "Claude";
    this.plays = new PlayRegistry(Math.min(this.pollTimeoutMs, 12_000), 1024 * 1024);
    this.play = new LocalPlayLink(this.plays, this.clientId);
  }

  get port(): number {
    return this._port;
  }

  private local(): Caller {
    return { clientId: this.clientId, label: this.label, target: this.target };
  }

  // ------------------------------------------------------------------ janelas

  private alive(w: StudioWindow): boolean {
    // Um poll aberto, ou um comando sendo executado pelo plugin, conta como presença.
    if (w.waiters.length > 0) return true;
    for (const p of this.pending.values()) if (p.delivered && p.window === w.session.sessionId) return true;
    return Date.now() - w.lastSeen < this.sessionTimeoutMs;
  }

  private aliveWindows(): StudioWindow[] {
    return [...this.windows.values()].filter((w) => this.alive(w));
  }

  private windowInfo(w: StudioWindow): WindowInfo {
    const s = w.session;
    return {
      windowId: s.windowId,
      sessionId: s.sessionId,
      placeName: s.placeName,
      placeId: s.placeId,
      gameId: s.gameId,
      pluginVersion: s.pluginVersion,
      protocolVersion: s.protocolVersion,
      connectedAt: s.connectedAt,
      ...(s.replacedPrevious ? { replacedPrevious: true } : {}),
      ...(this.plays.playingIn(s.windowId) ? { playing: true } : {}),
    };
  }

  /** Janelas do Studio conectadas agora. */
  listWindows(): WindowInfo[] {
    return this.aliveWindows().map((w) => this.windowInfo(w));
  }

  private resolve(target: StudioTarget): StudioWindow | { problem: string } {
    const found = resolveWindow(this.listWindows(), target);
    if ("problem" in found) return found;
    return this.windows.get(found.windowId)!;
  }

  /** A janela que esta sessão usa agora (null se nenhuma, ou se há várias e nenhum critério). */
  get session(): StudioSession | null {
    const w = this.resolve(this.target);
    return "problem" in w ? null : w.session;
  }

  isConnected(): boolean {
    return this.session !== null;
  }

  // ------------------------------------------------------------------ ciclo de vida

  start(): Promise<number> {
    return new Promise((resolve, reject) => {
      const fail = (message: string, code?: string) => {
        this.startError = message;
        const err = new BridgeError(message) as BridgeError & { code?: string };
        err.code = code;
        reject(err);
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
          err.code,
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
    this.plays.closeAll("Ponte encerrada.");
    for (const w of this.windows.values()) {
      for (const waiter of w.waiters) {
        clearTimeout(waiter.timer);
        if (!waiter.res.writableEnded && !waiter.res.destroyed) waiter.res.writeHead(204).end();
      }
    }
    this.windows.clear();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new BridgeError("Ponte encerrada."));
    }
    this.pending.clear();
    for (const client of this.clients.values()) this.dropClientWaiter(client);
    this.clients.clear();
    for (const e of this.pendingEvents.values()) {
      clearTimeout(e.timer);
      e.reject(new BridgeError("Ponte encerrada."));
    }
    this.pendingEvents.clear();
    const server = this.server;
    this.server = null;
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  }

  // ------------------------------------------------------------------ comandos

  /** Envia um comando ao plugin (na janela desta sessão) e espera o resultado. */
  call<T = unknown>(type: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    this.localLastCommand = { type, at: new Date().toISOString() };
    return this.callAs(this.local(), type, params, timeoutMs) as Promise<T>;
  }

  private callAs(caller: Caller, type: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown> {
    if (this.startError) return Promise.reject(new BridgeError(this.startError));
    // Respostas do chat voltam para a janela que mandou a mensagem.
    let w: StudioWindow | { problem: string } | undefined;
    if (type === "chat_append") {
      const chatWindow = caller.clientId === this.clientId ? this.localLastChatWindow : this.clients.get(caller.clientId)?.lastChatWindow;
      const candidate = chatWindow ? this.windows.get(chatWindow) : undefined;
      if (candidate && this.alive(candidate)) w = candidate;
      params = { ...params, from: caller.label, fromId: caller.clientId };
    }
    w ??= this.resolve(caller.target);
    if ("problem" in w) {
      const none = this.aliveWindows().length === 0;
      return Promise.reject(
        new BridgeError(
          none
            ? `O Roblox Studio não está conectado. Abra o Studio, ative o plugin "AI Game Builder" (botão Conectar) e confirme que ele aponta para a porta ${this._port}.`
            : `Não sei em qual janela do Studio executar: ${w.problem}.`,
        ),
      );
    }
    const win = w;
    const windowId = win.session.windowId;
    // Durante uma sessão de jogo o plugin daquela janela está ocupado dentro do run_playtest: um comando novo ficaria preso.
    if (type === "run_playtest" && this.plays.has(params.token)) {
      this.plays.bind(params.token as string, windowId);
    } else if (
      (this.plays.playingIn(windowId) || this.plays.startingFor(caller.clientId)) &&
      // O plugin novo continua atendendo comandos leves (chat, Output) com o jogo aberto.
      !(LIGHT_COMMANDS.has(type) && (win.session.protocolVersion ?? 0) >= LIGHT_LANE_PROTOCOL)
    ) {
      return Promise.reject(
        new BridgeError(
          "O Studio está dentro de uma sessão de jogo (studio_play ou playtest): encerre com studio_play stop (ou espere o teste terminar) para voltar a editar.",
        ),
      );
    }
    const command: BridgeCommand = { id: randomUUID(), type, params, origin: caller.label };
    const timeout = timeoutMs ?? this.defaultCallTimeoutMs;
    const seconds = Math.round(timeout / 1000);
    return new Promise((resolve, reject) => {
      const expire = () => {
        const p = this.pending.get(command.id);
        if (!p) return;
        const current = this.windowBySession(p.window);
        const busy = [...this.pending.values()].some((other) => other !== p && other.delivered && other.window === p.window);
        // O plugin executa um comando por vez: enquanto ele está ocupado (e vivo), quem está na fila continua esperando.
        if (!p.delivered && busy && current && this.alive(current) && Date.now() - p.queuedAt < MAX_QUEUE_WAIT_MS) {
          p.timer = setTimeout(expire, Math.min(timeout, 5_000));
          return;
        }
        this.pending.delete(command.id);
        if (current) {
          current.queue = current.queue.filter((c) => c.id !== command.id);
          this.flush(current); // o que esperava atrás deste comando pode seguir
        }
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
        window: win.session.sessionId,
        resolve,
        reject,
        timer: setTimeout(expire, timeout),
        delivered: false,
        queuedAt: Date.now(),
        timeoutMs: timeout,
        onTimeout: expire,
      });
      win.queue.push(command);
      this.flush(win);
    });
  }

  private windowBySession(sessionId: string): StudioWindow | undefined {
    for (const w of this.windows.values()) if (w.session.sessionId === sessionId) return w;
    // A janela reconectou: o comando segue para a sessão nova da mesma janela.
    const windowId = this.retired.get(sessionId);
    return windowId ? this.windows.get(windowId) : undefined;
  }

  private rememberExpired(id: string, type: string): void {
    const now = Date.now();
    for (const [key, value] of this.expired) if (now - value.at > LATE_RESULT_MEMORY_MS) this.expired.delete(key);
    this.expired.set(id, { type, at: now });
  }

  /** O plugin desta janela está executando um comando pesado (entregue e ainda sem resultado)? */
  private busyWith(w: StudioWindow): boolean {
    for (const p of this.pending.values()) {
      if (p.delivered && !LIGHT_COMMANDS.has(p.command.type) && this.windowBySession(p.window) === w) return true;
    }
    return false;
  }

  /**
   * Próximo comando que o plugin pode receber agora. Com um comando pesado em execução só saem os leves
   * (o plugin executa um pesado por vez); os outros esperam na fila, em ordem.
   */
  private takeNext(w: StudioWindow): BridgeCommand | undefined {
    if (w.queue.length === 0) return undefined;
    const index = this.busyWith(w) ? w.queue.findIndex((c) => LIGHT_COMMANDS.has(c.type)) : 0;
    return index === -1 ? undefined : w.queue.splice(index, 1)[0];
  }

  /** Entrega comandos da fila aos polls em espera da janela. */
  private flush(w: StudioWindow): void {
    while (w.waiters.length > 0) {
      const waiter = w.waiters[0];
      if (waiter.res.writableEnded || waiter.res.destroyed) {
        w.waiters.shift();
        clearTimeout(waiter.timer);
        continue;
      }
      const command = this.takeNext(w);
      if (!command) return;
      w.waiters.shift();
      clearTimeout(waiter.timer);
      this.deliver(waiter.res, w, command);
    }
  }

  /**
   * Envia um comando num poll. Se a conexão cair antes da resposta ser escrita por completo,
   * o comando volta para o início da fila em vez de se perder.
   */
  private deliver(res: ServerResponse, w: StudioWindow, command: BridgeCommand): void {
    const p = this.pending.get(command.id);
    if (p) {
      p.delivered = true;
      p.window = w.session.sessionId;
      clearTimeout(p.timer);
      p.timer = setTimeout(p.onTimeout, p.timeoutMs);
    }
    res.once("close", () => {
      if (res.writableFinished) return;
      const still = this.pending.get(command.id);
      if (!still) return;
      still.delivered = false;
      const current = this.windows.get(w.session.windowId) ?? w;
      current.queue.unshift(command);
      this.flush(current);
    });
    sendJson(res, 200, command);
  }

  private conflict(res: ServerResponse, reason: PollConflictReason): void {
    sendJson(res, 409, {
      reason,
      error:
        reason === "superseded"
          ? "esta janela do Studio reconectou em outra sessão"
          : "sessão desconhecida; envie POST /hello",
    });
  }

  // ------------------------------------------------------------------ sessões do Claude (relay)

  private pruneClients(): void {
    const now = Date.now();
    for (const [id, client] of this.clients) {
      if (now - client.lastSeen > this.clientTimeoutMs) this.removeClient(id, "a sessão do Claude parou de responder");
    }
  }

  private removeClient(id: string, reason: string): void {
    const client = this.clients.get(id);
    if (!client) return;
    this.clients.delete(id);
    this.dropClientWaiter(client);
    this.plays.closeAll(reason, id);
    for (const [eventId, e] of this.pendingEvents) {
      if (e.clientId !== id) continue;
      clearTimeout(e.timer);
      this.pendingEvents.delete(eventId);
      e.reject(new BridgeError(`a sessão "${client.info.label}" saiu (${reason})`));
    }
  }

  private dropClientWaiter(client: RelayClient): void {
    if (!client.waiter) return;
    clearTimeout(client.waiter.timer);
    const { res } = client.waiter;
    client.waiter = null;
    if (!res.writableEnded && !res.destroyed) res.writeHead(204).end();
  }

  /** Sessões do Claude ligadas à ponte (esta primeiro). */
  listClients(): ClientInfo[] {
    this.pruneClients();
    const local: ClientInfo = {
      clientId: this.clientId,
      label: this.label,
      hub: true,
      place: this.target.place,
      ...(this.localLastCommand ? { lastCommand: this.localLastCommand.type, lastCommandAt: this.localLastCommand.at } : {}),
    };
    return [local, ...[...this.clients.values()].map((c) => c.info)];
  }

  /** Manda um evento a uma sessão remota e espera a resposta dela. */
  private sendEvent(clientId: string, kind: RelayEvent["kind"], payload: unknown, timeoutMs: number): Promise<unknown> {
    const client = this.clients.get(clientId);
    if (!client) return Promise.reject(new BridgeError("essa sessão do Claude não está mais conectada"));
    const event: RelayEvent = { id: randomUUID(), kind, payload };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingEvents.delete(event.id);
        reject(new BridgeError(`a sessão "${client.info.label}" não respondeu em ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      this.pendingEvents.set(event.id, { resolve, reject, timer, clientId });
      client.events.push(event);
      this.flushEvents(client);
    });
  }

  private flushEvents(client: RelayClient): void {
    if (!client.waiter || client.events.length === 0) return;
    const { res, timer } = client.waiter;
    clearTimeout(timer);
    client.waiter = null;
    if (res.writableEnded || res.destroyed) return;
    sendJson(res, 200, { events: client.events.splice(0) });
  }

  /** Quem recebe por padrão as mensagens do chat desta janela. */
  private defaultChatClient(w: StudioWindow): string {
    const clients = this.listClients();
    const info = this.windowInfo(w);
    const local = { clientId: this.clientId, target: this.target, lastChatWindow: this.localLastChatWindow };
    const all = [local, ...[...this.clients.values()].map((c) => ({ clientId: c.info.clientId, target: c.target, lastChatWindow: c.lastChatWindow }))];
    const pinned = all.find((c) => c.target.pin === info.windowId);
    if (pinned) return pinned.clientId;
    const linked = all.find((c) => c.target.place && placeMatches(info, c.target.place));
    if (linked) return linked.clientId;
    const talked = all.find((c) => c.lastChatWindow === info.windowId);
    if (talked) return talked.clientId;
    return clients[0].clientId;
  }

  private async routeChat(w: StudioWindow, input: ChatInbound): Promise<{ ok: boolean; error?: string; file?: string }> {
    const target = input.target ?? this.defaultChatClient(w);
    const { target: _drop, ...message } = input;
    if (target === this.clientId) {
      if (!this.onChat) return { ok: false, error: "o chat não está ativo nesta sessão do Claude" };
      this.localLastChatWindow = w.session.windowId;
      return this.onChat(message as ChatInbound);
    }
    const client = this.clients.get(target);
    if (!client) return { ok: false, error: "essa sessão do Claude fechou: escolha outra em \"Para:\"" };
    client.lastChatWindow = w.session.windowId;
    try {
      return (await this.sendEvent(target, "chat", message, 60_000)) as { ok: boolean; error?: string; file?: string };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  // ------------------------------------------------------------------ estado

  async status(): Promise<LinkStatus> {
    return this.statusFor(this.local());
  }

  private statusFor(caller: Caller): LinkStatus {
    const windows = this.listWindows();
    const found = resolveWindow(windows, caller.target);
    return {
      role: this.server ? "hub" : "off",
      port: this._port,
      ...(this.startError ? { error: this.startError } : {}),
      label: caller.label,
      clientId: caller.clientId,
      windows,
      clients: this.listClients(),
      ...("problem" in found ? { windowProblem: found.problem } : { window: found }),
      ...(this.refusedPlugin ? { refusedPlugin: this.refusedPlugin } : {}),
    };
  }

  // ------------------------------------------------------------------ HTTP

  private relayAuthorized(req: IncomingMessage): boolean {
    if (!this.hubToken) return false;
    const given = String(req.headers["x-ragb-hub"] ?? "");
    const a = Buffer.from(given);
    const b = Buffer.from(this.hubToken);
    return a.length === b.length && timingSafeEqual(a, b);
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

    if (await this.plays.handle(route, url, req, res, readJson)) return;
    if (url.pathname.startsWith("/relay/")) return this.handleRelay(route, url, req, res);

    switch (route) {
      case "GET /health": {
        const windows = this.listWindows();
        const current = this.session ?? (windows[0] ? (this.windows.get(windows[0].windowId)?.session ?? null) : null);
        return sendJson(res, 200, {
          ok: true,
          protocolVersion: PROTOCOL_VERSION,
          connected: windows.length > 0,
          // Sem sessionId nem windowId: quem os conhece pode ler a fila de comandos e escrever no chat.
          session: current
            ? {
                placeName: current.placeName,
                placeId: current.placeId,
                pluginVersion: current.pluginVersion,
                protocolVersion: current.protocolVersion,
                connectedAt: current.connectedAt,
              }
            : null,
          windows: windows.length,
          sessions: this.listClients().length,
          hub: !!this.hubToken,
          queued: [...this.windows.values()].reduce((n, w) => n + w.queue.length, 0),
          pending: this.pending.size,
          chat: this.onChat !== null,
        });
      }

      case "POST /hello": {
        const body = await readJson(req, this.maxBodyBytes);
        if (typeof body !== "object" || body === null || Array.isArray(body)) {
          throw new ClientError("o corpo do /hello deve ser um objeto JSON");
        }
        const b = body as Record<string, unknown>;
        if (this.pluginToken && !samePairingToken(b.token, this.pluginToken)) {
          this.log("um /hello sem o código de pareamento foi recusado (plugin antigo, ou outro programa tentando se passar pelo Studio)");
          this.refusedPlugin = {
            at: new Date().toISOString(),
            ...(typeof b.placeName === "string" ? { placeName: b.placeName.slice(0, 100) } : {}),
            ...(typeof b.pluginVersion === "string" ? { pluginVersion: b.pluginVersion.slice(0, 20) } : {}),
          };
          return sendJson(res, 401, { ok: false, reason: "pairing", error: PAIRING_REQUIRED, protocolVersion: PROTOCOL_VERSION });
        }
        const windowId = typeof b.windowId === "string" && b.windowId.trim() ? b.windowId.trim().slice(0, 100) : LEGACY_WINDOW;
        const previous = this.windows.get(windowId);
        const previousAlive = previous !== undefined && this.alive(previous);
        const session: StudioSession = {
          sessionId: randomUUID(),
          windowId,
          placeName: typeof b.placeName === "string" ? b.placeName : undefined,
          placeId: typeof b.placeId === "number" ? b.placeId : undefined,
          gameId: typeof b.gameId === "number" ? b.gameId : undefined,
          pluginVersion: typeof b.pluginVersion === "string" ? b.pluginVersion : undefined,
          protocolVersion: typeof b.protocolVersion === "number" ? b.protocolVersion : undefined,
          connectedAt: new Date().toISOString(),
          ...(previousAlive ? { replacedPrevious: true } : {}),
        };
        const next: StudioWindow = { session, queue: [], waiters: [], lastSeen: Date.now() };
        if (previous) {
          // Polls abertos da sessão anterior desta janela são encerrados; o que estava na fila segue para a nova.
          for (const w of previous.waiters) {
            clearTimeout(w.timer);
            if (!w.res.writableEnded && !w.res.destroyed) this.conflict(w.res, "superseded");
          }
          next.queue = previous.queue;
          this.retired.set(previous.session.sessionId, windowId);
          if (this.retired.size > 200) this.retired.delete(this.retired.keys().next().value!);
        }
        this.windows.set(windowId, next);
        for (const [id, w] of this.windows) if (id !== windowId && !this.alive(w) && w.queue.length === 0) this.windows.delete(id);
        this.log(`Studio conectado: ${session.placeName ?? "?"}${windowId === LEGACY_WINDOW ? "" : ` (janela ${windowId.slice(0, 8)})`}`);
        return sendJson(res, 200, {
          ok: true,
          sessionId: session.sessionId,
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
        const w = [...this.windows.values()].find((x) => x.session.sessionId === sessionId);
        if (!w) return this.conflict(res, this.retired.has(sessionId) ? "superseded" : "no_session");
        w.lastSeen = Date.now();

        const next = this.takeNext(w);
        if (next) return this.deliver(res, w, next);

        const waiter: PollWaiter = {
          res,
          sessionId,
          timer: setTimeout(() => {
            w.waiters = w.waiters.filter((x) => x !== waiter);
            w.lastSeen = Date.now();
            if (!res.writableEnded && !res.destroyed) res.writeHead(204).end();
          }, this.pollTimeoutMs),
        };
        res.on("close", () => {
          clearTimeout(waiter.timer);
          if (w.waiters.includes(waiter)) {
            w.waiters = w.waiters.filter((x) => x !== waiter);
            w.lastSeen = Date.now();
          }
        });
        w.waiters.push(waiter);
        return;
      }

      case "POST /chat": {
        const w = this.chatWindow(url, res);
        if (!w) return;
        const input = parseChatInbound(await readJson(req, CHAT_MAX_BODY_BYTES));
        if (!this.onChat && this.clients.size === 0) return sendJson(res, 503, { ok: false, error: "o chat não está ativo neste servidor" });
        return sendJson(res, 200, await this.routeChat(w, input));
      }

      case "GET /chat/sessions": {
        const w = this.chatWindow(url, res);
        if (!w) return;
        const preferred = this.defaultChatClient(w);
        return sendJson(res, 200, {
          sessions: this.listClients().map((c) => ({
            id: c.clientId,
            label: c.label,
            default: c.clientId === preferred,
            ...(c.projectDir ? { project: c.projectDir } : {}),
          })),
        });
      }

      case "POST /result": {
        const body = await readJson(req, this.maxBodyBytes);
        if (!isBridgeResult(body)) return sendJson(res, 400, { error: "resultado inválido" });
        const p = this.pending.get(body.id);
        const w = p ? this.windowBySession(p.window) : undefined;
        if (w) w.lastSeen = Date.now();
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
        if (w) this.flush(w); // terminou um comando pesado: os que esperavam atrás dele podem sair
        return sendJson(res, 200, { ok: true });
      }

      default:
        return sendJson(res, 404, { error: "rota não encontrada" });
    }
  }

  /** A janela do /chat (pela sessão do plugin) ou responde 409. */
  private chatWindow(url: URL, res: ServerResponse): StudioWindow | undefined {
    const sessionId = url.searchParams.get("session");
    const w = [...this.windows.values()].find((x) => x.session.sessionId === sessionId);
    if (!w) {
      this.conflict(res, sessionId && this.retired.has(sessionId) ? "superseded" : "no_session");
      return undefined;
    }
    w.lastSeen = Date.now();
    return w;
  }

  /** Rotas das outras sessões do Claude (autenticadas pelo segredo do hub.json). */
  private async handleRelay(route: string, url: URL, req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!this.relayAuthorized(req)) return sendJson(res, 403, { error: "segredo da ponte compartilhada inválido" });
    const body = req.method === "POST" ? ((await readJson(req, this.maxBodyBytes)) as Record<string, unknown>) : {};
    const clientId = String(body.clientId ?? url.searchParams.get("client") ?? "");
    this.pruneClients();

    if (route === "POST /relay/register") {
      if (!clientId) throw new ClientError("clientId obrigatório");
      const existing = this.clients.get(clientId);
      const info: ClientInfo = {
        clientId,
        label: typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 60) : "Claude",
        ...(typeof body.projectDir === "string" ? { projectDir: body.projectDir } : {}),
        ...(isPlace(body.place) ? { place: body.place } : {}),
        ...(existing?.info.lastCommand ? { lastCommand: existing.info.lastCommand, lastCommandAt: existing.info.lastCommandAt } : {}),
      };
      const target: StudioTarget = {
        ...(typeof body.pin === "string" && body.pin ? { pin: body.pin } : {}),
        ...(info.place ? { place: info.place } : {}),
      };
      if (existing) {
        existing.info = info;
        existing.target = target;
        existing.lastSeen = Date.now();
      } else {
        this.clients.set(clientId, { info, target, lastSeen: Date.now(), events: [], waiter: null });
        this.log(`sessão do Claude ligada à ponte: ${info.label}`);
      }
      return sendJson(res, 200, { ok: true, ...this.statusFor({ clientId, label: info.label, target }), role: "client" });
    }

    const client = this.clients.get(clientId);
    if (!client) return sendJson(res, 410, { error: "sessão não registrada na ponte: registre de novo" });
    client.lastSeen = Date.now();
    const caller: Caller = { clientId, label: client.info.label, target: client.target };

    switch (route) {
      case "POST /relay/call": {
        const type = String(body.type ?? "");
        if (!type) throw new ClientError("type obrigatório");
        const params = typeof body.params === "object" && body.params !== null ? (body.params as Record<string, unknown>) : {};
        const timeoutMs = typeof body.timeoutMs === "number" ? body.timeoutMs : undefined;
        client.info.lastCommand = type;
        client.info.lastCommandAt = new Date().toISOString();
        try {
          const data = await this.callAs(caller, type, params, timeoutMs);
          return sendJson(res, 200, { ok: true, data: data ?? null });
        } catch (err) {
          return sendJson(res, 200, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      case "GET /relay/events": {
        if (client.events.length) return sendJson(res, 200, { events: client.events.splice(0) });
        this.dropClientWaiter(client);
        const timer = setTimeout(() => {
          if (client.waiter?.res === res) client.waiter = null;
          if (!res.writableEnded && !res.destroyed) res.writeHead(204).end();
        }, Math.min(this.pollTimeoutMs, 12_000));
        res.on("close", () => {
          clearTimeout(timer);
          if (client.waiter?.res === res) client.waiter = null;
        });
        client.waiter = { res, timer };
        return;
      }

      case "POST /relay/reply": {
        const pending = typeof body.eventId === "string" ? this.pendingEvents.get(body.eventId) : undefined;
        if (!pending || pending.clientId !== clientId) return sendJson(res, 404, { error: "evento desconhecido ou expirado" });
        clearTimeout(pending.timer);
        this.pendingEvents.delete(body.eventId as string);
        if (body.ok === true) pending.resolve(body.data ?? null);
        else pending.reject(new BridgeError(typeof body.error === "string" ? body.error : "erro na sessão do Claude"));
        return sendJson(res, 200, { ok: true });
      }

      case "POST /relay/play/open": {
        const timeoutMs = typeof body.timeoutMs === "number" ? body.timeoutMs : 75_000;
        // O cliente sorteia o token (precisa dele na hora para mandar o run_playtest).
        const token = typeof body.token === "string" && /^[0-9a-f-]{20,64}$/i.test(body.token) ? body.token : undefined;
        if (!token) throw new ClientError("token de jogo inválido");
        try {
          this.plays.open(clientId, timeoutMs, {
            token,
            ...(body.shots === true
              ? {
                  onShot: async (request) =>
                    (await this.sendEvent(clientId, "shot", { token, ...request }, 120_000)) as {
                      ok: boolean;
                      index?: number;
                      error?: string;
                    },
                }
              : {}),
          });
        } catch (err) {
          return sendJson(res, 200, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
        return sendJson(res, 200, { ok: true, token });
      }

      case "POST /relay/play/hello": {
        const channel = this.plays.channel(body.token);
        if (!channel) return sendJson(res, 200, { ok: false, error: "sessão de jogo encerrada" });
        try {
          await channel.waitHello();
          return sendJson(res, 200, { ok: true });
        } catch (err) {
          return sendJson(res, 200, { ok: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      case "POST /relay/play/send": {
        const channel = this.plays.channel(body.token);
        if (!channel) return sendJson(res, 200, { ok: false, error: "não há jogo conectado: inicie com action start", play: true });
        try {
          const args = typeof body.args === "object" && body.args !== null ? (body.args as Record<string, unknown>) : {};
          const data = await channel.send(String(body.op ?? ""), args, typeof body.timeoutMs === "number" ? body.timeoutMs : 30_000);
          return sendJson(res, 200, { ok: true, data: data ?? null });
        } catch (err) {
          return sendJson(res, 200, { ok: false, error: err instanceof Error ? err.message : String(err), play: err instanceof PlayError });
        }
      }

      case "POST /relay/play/close": {
        if (typeof body.token === "string") this.plays.close(body.token, typeof body.reason === "string" ? body.reason : undefined);
        return sendJson(res, 200, { ok: true });
      }

      case "POST /relay/bye": {
        this.removeClient(clientId, "a sessão do Claude encerrou");
        return sendJson(res, 200, { ok: true });
      }

      case "GET /relay/status":
        return sendJson(res, 200, { ok: true, ...this.statusFor(caller), role: "client" });

      default:
        return sendJson(res, 404, { error: "rota não encontrada" });
    }
  }
}

function isPlace(value: unknown): value is PlaceLink {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.placeId === "number" || typeof v.gameId === "number" || typeof v.placeName === "string";
}

export { describeWindows };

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
