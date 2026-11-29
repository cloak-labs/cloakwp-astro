import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createCloakWpRouteHandler } from "../dist/index.js";
import { createVercelRevalidator } from "../dist/vercel-revalidate.js";

function revalidator(request) {
  return createVercelRevalidator({
    origin: () => "https://frontend.example",
    bypassToken: () => "test-token",
    fetch: request,
  });
}

test("an unpublished page succeeds only when the deployment confirms its regenerated 404", async () => {
  const urls = [];
  await revalidator(async (url, options) => {
    urls.push(url.href);
    assert.equal(options.headers["x-prerender-revalidate"], "test-token");
    assert.equal(options.redirect, "manual");
    return new Response("Page not found", {
      status: 404,
      headers: { "x-vercel-cache": "REVALIDATED" },
    });
  })("/one/child/");
  assert.deepEqual(urls, [
    "https://frontend.example/one/child",
    "https://frontend.example/one/child/",
  ]);
  for (const [status, cache] of [
    [200, "HIT"],
    [404, "MISS"],
    [502, "REVALIDATED"],
  ]) {
    await assert.rejects(
      revalidator(
        async () =>
          new Response(null, { status, headers: { "x-vercel-cache": cache } }),
      )("/page"),
    );
  }
});

test("the adapter sends its bypass token only to its configured origin", async () => {
  const invalidate = revalidator(() => assert.fail("unexpected request"));
  for (const path of [
    "https://other.example/a",
    "//other.example/b",
    "/page?x=y",
    "/page#hash",
  ]) {
    await assert.rejects(invalidate(path));
  }
});

test("signed batches use the webhook credential and refresh shared indexes once", async () => {
  const paths = [];
  const route = createCloakWpRouteHandler({
    secret: () => undefined,
    revalidationSecret: () => "webhook-only",
    session: () => assert.fail("Unexpected editor session"),
    indexPaths: ["/sitemap.xml", "/llms.txt"],
    revalidatePath: (path) => {
      paths.push(path);
      if (path === "/retry") throw new Error("Temporary failure");
    },
  });
  const body = JSON.stringify({ paths: ["/updated", "/retry", "/updated/"] });
  const t = String(Math.floor(Date.now() / 1000));
  const headers = {
    "x-cloakwp-timestamp": t,
    "x-cloakwp-signature": createHmac("sha256", "webhook-only")
      .update(t + "." + body)
      .digest("hex"),
  };
  const request = (headers) =>
    new Request("https://frontend.example/api/cloakwp/revalidate", {
      method: "POST",
      body,
      headers,
    });
  assert.equal(
    (await route({ request: request({}), params: { route: "revalidate" } }))
      .status,
    401,
  );
  assert.deepEqual(paths, []);
  const response = await route({
    request: request(headers),
    params: { route: "revalidate" },
  });
  assert.equal(response.status, 207);
  assert.deepEqual(
    (await response.json()).results.map((x) => x.status),
    ["revalidated", "error"],
  );
  assert.deepEqual(paths, ["/updated", "/sitemap.xml", "/llms.txt", "/retry"]);
});
