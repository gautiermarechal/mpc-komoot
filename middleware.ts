import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// ADMIN_USERNAME / ADMIN_PASSWORD unset means no gate: local dev and any
// deployment that has not opted in stay open, matching every other optional
// env var in this app (OPENROUTER_API_KEY, MAPBOX_ACCESS_TOKEN, ...).
export function middleware(request: NextRequest): NextResponse {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  if (!username || !password) return NextResponse.next();

  const header = request.headers.get("authorization");
  if (header?.startsWith("Basic ")) {
    const [providedUser, providedPassword] = Buffer.from(header.slice(6), "base64")
      .toString("utf8")
      .split(":");
    if (providedUser === username && providedPassword === password) {
      return NextResponse.next();
    }
  }

  return new NextResponse("Authentication required.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Trace", charset="UTF-8"' }
  });
}

export const config = {
  matcher: "/((?!_next/static|_next/image|favicon.ico).*)"
};
