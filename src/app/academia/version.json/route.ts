import { appVersion } from "@/modules/gym/lib/app-version";

export const dynamic = "force-static";

export function GET() {
  return Response.json(
    { version: appVersion },
    { headers: { "Cache-Control": "no-store" } },
  );
}
