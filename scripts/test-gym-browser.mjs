import { spawn, spawnSync } from "node:child_process";
import { openSync, closeSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { gymEnvironment } from "./local/gym.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const gym = path.join(root, "backend");
const directory = path.join(
  root,
  "local_backups",
  "app-qa",
  String(Date.now()),
);
await mkdir(directory, { recursive: true });
const python = path.join(
  gym,
  ".venv",
  process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
);
const database = path.join(directory, "gym-browser-test.sqlite");
const children = [];
const start = (command, args, cwd, env, logName) => {
  const log = openSync(path.join(directory, logName), "a");
  const child = spawn(command, args, {
    cwd,
    env,
    windowsHide: true,
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  children.push(child);
  return child;
};
const freePort = async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
};
const apiPort = await freePort(),
  appPort = await freePort();
const renderFree = process.argv.includes("--render-free");
const production = process.argv.includes("--production") || renderFree;
let containerName;
let containerStartedAt;
let startupSeconds;
let socket;
let workerRegistration;
try {
  if (production) {
    const compose = spawnSync(
      "docker",
      ["compose", "-f", "compose.test.yaml", "up", "-d", "--wait"],
      { cwd: root, windowsHide: true, encoding: "utf8" },
    );
    if (compose.status !== 0)
      throw Error("Disposable PostgreSQL did not start");
    const databaseName = `gym_browser_${Date.now()}_test`;
    const created = spawnSync(
      "docker",
      [
        "exec",
        "planner-tests-db-test-1",
        "createdb",
        "-U",
        "planner_test",
        databaseName,
      ],
      { windowsHide: true, encoding: "utf8" },
    );
    if (created.status !== 0)
      throw Error("Could not create disposable browser database");
    const testUrl = `postgresql+psycopg://planner_test:planner_test_local@127.0.0.1:5435/${databaseName}`;
    const fixture = start(
      python,
      ["tests/production_fixture.py"],
      gym,
      {
        ...gymEnvironment(),
        DATABASE_URL: testUrl,
        GYM_TRACKER_TEST_DATABASE_URL: testUrl,
      },
      "fixture.log",
    );
    if ((await new Promise((resolve) => fixture.once("exit", resolve))) !== 0)
      throw Error(
        "Production fixture failed: " +
          (await readFile(path.join(directory, "fixture.log"), "utf8")),
      );
    containerName = `gym-browser-production-${Date.now()}`;
    containerStartedAt = Date.now();
    start(
      "docker",
      [
        "run",
        "--rm",
        "--name",
        containerName,
        ...(renderFree
          ? ["--memory", "512m", "--memory-swap", "512m", "--cpus", "0.1"]
          : []),
        "--network",
        "planner-tests_default",
        "-p",
        `127.0.0.1:${appPort}:3000`,
        "-e",
        `GYM_DATABASE_URL=postgresql://planner_test:planner_test_local@db-test:5432/${databaseName}`,
        "-e",
        `${renderFree ? "RENDER_EXTERNAL_URL" : "GYM_PUBLIC_ORIGIN"}=http://127.0.0.1:${appPort}`,
        "-e",
        "GYM_ALLOW_LOCAL_HTTP=true",
        ...(renderFree
          ? [
              "-e",
              "NODE_OPTIONS=--max-old-space-size=192",
              "-e",
              "OPENBLAS_NUM_THREADS=1",
              "-e",
              "OMP_NUM_THREADS=1",
              "-e",
              "MALLOC_ARENA_MAX=2",
            ]
          : []),
        process.env.GYM_TEST_IMAGE || "academia-mobile:separated",
      ],
      root,
      process.env,
      "production.log",
    );
  } else {
    const fixture = start(
      python,
      ["tests/browser_fixture.py", database],
      gym,
      gymEnvironment(),
      "fixture.log",
    );
    const code = await new Promise((resolve) => fixture.once("exit", resolve));
    if (code !== 0)
      throw Error(
        "Browser fixture failed: " +
          (await readFile(path.join(directory, "fixture.log"), "utf8")),
      );
    start(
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
      gym,
      {
        ...gymEnvironment(),
        DATABASE_URL: `sqlite:///${database.replaceAll("\\", "/")}`,
        GYM_APP_SETUP_KEY: "",
        GYM_TRACKER_USER_ID: "",
      },
      "api.log",
    );
    start(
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
        GYM_MODE: "gym-test",
        NEXT_PUBLIC_GYM_PWA_TEST: "true",
        GYM_API_URL: `http://127.0.0.1:${apiPort}`,
        GYM_APP_SETUP_KEY: "",
      },
      "next.log",
    );
  }
  const base = `http://127.0.0.1:${appPort}`;
  let ready = false;
  for (let i = 0; i < (renderFree ? 240 : 90); i++) {
    try {
      if (
        (await fetch(base + "/academia", { signal: AbortSignal.timeout(5000) }))
          .ok &&
        (
          await fetch(
            production
              ? base + "/api/academia/health"
              : `http://127.0.0.1:${apiPort}/health`,
          )
        ).ok
      ) {
        ready = true;
        if (containerStartedAt)
          startupSeconds = (Date.now() - containerStartedAt) / 1000;
        break;
      }
    } catch {
      /* Starting. */
    }
    await delay(500);
  }
  if (!ready)
    throw Error(
      "Test server did not become ready: " +
        (await readFile(
          path.join(directory, production ? "production.log" : "next.log"),
          "utf8",
        )),
    );
  if (production) {
    for (const route of [
      "/semana",
      "/dia",
      "/api/status",
      "/api/health",
      "/academia/administracao",
      "/api/academia/docs",
    ]) {
      if ((await fetch(base + route)).status !== 404)
        throw Error(`Hosted instance exposed ${route}`);
    }
    const home = await fetch(base, { redirect: "manual" });
    if (
      home.status !== 307 ||
      !home.headers.get("location")?.endsWith("/academia")
    )
      throw Error("Hosted root did not redirect to Academia");
  }
  const browser = start(
    process.env.GYM_TEST_BROWSER ||
      (process.platform === "win32"
        ? "C:/Program Files/Google/Chrome/Application/chrome.exe"
        : "/usr/bin/google-chrome"),
    [
      "--headless=new",
      "--disable-gpu",
      "--disable-extensions",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--remote-debugging-port=0",
      `--user-data-dir=${path.join(directory, "chrome")}`,
      "about:blank",
    ],
    root,
    process.env,
    "chrome.log",
  );
  let browserPort;
  for (let i = 0; i < 60; i++) {
    try {
      browserPort = Number(
        (
          await readFile(
            path.join(directory, "chrome/DevToolsActivePort"),
            "utf8",
          )
        ).split("\n")[0],
      );
      break;
    } catch {
      await delay(200);
    }
  }
  if (!browserPort || browser.exitCode !== null)
    throw Error("Chrome did not start");
  const version = await (
    await fetch(`http://127.0.0.1:${browserPort}/json/version`, {
      signal: AbortSignal.timeout(5000),
    })
  ).json();
  socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error("Chrome connection timed out")),
      10000,
    );
    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    socket.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        reject(Error("Chrome connection failed"));
      },
      { once: true },
    );
  });
  let serial = 0;
  const pending = new Map(),
    errors = [];
  const disconnected = () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(Error("Chrome disconnected during the test"));
    }
    pending.clear();
  };
  socket.addEventListener("close", disconnected);
  browser.once("exit", disconnected);
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.method === "ServiceWorker.workerRegistrationUpdated") {
      const registration = message.params.registrations.find(
        (item) => item.scopeURL.endsWith("/academia") && !item.isDeleted,
      );
      if (registration) workerRegistration = registration.registrationId;
    }
    if (message.id) {
      const request = pending.get(message.id);
      if (request) {
        clearTimeout(request.timer);
        pending.delete(message.id);
        if (message.error) request.reject(Error(message.error.message));
        else request.resolve(message.result);
      }
    }
    if (message.method === "Runtime.exceptionThrown")
      errors.push(
        message.params.exceptionDetails.exception?.description ||
          message.params.exceptionDetails.text,
      );
    if (message.method === "Page.javascriptDialogOpening")
      call(
        "Page.handleJavaScriptDialog",
        { accept: true },
        message.sessionId,
      ).catch(() => {});
  });
  const call = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error(`Chrome command timed out: ${method}`));
      }, 60000);
      pending.set(id, { resolve, reject, timer });
      socket.send(
        JSON.stringify({
          id,
          method,
          params,
          ...(sessionId ? { sessionId } : {}),
        }),
      );
    });
  const { targetId } = await call("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId } = await call("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const command = (method, params = {}) => call(method, params, sessionId);
  let mockedVersion = null;
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (
      message.sessionId === sessionId &&
      message.method === "Fetch.requestPaused"
    )
      void command("Fetch.fulfillRequest", {
        requestId: message.params.requestId,
        responseCode: mockedVersion ? 200 : 502,
        responseHeaders: [{ name: "Content-Type", value: "application/json" }],
        body: mockedVersion
          ? Buffer.from(JSON.stringify({ version: mockedVersion })).toString(
              "base64",
            )
          : "",
      }).catch((error) => errors.push(error.message));
  });
  const gatewayDown = () =>
    command("Fetch.enable", {
      patterns: [{ urlPattern: `${base}/api/academia/*` }],
    });
  await command("Page.enable");
  await command("Runtime.enable");
  await command("Network.enable");
  await command("Emulation.setDeviceMetricsOverride", {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const evaluate = async (expression) => {
    const result = await command("Runtime.evaluate", {
      expression: expression.includes("await qa.")
        ? `(async()=>{${expression}})()`
        : expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      const snapshot = await command("Runtime.evaluate", {
        expression: "document.querySelector('main')?.innerText",
        returnByValue: true,
      });
      throw Error(
        (result.exceptionDetails.exception?.description ||
          "Evaluation failed") +
          "\n" +
          snapshot.result.value,
      );
    }
    return result.result.value;
  };
  const waitFor = async (expression) => {
    for (let i = 0; i < 150; i++) {
      if (await evaluate(`!!(${expression})`)) return;
      await delay(100);
    }
    throw Error(
      "Timed out: " +
        expression +
        "\n" +
        (await evaluate("document.querySelector('main')?.innerText")),
    );
  };
  const installHelpers = async () =>
    evaluate(`globalThis.qa={
    q:s=>document.querySelector(s),
    click:async text=>{const b=[...document.querySelectorAll('button')].find(x=>{const c=x.cloneNode(true);c.querySelectorAll('[aria-hidden]').forEach(e=>e.remove());return c.textContent.trim()===text;});if(!b)throw Error('Missing button '+text);b.click();await new Promise(requestAnimationFrame);},
    field:(selector,value)=>{const e=typeof selector==='string'?document.querySelector(selector):selector;if(!e)throw Error('Missing field '+selector);const proto=e.tagName==='SELECT'?HTMLSelectElement.prototype:e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(e,value);e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));},
    must:(condition,message)=>{if(!condition)throw Error(message);}
  };true`);
  await gatewayDown();
  await command("Page.navigate", { url: base + "/academia" });
  await waitFor(
    "document.querySelector('[role=alert]')?.textContent.includes('servidor de treinos')",
  );
  await waitFor("document.querySelector('input[name=login]')");
  await installHelpers();
  await evaluate(
    `qa.must(!document.querySelector('main').textContent.includes('JSON'),'Empty gateway response shows a connection message')`,
  );
  await command("Fetch.disable");
  await evaluate(`await qa.click('Tentar novamente')`);
  await waitFor(
    "document.querySelector('input[name=login]')&&!document.querySelector('[role=alert]')",
  );
  await evaluate(
    `qa.field('[name=login]','teste');qa.field('[name=password]','senha apenas para teste');await qa.click('Entrar')`,
  );
  await waitFor("document.querySelector('.gym-bottom-nav')");
  await evaluate(`await qa.click('Treino');await qa.click('+ Criar treino')`);
  await waitFor("document.querySelector('.gym-fieldset:not(:disabled)')");
  await evaluate(
    `(()=>{const choices=[...document.querySelectorAll('.gym-fieldset > label select option')].filter(option=>option.textContent.includes('Tríceps unilateral'));qa.must(choices.length===1&&choices[0].textContent==='Tríceps unilateral · Cabo/polia','One cable/pulley triceps catalog choice');})()`,
  );
  await evaluate(
    `(()=>{const choices=[...document.querySelectorAll('.gym-fieldset > label select option')].filter(option=>option.textContent==='Bíceps máquina · Máquina');qa.must(choices.length===1,'Old and new machine curl names share a choice');})()`,
  );
  await evaluate(
    `(()=>{const groups=[...document.querySelectorAll('.gym-fieldset > label select optgroup')];qa.must(!groups.some(group=>group.label==='Ombro'),'Shoulders use a single group');const shoulders=groups.find(group=>group.label==='Ombros');qa.must(shoulders,'Shoulder group');const choices=[...shoulders.querySelectorAll('option')].map(option=>option.textContent);for(const equipment of ['Máquina','Halter'])qa.must(choices.includes('Desenvolvimento · '+equipment),'Shoulder press with '+equipment+' is available');})()`,
  );
  await evaluate(
    `qa.field('.gym-fieldset > label input','Ficha real QA');qa.field('.gym-fieldset textarea','Teste de persistência');`,
  );
  async function addExercise(name, equipment) {
    await evaluate(
      `(()=>{const select=document.querySelector('.gym-fieldset > label select');const option=[...select.options].find(x=>x.textContent==='${name} · ${equipment}');qa.must(option,'Catalog option');qa.field('.gym-fieldset > label select',option.value);})()`,
    );
    await evaluate(`await qa.click('+ Adicionar exercício')`);
    await delay(50);
  }
  await addExercise("Supino inclinado", "Máquina com anilha");
  await evaluate(
    `qa.field(document.querySelector('.gym-builder-exercise .gym-set-fields input'),'20')`,
  );
  await addExercise("Prancha", "Peso corporal");
  await evaluate(
    `document.querySelectorAll('.gym-builder-exercise')[1].querySelectorAll('.gym-remove')[2].click()`,
  );
  await evaluate(
    `document.querySelectorAll('.gym-builder-exercise')[1].querySelectorAll('.gym-remove')[1].click()`,
  );
  await addExercise("Esteira", "Máquina");
  await evaluate(
    `(()=>{const c=document.querySelectorAll('.gym-builder-exercise')[2];const fields=c.querySelectorAll('.gym-set-fields input');qa.field('.gym-builder-exercise:nth-of-type(3) .gym-set-fields label:first-child input','25');qa.field('.gym-builder-exercise:nth-of-type(3) .gym-set-fields label:nth-child(2) input','2.5');})()`,
  );
  await evaluate(`await qa.click('Salvar treino')`);
  await waitFor(
    "document.querySelector('h1')?.textContent==='Escolha o treino'",
  );
  const originalRoutine = await evaluate(
    `(async()=>{const rows=await(await fetch('/api/academia/routines')).json();return rows.find(row=>row.content.name==='Ficha real QA');})()`,
  );
  await evaluate(
    `qa.must(document.querySelector('main').textContent.includes('Ficha real QA'),'Routine persisted');await qa.click('Duplicar')`,
  );
  await waitFor(
    "document.querySelector('h1')?.textContent==='Duplicar treino'",
  );
  await evaluate(
    `qa.must(document.querySelector('.gym-fieldset > label input').value==='Ficha real QA (cópia)','Duplicate is prefilled');qa.must(document.querySelectorAll('.gym-builder-exercise').length===3,'Duplicate preserves ordered mixed exercises');qa.field('.gym-fieldset > label input','Ficha duplicada QA');qa.field('.gym-builder-exercise .gym-set-fields input','24')`,
  );
  await command("Network.setBlockedURLs", {
    urls: ["*api/academia/routines/*"],
  });
  await evaluate(`await qa.click('Salvar treino')`);
  await waitFor("document.querySelector('[role=alert]')");
  await command("Page.reload");
  await waitFor(
    "!globalThis.qa&&document.querySelector('.gym-fieldset > label input')?.value==='Ficha duplicada QA'",
  );
  await installHelpers();
  await evaluate(
    `qa.must(document.querySelector('.gym-builder-exercise .gym-set-fields input').value==='24','Duplicate draft survives a failed save and reload')`,
  );
  await command("Network.setBlockedURLs", { urls: [] });
  await evaluate(`await qa.click('Salvar treino')`);
  await waitFor(
    "document.querySelector('h1')?.textContent==='Escolha o treino'",
  );
  await evaluate(
    `(async()=>{const rows=await(await fetch('/api/academia/routines')).json();const original=rows.find(row=>row.id==='${originalRoutine.id}');const copy=rows.find(row=>row.content.name==='Ficha duplicada QA');qa.must(JSON.stringify(original)===${JSON.stringify(JSON.stringify(originalRoutine))},'Duplicating never changes the source');qa.must(copy&&copy.id!==original.id&&copy.revision===1&&Number(copy.content.exercises[0].sets[0].weight_kg)===24,'Copy is an independent routine');await qa.click('Agenda');})()`,
  );
  await waitFor("document.querySelectorAll('.gym-week-days > li').length===7");
  const agenda = await evaluate(`(async()=>{
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const dates=[...document.querySelectorAll('.gym-week-days time')].map(node=>node.dateTime);
    const others=dates.filter(day=>day!==today);
    const next=new Date(dates[0]+'T12:00:00Z');next.setUTCDate(next.getUTCDate()+7);
    const routine=(await(await fetch('/api/academia/routines')).json()).find(row=>row.content.name==='Ficha real QA');
    return {today,start:dates[0],rest:others[0],cardio:others[1],next:next.toISOString().slice(0,10),routine:routine.id};
  })()`);
  const beforePlanScroll = await evaluate(
    `(()=>{const button=[...document.querySelectorAll('button')].find(node=>node.textContent.trim()==='Planejar dia');button.scrollIntoView({block:'center',behavior:'instant'});return window.scrollY;})()`,
  );
  await evaluate(`await qa.click('Planejar dia')`);
  await waitFor("document.querySelector('[name=planned_routine]')");
  await evaluate(
    `qa.must(${beforePlanScroll}>100&&Math.abs(window.scrollY-${beforePlanScroll})<4,'Planning opens at the selected day without scrolling to the top')`,
  );
  await evaluate(`await qa.click('Voltar ao dia')`);
  await waitFor("!document.querySelector('[name=planned_routine]')");
  await evaluate(
    `qa.must(Math.abs(window.scrollY-${beforePlanScroll})<4,'Returning to the day preserves scroll');await qa.click('Planejar dia')`,
  );
  await waitFor("document.querySelector('[name=planned_routine]')");
  await evaluate(
    `qa.field('[name=planned_routine]','${agenda.routine}');qa.field('[name=plan_notes]','Planejado pela agenda');await qa.click('Salvar planejamento')`,
  );
  await waitFor(
    "document.querySelector('.gym-notice')?.textContent.includes('Planejamento salvo')",
  );
  await evaluate(
    `document.querySelector('time[datetime="${agenda.rest}"]').closest('button').click()`,
  );
  await evaluate(`await qa.click('Planejar dia')`);
  await waitFor("document.querySelector('[name=plan_kind]')");
  await evaluate(`qa.field('[name=plan_kind]','rest')`);
  await evaluate(`await qa.click('Salvar planejamento')`);
  await waitFor("!document.querySelector('[name=plan_kind]')");
  await evaluate(
    `document.querySelector('time[datetime="${agenda.cardio}"]').closest('button').click()`,
  );
  await evaluate(`await qa.click('Planejar dia')`);
  await waitFor("document.querySelector('[name=plan_kind]')");
  await evaluate(`qa.field('[name=plan_kind]','cardio')`);
  await evaluate(`await qa.click('Salvar planejamento')`);
  await waitFor(
    "document.querySelector('[aria-label=\"Resumo da semana\"] h2')?.textContent==='0 de 2 treinos concluídos'&&!document.querySelector('[name=plan_kind]')",
  );
  await evaluate(`await qa.click('Editar ou reagendar')`);
  await waitFor("document.querySelector('[name=planned_day]')");
  await evaluate(
    `qa.field('[name=planned_day]','${agenda.rest}');await qa.click('Salvar planejamento')`,
  );
  await waitFor(
    "document.querySelector('[role=alert]')?.textContent.includes('Já existe')",
  );
  await evaluate(
    `qa.field('[name=planned_day]','${agenda.next}');await qa.click('Salvar planejamento')`,
  );
  await waitFor(
    "document.querySelector('[aria-label=\"Resumo da semana\"] h2')?.textContent==='0 de 1 treino concluído'&&!document.querySelector('[name=planned_day]')",
  );
  await evaluate(
    `qa.must(document.querySelector('.gym-agenda-day time[datetime="${agenda.next}"]')?.closest('li').textContent.includes('Cardio'),'Cardio is moved to another week');await qa.click('Ir para hoje')`,
  );
  await waitFor(`document.querySelector('time[datetime="${agenda.today}"]')`);
  const agendaScreenshot = await command("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
  });
  await writeFile(
    path.join(directory, "weekly-agenda.png"),
    Buffer.from(agendaScreenshot.data, "base64"),
  );
  await evaluate(
    `qa.must(document.querySelector('[aria-label="Resumo da semana"] h2').textContent==='0 de 1 treino concluído','Rest is excluded and reserving a day never creates a workout');await qa.click('Iniciar treino de hoje')`,
  );
  await waitFor("document.querySelector('h1')?.textContent==='Ficha real QA'");
  await evaluate(`await qa.click('Agenda');await qa.click('Copiar semana')`);
  await waitFor("document.querySelector('[name=copy_day_0]')?.value==='skip'");
  const copyOtherSelector = await evaluate(
    `[...document.querySelectorAll('select[name^=copy_day_]')].find(select=>select.name!=='copy_day_0').name`,
  );
  await evaluate(`qa.field('[name=${copyOtherSelector}]','skip')`);
  await evaluate(`qa.field('[name=copy_day_0]','replace')`);
  await evaluate(
    `qa.must(document.querySelector('.gym-week-copy').textContent.includes('1 dia será copiado'),'Preview respects selected days and explicit replacement')`,
  );
  const weekScreenshot = await command("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
  });
  await writeFile(
    path.join(directory, "copy-week.png"),
    Buffer.from(weekScreenshot.data, "base64"),
  );
  await evaluate(`await qa.click('Confirmar cópia')`);
  await waitFor(
    "document.querySelector('.gym-notice')?.textContent.includes('Semana copiada: 1')",
  );
  await evaluate(
    `(async()=>{const source=await(await fetch('/api/academia/schedule/week/${agenda.start}')).json();const target=await(await fetch('/api/academia/schedule/week/${agenda.next}')).json();const src=source.days.find(day=>day.day==='${agenda.start}');const dest=target.days.find(day=>day.day==='${agenda.next}');qa.must(src&&dest&&src.id!==dest.id&&src.kind===dest.kind&&src.notes===dest.notes,'Copy maps matching weekdays and notes');qa.must(target.workouts.length===0,'Planning copies never create completed workouts');document.querySelector('[aria-label="Semana anterior"]').click();})()`,
  );
  await waitFor(`document.querySelector('time[datetime="${agenda.today}"]')`);
  await evaluate(`await qa.click('Copiar semana')`);
  await waitFor("document.querySelector('[name=copy_destination]')");
  const retryWeek = await evaluate(
    `(()=>{const date=new Date('${agenda.next}T12:00:00Z');date.setUTCDate(date.getUTCDate()+7);return date.toISOString().slice(0,10);})()`,
  );
  await evaluate(`qa.field('[name=copy_destination]','${retryWeek}')`);
  await waitFor("document.querySelector('[name=copy_day_0]')?.value==='copy'");
  await command("Network.setBlockedURLs", {
    urls: ["*api/academia/schedule/copy-week"],
  });
  await evaluate(`await qa.click('Confirmar cópia')`);
  await waitFor(
    "document.querySelector('[role=alert]')&&document.querySelector('main').textContent.includes('Cópia aguardando confirmação')",
  );
  await command("Page.reload");
  await waitFor(
    "!globalThis.qa&&document.querySelector('main')?.textContent.includes('Cópia aguardando confirmação')",
  );
  await installHelpers();
  await command("Network.setBlockedURLs", { urls: [] });
  const retriedDay = await evaluate(
    `(async()=>{const me=await(await fetch('/api/academia/me')).json();const body=JSON.parse(localStorage.getItem('gym:week-copy:v1:'+me.id+':${agenda.start}'));qa.must(body&&body.destination_week==='${retryWeek}','Pending copy keeps its operation identity after reload');const response=await fetch('/api/academia/schedule/copy-week',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});qa.must(response.ok,'Simulate a committed copy whose reply was lost');const receipt=await response.json();const day=receipt.days[0];qa.must((await fetch('/api/academia/schedule/'+day.id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({day:day.day,kind:day.kind,routine_id:day.routine_id,notes:'Alterado depois da primeira copia',revision:day.revision})})).ok,'Simulate a later edit on another device');return {id:day.id,revision:day.revision+1};})()`,
  );
  await evaluate(`await qa.click('Confirmar cópia pendente')`);
  await waitFor(
    "document.querySelector('.gym-notice')?.textContent.includes('Semana copiada:')",
  );
  await evaluate(
    `(async()=>{const day=await(await fetch('/api/academia/schedule/${retriedDay.id}')).json();qa.must(day.revision===${retriedDay.revision}&&day.notes==='Alterado depois da primeira copia','Retry never overwrites newer planning');const me=await(await fetch('/api/academia/me')).json();qa.must(!localStorage.getItem('gym:week-copy:v1:'+me.id+':${agenda.start}'),'Confirmed copy clears only its pending request');})()`,
  );
  await evaluate(`await qa.click('Início');await qa.click('Retomar treino')`);
  await waitFor("document.querySelector('h1')?.textContent==='Ficha real QA'");
  await waitFor(
    "document.querySelector('.gym-set-fields input:not(:disabled)')",
  );
  await evaluate(
    `qa.field('.gym-set:nth-child(2) label:nth-child(1) input','31');`,
  );
  await evaluate(`document.querySelectorAll('.gym-done input')[1].click()`);
  await waitFor("document.querySelector('.gym-sync.saved')");
  const identity = await evaluate(
    `(async()=>{const list=await (await fetch('/api/academia/workouts')).json();const w=list.find(x=>x.name==='Ficha real QA');qa.must(w.sets.length===1&&w.sets[0].number===2,'Second set identity');return {id:w.id,revision:w.revision};})()`,
  );
  await command("Network.setBlockedURLs", {
    urls: ["*api/academia/workouts/*"],
  });
  await evaluate(
    `qa.field('.gym-set:nth-child(2) label:nth-child(1) input','32')`,
  );
  await waitFor("document.querySelector('.gym-sync.error')");
  await command("Page.reload");
  await waitFor(
    "!globalThis.qa && document.readyState==='complete' && document.querySelector('.gym-done input:checked')",
  );
  await installHelpers();
  await evaluate(
    `qa.must(document.querySelector('.gym-set:nth-child(2) label:nth-child(1) input').value==='32','Pending load survives refresh')`,
  );
  await command("Network.setBlockedURLs", { urls: [] });
  await evaluate(`window.dispatchEvent(new Event('online'))`);
  await waitFor("document.querySelector('.gym-sync.saved')");
  await evaluate(`qa.field('[aria-label="Exercício em andamento"]','1')`);
  await evaluate(
    `qa.must(document.querySelector('.gym-set-fields label').textContent.includes('Segundos'),'Plank seconds');document.querySelector('.gym-done input').click()`,
  );
  await evaluate(`qa.field('[aria-label="Exercício em andamento"]','2')`);
  await evaluate(
    `qa.field('.gym-set-fields label:first-child input','30.5');qa.field('.gym-set-fields label:nth-child(2) input','3')`,
  );
  await evaluate(`document.querySelector('.gym-done input').click()`);
  await waitFor("document.querySelector('.gym-sync.saved')");
  const screenshot = await command("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
  });
  await writeFile(
    path.join(directory, "session.png"),
    Buffer.from(screenshot.data, "base64"),
  );
  await evaluate(`await qa.click('Concluir treino')`);
  await waitFor(
    "document.querySelector('.gym-notice')?.textContent.includes('concluído')",
  );
  await evaluate(
    `qa.must(document.querySelector('main').textContent.includes('32 kg × 10'),'Strength saved');qa.must(document.querySelector('main').textContent.includes('30 min 30 s · 3 km'),'Cardio saved');qa.must(document.querySelector('main').textContent.includes('60 s')||document.querySelector('main').textContent.includes('1 min'),'Plank saved')`,
  );
  await evaluate(`await qa.click('Compartilhar no grupo')`);
  await waitFor(
    "document.querySelector('main')?.textContent.includes('Entre em um grupo')",
  );
  await evaluate(`await qa.click('Meus grupos')`);
  await waitFor("document.querySelector('h1')?.textContent==='Meus grupos'");
  await evaluate(`await qa.click('Criar grupo')`);
  await waitFor("document.querySelector('[name=group_name]')");
  await evaluate(
    `qa.field('[name=group_name]','Turma QA');qa.field('[name=group_description]','Nosso grupo de treino');await qa.click('Criar meu grupo')`,
  );
  await waitFor(
    "document.querySelector('[aria-label=\"Consistência do grupo\"]')",
  );
  await evaluate(`await qa.click('Gerar convite')`);
  await waitFor("document.querySelector('[aria-label=\"Código de convite\"]')");
  const group = await evaluate(
    `(async()=>{const groups=await(await fetch('/api/academia/groups')).json();return {id:groups.find(group=>group.name==='Turma QA').id,code:document.querySelector('[aria-label="Código de convite"]').value,link:document.querySelector('[aria-label="Link de convite"]').value};})()`,
  );
  await evaluate(`await qa.click('Compartilhar treino')`);
  await waitFor("document.querySelector('[name=checkin_workout]')");
  await evaluate(
    `qa.field('[name=checkin_workout]','${identity.id}');qa.field('[name=checkin_note]','Treino feito com a turma!')`,
  );
  await evaluate(
    `qa.must(document.querySelector('[aria-label="Prévia do check-in"]').textContent.includes('Ficha real QA')&&!document.querySelector('[aria-label="Prévia do check-in"]').textContent.includes('32 kg'),'Check-in preview keeps loads private');await qa.click('Publicar check-in')`,
  );
  await waitFor("document.querySelectorAll('.gym-checkin').length===1");
  await evaluate(
    `qa.must(document.querySelector('[aria-label="Consistência do grupo"]').textContent.includes('1 dia'),'Sharing a completed workout counts one training day')`,
  );
  const groupScreenshot = await command("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
  });
  await writeFile(
    path.join(directory, "group-owner.png"),
    Buffer.from(groupScreenshot.data, "base64"),
  );
  await evaluate(`await qa.click('Eventos e desafios do grupo')`);
  await waitFor(
    "document.querySelector('h1')?.textContent==='Eventos do grupo'",
  );
  await evaluate(`await qa.click('Criar evento')`);
  await waitFor("document.querySelector('[name=event_title]')");
  await evaluate(
    `qa.field('[name=event_title]','Desafio QA');qa.field('[name=event_goal]','days')`,
  );
  await evaluate(
    `qa.field('[name=event_target]','1');await qa.click('Salvar evento')`,
  );
  await waitFor("document.querySelector('h1')?.textContent==='Desafio QA'");
  const challengeId = await evaluate(
    `new URL(location.href).searchParams.get('t').slice(6)`,
  );
  await evaluate(`await qa.click('Participar do evento')`);
  await waitFor(
    "document.querySelector('[aria-label=\"Progresso do desafio\"]')?.textContent.includes('Meta atingida')",
  );
  await evaluate(`await qa.click('Editar evento')`);
  await waitFor("document.querySelector('[name=event_description]')");
  await evaluate(
    `qa.field('[name=event_description]','Meta editada pela turma');await qa.click('Salvar evento')`,
  );
  await waitFor(
    "document.querySelector('main')?.textContent.includes('Meta editada pela turma')&&!document.querySelector('[name=event_description]')",
  );
  const eventScreenshot = await command("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
  });
  await writeFile(
    path.join(directory, "event-challenge.png"),
    Buffer.from(eventScreenshot.data, "base64"),
  );
  await evaluate(
    `await qa.click('Início');await qa.click('Eventos e desafios')`,
  );
  await waitFor(
    "document.querySelector('h1')?.textContent==='Meus eventos e desafios'",
  );
  await evaluate(`await qa.click('Criar evento')`);
  await waitFor("document.querySelector('[name=event_title]')");
  await evaluate(
    `qa.field('[name=event_title]','Minha semana leve');qa.field('[name=event_theme]','light');await qa.click('Salvar evento')`,
  );
  await waitFor(
    "document.querySelector('h1')?.textContent==='Minha semana leve'",
  );
  await evaluate(
    `qa.must(document.querySelector('main').textContent.includes('Este evento é individual'),'Personal event stays individual');await qa.click('Excluir evento');await qa.click('Confirmar exclusão do evento')`,
  );
  await waitFor(
    "document.querySelector('h1')?.textContent==='Meus eventos e desafios'",
  );
  await evaluate(
    `(async()=>{const rows=await(await fetch('/api/academia/workouts')).json();qa.must(rows.some(row=>row.id==='${identity.id}'&&row.status==='completed'),'Deleting an event preserves workouts');})()`,
  );
  await evaluate(
    `await qa.click('Perfil');await qa.click('Editar perfil e preferências')`,
  );
  await waitFor("document.querySelector('[name=profile_name]')");
  await evaluate(
    `qa.field('[name=profile_name]','Pessoa QA atualizada');qa.field('[name=weekly_goal]','4');document.querySelector('[name=share_workout_name]').click()`,
  );
  await evaluate(`await qa.click('Salvar perfil')`);
  await waitFor(
    "document.querySelector('h1')?.textContent==='Perfil'&&document.querySelector('.gym-account')?.textContent==='Pessoa QA atualizada'",
  );
  await evaluate(
    `await qa.click('Início');qa.must(document.querySelector('[aria-label="Sua meta semanal"]').textContent.includes('1 de 4 dias'),'Home uses completed days and the chosen weekly goal');await qa.click('Histórico');await qa.click('Recordes pessoais')`,
  );
  await waitFor(
    "document.querySelector('main')?.textContent.includes('Maior carga')",
  );
  await evaluate(
    `qa.must(document.querySelector('main').textContent.includes('32 kg × 10'),'Personal records use actual performed loads');document.querySelector('main .gym-card .gym-text-button').click()`,
  );
  await waitFor("document.querySelector('h1')?.textContent==='Ficha real QA'");
  await evaluate(
    `await qa.click('Início');document.querySelector('[aria-label="Ver dias de treino"]').click()`,
  );
  await waitFor("document.querySelector('h1')?.textContent==='Dias de treino'");
  await evaluate(
    `qa.must(document.querySelectorAll('main section[aria-label]').length===1&&document.querySelectorAll('.gym-card-button').length===1,'Day groups list completed workouts');await qa.click('Início');document.querySelector('[aria-label="Ver sessões concluídas"]').click()`,
  );
  await waitFor("document.querySelector('h1')?.textContent==='Histórico'");
  await evaluate(
    `await qa.click('Início');document.querySelector('[aria-label="Ver fichas"]').click()`,
  );
  await waitFor(
    "document.querySelector('h1')?.textContent==='Escolha o treino'",
  );
  await evaluate(
    `await qa.click('Histórico');document.querySelector('.gym-card-button').click()`,
  );
  await command("Page.reload");
  await waitFor(
    "!globalThis.qa && document.readyState==='complete' && document.querySelector('h1')?.textContent==='Ficha real QA'",
  );
  await installHelpers();
  await evaluate(
    `qa.must(document.querySelectorAll('.gym-recorded-sets li').length===3,'Only performed records in history');await qa.click('Treino');await qa.click('Editar')`,
  );
  await waitFor("document.querySelector('.gym-builder-exercise')");
  await evaluate(
    `qa.field(document.querySelector('.gym-builder-exercise').querySelectorAll('.gym-set-fields input')[2],'99')`,
  );
  await evaluate(`await qa.click('Salvar treino')`);
  await waitFor(
    "document.querySelector('h1')?.textContent==='Escolha o treino'",
  );
  await evaluate(
    `await qa.click('Histórico');document.querySelector('.gym-card-button').click()`,
  );
  await evaluate(
    `qa.must(document.querySelector('main').textContent.includes('32 kg × 10')&&!document.querySelector('main').textContent.includes('99 kg'),'Routine edit preserves completed snapshot');await qa.click('Histórico');await qa.click('Últimos treinos por músculo')`,
  );
  await waitFor("document.querySelector('.gym-chart')");
  await evaluate(
    `qa.field('.gym-main > .gym-stack > label:first-of-type select','Peito')`,
  );
  await evaluate(
    `qa.must(document.querySelector('.gym-chart-legend').textContent.includes('Série 2'),'Separate set chart')`,
  );
  await command("Emulation.setDeviceMetricsOverride", {
    width: 320,
    height: 844,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const narrow = await evaluate(
    `({viewport:document.documentElement.clientWidth,content:document.documentElement.scrollWidth})`,
  );
  if (narrow.content > narrow.viewport)
    throw Error("Chart overflows narrow screen");
  await evaluate(
    `(()=>{const buttons=[...document.querySelectorAll('.gym-bottom-nav button')];qa.must(buttons.length===5&&new Set(buttons.map(button=>button.getBoundingClientRect().top)).size===1,'All five navigation buttons fit on one row');for(const button of buttons)qa.must(button.scrollWidth<=button.clientWidth,'Navigation label fits');})()`,
  );
  await evaluate(`await qa.click('Treino');await qa.click('Iniciar treino')`);
  await waitFor("document.querySelector('.gym-done input:not(:disabled)')");
  await evaluate(
    `qa.must(document.querySelector('.gym-previous').textContent.includes('32 kg × 10'),'Previous matching exercise is shown');await qa.click('Usar nas séries pendentes');qa.must(document.querySelector('.gym-set:nth-child(2) label:nth-child(1) input').value==='32','Copy previous load');qa.must(!document.querySelectorAll('.gym-done input')[1].checked,'Copy never marks a set as performed')`,
  );
  await evaluate(
    `qa.field('.gym-set:nth-child(2) label:nth-child(1) input','44')`,
  );
  await evaluate(`document.querySelectorAll('.gym-done input')[1].click()`);
  await waitFor("document.querySelector('.gym-sync.saved')");
  await evaluate(
    `await qa.click('Usar nas séries pendentes');qa.must(document.querySelector('.gym-set:nth-child(2) label:nth-child(1) input').value==='44'&&document.querySelectorAll('.gym-done input')[1].checked,'Copy preserves a performed set')`,
  );
  await waitFor("document.querySelector('.gym-sync.saved')");
  const conflictingId = await evaluate(
    `(async()=>{const list=await (await fetch('/api/academia/workouts')).json();const active=list.find(x=>x.status==='in_progress');active.content.exercises[0].sets[0].weight_kg=66;const response=await fetch('/api/academia/workouts/'+active.id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:active.revision,content:active.content})});qa.must(response.ok,'Simulated other-device edit');return active.id;})()`,
  );
  await evaluate(
    `qa.field('.gym-set:nth-child(2) label:nth-child(1) input','45')`,
  );
  await waitFor("document.querySelector('.gym-sync.conflict')");
  await evaluate(
    `(async()=>{const remote=await(await fetch('/api/academia/workouts/${conflictingId}')).json();qa.must(Number(remote.sets[0].weight_kg)===66,'Conflict never overwrites remote version');})()`,
  );
  await evaluate(`await qa.click('Carregar versão do servidor')`);
  await waitFor("document.querySelector('.gym-sync.saved')");
  await waitFor(
    "[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Cancelar treino'&&!b.disabled)",
  );
  await evaluate(
    `qa.must(document.querySelector('.gym-set:nth-child(2) label:nth-child(1) input').value==='66','Explicitly load other-device version')`,
  );
  await command("Network.deleteCookies", {
    name: "gym_access",
    url: base + "/api/academia",
  });
  await evaluate(
    `qa.field('.gym-set:nth-child(2) label:nth-child(1) input','67')`,
  );
  await waitFor("document.querySelector('[name=login]')");
  await evaluate(
    `qa.field('[name=login]','teste');qa.field('[name=password]','senha apenas para teste');await qa.click('Entrar')`,
  );
  await waitFor("document.querySelector('.gym-bottom-nav')");
  await evaluate(`await qa.click('Retomar treino')`);
  await waitFor("document.querySelector('.gym-sync.saved')");
  await evaluate(
    `qa.must(document.querySelector('.gym-set:nth-child(2) label:nth-child(1) input').value==='67','Login expiration preserves draft');await qa.click('Cancelar treino');await qa.click('Sim, cancelar')`,
  );
  await waitFor(
    "document.querySelector('h1')?.textContent==='Escolha o treino'",
  );
  await evaluate(`await qa.click('Perfil');await qa.click('Sair da conta')`);
  await waitFor("document.querySelector('[name=login]')");
  await command("Page.navigate", { url: group.link });
  await waitFor("!globalThis.qa&&document.querySelector('[name=login]')");
  await installHelpers();
  await evaluate(
    `qa.field('[name=login]','outro');qa.field('[name=password]','senha apenas para teste');await qa.click('Entrar')`,
  );
  await waitFor("document.querySelector('.gym-bottom-nav')");
  await waitFor("document.querySelector('[name=group_invite]')");
  await evaluate(
    `qa.must(document.querySelector('[name=group_invite]').value==='${group.code}','Invitation survives login')`,
  );
  await evaluate(
    `await qa.click('Treino');qa.must(!document.querySelector('main').textContent.includes('Ficha real QA'),'Routine isolation');await qa.click('Histórico');qa.must(document.querySelector('main').textContent.includes('Nenhum treino concluído'),'History isolation')`,
  );
  const isolation = await evaluate(
    `(async()=>{const response=await fetch('/api/academia/workouts/${identity.id}');return response.status;})()`,
  );
  await evaluate(`await qa.click('Agenda')`);
  await waitFor("document.querySelectorAll('.gym-week-days > li').length===7");
  await evaluate(
    `qa.must([...document.querySelectorAll('.gym-plan-state')].every(node=>node.textContent==='Livre'),'Agenda is private to each account');qa.must(!document.querySelector('main').textContent.includes('Planejado pela agenda'),'Agenda notes stay private')`,
  );
  await evaluate(`await qa.click('Perfil');await qa.click('Meus grupos')`);
  await waitFor(
    "document.querySelector('main')?.textContent.includes('Seu primeiro grupo')",
  );
  await evaluate(
    `(async()=>{qa.must((await fetch('/api/academia/groups/${group.id}')).status===404,'An invitation does not grant membership before accepting');await qa.click('Entrar com convite');})()`,
  );
  await waitFor("document.querySelector('[name=group_invite]')");
  await evaluate(
    `qa.field('[name=group_invite]',${JSON.stringify(group.link)});await qa.click('Entrar no grupo')`,
  );
  await waitFor(
    "document.querySelectorAll('.gym-group-members li').length===2&&document.querySelectorAll('.gym-checkin').length===1",
  );
  await evaluate(
    `qa.must(document.querySelector('.gym-checkin').textContent.includes('Treino feito com a turma!')&&!document.querySelector('.gym-checkin').textContent.includes('32 kg'),'Friend sees only the explicitly shared summary');qa.must(![...document.querySelectorAll('button')].some(button=>button.textContent==='Gerar convite'),'Only creator generates invitations')`,
  );
  await evaluate(
    `qa.must(document.querySelector('.gym-checkin').textContent.includes('Treino concluído')&&!document.querySelector('.gym-checkin').textContent.includes('Ficha real QA'),'Profile can hide workout names in already published check-ins');await qa.click('Eventos e desafios do grupo')`,
  );
  await waitFor(
    "document.querySelector('.gym-group-card')?.textContent.includes('Desafio QA')",
  );
  await evaluate(
    `qa.must(![...document.querySelectorAll('button')].some(button=>button.textContent==='Criar evento'),'Members cannot create group events');document.querySelector('.gym-group-card').click()`,
  );
  await waitFor("document.querySelector('h1')?.textContent==='Desafio QA'");
  await evaluate(`await qa.click('Participar do evento')`);
  await waitFor(
    "document.querySelectorAll('[aria-label=\"Progresso do desafio\"] li').length===2",
  );
  await evaluate(
    `qa.must(document.querySelector('[aria-label="Progresso do desafio"]').textContent.includes('0 de 1'),'Unshared private workouts never score in group challenges');await qa.click('Início')`,
  );
  await waitFor(
    "document.querySelector('[aria-label=\"Atividade dos amigos\"] .gym-group-card')",
  );
  await evaluate(
    `qa.must(document.querySelector('[aria-label="Atividade dos amigos"]').textContent.includes('Treino concluído'),'Home feed respects author sharing preferences');document.querySelector('[aria-label="Atividade dos amigos"] .gym-group-card').click()`,
  );
  await waitFor(
    "document.querySelector('[aria-label=\"Consistência do grupo\"]')",
  );
  await evaluate(
    `await qa.click('Sair do grupo');await qa.click('Confirmar saída')`,
  );
  await waitFor(
    "document.querySelector('main')?.textContent.includes('Seu primeiro grupo')",
  );
  await evaluate(`await qa.click('Entrar com convite')`);
  await waitFor("document.querySelector('[name=group_invite]')");
  await evaluate(
    `qa.field('[name=group_invite]','${group.code}');await qa.click('Entrar no grupo')`,
  );
  await waitFor(
    "document.querySelectorAll('.gym-group-members li').length===2",
  );
  await evaluate(
    `(async()=>{const event=await(await fetch('/api/academia/events/${challengeId}')).json();qa.must(!event.participating,'Rejoining a group does not silently rejoin a challenge');})()`,
  );
  const friendScreenshot = await command("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
  });
  await writeFile(
    path.join(directory, "group-friend.png"),
    Buffer.from(friendScreenshot.data, "base64"),
  );
  await evaluate(
    `qa.must(document.documentElement.scrollWidth<=document.documentElement.clientWidth,'Group fits a narrow display')`,
  );
  await evaluate(`await qa.click('Perfil');await qa.click('Alterar senha')`);
  await waitFor("document.querySelector('[name=current_password]')");
  await evaluate(
    `qa.field('[name=current_password]','senha apenas para teste');qa.field('[name=new_password]','senha nova apenas para teste');qa.field('[name=confirm_password]','confirmacao diferente teste');await qa.click('Salvar nova senha')`,
  );
  await waitFor(
    "document.querySelector('[role=alert]')?.textContent.includes('não coincidem')",
  );
  await evaluate(
    `await qa.click('Mostrar senhas');qa.must(document.querySelector('[name=new_password]').type==='text','Password visibility');await qa.click('Ocultar senhas');qa.field('[name=current_password]','senha errada de teste');qa.field('[name=confirm_password]','senha nova apenas para teste');await qa.click('Salvar nova senha')`,
  );
  await waitFor(
    "document.querySelector('[role=alert]')?.textContent.includes('Senha atual')",
  );
  await evaluate(
    `qa.must(document.querySelector('h1').textContent==='Alterar senha','Wrong current password preserves login');qa.field('[name=current_password]','senha apenas para teste');await qa.click('Salvar nova senha')`,
  );
  await waitFor(
    "document.querySelector('[name=login]') && document.querySelector('.gym-notice')?.textContent.includes('Senha alterada')",
  );
  await evaluate(
    `qa.field('[name=login]','outro');qa.field('[name=password]','senha apenas para teste');await qa.click('Entrar')`,
  );
  await waitFor(
    "document.querySelector('[role=alert]')?.textContent.includes('Login ou senha')",
  );
  await evaluate(
    `qa.field('[name=password]','senha nova apenas para teste');await qa.click('Entrar')`,
  );
  await waitFor("document.querySelector('.gym-bottom-nav')");
  await evaluate(`await qa.click('Perfil');await qa.click('Sair da conta')`);
  await waitFor("document.querySelector('[name=login]')");
  await evaluate(
    `await qa.click('Esqueci minha senha');qa.must(document.querySelector('main').textContent.includes(${production ? '"administrador"' : '"Recuperar senha.cmd"'}),'Recovery instructions');await qa.click('Voltar ao login');await qa.click('Mostrar senha');qa.must(document.querySelector('[name=password]').type==='text','Login visibility');await qa.click('Ocultar senha')`,
  );
  await evaluate(`await qa.click('Criar conta')`);
  await waitFor("document.querySelector('[name=display_name]')");
  await evaluate(
    `qa.must(document.querySelector('[name=password]').minLength===8&&document.querySelector('[name=confirm_password]').minLength===8,'Signup requires eight-character passwords');qa.field('[name=display_name]','Nova pessoa QA');qa.field('[name=login]','teste');qa.field('[name=password]','senha apenas para cadastro');qa.field('[name=confirm_password]','outra senha de cadastro');await qa.click('Criar conta e entrar')`,
  );
  await waitFor(
    "document.querySelector('[role=alert]')?.textContent.includes('não coincidem')",
  );
  await evaluate(
    `await qa.click('Mostrar senhas');qa.must(document.querySelector('[name=password]').type==='text','Signup password visibility');await qa.click('Ocultar senhas');qa.field('[name=confirm_password]','senha apenas para cadastro');await qa.click('Criar conta e entrar')`,
  );
  await waitFor(
    "document.querySelector('[role=alert]')?.textContent.includes('em uso')",
  );
  await evaluate(
    `qa.field('[name=login]','nova.qa');await qa.click('Criar conta e entrar')`,
  );
  await waitFor(
    "document.querySelector('.gym-bottom-nav')&&document.querySelector('.gym-notice')?.textContent.includes('Conta criada')",
  );
  await evaluate(
    `qa.must(document.querySelector('.gym-account').textContent==='Nova pessoa QA','Signup signs in the new account');qa.must(document.querySelector('[aria-label="Ver dias de treino"] strong').textContent==='0'&&document.querySelector('[aria-label="Ver fichas"] strong').textContent==='0','New account begins without private history or routines')`,
  );
  await evaluate(
    `(async()=>{qa.must((await(await fetch('/api/academia/routines')).json()).length===0,'Signup routine isolation');qa.must((await(await fetch('/api/academia/workouts')).json()).length===0,'Signup history isolation');qa.must((await fetch('/api/academia/workouts/${identity.id}')).status===404,'Signup cannot read another person workout');})()`,
  );
  await evaluate(`await qa.click('Perfil');await qa.click('Sair da conta')`);
  await waitFor("document.querySelector('[name=login]')");
  await evaluate(
    `qa.field('[name=login]','nova.qa');qa.field('[name=password]','senha apenas para cadastro');await qa.click('Entrar')`,
  );
  await waitFor("document.querySelector('.gym-bottom-nav')");
  await evaluate(`await qa.click('Perfil');await qa.click('Sair da conta')`);
  await waitFor("document.querySelector('[name=login]')");
  if (production) {
    await evaluate(
      `qa.field('[name=login]','teste');qa.field('[name=password]','senha apenas para teste');await qa.click('Entrar')`,
    );
    await waitFor("document.querySelector('.gym-bottom-nav')");
    await waitFor(
      "navigator.serviceWorker.controller && document.documentElement.dataset.gymOfflineReady==='true' && localStorage.getItem('gym:offline:active:v1')",
    );
    const manifest = await command("Page.getAppManifest");
    if (manifest.errors?.length || !manifest.data.includes('"standalone"'))
      throw Error("Invalid install manifest");
    const releaseResponse = await fetch(base + "/academia/version.json", {
      cache: "no-store",
    });
    const release = await releaseResponse.json();
    if (
      !releaseResponse.ok ||
      !/^[a-f0-9-]{36}$/.test(release.version) ||
      !releaseResponse.headers.get("cache-control")?.includes("no-store")
    )
      throw Error("Public app version is unavailable or cacheable");
    await evaluate(`await qa.click('Perfil')`);
    await evaluate(
      `qa.must(document.querySelector('[aria-label="Versão do app"]').textContent.includes('${release.version.slice(0, 8)}'),'Client and server have the same release');globalThis.qaBeforeUpdate={owner:localStorage.getItem('gym:offline:active:v1'),completed:document.querySelector('main').textContent};`,
    );
    const updateOwner = await evaluate("qaBeforeUpdate.owner");
    mockedVersion = "22222222-2222-4222-8222-222222222222";
    await command("Fetch.enable", {
      patterns: [{ urlPattern: `${base}/academia/version.json` }],
    });
    await evaluate(`await qa.click('Verificar atualizações')`);
    await waitFor("document.querySelector('.gym-app-update')");
    await evaluate(`await qa.click('Treino');await qa.click('Editar')`);
    await waitFor("document.querySelector('.gym-builder-exercise')");
    await evaluate(
      `qa.must(document.querySelector('.gym-app-update button').disabled,'Update never interrupts the routine editor');await qa.click('Salvar treino')`,
    );
    await waitFor(
      "document.querySelector('h1')?.textContent==='Escolha o treino'",
    );
    await evaluate(`await qa.click('Iniciar treino')`);
    await waitFor("document.querySelector('.gym-sync.saved')");
    await evaluate(
      `qa.must(document.querySelector('.gym-app-update button').disabled,'Update never interrupts an active workout');await qa.click('Cancelar treino');await qa.click('Sim, cancelar')`,
    );
    await waitFor(
      "document.querySelector('h1')?.textContent==='Escolha o treino'&&!document.querySelector('.gym-app-update button').disabled",
    );
    mockedVersion = null;
    await command("Fetch.disable");
    await evaluate(`await qa.click('Atualizar app')`);
    await waitFor(
      "!globalThis.qa&&document.querySelector('.gym-bottom-nav')&&!document.querySelector('.gym-app-update')",
    );
    await installHelpers();
    await evaluate(
      `qa.must(localStorage.getItem('gym:offline:active:v1')==='${updateOwner}','Update retains the offline account');qa.must(document.querySelector('main').textContent.includes('Ficha real QA'),'Update retains the saved routine')`,
    );
    await evaluate(`await qa.click('Início')`);
    await gatewayDown();
    await command("Page.reload");
    await waitFor(
      "!globalThis.qa&&document.querySelector('.gym-bottom-nav')&&document.querySelector('.gym-sync.pending')?.textContent.includes('Sem conexão')",
    );
    await installHelpers();
    await evaluate(
      `qa.must(!document.querySelector('[role=alert]'),'Gateway outage restores offline data without a JSON error');qa.must(document.querySelector('[aria-label="Ver fichas"] strong').textContent==='2','Gateway outage preserves the original and duplicated routines')`,
    );
    await command("Fetch.disable");
    await evaluate(`await qa.click('Tentar conectar')`);
    await waitFor(
      "document.querySelector('.gym-bottom-nav')&&!document.querySelector('.gym-sync.pending')",
    );
    await evaluate(`await qa.click('Perfil');await qa.click('Sincronização')`);
    await waitFor(
      "document.querySelector('[aria-label=\"Estado da sincronização\"]')",
    );
    await evaluate(
      `qa.must(document.querySelector('[aria-label="Estado da sincronização"]').textContent.includes('0 treinos aguardando envio'),'Synchronization screen shows an empty queue');qa.must(!document.querySelector('[aria-label="Estado da sincronização"]').textContent.includes('Não registrada'),'Confirmed synchronization time is shown')`,
    );
    const confirmedBeforeOffline = await evaluate(
      `(()=>{const owner=localStorage.getItem('gym:offline:active:v1');return JSON.parse(localStorage.getItem('gym:sync:v1:'+owner)).at})()`,
    );
    await evaluate(`await qa.click('Treino')`);
    await command("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await evaluate(`await qa.click('Agenda')`);
    await waitFor(
      "document.querySelectorAll('.gym-week-days > li').length===7",
    );
    await evaluate(
      `qa.must(document.querySelector('[aria-label="Resumo da semana"] h2').textContent==='1 de 1 treino concluído','Completed workout updates its planned day offline');await qa.click('Treino')`,
    );
    await evaluate(`await qa.click('Iniciar treino')`);
    await waitFor(
      "document.querySelector('.gym-set-fields input:not(:disabled)')",
    );
    await evaluate(
      `qa.field('.gym-set:nth-child(2) label:nth-child(1) input','27')`,
    );
    await evaluate(`document.querySelectorAll('.gym-done input')[1].click()`);
    await evaluate(`await qa.click('Concluir treino')`);
    await waitFor(
      "document.querySelector('main').textContent.includes('aguardando sincronização')",
    );
    const pendingOffline = await evaluate(
      `(()=>{const owner=localStorage.getItem('gym:offline:active:v1');const draft=JSON.parse(localStorage.getItem('gym:session:v1:'+owner));qa.must(draft.startRequest&&draft.pendingAction==='complete','Offline start and completion queued');return {id:draft.workoutId,startedAt:draft.startRequest.started_at};})()`,
    );
    await evaluate(`await qa.click('Perfil');await qa.click('Sincronização')`);
    await waitFor(
      "document.querySelector('[aria-label=\"Estado da sincronização\"]')?.textContent.includes('1 treino aguardando envio')",
    );
    await evaluate(
      `qa.must(document.querySelector('main').textContent.includes('Conclusão aguardando confirmação'),'Pending completion is identified');await qa.click('Sincronizar agora')`,
    );
    await waitFor(
      "[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Sincronizar agora'&&!button.disabled)",
    );
    await evaluate(
      `(()=>{const owner=localStorage.getItem('gym:offline:active:v1');qa.must(JSON.parse(localStorage.getItem('gym:sync:v1:'+owner)).at==='${confirmedBeforeOffline}','Failed synchronization never advances the confirmation time');qa.must(document.querySelector('[aria-label="Estado da sincronização"]').textContent.includes('1 treino aguardando envio'),'Failed synchronization retains the queued workout');})()`,
    );
    const syncScreenshot = await command("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
    });
    await writeFile(
      path.join(directory, "sync-pending.png"),
      Buffer.from(syncScreenshot.data, "base64"),
    );
    await command("Page.navigate", { url: base + "/academia?t=session" });
    await waitFor(
      "!globalThis.qa && document.querySelector('main')?.textContent.includes('aguardando sincronização')",
    );
    await installHelpers();
    await evaluate(
      `qa.must(document.querySelector('.gym-set:nth-child(2) label:nth-child(1) input').value==='27','Cold offline reload keeps performed data')`,
    );
    await command("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await evaluate(`window.dispatchEvent(new Event('online'))`);
    await waitFor(
      "document.querySelector('.gym-notice')?.textContent.includes('concluído')",
    );
    await evaluate(
      `(async()=>{const rows=await(await fetch('/api/academia/workouts')).json();const matching=rows.filter(row=>row.id==='${pendingOffline.id}');qa.must(matching.length===1&&matching[0].status==='completed','Offline completion synchronized once');qa.must(Date.parse(matching[0].started_at)===Date.parse('${pendingOffline.startedAt}'),'Actual offline start time retained');qa.must(Number(matching[0].sets[0].weight_kg)===27&&matching[0].sets[0].number===2,'Offline performed set retained');for(const name of await caches.keys()){for(const request of await(await caches.open(name)).keys())qa.must(!new URL(request.url).pathname.startsWith('/api/'),'No private API responses cached');}})()`,
    );
    await evaluate(`await qa.click('Perfil');await qa.click('Sincronização')`);
    await waitFor(
      "document.querySelector('[aria-label=\"Estado da sincronização\"]')?.textContent.includes('0 treinos aguardando envio')",
    );
    await evaluate(
      `(()=>{const owner=localStorage.getItem('gym:offline:active:v1');qa.must(JSON.parse(localStorage.getItem('gym:sync:v1:'+owner)).at!=='${confirmedBeforeOffline}','A confirmed upload advances the synchronization time');})()`,
    );
    await evaluate(
      `await qa.click('Início');qa.must(document.querySelector('[aria-label="Ver dias de treino"] strong').textContent==='1'&&document.querySelector('[aria-label="Ver sessões concluídas"] strong').textContent==='2','Two sessions count as one training day');document.querySelector('[aria-label="Ver dias de treino"]').click()`,
    );
    await waitFor(
      "document.querySelector('h1')?.textContent==='Dias de treino'",
    );
    await evaluate(
      `qa.must(document.querySelectorAll('main section[aria-label]').length===1&&document.querySelectorAll('.gym-card-button').length===2,'Both sessions remain listed in their day');document.querySelector('.gym-card-button').click()`,
    );
    await waitFor("document.querySelector('.gym-recorded-sets')");
    const deletion = await evaluate(
      `(async()=>{qa.must([...document.querySelectorAll('.gym-recorded-sets span')].every(label=>/^Série \\d+$/.test(label.textContent)),'Set labels use only Serie and a number');const id=new URL(location.href).searchParams.get('t').slice(7);const record=await(await fetch('/api/academia/workouts/'+id)).json();return {id,revision:record.revision};})()`,
    );
    await command("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await evaluate(`window.dispatchEvent(new Event('offline'))`);
    await waitFor(
      "[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Excluir treino'&&button.disabled)",
    );
    await command("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await evaluate(`window.dispatchEvent(new Event('online'))`);
    await waitFor(
      "[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Excluir treino'&&!button.disabled)",
    );
    await evaluate(
      `await qa.click('Excluir treino');qa.must(document.querySelector('#gym-delete-title'),'Deletion confirmation shown');await qa.click('Manter treino')`,
    );
    await evaluate(
      `qa.must(!document.querySelector('#gym-delete-title'),'Cancelling deletion keeps workout');await qa.click('Excluir treino');await qa.click('Confirmar exclusão')`,
    );
    await waitFor(
      "document.querySelector('.gym-notice')?.textContent.includes('excluído')&&document.querySelector('h1')?.textContent==='Histórico'",
    );
    await evaluate(
      `(async()=>{qa.must((await fetch('/api/academia/workouts/${deletion.id}')).status===404,'Deleted session unavailable');const retry=await fetch('/api/academia/workouts/${deletion.id}',{method:'DELETE',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:${deletion.revision}})});qa.must(retry.status===204,'Deletion retries are safe');})()`,
    );
    await evaluate(
      `await qa.click('Início');qa.must(document.querySelector('[aria-label="Ver dias de treino"] strong').textContent==='1'&&document.querySelector('[aria-label="Ver sessões concluídas"] strong').textContent==='1','Deleting one session retains the other training day');document.querySelector('[aria-label="Ver sessões concluídas"]').click()`,
    );
    await waitFor("document.querySelector('h1')?.textContent==='Histórico'");
    await evaluate(`document.querySelector('.gym-card-button').click()`);
    await waitFor("document.querySelector('.gym-recorded-sets')");
    await evaluate(
      `await qa.click('Excluir treino');await qa.click('Confirmar exclusão')`,
    );
    await waitFor(
      "document.querySelector('main')?.textContent.includes('Nenhum treino concluído')",
    );
    await evaluate(
      `await qa.click('Início');qa.must(document.querySelector('[aria-label="Ver dias de treino"] strong').textContent==='0'&&document.querySelector('[aria-label="Ver sessões concluídas"] strong').textContent==='0','Deleting the last session removes the training day')`,
    );
    await command("Page.reload");
    await waitFor(
      "!globalThis.qa && document.querySelector('[aria-label=\"Ver sessões concluídas\"] strong')?.textContent==='0'",
    );
    await installHelpers();
    const editable = await evaluate(`(async()=>{
      const catalog=await(await fetch('/api/academia/catalog')).json();
      const variant=catalog.find(v=>v.exercise==='Supino inclinado'&&v.equipment==='Máquina com anilha');
      const id=crypto.randomUUID();
      const started=await(await fetch('/api/academia/workouts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id,workout_date:'2026-11-25'})})).json();
      const content={name:'Registro para corrigir',notes:'Nota original',exercises:[{variant_id:variant.id,rest_seconds:90,sets:[{number:2,weight_kg:20,reps:5}]}]};
      qa.must((await fetch('/api/academia/workouts/'+id,{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:started.revision,content})})).ok,'Prepare editable completed record');
      const done=await(await fetch('/api/academia/workouts/'+id+'/complete',{method:'POST'})).json();
      window.dispatchEvent(new Event('online'));
      return {id,setId:done.sets[0].id};
    })()`);
    await waitFor(
      "document.querySelector('[aria-label=\"Ver sessões concluídas\"] strong')?.textContent==='1'",
    );
    await evaluate(
      `await qa.click('Histórico');document.querySelector('.gym-card-button').click()`,
    );
    await waitFor("document.querySelector('.gym-recorded-sets')");
    await evaluate(`await qa.click('Editar registro')`);
    await waitFor("document.querySelector('[name=workout_date]')");
    await evaluate(
      `qa.field('[name=workout_date]','2026-11-24');qa.field('.gym-builder-exercise .gym-set-fields input','23')`,
    );
    await command("Network.setBlockedURLs", {
      urls: ["*/api/academia/workouts/*/history"],
    });
    await evaluate(`await qa.click('Salvar alterações')`);
    await waitFor(
      "document.querySelector('[role=alert]')?.textContent.includes('Sem conexão')",
    );
    await command("Page.reload");
    await waitFor(
      "!globalThis.qa&&document.querySelector('[name=workout_date]')",
    );
    await installHelpers();
    await evaluate(
      `qa.must(document.querySelector('.gym-builder-exercise .gym-set-fields input').value==='23'&&document.querySelector('[name=workout_date]').value==='2026-11-24','Failed history edit survives a reload')`,
    );
    await evaluate(`await qa.click('Perfil');await qa.click('Sincronização')`);
    await waitFor(
      "document.querySelector('[aria-label=\"Rascunhos neste aparelho\"]')?.textContent.includes('Rascunhos para salvar · 1')",
    );
    await evaluate(`await qa.click('Sincronizar agora')`);
    await waitFor(
      "document.querySelector('.gym-notice')?.textContent.includes('Dados do servidor atualizados')",
    );
    await evaluate(
      `(async()=>{const remote=await(await fetch('/api/academia/workouts/${editable.id}')).json();qa.must(Number(remote.sets[0].weight_kg)===20,'Manual synchronization never submits an unfinished history correction');qa.must(document.querySelector('[aria-label="Rascunhos neste aparelho"]').textContent.includes('Rascunhos para salvar · 1'),'Manual draft remains identified');await qa.click('Continuar correção');})()`,
    );
    await waitFor(
      "document.querySelector('.gym-builder-exercise .gym-set-fields input')?.value==='23'",
    );
    await command("Network.setBlockedURLs", { urls: [] });
    await evaluate(
      `(async()=>{const remote=await(await fetch('/api/academia/workouts/${editable.id}')).json();remote.content.notes='Nota em outro celular';qa.must((await fetch('/api/academia/workouts/${editable.id}/history',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({revision:remote.revision,workout_date:remote.workout_date,content:remote.content})})).ok,'Other device edits history');})()`,
    );
    await evaluate(`await qa.click('Salvar alterações')`);
    await waitFor(
      "[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Carregar registro do servidor')",
    );
    await evaluate(
      `qa.must(document.querySelector('.gym-builder-exercise .gym-set-fields input').value==='23','Conflict retains the local history draft');await qa.click('Carregar registro do servidor')`,
    );
    await waitFor(
      "document.querySelector('textarea').value==='Nota em outro celular'",
    );
    await evaluate(
      `qa.must(document.querySelector('.gym-set-number').textContent==='2','History editor displays the original series number');await qa.click('+ Adicionar série');qa.must([...document.querySelectorAll('.gym-set-number')].map(node=>node.textContent).join(',')==='2,3','History editor adds a unique next number');document.querySelectorAll('.gym-remove')[1].click()`,
    );
    await evaluate(
      `qa.field('[name=workout_date]','2026-11-24');qa.field('.gym-builder-exercise .gym-set-fields input','23');await qa.click('Salvar alterações')`,
    );
    await waitFor(
      "document.querySelector('.gym-notice')?.textContent.includes('Registro atualizado')",
    );
    await evaluate(
      `(async()=>{const record=await(await fetch('/api/academia/workouts/${editable.id}')).json();qa.must(record.id==='${editable.id}'&&record.sets[0].id==='${editable.setId}'&&record.sets[0].number===2,'Editing keeps workout and set identities');qa.must(record.workout_date==='2026-11-24'&&Number(record.sets[0].weight_kg)===23,'Editing saves date and actual load');qa.must(record.routine_snapshot.content===undefined,'Editing does not invent a routine');qa.must(document.querySelector('.gym-recorded-sets').textContent.includes('23 kg × 5'),'History shows edited values');})()`,
    );
    const editedScreenshot = await command("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
    });
    await writeFile(
      path.join(directory, "edited-history.png"),
      Buffer.from(editedScreenshot.data, "base64"),
    );
    await evaluate(
      `await qa.click('Excluir treino');await qa.click('Confirmar exclusão')`,
    );
    await waitFor(
      "document.querySelector('main')?.textContent.includes('Nenhum treino concluído')",
    );
    await evaluate(`await qa.click('Agenda')`);
    await waitFor(
      "document.querySelectorAll('.gym-week-days > li').length===7",
    );
    await evaluate(`await qa.click('Editar ou reagendar')`);
    await waitFor("document.querySelector('[name=plan_notes]')");
    await evaluate(
      `qa.field('[name=plan_notes]','Rascunho de agenda sem conexao')`,
    );
    await command("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await evaluate(`await qa.click('Salvar planejamento')`);
    await waitFor("document.querySelector('.gym-agenda-editor [role=alert]')");
    await command("Page.reload");
    await waitFor(
      "!globalThis.qa&&document.querySelector('[name=plan_notes]')?.value==='Rascunho de agenda sem conexao'",
    );
    await installHelpers();
    await evaluate(`await qa.click('Perfil');await qa.click('Sincronização')`);
    await waitFor(
      "document.querySelector('[aria-label=\"Rascunhos neste aparelho\"]')?.textContent.includes('Rascunhos para salvar · 1')",
    );
    await command("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await evaluate(
      `window.dispatchEvent(new Event('online'));await qa.click('Sincronizar agora')`,
    );
    await waitFor(
      "document.querySelector('.gym-notice')?.textContent.includes('Dados do servidor atualizados')",
    );
    await evaluate(
      `(async()=>{const week=await(await fetch('/api/academia/schedule/week/${agenda.start}')).json();qa.must(week.days.find(day=>day.day==='${agenda.today}').notes==='Planejado pela agenda','Synchronization does not submit an unfinished plan');await qa.click('Continuar planejamento');})()`,
    );
    await waitFor(
      "document.querySelector('[name=plan_notes]')?.value==='Rascunho de agenda sem conexao'",
    );
    await evaluate(`await qa.click('Salvar planejamento')`);
    await waitFor(
      "document.querySelector('.gym-notice')?.textContent.includes('Planejamento salvo')&&!document.querySelector('[name=plan_notes]')",
    );
    await evaluate(`await qa.click('Perfil');await qa.click('Sincronização')`);
    await waitFor(
      "document.querySelector('[aria-label=\"Rascunhos neste aparelho\"]')?.textContent.includes('Rascunhos para salvar · 0')",
    );
    await evaluate(
      `await qa.click('Início');await qa.click('Eventos e desafios')`,
    );
    await waitFor(
      "document.querySelector('h1')?.textContent==='Meus eventos e desafios'",
    );
    await evaluate(`await qa.click('Criar evento')`);
    await waitFor("document.querySelector('[name=event_title]')");
    await evaluate(`qa.field('[name=event_title]','Evento sem conexao QA')`);
    await command("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await evaluate(`await qa.click('Salvar evento')`);
    await waitFor("document.querySelector('[role=alert]')");
    await command("Page.reload");
    await waitFor(
      "!globalThis.qa&&document.querySelector('[name=event_title]')?.value==='Evento sem conexao QA'",
    );
    await installHelpers();
    await evaluate(`await qa.click('Perfil');await qa.click('Sincronização')`);
    await waitFor(
      "document.querySelector('[aria-label=\"Rascunhos neste aparelho\"]')?.textContent.includes('Rascunhos para salvar · 1')",
    );
    await command("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await evaluate(
      `window.dispatchEvent(new Event('online'));await qa.click('Sincronizar agora')`,
    );
    await waitFor(
      "document.querySelector('.gym-notice')?.textContent.includes('Dados do servidor atualizados')",
    );
    await evaluate(
      `(async()=>{const events=await(await fetch('/api/academia/events')).json();qa.must(!events.some(event=>event.title==='Evento sem conexao QA'),'Synchronization never publishes an unfinished event');await qa.click('Continuar evento');})()`,
    );
    await waitFor(
      "document.querySelector('[name=event_title]')?.value==='Evento sem conexao QA'",
    );
    await evaluate(`await qa.click('Salvar evento')`);
    await waitFor(
      "document.querySelector('h1')?.textContent==='Evento sem conexao QA'",
    );
    await evaluate(
      `await qa.click('Excluir evento');await qa.click('Confirmar exclusão do evento')`,
    );
    await waitFor(
      "document.querySelector('h1')?.textContent==='Meus eventos e desafios'",
    );
    await evaluate(`await qa.click('Perfil');await qa.click('Sair da conta')`);
    await waitFor("document.querySelector('[name=login]')");
    await command("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    });
    await command("Page.reload");
    await waitFor("!globalThis.qa && document.querySelector('[name=login]')");
    await installHelpers();
    await evaluate(
      `qa.must(!document.querySelector('.gym-bottom-nav')&&!document.querySelector('main').textContent.includes('Ficha real QA'),'Logout removes offline account access')`,
    );
  }
  // Exercise session editing separately from the frequency/history assertions above.
  await command("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await evaluate(
    `(async()=>{await fetch('/api/academia/auth/logout',{method:'POST'});})()`,
  );
  await command("Page.navigate", { url: base + "/academia" });
  await waitFor("!globalThis.qa&&document.querySelector('[name=login]')");
  await installHelpers();
  await evaluate(
    `qa.field('[name=login]','teste');qa.field('[name=password]','senha apenas para teste');await qa.click('Entrar')`,
  );
  await waitFor("document.querySelector('.gym-bottom-nav')");
  await evaluate(`await qa.click('Treino');await qa.click('Iniciar treino')`);
  await waitFor(
    "document.querySelector('[aria-label=\"Exercício em andamento\"]')&&!document.querySelector('.gym-primary:disabled')",
  );
  await evaluate(
    `document.querySelector('.gym-set input[type=checkbox]').click()`,
  );
  await waitFor(
    "document.querySelector('.gym-sync.saved')&&document.querySelector('.gym-set input[type=checkbox]').checked",
  );
  const activeEdit = await evaluate(
    `(async()=>{const owner=localStorage.getItem('gym:offline:active:v1');const draft=JSON.parse(localStorage.getItem('gym:session:v1:'+owner));const remote=await(await fetch('/api/academia/workouts/'+draft.workoutId)).json();const routine=await(await fetch('/api/academia/routines')).json();return {owner,id:draft.workoutId,setId:remote.sets[0].id,variant:draft.content.exercises[0].variant_id,routine:remote.routine_snapshot.routine_id,original:JSON.stringify(routine.find(item=>item.id===remote.routine_snapshot.routine_id).content)};})()`,
  );
  await evaluate(`await qa.click('Editar treino atual')`);
  await waitFor(
    "document.querySelector('h1')?.textContent==='Editar treino em andamento'",
  );
  await evaluate(
    `qa.field('.gym-fieldset > label input','Sessão ajustada QA');qa.field('.gym-fieldset textarea','Ajuste somente de hoje');document.querySelector('.gym-builder-exercise .gym-remove[aria-label^="Remover série 2 "]').click();qa.field('.gym-builder-exercise .gym-rest-field input','1');document.querySelector('.gym-builder-exercise .gym-actions button:nth-child(2)').click();`,
  );
  await addExercise("Bíceps máquina", "Máquina");
  await evaluate(`await qa.click('Salvar treino atual')`);
  await waitFor(
    "document.querySelector('h1')?.textContent==='Sessão ajustada QA'&&document.querySelector('.gym-sync.saved')",
  );
  await evaluate(
    `qa.must(document.querySelector('.gym-set input[type=checkbox]').checked,'Moving an exercise preserves performed sets');qa.must([...document.querySelectorAll('.gym-set-number')].map(item=>item.textContent).join(',')==='1,3','Removing a pending series preserves numbers');qa.field(document.querySelectorAll('.gym-set-fields')[1].querySelector('input'),'25');document.querySelectorAll('.gym-set input[type=checkbox]')[1].click()`,
  );
  await waitFor(
    "[...document.querySelectorAll('[role=alert]')].some(item=>item.textContent.includes('Descanso concluído'))",
  );
  await evaluate(
    `await qa.click('Editar treino atual');qa.field('.gym-fieldset > label input','Sessão editada offline QA')`,
  );
  await command("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  await evaluate(`await qa.click('Salvar treino atual')`);
  await waitFor(
    "document.querySelector('h1')?.textContent==='Sessão editada offline QA'",
  );
  if (production) {
    await command("Page.reload");
    await waitFor(
      "!globalThis.qa&&document.querySelector('h1')?.textContent==='Sessão editada offline QA'",
    );
    await installHelpers();
  }
  await command("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });
  await evaluate(`window.dispatchEvent(new Event('online'))`);
  await waitFor("document.querySelector('.gym-sync.saved')");
  await evaluate(
    `(async()=>{const remote=await(await fetch('/api/academia/workouts/${activeEdit.id}')).json();qa.must(remote.routine_snapshot.session_content.name==='Sessão editada offline QA','Edited session plan persists on server');qa.must(remote.sets.some(set=>set.id==='${activeEdit.setId}'),'Editing preserves performed set IDs');const routines=await(await fetch('/api/academia/routines')).json();qa.must(JSON.stringify(routines.find(item=>item.id==='${activeEdit.routine}').content)===${JSON.stringify(activeEdit.original)},'Session editing never changes original routine');})()`,
  );
  await evaluate(
    `await qa.click('Cancelar treino');await qa.click('Sim, cancelar')`,
  );
  await waitFor(
    "document.querySelector('h1')?.textContent==='Escolha o treino'",
  );
  if (production) {
    await command("ServiceWorker.enable");
    for (let attempt = 0; !workerRegistration && attempt < 30; attempt++)
      await delay(100);
    if (!workerRegistration)
      throw Error("Rest notification service worker unavailable");
    await command("Browser.grantPermissions", {
      origin: base,
      permissions: ["notifications"],
    });
    const notice = {
      id: "55555555-5555-4555-8555-555555555555",
      generation: Date.now() + 100,
      deadline: Date.now(),
    };
    await evaluate(
      `(async()=>{const registration=await navigator.serviceWorker.ready;for(const notification of await registration.getNotifications())notification.close();await new Promise(resolve=>{const channel=new MessageChannel();channel.port1.onmessage=()=>resolve();registration.active.postMessage({type:'REST_ALERT_STATE',id:'${notice.id}',generation:${notice.generation}},[channel.port2]);});})()`,
    );
    await command("Emulation.setScriptExecutionDisabled", { value: true });
    await command("ServiceWorker.deliverPushMessage", {
      origin: base,
      registrationId: workerRegistration,
      data: JSON.stringify(notice),
    });
    await delay(500);
    await command("Emulation.setScriptExecutionDisabled", { value: false });
    await waitFor("navigator.serviceWorker.controller");
    const delivered = await evaluate(
      `(async()=>{const registration=await navigator.serviceWorker.ready;for(let i=0;i<30;i++){const rows=await registration.getNotifications();if(rows.some(item=>item.tag==='gym-rest:${notice.id}'))return true;await new Promise(resolve=>setTimeout(resolve,100));}return false;})()`,
    );
    if (!delivered)
      throw Error("Background rest push did not display a system notification");
    await evaluate(
      `(async()=>{const registration=await navigator.serviceWorker.ready;for(const notification of await registration.getNotifications())notification.close();await new Promise(resolve=>{const channel=new MessageChannel();channel.port1.onmessage=()=>resolve();registration.active.postMessage({type:'REST_ALERT_STATE',id:null,generation:${notice.generation + 1}},[channel.port2]);});})()`,
    );
    await command("ServiceWorker.deliverPushMessage", {
      origin: base,
      registrationId: workerRegistration,
      data: JSON.stringify(notice),
    });
    await delay(400);
    await evaluate(
      `(async()=>{qa.must((await(await navigator.serviceWorker.ready).getNotifications()).length===0,'Cancelled or duplicated timers never notify again');})()`,
    );
  }
  if (isolation !== 404 || errors.length)
    throw Error(
      "Browser privacy/runtime errors: " +
        JSON.stringify({ isolation, errors }),
    );
  console.log(
    JSON.stringify({
      login: true,
      unifiedMachineCurl: true,
      activeSessionEditing: true,
      sessionEditPreservesPerformedSets: true,
      sessionEditOfflineRecovery: production,
      restTimerAlarm: true,
      backgroundRestPush: production,
      routineCreation: true,
      routineDuplication: true,
      duplicateDraftRecovery: true,
      weekCopyPreview: true,
      selectedWeekCopy: true,
      safeWeekCopyRetry: true,
      unifiedTricepsChoice: true,
      shoulderPressChoices: true,
      homeCardNavigation: true,
      stableSetNumber: true,
      previousExerciseReference: true,
      copyPreviousTargets: true,
      completedHistoryEditing: production,
      historyEditOfflineRecovery: production,
      historyEditConflictProtection: production,
      weeklyPlanning: true,
      privateGroups: true,
      groupInvites: true,
      invitationSurvivesLogin: true,
      explicitCheckins: true,
      weeklyGroupConsistency: true,
      personalEvents: true,
      groupChallenges: true,
      eventEditing: true,
      eventOfflineDraftRecovery: production,
      goalProgress: true,
      personalRecords: true,
      profilePreferences: true,
      homeWeeklyGoal: true,
      privateFriendsFeed: true,
      leaveGroup: true,
      agendaPreservesScroll: true,
      weeklyRescheduling: true,
      automaticPlanCompletion: production,
      offlineAgenda: production,
      agendaOfflineDraftRecovery: production,
      synchronizationOverview: production,
      truthfulSyncTimestamp: production,
      localDraftVisibility: production,
      pendingSaveRecovery: true,
      synchronization: true,
      mixedWorkout: true,
      completion: true,
      historyReload: true,
      routineSnapshot: true,
      chartBySeries: true,
      conflictResolution: true,
      cancellation: true,
      ownerIsolation: true,
      expiredLoginRecovery: true,
      passwordChange: true,
      passwordVisibility: true,
      registration: true,
      registrationOwnerIsolation: true,
      localPasswordRecovery: true,
      installManifest: production,
      releaseDetection: production,
      updatePreservesAccount: production,
      updateDefersActiveEdits: production,
      emptyGatewayRecovery: true,
      gatewayOfflineReload: production,
      coldOfflineReload: production,
      offlineStartAndCompletion: production,
      offlineLogoutIsolation: production,
      workoutDeletion: production,
      plainSetLabels: production,
      narrow,
      consoleErrors: errors.length,
      renderFree,
      startupSeconds,
      screenshots: directory,
    }),
  );
  await call("Browser.close");
} finally {
  if (renderFree && containerName) {
    const memory = spawnSync(
      "docker",
      [
        "exec",
        containerName,
        "cat",
        "/sys/fs/cgroup/memory.peak",
        "/sys/fs/cgroup/memory.max",
        "/sys/fs/cgroup/memory.events",
      ],
      { windowsHide: true, encoding: "utf8" },
    );
    if (memory.status === 0) {
      const [peak, limit, ...events] = memory.stdout.trim().split(/\r?\n/);
      const resources = {
        peakMiB: Number(peak) / 1024 ** 2,
        limitMiB: Number(limit) / 1024 ** 2,
        cpu: 0.1,
        events: events.join("; "),
      };
      await writeFile(
        path.join(directory, "render-free-resources.json"),
        JSON.stringify(resources, null, 2),
      );
      console.log(JSON.stringify({ renderFreeResources: resources }));
    }
  }
  if (containerName)
    spawnSync("docker", ["stop", containerName], {
      windowsHide: true,
      stdio: "ignore",
    });
  if (socket) socket.close();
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
}
