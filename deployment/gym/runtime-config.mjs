export function gymRuntimeConfig(environment) {
  const database = environment.GYM_DATABASE_URL;
  if (!database || !/^(postgres(ql)?|postgresql\+psycopg):\/\//.test(database))
    throw Error(
      "Configure GYM_DATABASE_URL com o banco exclusivo da Academia.",
    );

  const origin =
    environment.GYM_PUBLIC_ORIGIN ||
    environment.RENDER_EXTERNAL_URL ||
    (environment.RAILWAY_PUBLIC_DOMAIN
      ? `https://${environment.RAILWAY_PUBLIC_DOMAIN}`
      : "");
  let parsedOrigin;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    // Do not include environment values in startup errors.
  }
  const localHttp =
    parsedOrigin?.protocol === "http:" &&
    environment.GYM_ALLOW_LOCAL_HTTP === "true" &&
    ["127.0.0.1", "localhost"].includes(parsedOrigin.hostname);
  if (
    !parsedOrigin ||
    parsedOrigin.origin !== origin ||
    (parsedOrigin.protocol !== "https:" && !localHttp)
  )
    throw Error(
      "Configure GYM_PUBLIC_ORIGIN com a origem HTTPS do app, sem caminho ou barra final.",
    );

  const port = Number(environment.PORT || 3000);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("PORT inválida.");
  return { database, origin, port };
}
