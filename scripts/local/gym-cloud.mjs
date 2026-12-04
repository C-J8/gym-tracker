import path from "node:path";
import { readFile } from "node:fs/promises";

export async function activeGymCloudUrl(root) {
  let state;
  try {
    state = JSON.parse(
      await readFile(path.join(root, ".planner/gym-cloud.json"), "utf8"),
    );
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw Error(
      "Confira a configuração da Academia em .planner/gym-cloud.json.",
    );
  }
  if (!state.active) return null;
  const url = new URL(state.appUrl);
  if (
    !state.migrationVerified ||
    path.resolve(state.root) !== path.resolve(root) ||
    url.protocol !== "https:" ||
    !/^[a-z0-9-]+\.onrender\.com$/.test(url.hostname) ||
    url.pathname !== "/academia" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error(
      "A configuração da Academia na nuvem não corresponde a este projeto.",
    );
  return url.href;
}
