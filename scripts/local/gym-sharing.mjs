/** Inspect only the HTTPS entry owned by this Academia installation. */
export function inspectGymSharing(configuration, origin, target) {
  const expected = `${new URL(origin).hostname}:443`;
  const tcp = Object.entries(configuration.TCP || {});
  const web = Object.entries(configuration.Web || {});
  const funnel = Object.entries(configuration.AllowFunnel || {});
  if (
    tcp.some(([port, entry]) => port !== "443" || entry.HTTPS !== true) ||
    web.some(
      ([host, site]) =>
        host !== expected ||
        Object.entries(site.Handlers || {}).some(
          ([pathname, handler]) => pathname !== "/" || handler.Proxy !== target,
        ),
    ) ||
    funnel.some(([host, enabled]) => enabled && host !== expected)
  )
    throw Error(
      "Ja existe outro servico no Tailscale. A configuracao existente foi preservada.",
    );
  const configured = web.some(
    ([, site]) => site.Handlers?.["/"]?.Proxy === target,
  );
  return { configured, public: configuration.AllowFunnel?.[expected] === true };
}
