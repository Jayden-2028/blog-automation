type MiddlewareContext = {
  request: Request;
  next: () => Promise<Response>;
};

const CANONICAL_ORIGIN = "https://silsokmoney.com";
const REDIRECT_HOSTNAMES = new Set(["silsok-note.pages.dev", "www.silsokmoney.com"]);

export async function onRequest(context: MiddlewareContext): Promise<Response> {
  const url = new URL(context.request.url);

  if (REDIRECT_HOSTNAMES.has(url.hostname)) {
    const target = `${CANONICAL_ORIGIN}${url.pathname}${url.search}`;
    return Response.redirect(target, 301);
  }

  const response = await context.next();

  if (url.hostname.endsWith(".silsok-note.pages.dev")) {
    const headers = new Headers(response.headers);
    headers.set("X-Robots-Tag", "noindex, nofollow");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }

  return response;
}
