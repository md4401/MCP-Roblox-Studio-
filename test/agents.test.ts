import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { StudioBridge } from "../src/bridge/server.js";
import { ProjectStore, ROLES } from "../src/project/store.js";
import { createMcpServer } from "../src/server.js";
import { HELP_TOPICS } from "../src/tools/help.js";
import { WORKFLOW } from "../src/prompts.js";

const root = join(import.meta.dirname, "..", ".claude");

interface MdFile {
  file: string;
  meta: Record<string, string>;
  body: string;
}

function readMd(dir: string): MdFile[] {
  return readdirSync(join(root, dir))
    .filter((f) => f.endsWith(".md"))
    .map((file) => {
      const text = readFileSync(join(root, dir, file), "utf8");
      const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
      if (!match) throw new Error(`${dir}/${file}: frontmatter ausente`);
      const meta: Record<string, string> = {};
      for (const line of match[1].split("\n")) {
        const idx = line.indexOf(":");
        if (idx > 0) meta[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
      }
      return { file, meta, body: match[2] };
    });
}

/** Papel da tarefa -> subagente responsável. */
const ROLE_AGENT: Record<string, string> = {
  designer: "game-designer",
  world: "construtor-de-mundos",
  programmer: "programador",
  ui: "designer-de-interface",
  tester: "testador",
  fixer: "especialista-em-correcoes",
};

describe("subagentes e comandos do Claude Code", () => {
  const agents = readMd("agents");
  const commands = readMd("commands");
  let toolNames: Set<string>;

  beforeAll(async () => {
    const server = createMcpServer(new StudioBridge({ port: 0 }), new ProjectStore(root));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    const client = new Client({ name: "teste", version: "0" });
    await client.connect(a);
    toolNames = new Set((await client.listTools()).tools.map((t) => t.name));
    await client.close();
  });

  it("existe um subagente para cada papel de tarefa", () => {
    const names = agents.map((a) => a.meta.name);
    for (const role of ROLES.filter((r) => r !== "lead")) {
      expect(names).toContain(ROLE_AGENT[role]);
    }
    expect(agents).toHaveLength(6);
  });

  it("cada subagente tem nome igual ao arquivo e descrição", () => {
    for (const a of agents) {
      expect(a.meta.name).toMatch(/^[a-z0-9-]+$/);
      expect(`${a.meta.name}.md`).toBe(a.file);
      expect(a.meta.description?.length ?? 0).toBeGreaterThan(40);
    }
  });

  it("só referenciam ferramentas MCP que existem", () => {
    for (const f of [...agents, ...commands]) {
      const used = new Set(f.body.match(/\b(?:studio|project|task)_[a-z_]+\b/g) ?? []);
      expect(used.size, `${f.file} não usa nenhuma ferramenta`).toBeGreaterThan(0);
      for (const name of used) {
        expect(toolNames.has(name), `${f.file} cita ferramenta inexistente: ${name}`).toBe(true);
      }
    }
  });

  it("todo agente começa pelo contexto do projeto e atualiza a tarefa", () => {
    for (const a of agents) {
      expect(a.body, a.file).toContain("project_get_context");
      expect(a.body, a.file).toContain("task_update");
    }
  });

  it("os comandos de coordenação citam todos os subagentes", () => {
    expect(commands.map((c) => c.file).sort()).toEqual(["continuar-jogo.md", "criar-jogo.md", "mapa.md", "melhorar-design.md", "replicar.md"]);
    for (const c of commands) {
      expect(c.meta.description).toBeTruthy();
      expect(c.body).toContain("$ARGUMENTS");
      const needed = c.file === "replicar.md" || c.file === "melhorar-design.md" || c.file === "mapa.md" ? ["construtor-de-mundos", "designer-de-interface"] : Object.values(ROLE_AGENT);
      for (const agent of needed) expect(c.body, c.file).toContain(agent);
    }
  });

  it("os tópicos de ajuda citados pelos comandos e agentes existem, e o design tem o checklist", () => {
    for (const f of [...agents, ...commands]) {
      for (const [, topic] of f.body.matchAll(/studio_help`? `?([a-zç]+)`?/g)) {
        if (["design", "replicar", "estruturas", "ui", "terreno", "prefabs", "play", "playtest", "ver", "cidade", "interior", "regiao", "efeitos"].includes(topic)) {
          expect(Object.keys(HELP_TOPICS), `${f.file}: tópico ${topic}`).toContain(topic);
        }
      }
    }
    const design = commands.find((c) => c.file === "melhorar-design.md")!;
    expect(design.body).toContain("studio_help");
    expect(design.body).toContain("design");
    for (const word of ["Luz e atmosfera", "Relevo", "Composição", "Escala", "Paleta", "Hierarquia", "Contraste", "Espaçamento"]) {
      expect(HELP_TOPICS.design, word).toContain(word);
    }
    expect(WORKFLOW).toContain("/melhorar-design");
    expect(WORKFLOW).toContain("NÃO é uma preocupação");
  });
});
