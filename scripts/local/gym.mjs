import path from "node:path";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { root, run } from "./common.mjs";

export function gymConfig(env = process.env, plannerRoot = root) {
  if (!env.GYM_TRACKER_PATH?.trim()) return null;
  const directory = path.resolve(plannerRoot, env.GYM_TRACKER_PATH);
  const port = Number(env.GYM_TRACKER_PORT || 8501);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error("GYM_TRACKER_PORT deve estar entre 1024 e 65535.");
  if (port === Number(env.PLANNER_PORT || 3000))
    throw new Error("Planner e Academia precisam usar portas diferentes.");
  return {
    directory,
    port,
    python: env.GYM_TRACKER_PYTHON
      ? path.resolve(plannerRoot, env.GYM_TRACKER_PYTHON)
      : path.join(
          directory,
          ".venv",
          process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
        ),
  };
}

export function gymEnvironment(env = process.env) {
  // Pydantic will load the Gym's own .env. Inherited Planner DATABASE_URL must
  // never win over that configuration, nor redirect the importer's writes.
  return Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !/^(DATABASE_URL|DATA_BACKEND|LEGACY_CSV_PATH|PARSER_VERSION|OPENAI_.*|LLM_.*|GYM_IMPORT_.*|GYM_BACKUP_.*|GYM_TRACKER_USER_ID)$/i.test(
          key,
        ),
    ),
  );
}

async function configuredGym() {
  const config = gymConfig();
  if (!config) return null;
  if (
    !existsSync(config.python) ||
    !existsSync(path.join(config.directory, "app.py"))
  )
    throw new Error(
      "Academia nao encontrada. Confira GYM_TRACKER_PATH e o ambiente Python.",
    );
  const { parse } = await import("dotenv");
  let env;
  try {
    env = parse(await readFile(path.join(config.directory, ".env")));
  } catch {
    throw new Error(
      "Crie o .env da Academia e configure DATABASE_URL antes de iniciar.",
    );
  }
  if (!env.DATABASE_URL?.trim())
    throw new Error(
      "Configure DATABASE_URL no .env da Academia. O banco padrao nao sera usado.",
    );
  return config;
}

export async function backupGym(directory) {
  const config = await configuredGym();
  if (!config) return null;
  try {
    return JSON.parse(
      await run(
        config.python,
        ["-B", "-m", "gym_tracker.backup", "--directory", directory],
        { cwd: config.directory, env: gymEnvironment(), capture: true },
      ),
    );
  } catch {
    throw new Error(
      "Backup da Academia falhou. Confira .env, GYM_BACKUP_CONTAINER e Docker; nenhum preparo sera aplicado.",
    );
  }
}
