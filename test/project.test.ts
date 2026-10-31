import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectStore } from "../src/project/store.js";

describe("ProjectStore", () => {
  let root: string;
  let store: ProjectStore;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ragb-"));
    store = new ProjectStore(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("exige um projeto inicializado", async () => {
    await expect(store.load()).rejects.toThrow(/project_init/);
  });

  it("inicializa e não sobrescreve sem overwrite", async () => {
    await store.init({ name: "Anime RPG", pitch: "RPG de anime em mundo aberto", genre: "RPG" });
    const design = await readFile(join(root, ".roblox-ai", "docs", "design.md"), "utf8");
    expect(design).toContain("Anime RPG");
    await expect(store.init({ name: "Outro", pitch: "x", genre: "y" })).rejects.toThrow(/Já existe/);
    const again = await store.init({ name: "Outro", pitch: "x", genre: "y", overwrite: true });
    expect(again.name).toBe("Outro");
  });

  it("atualiza documentos com replace e append", async () => {
    await store.init({ name: "Obby", pitch: "obby", genre: "obby" });
    await store.updateDoc("systems", "## Moedas", "replace");
    await store.updateDoc("systems", "## Checkpoints", "append");
    const doc = await store.readDoc("systems");
    expect(doc).toBe("## Moedas\n\n## Checkpoints\n");
    await store.updateDoc("systems", "novo", "replace");
    expect(await store.readDoc("systems")).toBe("novo\n");
  });

  it("gerencia tarefas com dependências", async () => {
    await store.init({ name: "Tycoon", pitch: "tycoon", genre: "tycoon" });
    const t1 = await store.createTask({ title: "Mapa base", role: "world" });
    const t2 = await store.createTask({ title: "Sistema de dinheiro", role: "programmer", dependsOn: [t1.id] });
    expect(t1.id).toBe("T-001");
    expect(t2.id).toBe("T-002");
    await expect(store.createTask({ title: "x", role: "ui", dependsOn: ["T-999"] })).rejects.toThrow(/inexistentes/);

    let data = await store.load();
    expect(ProjectStore.readyTasks(data).map((t) => t.id)).toEqual(["T-001"]);

    const early = await store.updateTask(t2.id, { status: "in_progress" });
    expect(early.warnings[0]).toMatch(/T-001/);

    await store.updateTask(t1.id, { status: "done", note: "baseplate e spawn criados" });
    await store.updateTask(t2.id, { status: "todo" });
    data = await store.load();
    expect(ProjectStore.readyTasks(data).map((t) => t.id)).toEqual(["T-002"]);
    expect(data.tasks[0].notes[0].text).toBe("baseplate e spawn criados");

    expect((await store.listTasks({ role: "programmer" })).map((t) => t.id)).toEqual(["T-002"]);
    expect((await store.listTasks({ status: "done" })).map((t) => t.id)).toEqual(["T-001"]);
  });

  it("serializa escritas concorrentes sem perder tarefas", async () => {
    await store.init({ name: "Sim", pitch: "sim", genre: "simulador" });
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => store.createTask({ title: `Tarefa ${i}`, role: "programmer" })),
    );
    const data = await store.load();
    expect(data.tasks).toHaveLength(20);
    expect(new Set(data.tasks.map((t) => t.id)).size).toBe(20);
  });

  it("monta o contexto com documentos, decisões e tarefas", async () => {
    await store.init({ name: "Arena", pitch: "PvP em arenas", genre: "competitivo" });
    await store.updateDoc("design", "Rodadas de 3 minutos.", "append");
    await store.logDecision("Combate no servidor", "evitar trapaças");
    await store.createTask({ title: "Arena inicial", role: "world" });
    const ctx = await store.getContext();
    expect(ctx).toContain("# Projeto: Arena");
    expect(ctx).toContain("Rodadas de 3 minutos.");
    expect(ctx).toContain("Combate no servidor");
    expect(ctx).toContain("T-001 (world) Arena inicial");
    expect(ctx).toContain("Prontas para começar:** T-001");
  });
});
