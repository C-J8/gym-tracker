import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { openSync, closeSync, existsSync } from "node:fs";
import { mkdir, readFile, writeFile, unlink } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { config } from "dotenv";
import { gymEnvironment } from "./local/gym.mjs";
import { databaseReady } from "./local/common.mjs";
import { activeGymCloudUrl } from "./local/gym-cloud.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
config({ path: path.join(root, ".env"), quiet: true });
const directory = path.join(root, ".planner");
const stateFile = path.join(directory, "gym-app.json");
const appPort = Number(process.env.GYM_APP_PORT || 3001);
const apiPort = Number(process.env.GYM_API_PORT || 8001);
if (
  ![appPort, apiPort].every(
    (port) => Number.isInteger(port) && port >= 1024 && port <= 65535,
  ) ||
  appPort === apiPort
)
  throw Error("Configure portas diferentes e válidas para o app e a API.");
const url = `http://127.0.0.1:${appPort}/academia`;
const python = path.join(
  root,
  "backend/.venv",
  process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
);

async function control(action = "status") {
  try {
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    if (
      !Number.isInteger(state.controlPort) ||
      !/^[a-f0-9-]{36}$/.test(state.token)
    )
      return null;
    const response = await fetch(
      `http://127.0.0.1:${state.controlPort}/${action}`,
      {
        method: action === "stop" ? "POST" : "GET",
        headers: { Authorization: `Bearer ${state.token}` },
        signal: AbortSignal.timeout(2000),
      },
    );
    const current = await response.json();
    return response.ok && current.token === state.token && current.root === root
      ? current
      : null;
  } catch {
    return null;
  }
}

async function openBrowser(target) {
  let command, args;
  if (process.platform === "win32") {
    // Match the preview shortcut: prefer an installed browser instead of
    // relying on Windows' HTTP association, which may be unconfigured.
    const browser = [
      path.join(
        process.env.ProgramFiles || "C:/Program Files",
        "Google/Chrome/Application/chrome.exe",
      ),
      path.join(
        process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)",
        "Google/Chrome/Application/chrome.exe",
      ),
      ...(process.env.LOCALAPPDATA
        ? [
            path.join(
              process.env.LOCALAPPDATA,
              "Google/Chrome/Application/chrome.exe",
            ),
          ]
        : []),
      path.join(
        process.env["ProgramFiles(x86)"] || "C:/Program Files (x86)",
        "Microsoft/Edge/Application/msedge.exe",
      ),
      path.join(
        process.env.ProgramFiles || "C:/Program Files",
        "Microsoft/Edge/Application/msedge.exe",
      ),
    ].find((candidate) => existsSync(candidate));
    const literal = (value) => `'${value.replaceAll("'", "''")}'`;
    command = "powershell.exe";
    args = [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$ErrorActionPreference = 'Stop'; Start-Process -FilePath ${literal(browser || target)}${browser ? ` -ArgumentList ${literal(target)}` : ""} -WindowStyle Normal`,
    ];
  } else {
    command = process.platform === "darwin" ? "open" : "xdg-open";
    args = [target];
  }
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true, stdio: "ignore" });
    const failure = () =>
      reject(
        Error(`O app está pronto, mas o navegador não abriu. Acesse ${target}`),
      );
    child.once("error", failure);
    child.once("exit", (code) => (code === 0 ? resolve() : failure()));
  });
}

async function worker() {
  await mkdir(directory, { recursive: true });
  const token = randomUUID();
  const setupKey = randomBytes(32).toString("hex");
  const children = [];
  let stopping = false,
    ready = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    for (const child of children.reverse()) {
      if (child.exitCode === null && child.signalCode === null) {
        if (process.platform === "win32")
          spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
          });
        else child.kill("SIGTERM");
      }
    }
    try {
      const own = JSON.parse(await readFile(stateFile, "utf8"));
      if (own.token === token) await unlink(stateFile);
    } catch {
      /* Already removed. */
    }
    server.close(() => process.exit(0));
  };
  const server = createServer((request, response) => {
    if (request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(403).end();
      return;
    }
    if (
      request.url !== "/status" &&
      !(request.url === "/stop" && request.method === "POST")
    ) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ token, root, ready, url }));
    if (request.url === "/stop") setTimeout(() => void stop(), 30);
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  await writeFile(
    stateFile,
    JSON.stringify({ token, controlPort: server.address().port }),
  );
  process.on("SIGINT", () => void stop());
  process.on("SIGTERM", () => void stop());
  const launch = (command, args, cwd, env, logName) => {
    const log = openSync(path.join(directory, logName), "a");
    const child = spawn(command, args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", log, log],
      env,
    });
    closeSync(log);
    children.push(child);
    child.on("exit", () => void stop());
    child.on("error", () => void stop());
    return child;
  };
  try {
    // Reserve checks prevent accidentally connecting this app to an unrelated API.
    for (const port of [apiPort, appPort]) {
      const probe = createServer();
      await new Promise((resolve, reject) => {
        probe.once("error", reject);
        probe.listen(port, "127.0.0.1", () => probe.close(resolve));
      });
    }
    launch(
      python,
      [
        "-m",
        "uvicorn",
        "gym_tracker.api:create_app",
        "--factory",
        "--host",
        "127.0.0.1",
        "--port",
        String(apiPort),
        "--no-access-log",
      ],
      path.join(root, "backend"),
      { ...gymEnvironment(), GYM_APP_SETUP_KEY: setupKey },
      "gym-api.log",
    );
    launch(
      process.execPath,
      [
        path.join(root, "node_modules/next/dist/bin/next"),
        "dev",
        "--hostname",
        "127.0.0.1",
        "--port",
        String(appPort),
      ],
      root,
      {
        ...process.env,
        GYM_MODE: "gym-app",
        GYM_API_URL: `http://127.0.0.1:${apiPort}`,
        GYM_APP_SETUP_KEY: setupKey,
      },
      "gym-app.log",
    );
    for (let attempt = 0; attempt < 120; attempt++) {
      if (stopping) return;
      try {
        const [api, app] = await Promise.all([
          fetch(`http://127.0.0.1:${apiPort}/health`, {
            signal: AbortSignal.timeout(2500),
          }),
          fetch(url, { signal: AbortSignal.timeout(10000) }),
        ]);
        if (api.ok && app.ok) {
          ready = true;
          return;
        }
      } catch {
        /* Wait for both directly owned children. */
      }
      await delay(500);
    }
    throw Error("O app não ficou pronto. Confira .planner/gym-app.log.");
  } catch (error) {
    console.error(error.message);
    await stop();
  }
}

const action = process.argv[2] || "open";
const cloudUrl = action === "worker" ? null : await activeGymCloudUrl(root);
if (cloudUrl && action === "open") {
  console.log(`Academia na nuvem: ${cloudUrl}`);
  await openBrowser(cloudUrl);
} else if (cloudUrl && action === "status")
  console.log(`Academia na nuvem: ${cloudUrl}`);
else if (action === "worker") await worker();
else if (action === "stop")
  console.log(
    (await control("stop")) ? "App encerrado." : "App já está parado.",
  );
else if (action === "status")
  console.log(
    (await control())?.ready
      ? `App disponível: ${url}`
      : "App parado ou iniciando.",
  );
else if (action === "open") {
  await mkdir(directory, { recursive: true });
  let state = await control();
  if (!state) {
    await databaseReady();
    const launcherLog = openSync(
      path.join(directory, "gym-app-launcher.log"),
      "a",
    );
    spawn(process.execPath, [fileURLToPath(import.meta.url), "worker"], {
      cwd: root,
      windowsHide: true,
      detached: true,
      stdio: ["ignore", launcherLog, launcherLog],
      env: process.env,
    }).unref();
    closeSync(launcherLog);
  }
  for (let attempt = 0; attempt < 150; attempt++) {
    state = await control();
    if (state?.ready) break;
    await delay(500);
  }
  if (!state?.ready)
    throw Error(
      "Não foi possível abrir o app. Confira .planner/gym-app.log e se o PostgreSQL está em execução.",
    );
  console.log(`App disponível: ${state.url}`);
  await openBrowser(state.url);
} else throw Error("Use open, stop ou status.");
