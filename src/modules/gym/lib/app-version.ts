export const appVersion = process.env.NEXT_PUBLIC_GYM_VERSION || "development";

export async function readAppVersion(
  fetcher: typeof fetch = fetch,
): Promise<string> {
  const response = await fetcher("/academia/version.json", {
    cache: "no-store",
    credentials: "omit",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error("Servidor indisponível.");
  const payload: unknown = await response.json();
  if (
    !payload ||
    typeof payload !== "object" ||
    !("version" in payload) ||
    typeof payload.version !== "string" ||
    !/^[a-f0-9-]{36}$/.test(payload.version)
  )
    throw Error("Versão indisponível.");
  return payload.version;
}
