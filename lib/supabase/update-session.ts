import { createServerClient, type SetAllCookies } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

const telephonyServerPaths = new Set([
  "/api/telephony/vobiz/answer",
  "/api/telephony/vobiz/events",
  "/api/telephony/vobiz/media-turn",
  "/api/telephony/vobiz/media-event",
  "/api/telephony/vobiz/recording",
]);

export async function updateSession(request: NextRequest) {
  let response = NextResponse.next({ request });
  const pathname = request.nextUrl.pathname;
  const isStatic = pathname.startsWith("/_next") || pathname.startsWith("/favicon");
  // These server-to-server routes validate Vobiz signatures or the edge secret in their handlers.
  // Skip the unrelated Supabase user lookup for every media turn and recording callback.
  if (isStatic || pathname.startsWith("/api/health") || telephonyServerPaths.has(pathname)) return response;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    return new NextResponse("Service unavailable", { status: 503 });
  }
  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(values: Parameters<SetAllCookies>[0]) {
        values.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        values.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  const { data: { user } } = await supabase.auth.getUser();
  const isLogin = pathname === "/login";
  if ((!user && !isLogin) || (user && isLogin)) {
    const origin = process.env.CRM_PUBLIC_ORIGIN;
    if (process.env.NODE_ENV === "production" && origin !== "https://command.vaiket.in") {
      return new NextResponse("Service unavailable", { status: 503 });
    }

    const target = new URL(
      user ? "/" : "/login",
      origin || request.nextUrl.origin,
    );

    if (!user) {
      target.searchParams.set("next", pathname);
    }

    const redirect = NextResponse.redirect(target);
    response.cookies.getAll().forEach((cookie) => {
      redirect.cookies.set(cookie);
    });

    return redirect;
  }
  return response;
}
