import { NextRequest, NextResponse } from "next/server";
import { gymPublicPath } from "@/modules/gym/lib/public-access";

export function proxy(request: NextRequest) {
  if (process.env.GYM_PUBLIC_MODE !== "true") return NextResponse.next();
  if (request.nextUrl.pathname === "/")
    return NextResponse.redirect(new URL("/academia", request.url));
  if (!gymPublicPath(request.nextUrl.pathname))
    return new NextResponse("Não encontrado.", { status: 404 });
  return NextResponse.next();
}
