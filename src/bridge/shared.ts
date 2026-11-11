import { randomUUID } from "node:crypto";
import { BridgeError } from "./errors.js";
import { homeDir, newHubToken, readHubFile, removeHubFile, writeHubFile } from "./hubFile.js";
import { loadPairingToken } from "./pairing.js";
import type { LinkStatus, PlayLink, StudioLink, StudioTarget } from "./link.js";
import { PlayError } from "./play.js";
import type { ChatHandler, StudioSession } from "./protocol.js";
import { RemoteBridge } from "./remote.js";
import { StudioBridge, type BridgeOptions } from "./server.js";

/**
 * Ponte compartilhada entre várias sessões do Claude no mesmo computador.
 * A primeira sessão abre a porta (vira o hub, StudioBridge); as outras encontram a porta ocupada, leem o
 * hub.json e passam pelo hub (RemoteBridge). Quando o hub fecha, quem sobrou disputa a porta e um deles assume.
 */

export interface SharedOptions extends Omit<BridgeOptions, "hubToken" | "clientId" | "label"> {
  port: number;
  label: string;
  /** Pasta do RAGB_HOME (hub.json). */
  home?: string;
  version?: string;
  projectDir?: () => string | undefined;
  /** Espera entre tentativas de assumir a porta (testes encurtam). */
  retryMs?: number;
}

const NO_PLAY: PlayLink = {
  active: false,
  open: () => {
    throw new PlayError("a ponte com o Studio não está pronta");
  },
  send: () => Promise.reject(new PlayError("a ponte com o Studio não está pronta")),
  close: () => undefined,
  matches: () => false,
};

export class SharedBridge implements StudioLink {
  readonly clientId = randomUUID();
  private current: StudioBridge | RemoteBridge | null = null;
  private hubToken: string | null = null;
  private _label: string;
  private _target: StudioTarget = {};
  private _onChat: ChatHandler | null = null;
  private _error: string | null = null;
  private stopped = false;
  private switching: Promise<void> | null = null;
  private readonly log: (msg: string) => void;
  private readonly home: string;

  constructor(private readonly opts: SharedOptions) {
    this._label = opts.label;
    this.log = opts.log ?? (() => {});
    this.home = opts.home ?? homeDir();
  }

  /** "hub" (abriu a porta), "client" (passa pelo hub) ou "off". */
  get role(): "hub" | "client" | "off" {
    if (this.current instanceof StudioBridge) return "hub";
    if (this.current instanceof RemoteBridge) return "client";
    return "off";
  }

  get port(): number {
    return this.current?.port ?? this.opts.port;
  }

  get startError(): string | null {
    return this.current ? this.current.startError : this._error;
  }

  get play(): PlayLink {
    return this.current?.play ?? NO_PLAY;
  }

  get session(): StudioSession | null {
    return this.current?.session ?? null;
  }

  get onChat(): ChatHandler | null {
    return this._onChat;
  }

  set onChat(handler: ChatHandler | null) {
    this._onChat = handler;
    if (this.current) this.current.onChat = handler;
  }

  get label(): string {
    return this._label;
  }

  set label(value: string) {
    this._label = value;
    if (this.current) this.current.label = value;
  }

  get target(): StudioTarget {
    return this._target;
  }

  set target(value: StudioTarget) {
    this._target = value;
    if (this.current) this.current.target = value;
  }

  /** Abre a porta ou se liga ao hub que já está nela. */
  async start(): Promise<void> {
    await this.attach();
  }

  private apply(link: StudioBridge | RemoteBridge): void {
    link.onChat = this._onChat;
    link.label = this._label;
    link.target = this._target;
  }

  /** Uma tentativa: vira hub; porta ocupada por um hub nosso: vira cliente. Devolve false se precisar tentar de novo. */
  private async attachOnce(): Promise<boolean> {
    const token = newHubToken();
    // O plugin só é aceito com o código de pareamento deste computador (gravado nele pelo npm run install-plugin).
    let pluginToken: string;
    try {
      pluginToken = await loadPairingToken(this.home);
    } catch (err) {
      // Sem o código a ponte aceitaria qualquer programa como se fosse o Studio: melhor não abrir.
      this._error = `Não consegui ler nem criar o código de pareamento do plugin em ${this.home} (${err instanceof Error ? err.message : String(err)}). Confira a permissão dessa pasta.`;
      return true;
    }
    const hub = new StudioBridge({ ...this.opts, hubToken: token, pluginToken, clientId: this.clientId, label: this._label });
    try {
      await hub.start();
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code !== "EADDRINUSE") {
        this._error = err instanceof Error ? err.message : String(err);
        return true; // erro definitivo (permissão, porta inválida): não adianta insistir
      }
      const info = await readHubFile(this.opts.port, this.home);
      if (!info) {
        this._error =
          `A porta ${this.opts.port} está ocupada por um programa que não é a ponte compartilhada (um servidor antigo do ` +
          "roblox-ai-game-builder, ou outro programa). Feche a outra sessão do Claude ou atualize-a (npm run build), ou use RAGB_PORT.";
        return false;
      }
      const remote = new RemoteBridge({
        port: this.opts.port,
        token: info.token,
        clientId: this.clientId,
        label: this._label,
        projectDir: this.opts.projectDir,
        log: this.log,
        onLost: () => this.failover(),
      });
      this.apply(remote);
      try {
        await remote.connect();
      } catch {
        return false; // o hub acabou de cair ou trocou o segredo: tenta de novo
      }
      this.current = remote;
      this._error = null;
      this.log(`ponte compartilhada: esta sessão ("${this._label}") passa pela sessão que abriu a porta ${this.opts.port}`);
      return true;
    }
    this.apply(hub);
    this.hubToken = token;
    // O hub.json primeiro: assim que esta sessão aparece como hub, as outras já conseguem achá-la.
    await writeHubFile({ port: hub.port, pid: process.pid, token, startedAt: new Date().toISOString(), version: this.opts.version ?? "?" }, this.home).catch(
      (err: unknown) => this.log(`não consegui gravar o hub.json (outras sessões não vão achar a ponte): ${String(err)}`),
    );
    if (this.stopped) {
      await hub.stop().catch(() => undefined);
      await removeHubFile(this.opts.port, token, this.home);
      return true;
    }
    this.current = hub;
    this._error = null;
    this.log(`ponte com o Studio ouvindo em http://127.0.0.1:${hub.port} (outras sessões do Claude podem se ligar a ela)`);
    return true;
  }

  private async attach(): Promise<void> {
    if (await this.attachOnce()) return;
    // Porta ocupada sem hub: tenta de novo em segundo plano (a outra sessão pode fechar).
    void this.retryLoop();
  }

  private async retryLoop(): Promise<void> {
    while (!this.stopped && !this.current) {
      await new Promise((r) => setTimeout(r, this.opts.retryMs ?? 5000));
      if (this.stopped) return;
      if (await this.attachOnce()) return;
    }
  }

  /** O hub sumiu: disputa a porta (um pequeno atraso aleatório evita todos tentarem no mesmo instante). */
  private failover(): void {
    if (this.switching || this.stopped) return;
    const old = this.current;
    this.current = null;
    this._error = "a ponte compartilhada reiniciou: reconectando…";
    this.log("a sessão que abriu a ponte fechou: assumindo a porta ou ligando ao novo hub");
    this.switching = (async () => {
      if (old instanceof RemoteBridge) await old.close().catch(() => undefined);
      for (let attempt = 0; !this.stopped && !this.current; attempt++) {
        await new Promise((r) => setTimeout(r, 100 + Math.random() * 400 + Math.min(attempt, 10) * 200));
        if (await this.attachOnce()) break;
      }
    })().finally(() => {
      this.switching = null;
    });
  }

  /** Espera uma troca em andamento (até 15 s). */
  private async ready(): Promise<StudioBridge | RemoteBridge> {
    if (!this.current && this.switching) {
      await Promise.race([this.switching, new Promise((r) => setTimeout(r, 15_000))]);
    }
    if (!this.current) throw new BridgeError(this._error ?? "a ponte com o Studio não iniciou");
    return this.current;
  }

  async call<T = unknown>(type: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<T> {
    const link = await this.ready();
    return link.call<T>(type, params, timeoutMs);
  }

  async status(): Promise<LinkStatus> {
    if (!this.current) {
      return {
        role: "off",
        port: this.opts.port,
        error: this._error ?? undefined,
        label: this._label,
        clientId: this.clientId,
        windows: [],
        clients: [],
        windowProblem: this._error ?? "a ponte com o Studio não iniciou",
      };
    }
    return this.current.status();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const link = this.current;
    this.current = null;
    if (link instanceof StudioBridge) {
      await link.stop().catch(() => undefined);
      if (this.hubToken) await removeHubFile(this.opts.port, this.hubToken, this.home);
    } else if (link instanceof RemoteBridge) {
      await link.close();
    }
  }
}
