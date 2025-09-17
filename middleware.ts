import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

// Rotte pubbliche: home e API di logout
const PUBLIC = [/^\/$/, /^\/api\/logout$/];

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((rx) => rx.test(pathname))) return NextResponse.next();

  const user = process.env.BASIC_USER || "atheria";
  const pass = process.env.BASIC_PASS || "";

  const header = req.headers.get("authorization") || "";
  if (header.startsWith("Basic ")) {
    const base64 = header.split(" ")[1] || "";
    const [u, p] = atob(base64).split(":");
    if (u === user && p === pass) return NextResponse.next();
  }

  return new NextResponse("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Atheria", charset="UTF-8"' },
  });
}

export const config = {
  matcher: ["/((?!.+\\.[\\w]+$|_next).*)", "/(api|trpc)(.*)"],
};
