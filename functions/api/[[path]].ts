interface Env {
  UNKNOWN_API: Fetcher;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  // Forward REST and WebSocket requests to the Worker through a same-origin
  // Pages service binding. This keeps the guest cookie first-party in browsers.
  if (!context.env.UNKNOWN_API) return Response.json({error: "Chat service unavailable. Check the deployment service binding."}, {status: 503, headers: {"cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"}});
  try { return await context.env.UNKNOWN_API.fetch(context.request); }
  catch { return Response.json({error: "Chat service temporarily unavailable."}, {status: 503, headers: {"cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer"}}); }
};