#!/usr/bin/env node
// Baixa e compila o Luau oficial (luau-lang/luau) para rodar os testes que EXECUTAM o código dos kits.
// Uso: npm run luau:setup   (precisa de git, cmake e um compilador C++; leva alguns minutos na primeira vez)
// O binário fica em .cache/luau/build/luau; os testes o encontram sozinhos (ou use LUAU_BIN=<caminho>).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const LUAU_TAG = "0.744";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, ".cache", "luau");
const build = join(src, "build");
const binary = join(build, process.platform === "win32" ? "luau.exe" : "luau");

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit" });
  if (r.error || r.status !== 0) {
    console.error(`falhou: ${cmd} ${args.join(" ")}${r.error ? ` (${r.error.message})` : ""}`);
    process.exit(1);
  }
}

if (existsSync(binary)) {
  console.log(`Luau ${LUAU_TAG} já compilado: ${binary}`);
  process.exit(0);
}
if (!existsSync(join(src, "CMakeLists.txt"))) {
  mkdirSync(dirname(src), { recursive: true });
  run("git", ["clone", "--depth", "1", "--branch", LUAU_TAG, "https://github.com/luau-lang/luau.git", src], root);
}
mkdirSync(build, { recursive: true });
const generator = spawnSync("ninja", ["--version"], { stdio: "ignore" }).status === 0 ? ["-G", "Ninja"] : [];
run("cmake", [...generator, "-S", src, "-B", build, "-DCMAKE_BUILD_TYPE=Release", "-DLUAU_BUILD_TESTS=OFF"], root);
run("cmake", ["--build", build, "--target", "Luau.Repl.CLI", "--config", "Release", "--parallel"], root);
if (!existsSync(binary)) {
  console.error(`o build terminou, mas ${binary} não existe`);
  process.exit(1);
}
console.log(`Luau ${LUAU_TAG} pronto: ${binary}`);
