import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { gymRuntimeConfig } from "./runtime-config.mjs";

const { database, origin, port } = gymRuntimeConfig(process.env);
const apiEnvironment = {
  ...process.env,
  DATABASE_URL: database.replace(/^postgres(ql)?:/, "postgresql+psycopg:"),
  GYM_APP_SETUP_KEY: "",
  GYM_TRACKER_USER_ID: "",
  OPENAI_API_KEY: "",
};
const python = "/opt/gym/.venv/bin/python";
const children = [];
let stopping = false;
const launch = (command, args, cwd, env) => {
  const child = spawn(command, args, { cwd, env, stdio: "inherit" });
  children.push(child);
  return child;
};
async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children)
    if (child.exitCode === null) child.kill("SIGTERM");
  await delay(2000);
  for (const child of children)
    if (child.exitCode === null) child.kill("SIGKILL");
  process.exit(code);
}
process.on("SIGTERM", () => void stop());
process.on("SIGINT", () => void stop());
const setup = launch(
  python,
  ["-m", "gym_tracker.app_setup"],
  "/opt/gym",
  apiEnvironment,
);
if ((await new Promise((resolve) => setup.once("exit", resolve))) !== 0) {
  console.error("Preparo da Academia falhou.");
  await stop(1);
}
const api = launch(
  python,
  [
    "-m",
    "uvicorn",
    "gym_tracker.api:create_app",
    "--factory",
    "--host",
    "127.0.0.1",
    "--port",
    "8001",
    "--no-access-log",
  ],
  "/opt/gym",
  apiEnvironment,
);
api.once("exit", () => void stop(1));
api.once("error", () => void stop(1));
let ready = false;
// A fractional CPU can take longer to import the API after waking from sleep.
const apiReadyDeadline = Date.now() + 120_000;
while (Date.now() < apiReadyDeadline && !stopping) {
  try {
    if (
      (
        await fetch("http://127.0.0.1:8001/health", {
          signal: AbortSignal.timeout(1000),
        })
      ).ok
    ) {
      ready = true;
      break;
    }
  } catch {
    /* Initial database connection. */
  }
  await delay(250);
}
if (!ready) {
  console.error("A API não ficou pronta.");
  await stop(1);
}
const webEnvironment = {
  ...process.env,
  PORT: String(port),
  HOSTNAME: "0.0.0.0",
  GYM_PUBLIC_MODE: "true",
  GYM_PUBLIC_ORIGIN: origin,
  GYM_API_URL: "http://127.0.0.1:8001",
  GYM_APP_SETUP_KEY: "",
};
delete webEnvironment.DATABASE_URL;
delete webEnvironment.GYM_DATABASE_URL;
const web = launch(
  process.execPath,
  ["/app/server.js"],
  "/app",
  webEnvironment,
);
web.once("exit", () => void stop(1));
web.once("error", () => void stop(1));
