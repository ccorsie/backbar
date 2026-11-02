/** Basic process liveness: deliberately no database or configuration access. */
export function healthResponse() {
  return Response.json({ status: "ok" }, { status: 200, headers: { "Cache-Control": "no-store" } });
}