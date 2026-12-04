import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gymEnvironment } from "./local/gym.mjs";
import { databaseReady } from "./local/common.mjs";
import { activeGymCloudUrl } from "./local/gym-cloud.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const directory = path.join(root, "backend");
if (await activeGymCloudUrl(root)) {
  console.log("A conta da Academia agora usa o banco da nuvem.");
  console.log(
    "Altere a senha no Perfil. Se não puder entrar, solicite a redefinição ao administrador.",
  );
  process.exit(0);
}
await databaseReady();
const python = path.join(
  directory,
  ".venv",
  process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
);
const child = spawn(
  python,
  ["-m", "gym_tracker.accounts", "--reset-password"],
  {
    cwd: directory,
    env: gymEnvironment(),
    stdio: "inherit",
  },
);
child.once("error", () => {
  console.error(
    "Não foi possível abrir a recuperação. Confira o ambiente Python da Academia.",
  );
  process.exitCode = 1;
});
child.once("exit", (code) => {
  process.exitCode = code ?? 1;
});
