export function acceptsStockmanAdminOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || origin === new URL(request.url).origin) return true;
  const incoming = URL.parse(origin);
  const host = request.headers.get("host");
  return process.env.NODE_ENV === "development" && !!incoming && ["127.0.0.1","localhost"].includes(incoming.hostname)
    && incoming.host === host && request.headers.get("sec-fetch-site") === "same-origin";
}
