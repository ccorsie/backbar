import { expect, it } from "vitest";
import { healthResponse } from "@/lib/health";

it("returns only public liveness information with HTTP 200 and no caching", async () => {
  const response = healthResponse();
  expect(response.status).toBe(200);
  expect(response.headers.get("Content-Type")).toContain("application/json");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toEqual({ status: "ok" });
});