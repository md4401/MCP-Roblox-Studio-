import { PROTOCOL_VERSION, type BridgeCommand } from "../src/bridge/protocol.js";

export type FakeHandler = (params: Record<string, unknown>) => unknown | Promise<unknown>;

/** Simula o plugin do Studio: faz hello, long-poll e devolve resultados. */
export class FakePlugin {
  private running = false;
  private abort = new AbortController();
  private loop: Promise<void> | null = null;
  readonly received: BridgeCommand[] = [];
  /** Status HTTP de cada POST /result (200 = aceito, inclusive atrasado; 404 = desconhecido). */
  readonly resultStatuses: number[] = [];
  sessionId: string | null = null;
  /** Motivo pelo qual o loop parou sozinho (ex.: "superseded"). */
  stoppedReason: string | null = null;
  /** Como o plugin de verdade: se a ponte cair, faz /hello de novo (testes de troca de hub). */
  autoReconnect = false;
  private lastHello: Record<string, unknown> | undefined;

  constructor(
    private readonly baseUrl: string,
    private readonly handlers: Record<string, FakeHandler> = {},
  ) {}

  async hello(info: Record<string, unknown> = { placeName: "Teste", placeId: 1, pluginVersion: "test", protocolVersion: PROTOCOL_VERSION }) {
    this.lastHello = info;
    const res = await fetch(`${this.baseUrl}/hello`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(info),
    });
    const body = (await res.json()) as { sessionId?: string };
    this.sessionId = body.sessionId ?? null;
    return body;
  }

  pollUrl(): string {
    return `${this.baseUrl}/poll?session=${encodeURIComponent(this.sessionId ?? "")}`;
  }

  start(): void {
    this.running = true;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.abort.abort();
    await this.loop?.catch(() => undefined);
  }

  private async run(): Promise<void> {
    while (this.running) {
      let res: Response;
      try {
        res = await fetch(this.pollUrl(), { signal: this.abort.signal });
      } catch {
        if (!this.autoReconnect || !this.running) return;
        await new Promise((r) => setTimeout(r, 100));
        await this.hello(this.lastHello).catch(() => undefined);
        continue;
      }
      if (res.status === 409) {
        const body = (await res.json()) as { reason?: string };
        if (this.autoReconnect && body.reason === "no_session") {
          await this.hello(this.lastHello).catch(() => undefined);
          continue;
        }
        this.stoppedReason = body.reason ?? "409";
        this.running = false;
        return;
      }
      if (res.status !== 200) {
        await res.body?.cancel();
        continue;
      }
      const command = (await res.json()) as BridgeCommand;
      this.received.push(command);
      const handler = this.handlers[command.type];
      let body: unknown;
      if (!handler) {
        body = { id: command.id, ok: false, error: `comando desconhecido: ${command.type}` };
      } else {
        try {
          body = { id: command.id, ok: true, data: await handler(command.params) };
        } catch (err) {
          body = { id: command.id, ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
      const posted = await fetch(`${this.baseUrl}/result`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      this.resultStatuses.push(posted.status);
      await posted.body?.cancel();
    }
  }
}
