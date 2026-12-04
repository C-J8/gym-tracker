import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { config, parse } from "dotenv";
import { root, runtime, run, databaseReady } from "./local/common.mjs";
import { backupGym } from "./local/gym.mjs";
import { inspectGymSharing } from "./local/gym-sharing.mjs";
import { activeGymCloudUrl } from "./local/gym-cloud.mjs";

config({ path: path.join(root, ".env"), quiet: true });
const owner = createHash("sha256")
  .update(path.resolve(root).toLowerCase())
  .digest("hex")
  .slice(0, 12);
const containerName = `academia-mobile-${owner}`;
const image = "academia-mobile:pilot";
const port = 3002;
const target = `http://127.0.0.1:${port}`;
const stateFile = path.join(runtime, "gym-mobile.json");
const tailscale =
  process.platform === "win32"
    ? path.join(
        process.env.ProgramFiles || "C:/Program Files",
        "Tailscale/tailscale.exe",
      )
    : "tailscale";
const capture = { capture: true };

async function connection() {
  if (process.platform === "win32" && !existsSync(tailscale))
    throw Error("Instale o Tailscale no computador antes de continuar.");
  const state = JSON.parse(await run(tailscale, ["status", "--json"], capture));
  const hostname = state.Self?.DNSName?.replace(/\.$/, "");
  if (
    state.BackendState !== "Running" ||
    !state.Self?.Online ||
    !hostname?.endsWith(".ts.net")
  )
    throw Error("Entre no Tailscale do computador antes de continuar.");
  return `https://${hostname}`;
}

async function ownedContainer() {
  let inspected;
  try {
    inspected = JSON.parse(
      await run("docker", ["inspect", containerName], capture),
    )[0];
  } catch {
    return null;
  }
  if (
    inspected.Config.Labels?.["academia.workspace"] !== owner ||
    inspected.Mounts?.length
  )
    throw Error(
      "O nome do conteiner esta ocupado. Nenhum processo ou volume foi alterado.",
    );
  return inspected;
}

async function sharing(origin) {
  const state = JSON.parse(
    await run(tailscale, ["serve", "status", "--json"], capture),
  );
  return inspectGymSharing(state, origin, target);
}

async function savedAccess() {
  try {
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    return state.root === root && state.access === "public"
      ? "public"
      : "private";
  } catch {
    return "private";
  }
}

async function databaseConfiguration() {
  const gym = parse(await readFile(path.join(root, "backend/.env")));
  const url = new URL(
    (gym.DATABASE_URL || "").replace(/^postgresql\+psycopg:/, "postgresql:"),
  );
  const planner = parse(await readFile(path.join(root, ".env")));
  if (
    url.protocol !== "postgresql:" ||
    !["localhost", "127.0.0.1"].includes(url.hostname) ||
    Number(url.port || 5432) !== Number(planner.POSTGRES_PORT || 5434) ||
    url.search ||
    decodeURIComponent(url.pathname.slice(1)) ===
      (planner.POSTGRES_DB || "planejador")
  )
    throw Error(
      "Configure o PostgreSQL local exclusivo da Academia; o banco do Planner nao sera usado.",
    );
  const id = (
    await run("docker", ["compose", "ps", "-q", "db"], capture)
  ).trim();
  if (!id) throw Error("O PostgreSQL local nao esta pronto.");
  const db = JSON.parse(await run("docker", ["inspect", id], capture))[0];
  if (
    db.Config.Labels?.["com.docker.compose.service"] !== "db" ||
    db.Config.Labels?.["com.docker.compose.project"] !== "projeto-planejador"
  )
    throw Error("O servidor de banco nao corresponde a este projeto.");
  const networks = Object.keys(db.NetworkSettings.Networks || {});
  if (networks.length !== 1)
    throw Error("O banco precisa de uma rede Docker identificavel.");
  url.hostname = db.Name.replace(/^\//, "");
  url.port = "5432";
  return { network: networks[0], database: url.toString() };
}

async function verify() {
  for (let attempt = 0; attempt < 90; attempt++) {
    try {
      if (
        (
          await fetch(`${target}/api/academia/health`, {
            signal: AbortSignal.timeout(2000),
          })
        ).ok
      ) {
        for (const pathname of [
          "/semana",
          "/api/status",
          "/academia/administracao",
          "/api/academia/auth/setup",
        ]) {
          if ((await fetch(target + pathname)).status !== 404)
            throw Error(
              "A versao instalada nao restringe o acesso a Academia. Atualize antes de conectar o celular.",
            );
        }
        for (const endpoint of [
          "me",
          "workouts",
          "routines",
          "history",
          "catalog",
          "schedule/week/2000-01-03",
          "groups",
          "events",
          "records",
          "social/activity",
        ]) {
          if (
            (await fetch(`${target}/api/academia/${endpoint}`)).status !== 401
          )
            throw Error(
              "A versao instalada exige uma verificacao de autenticacao.",
            );
        }
        return;
      }
    } catch (error) {
      if (error.message.startsWith("A versao")) throw error;
    }
    await delay(500);
  }
  throw Error("A Academia ainda nao ficou pronta. Confira o Docker Desktop.");
}

async function removeOwned() {
  if (!(await ownedContainer())) return;
  await run("docker", ["stop", containerName], capture);
  if (!(await ownedContainer())) return;
  await run("docker", ["rm", containerName], capture);
}

async function start(update = false, requestedAccess) {
  const origin = await connection();
  const currentSharing = await sharing(origin);
  const access =
    requestedAccess ||
    (currentSharing.configured
      ? currentSharing.public
        ? "public"
        : "private"
      : await savedAccess());
  await databaseReady();
  let current = await ownedContainer();
  let backedUp = false;
  if (
    update ||
    !(await run("docker", ["image", "inspect", image], capture).then(
      () => true,
      () => false,
    ))
  ) {
    console.log("Preparando a versao de instalacao. Aguarde...");
    await run("docker", [
      "build",
      "-f",
      "deployment/gym/Dockerfile",
      "-t",
      image,
      ".",
    ]);
  }
  const environment = current?.Config.Env || [];
  if (
    current &&
    (update || !environment.includes(`GYM_PUBLIC_ORIGIN=${origin}`))
  ) {
    console.log("Fazendo backup da Academia antes da atualizacao...");
    await backupGym(
      path.join(root, "local_backups", "mobile", String(Date.now())),
    );
    backedUp = true;
    await removeOwned();
    current = null;
  }
  if (!current) {
    const db = await databaseConfiguration();
    if (!backedUp) {
      console.log("Protegendo o banco existente com um backup...");
      await backupGym(
        path.join(root, "local_backups", "mobile", String(Date.now())),
      );
    }
    await run(
      "docker",
      [
        "run",
        "-d",
        "--name",
        containerName,
        "--label",
        `academia.workspace=${owner}`,
        "--restart",
        "unless-stopped",
        "--network",
        db.network,
        "-p",
        `127.0.0.1:${port}:3000`,
        "-e",
        "GYM_DATABASE_URL",
        "-e",
        "GYM_PUBLIC_ORIGIN",
        image,
      ],
      {
        ...capture,
        env: {
          ...process.env,
          GYM_DATABASE_URL: db.database,
          GYM_PUBLIC_ORIGIN: origin,
        },
      },
    );
  } else if (!current.State.Running) {
    await run("docker", ["start", containerName], capture);
  }
  await verify();
  console.log(
    access === "public"
      ? "Ativando o endereco publico HTTPS..."
      : "Ativando o endereco privado HTTPS...",
  );
  await run(tailscale, [
    access === "public" ? "funnel" : "serve",
    "--bg",
    "--https=443",
    "--yes",
    target,
  ]);
  const enabled = await sharing(origin);
  if (!enabled.configured || enabled.public !== (access === "public"))
    throw Error("O Tailscale ainda nao confirmou o modo de acesso solicitado.");
  await mkdir(runtime, { recursive: true });
  await writeFile(
    stateFile,
    JSON.stringify({ root, containerName, origin, port, access }, null, 2),
  );
  console.log(
    access === "public"
      ? "Acesso publico: o celular nao precisa do Tailscale. Login da Academia obrigatorio."
      : "Acesso privado: mantenha o Tailscale conectado tambem no celular.",
  );
  console.log(`Abra no Chrome do Android: ${origin}/academia`);
  console.log(
    "Entre na sua conta e use Perfil > Instalar app, ou o menu do Chrome.",
  );
  console.log(
    "Para sincronizar, mantenha Docker e Tailscale ligados e reabra o app no celular.",
  );
}

try {
  const action = process.argv[2] || "open";
  const cloudUrl = await activeGymCloudUrl(root);
  if (cloudUrl && ["open", "status", "check"].includes(action)) {
    if (action === "check") {
      const health = await fetch(new URL("/api/academia/health", cloudUrl), {
        signal: AbortSignal.timeout(120_000),
      });
      if (!health.ok) throw Error("A Academia na nuvem ainda não respondeu.");
    }
    console.log(`Academia na nuvem: ${cloudUrl}`);
    console.log(
      "Abra esse endereço no celular. Docker e Tailscale não são necessários para usar o app na nuvem.",
    );
  } else if (["open", "update"].includes(action))
    await start(action === "update");
  else if (["public", "private"].includes(action)) await start(false, action);
  else if (action === "check") {
    const origin = await connection();
    const entry = await sharing(origin);
    const current = await ownedContainer();
    if (
      !current?.State.Running ||
      !current.Config.Env.includes(`GYM_PUBLIC_ORIGIN=${origin}`)
    )
      throw Error("Abra Sincronizar celular.cmd para preparar o servico.");
    await verify();
    console.log(
      JSON.stringify({
        url: `${origin}/academia`,
        access: entry.public ? "public" : "private",
        protectedApi: true,
        plannerBlocked: true,
        legacySetupDisabled: true,
        registrationAvailable:
          (
            await fetch(`${target}/api/academia/auth/register`, {
              method: "POST",
              headers: { Origin: origin, "Content-Type": "application/json" },
              body: "{}",
            })
          ).status === 422,
      }),
    );
  } else if (action === "status") {
    const origin = await connection();
    const current = await ownedContainer();
    const entry = await sharing(origin);
    console.log(
      entry.public
        ? "Acesso publico, sem Tailscale no celular."
        : "Acesso privado pela rede Tailscale.",
    );
    console.log(
      current?.State.Running
        ? `Academia: ${origin}/academia`
        : "Academia para celular parada. Abra Sincronizar celular.cmd.",
    );
    await run(tailscale, ["serve", "status"]);
  } else if (action === "stop") {
    const origin = await connection();
    const entry = await sharing(origin);
    if (entry.public)
      await run(tailscale, ["funnel", "--https=443", "off"], capture);
    if ((await sharing(origin)).configured)
      await run(tailscale, ["serve", "--https=443", "off"], capture);
    if (await ownedContainer())
      await run("docker", ["stop", containerName], capture);
    console.log("Sincronizacao parada. Banco e registros preservados.");
  } else
    throw Error("Use open, update, status, check, stop, public ou private.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
