const cookieName = "gym_access";
const uuid = "[a-fA-F0-9-]{36}";
const paths = new Map<string, RegExp>([
  [
    "GET",
    new RegExp(
      `^(health|me|catalog|routines|workouts|history|notifications/config|groups|groups/${uuid}|groups/${uuid}/events|events|events/${uuid}|records|social/activity|auth/setup|workouts/${uuid}|schedule/${uuid}|schedule/week/\\d{4}-\\d{2}-\\d{2})$`,
    ),
  ],
  [
    "POST",
    new RegExp(
      `^(auth/(login|register|logout|setup|password)|workouts|workouts/${uuid}/(complete|cancel)|groups|groups/join|groups/${uuid}/(invite|leave)|events/${uuid}/(join|leave)|schedule/copy-week)$`,
    ),
  ],
  [
    "PUT",
    new RegExp(
      `^(me|notifications/(subscriptions|rest)/${uuid}|(routines|workouts|schedule|events)/${uuid}|workouts/${uuid}/history|groups/${uuid}/checkins/${uuid})$`,
    ),
  ],
  [
    "DELETE",
    new RegExp(
      `^(notifications/subscriptions/${uuid}|(workouts|schedule|groups|events)/${uuid}|groups/${uuid}/checkins/${uuid})$`,
    ),
  ],
]);

export async function proxyGymRequest(
  request: Request,
  segments: string[],
  options: {
    fetch?: typeof fetch;
    baseUrl?: string;
    setupKey?: string;
    publicOrigin?: string;
  } = {},
) {
  const path = segments.join("/");
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "application/json",
  });
  const reply = (detail: string, status: number) =>
    Response.json({ detail }, { status, headers });
  if (!paths.get(request.method)?.test(path))
    return reply("Rota não encontrada.", 404);
  const requestUrl = new URL(request.url);
  // Next's internal URL can use localhost while the browser uses 127.0.0.1.
  // Compare against the actual Host header, never a client forwarded host.
  const expectedOrigin =
    options.publicOrigin ||
    `${requestUrl.protocol}//${request.headers.get("host") || requestUrl.host}`;
  if (
    request.method !== "GET" &&
    request.headers.get("origin") !== expectedOrigin
  )
    return reply("Origem da solicitação inválida.", 403);
  const auth = request.headers
    .get("cookie")
    ?.split(";")
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1);
  const isLogin = path === "auth/login" || path === "auth/register";
  const isSetup = path === "auth/setup";
  if (!isLogin && !isSetup && path !== "health" && !auth)
    return reply("Entre para acessar seus treinos.", 401);
  const upstreamHeaders = new Headers({ "Content-Type": "application/json" });
  if (auth) upstreamHeaders.set("Authorization", `Bearer ${auth}`);
  if (isSetup) {
    if (!options.setupKey)
      return reply("Configuração inicial indisponível.", 404);
    upstreamHeaders.set("X-App-Setup-Key", options.setupKey);
  }
  let body: string | undefined;
  if (request.method !== "GET") {
    body = await request.text();
    if (new TextEncoder().encode(body).length > 300_000)
      return reply("Treino muito grande.", 413);
    if (
      body &&
      !request.headers.get("content-type")?.startsWith("application/json")
    )
      return reply("Envie os dados como JSON.", 415);
  }
  try {
    const target = new URL(
      `/${path}`,
      options.baseUrl || "http://127.0.0.1:8001",
    );
    if (path === "workouts" && request.method === "GET") {
      target.searchParams.set("limit", "200");
      const before = requestUrl.searchParams.get("before");
      if (before !== null) {
        if (
          !/^[a-fA-F0-9]{8}-(?:[a-fA-F0-9]{4}-){3}[a-fA-F0-9]{12}$/.test(before)
        )
          return reply("Página de histórico inválida.", 422);
        target.searchParams.set("before", before);
      }
    }
    const result = await (options.fetch || fetch)(target, {
      method: request.method,
      headers: upstreamHeaders,
      body: body || undefined,
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    const secure =
      options.publicOrigin?.startsWith("https://") ||
      requestUrl.protocol === "https:"
        ? "; Secure"
        : "";
    const cookie = (token: string, maxAge: number) =>
      `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/api/academia; Max-Age=${maxAge}${secure}`;
    if (
      result.status === 401 ||
      path === "auth/logout" ||
      (path === "auth/password" && result.ok)
    )
      headers.set("Set-Cookie", cookie("", 0));
    if (result.status === 204)
      return new Response(null, { status: 204, headers });
    const data = await result.json();
    if (isLogin && result.ok) {
      if (
        typeof data.access_token !== "string" ||
        !/^[A-Za-z0-9_-]{20,200}$/.test(data.access_token)
      )
        return reply("Resposta de acesso inválida.", 502);
      headers.set(
        "Set-Cookie",
        cookie(data.access_token, Math.min(data.expires_in || 86400, 86400)),
      );
      return Response.json(
        { authenticated: true },
        { status: result.status, headers },
      );
    }
    return Response.json(data, { status: result.status, headers });
  } catch {
    return reply(
      "Não foi possível conectar ao servidor de treinos. Seus registros locais foram mantidos.",
      503,
    );
  }
}
