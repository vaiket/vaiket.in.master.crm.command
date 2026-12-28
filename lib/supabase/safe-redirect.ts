export function safeRedirectPath(value: string | null): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) {
    return "/";
  }

  if (/[\\\u0000-\u001f\u007f]/.test(value)) {
    return "/";
  }

  try {
    const base = "https://command.vaiket.in";
    const target = new URL(value, base);

    if (target.origin !== base) return "/";

    const path = target.pathname + target.search + target.hash;

    if (path.startsWith("//")) return "/";

    return path;
  } catch {
    return "/";
  }
}
