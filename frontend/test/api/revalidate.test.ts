import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidateTag = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidateTag }));

import * as route from "@/app/api/revalidate/route";
import { CACHE_TAGS } from "@/lib/cacheTags";

const call = (body?: string, authorization?: string) =>
  route.POST(new Request("http://localhost/api/revalidate", {
    method: "POST",
    body,
    headers: authorization ? { authorization } : {},
  }));

describe("POST /api/revalidate", () => {
  beforeEach(() => {
    revalidateTag.mockReset();
    vi.stubEnv("REVALIDATE_SECRET", "s3cret-value");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("refuses to run without a configured secret", async () => {
    vi.stubEnv("REVALIDATE_SECRET", "");
    expect((await call(undefined, "Bearer ")).status).toBe(503);
    expect(revalidateTag).not.toHaveBeenCalled();
  });

  it.each([undefined, "Bearer wrong", "Bearer s3cret-valu", "s3cret-value", "Basic s3cret-value"])(
    "rejects %s",
    async (authorization) => {
      expect((await call(undefined, authorization)).status).toBe(401);
      expect(revalidateTag).not.toHaveBeenCalled();
    },
  );

  it("refreshes every tag by default and keeps old data while it does", async () => {
    const response = await call(undefined, "Bearer s3cret-value");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, revalidated: [...CACHE_TAGS] });
    expect(revalidateTag.mock.calls).toEqual(CACHE_TAGS.map((tag) => [tag, "max"]));
  });

  it("refreshes only the tags asked for", async () => {
    const response = await call(JSON.stringify({ tags: ["scores", "scores", "news"] }), "Bearer s3cret-value");
    expect(await response.json()).toEqual({ ok: true, revalidated: ["scores", "news"] });
    expect(revalidateTag).toHaveBeenCalledTimes(2);
  });

  it.each(["not json", "[]", "null", '{"tags":[]}', '{"tags":"scores"}', '{"tags":["scores","other"]}'])(
    "rejects the body %s",
    async (body) => {
      expect((await call(body, "Bearer s3cret-value")).status).toBe(400);
      expect(revalidateTag).not.toHaveBeenCalled();
    },
  );

  it("only answers POST", () => {
    expect(Object.keys(route).filter((name) => /^[A-Z]+$/.test(name))).toEqual(["POST"]);
  });
});
