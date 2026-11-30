import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { build } from "astro";
import { cloakWpVercel } from "../dist/vercel.js";

for (const [base, trailingSlash, format] of [
  ["/", "ignore", "directory"],
  ["/agency", "ignore", "file"],
  ["/agency", "always", "directory"],
  ["/agency", "never", "directory"],
]) {
  test(`Vercel fallbacks and cache keys under ${base} with ${trailingSlash} slashes and ${format} output`, async (t) => {
    const prefix = base === "/" ? "" : base;
    const canonical = (path) =>
      prefix + path + (trailingSlash === "always" ? "/" : "");
    const root = await mkdtemp(
      fileURLToPath(new URL("../.fixture-", import.meta.url)),
    );
    t.after(() => rm(root, { recursive: true, force: true }));
    await symlink(
      fileURLToPath(new URL("../node_modules", import.meta.url)),
      join(root, "node_modules"),
      "dir",
    );
    await mkdir(join(root, "src/pages"), { recursive: true });
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    await writeFile(
      join(root, "src/pages/[...slug].astro"),
      "Runtime page {Astro.params.slug ?? 'home'}",
    );
    await writeFile(join(root, "src/pages/editor.astro"), "Private route");
    await writeFile(
      join(root, "src/seed.astro"),
      "---\nexport function getStaticPaths() { return [{params:{slug:'nested/page'}},{params:{slug:'café'}}]; }\n---\nPublished page",
    );
    const library = new URL("../dist/index.js", import.meta.url).href;
    await mkdir(join(root, "src/pages/api/cloakwp"), { recursive: true });
    await mkdir(join(root, "src/pages/draft"), { recursive: true });
    await writeFile(
      join(root, "src/pages/api/cloakwp/[...route].ts"),
      `
    import { createCloakWpRouteHandler } from "${library}";
    export const ALL = createCloakWpRouteHandler({secret: () => "test-editor", session: () => ({}), previewPathname: p => "/draft" + p});
  `,
    );
    await writeFile(
      join(root, "src/pages/draft/[...slug].ts"),
      `
    import { getCloakWpPreview } from "${library}";
    export async function GET({url,cookies,params}) {
      const page = await getCloakWpPreview({url:new URL("/" + params.slug, url),cookies,secret:"test-editor"});
      return new Response(page ? "draft " + page.data.postId : "Preview unavailable", {status:page ? 200 : 401,headers:{"Cache-Control":"private, no-store"}});
    }
  `,
    );
    await writeFile(
      join(root, "src/pages/sitemap.xml.ts"),
      'export const GET = () => new Response("<urlset/>")',
    );
    await writeFile(
      join(root, "src/seed.xml.ts"),
      'export const GET = () => new Response("<urlset/>", {headers:{"Content-Type":"application/xml"}})',
    );
    await build({
      root,
      base,
      trailingSlash,
      build: { format },
      output: "server",
      logLevel: "silent",
      configFile: false,
      // Bundle the adapter through the fixture’s linked development dependency.
      vite: {
        ssr: { noExternal: ["@astrojs/vercel", "cloakwp", /^@cloakui\//] },
      },
      adapter: cloakWpVercel({
        bypassToken: "test-build-token",
        prerender: {
          "/[...slug]": pathToFileURL(join(root, "src/seed.astro")),
          "/sitemap.xml": pathToFileURL(join(root, "src/seed.xml.ts")),
        },
      }),
    });
    const out = join(root, ".vercel/output");
    const { routes } = JSON.parse(
      await readFile(join(out, "config.json"), "utf8"),
    );
    const routeFor = (path) =>
      routes.find((r) => r.src && new RegExp(r.src).test(path));
    const id = createHash("sha256")
      .update(canonical("/nested/page"))
      .digest("hex")
      .slice(0, 24);
    assert.match(
      routeFor(canonical("/nested/page")).dest,
      new RegExp("^/_cloakwp-pages/" + id + "\\?"),
    );
    assert.match(routeFor(canonical("/new-page")).dest, /^\/_isr\?/);
    assert.equal(routeFor(canonical("/editor")).dest, "/_render");
    assert.equal(routeFor("/_cloakwp-pages/" + id).status, 404);
    assert.match(routeFor(canonical("/caf%C3%A9")).dest, /^\/_cloakwp-pages\//);
    assert.match(routeFor(prefix + "/sitemap.xml").dest, /^\/_cloakwp-pages\//);
    if (prefix)
      assert.doesNotMatch(
        routeFor("/nested/page")?.dest ?? "",
        /_cloakwp-pages/,
      );
    const dynamic = routeFor(canonical("/new-page"));
    if (trailingSlash === "ignore") {
      const capture = new RegExp(dynamic.src);
      assert.equal(
        capture.exec(prefix + "/new-page/")[1],
        prefix + "/new-page",
      );
      assert.equal(capture.exec(prefix + "/new-page")[1], prefix + "/new-page");
      if (prefix) {
        assert.equal(capture.exec(prefix)[1], prefix);
        assert.equal(capture.exec(prefix + "/")[1], prefix);
      }
    }
    const dir = join(out, "functions/_cloakwp-pages");
    const config = JSON.parse(
      await readFile(join(dir, id + ".prerender-config.json"), "utf8"),
    );
    assert.equal(config.bypassToken, "test-build-token");
    assert.match(config.initialHeaders["Content-Type"], /^text\/html/);
    assert.match(
      await readFile(join(dir, config.fallback), "utf8"),
      /Published page/,
    );
    async function loadFunction(name) {
      const directory = join(out, "functions", name + ".func");
      const { handler } = JSON.parse(
        await readFile(join(directory, ".vc-config.json"), "utf8"),
      );
      return (await import(pathToFileURL(join(directory, handler)).href))
        .default;
    }
    const origin = "https://preview.example";
    const isr = await loadFunction("_isr");
    for (const [path, slug] of [
      [canonical("/nested/page"), "nested/page"],
      [canonical("/new-page"), "new-page"],
      [canonical("/caf%C3%A9"), "café"],
    ]) {
      const { src, dest } = routeFor(path);
      const target = dest.replace("$1", () =>
        encodeURIComponent(new RegExp(src).exec(path)[1]),
      );
      const page = await isr.fetch(new Request(origin + target));
      assert.equal(page.status, 200, path);
      assert.match(await page.text(), new RegExp("Runtime page " + slug), path);
    }
    if (base !== "/") return;
    const rootRule = routeFor("/");
    assert.equal(new RegExp(rootRule.src).exec("/")[1], "/");
    const runtime = await loadFunction("_render");
    const request = (path, cookie) =>
      runtime.fetch(
        new Request(origin + path, { headers: cookie ? { cookie } : {} }),
      );
    const payload = Buffer.from(
      JSON.stringify({
        pathname: "/sample",
        previewKey: "post-17",
        exp: Math.floor(Date.now() / 1000) + 300,
      }),
    ).toString("base64url");
    const token =
      payload +
      "." +
      createHmac("sha256", "test-editor").update(payload).digest("base64url");
    const entry = await request(
      "/api/cloakwp/preview?" +
        new URLSearchParams({
          token,
          pathname: "/sample",
          postId: "17",
          postType: "page",
        }),
    );
    assert.equal(entry.status, 307);
    assert.equal(entry.headers.get("location"), "/draft/sample");
    const setCookie = entry.headers.get("set-cookie");
    assert.match(setCookie, /Path=\/draft\/sample/i);
    assert.match(setCookie, /HttpOnly/i);
    const draft = await request("/draft/sample", setCookie.split(";")[0]);
    assert.equal(await draft.text(), "draft 17");
    assert.match(draft.headers.get("cache-control"), /no-store/);
    const exit = await request("/api/cloakwp/exit-preview?pathname=/sample");
    assert.equal(exit.status, 307);
    assert.match(exit.headers.get("set-cookie"), /Path=\/draft\/sample/i);
    assert.match(
      exit.headers.get("set-cookie"),
      /Max-Age=0|Expires=Thu, 01 Jan 1970/i,
    );
    assert.equal((await request("/draft/sample")).status, 401);
  });
}
