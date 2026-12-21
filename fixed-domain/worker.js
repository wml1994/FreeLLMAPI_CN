// Fixed-domain reverse proxy for the local LLM gateway.
// Public: https://llm.mlwang.us.ci/v1/*  (only /v1/* is exposed)
// Backend: current Pinggy tunnel URL, stored in KV (key "backend_url")
// and updated by bin/update-backend.py whenever the tunnel rotates.
// Auth is unchanged: the gateway itself checks the Bearer token.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/v1/")) {
      return new Response("not found", { status: 404 });
    }
    const backend = (await env.GATEWAY_KV.get("backend_url")) || env.BACKEND_URL;
    if (!backend) {
      return Response.json(
        { error: { message: "gateway backend not registered yet", type: "proxy_error" } },
        { status: 502 },
      );
    }
    const target = backend.replace(/\/$/, "") + url.pathname + url.search;
    const headers = new Headers(request.headers);
    headers.delete("host");
    headers.set("ngrok-skip-browser-warning", "1");
    const init = { method: request.method, headers, redirect: "manual" };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = request.body;
      init.duplex = "half";
    }
    try {
      const resp = await fetch(target, init);
      const out = new Headers(resp.headers);
      out.delete("content-encoding");
      out.delete("content-length");
      return new Response(resp.body, { status: resp.status, headers: out });
    } catch (e) {
      return Response.json(
        { error: { message: "gateway backend unreachable, tunnel may be rotating; retry in a minute", type: "proxy_error" } },
        { status: 502 },
      );
    }
  },
};
