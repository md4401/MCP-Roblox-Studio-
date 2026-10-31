import type { BridgeCommand } from "../src/bridge/protocol.js";

export type FakeHandler = (params: Record<string, unknown>) => unknown | Promise<unknown>;

/** Simula o plugin do Studio: faz hello, long-poll e devolve resultados. */
export class FakePlugin {
  private running = false;
  private abort = new AbortController();
  private loop: Promise<void> | null = null;
  readonly received: BridgeCommand[] = [];

  constructor(
    private readonly baseUrl: string,
    private readonly handlers: Record<string, FakeHandler> = {},
  ) {}

  async hello(info: Record<string, unknown> = { placeName: "Teste", placeId: 1, pluginVersion: "test" }) {
    const res = await fetch(`${this.baseUrl}/hello`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(info),
    });
    return res.json();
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
        res = await fetch(`${this.baseUrl}/poll`, { signal: this.abort.signal });
      } catch {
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
      await fetch(`${this.baseUrl}/result`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    }
  }
}
