import assert from "node:assert/strict";
import test from "node:test";
import { createCloakWpRouteHandler, getCloakWpPreview } from "../dist/index.js";

test("a publish webhook for an old CMS slug invalidates both spellings of the frontend route", async () => {
  const invalidated = [];
  const handler = createCloakWpRouteHandler({
    secret: () => "local-test-secret",
    session: () => ({
      wordpressUrl: "https://wp.example",
      secret: "local-test-secret",
    }),
    canonicalPathname: (path) => path.replace(/^\/project\/?$/, "/projects/"),
  });
  const response = await handler({
    request: new Request("https://example.test/api/cloakwp/revalidate", {
      method: "POST",
      headers: { authorization: "Bearer local-test-secret" },
      body: JSON.stringify({ paths: ["/project/"] }),
    }),
    params: { route: "revalidate" },
    cache: { enabled: true, invalidate: ({ path }) => invalidated.push(path) },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(invalidated, ["/projects/", "/projects"]);
});

test("preview sessions apply to their own pathname until expiry", async () => {
  const record = {
    pathname: "/projects",
    expires: Date.now() + 60000,
    data: { postId: "10" },
  };
  const session = { get: async () => record };
  const lookup = (path) =>
    getCloakWpPreview({ session, url: new URL(path, "https://example.test") });
  assert.deepEqual(await lookup("/projects/"), {
    enabled: true,
    pathname: "/projects",
    data: record.data,
  });
  assert.equal(await lookup("/projects/next"), undefined);
  record.expires = Date.now() - 1000;
  assert.equal(await lookup("/projects"), undefined);
});

test("the webhook finishes invalidation before scheduling optional standalone page warming", async (t) => {
  const refreshed = [];
  const fetched = [];
  let warm;
  t.mock.method(globalThis, "fetch", async (url) => {
    fetched.push(url.href);
    return new Response("page");
  });
  const handler = createCloakWpRouteHandler({
    secret: () => "test",
    session: () => ({}),
    indexPaths: ["/sitemap.xml"],
    warmOrigin: "https://frontend.example",
    afterResponse: (work) => {
      warm = work;
    },
  });
  const response = await handler({
    request: new Request("https://frontend.example/api/cloakwp/revalidate", {
      method: "POST",
      headers: { authorization: "Bearer test" },
      body: JSON.stringify({ paths: ["/article/", "/article"] }),
    }),
    params: { route: "revalidate" },
    cache: { enabled: true, invalidate: ({ path }) => refreshed.push(path) },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(refreshed.sort(), [
    "/article",
    "/article/",
    "/sitemap.xml",
    "/sitemap.xml/",
  ]);
  assert.deepEqual(fetched, []);
  await warm();
  assert.deepEqual(fetched, [
    "https://frontend.example/article",
    "https://frontend.example/sitemap.xml",
  ]);
});
