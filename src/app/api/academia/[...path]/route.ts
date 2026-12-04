import { proxyGymRequest } from "@/modules/gym/server/proxy";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function handle(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
) {
  const { path } = await context.params;
  return proxyGymRequest(request, path, {
    baseUrl: process.env.GYM_API_URL,
    setupKey: process.env.GYM_APP_SETUP_KEY,
    publicOrigin:
      process.env.GYM_PUBLIC_MODE === "true"
        ? process.env.GYM_PUBLIC_ORIGIN
        : undefined,
  });
}

export { handle as GET, handle as POST, handle as PUT, handle as DELETE };
