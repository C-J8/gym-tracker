import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const root = fileURLToPath(new URL("../../", import.meta.url));
export const runtime = path.join(root, ".planner");

export function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      windowsHide: true,
      stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
      ...options,
    });
    let output = "";
    if (options.capture) {
      child.stdout.on("data", (chunk) => {
        output += chunk;
      });
      child.stderr.on("data", () => {});
    }
    child.on("error", () =>
      reject(
        new Error(
          `Nao foi possivel executar ${command}. Confira a instalacao.`,
        ),
      ),
    );
    child.on("exit", (code) =>
      code === 0
        ? resolve(output)
        : reject(
            new Error(`${path.basename(command)} terminou com erro (${code}).`),
          ),
    );
  });
}

export async function dockerReady() {
  try {
    await run("docker", ["info"], { capture: true });
    return;
  } catch {
    /* Try Desktop on Windows. */
  }
  const desktop = path.join(
    process.env.ProgramFiles ?? "C:/Program Files",
    "Docker/Docker/Docker Desktop.exe",
  );
  if (process.platform !== "win32" || !existsSync(desktop)) {
    throw new Error("Abra o Docker Desktop e tente novamente.");
  }
  console.log("Iniciando Docker Desktop. Aguarde...");
  await run(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      `Start-Process -FilePath '${desktop.replaceAll("'", "''")}' -WindowStyle Hidden`,
    ],
    {
      capture: true,
    },
  );
  for (let attempt = 0; attempt < 60; attempt++) {
    await delay(2000);
    try {
      await run("docker", ["info"], { capture: true });
      return;
    } catch {
      /* Bounded startup wait. */
    }
  }
  throw new Error("Docker ainda nao esta pronto. Confira o Docker Desktop.");
}

export async function databaseReady() {
  await dockerReady();
  await run("docker", [
    "compose",
    "up",
    "-d",
    "--wait",
    "--wait-timeout",
    "90",
    "db",
  ]);
}
