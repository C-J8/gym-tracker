import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const build = spawn(
  process.execPath,
  [
    fileURLToPath(
      new URL("../node_modules/next/dist/bin/next", import.meta.url),
    ),
    "build",
  ],
  {
    env: { ...process.env, NEXT_PUBLIC_GYM_VERSION: randomUUID() },
    stdio: "inherit",
    windowsHide: true,
  },
);
build.once("error", () => process.exit(1));
build.once("exit", (code) => process.exit(code ?? 1));
