import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

test("the Vercel build preserves a public fallback, unknown slugs and private route precedence", async (t) => {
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
  await writeFile(join(root, "src/pages/[...slug].astro"), "Runtime page");
  await writeFile(join(root, "src/pages/editor.astro"), "Private route");
  await writeFile(
    join(root, "src/seed.astro"),
    "---\nexport function getStaticPaths() { return [{params:{slug:'nested/page'}}]; }\n---\nPublished page",
  );
  await build({
    root,
    output: "server",
    logLevel: "silent",
    configFile: false,
    // Bundle the adapter through the fixture’s linked development dependency.
    vite: { ssr: { noExternal: ["@astrojs/vercel"] } },
    adapter: cloakWpVercel({
      bypassToken: "test-build-token",
      prerender: { "/[...slug]": pathToFileURL(join(root, "src/seed.astro")) },
    }),
  });
  const out = join(root, ".vercel/output");
  const { routes } = JSON.parse(
    await readFile(join(out, "config.json"), "utf8"),
  );
  const routeFor = (path) =>
    routes.find((r) => r.src && new RegExp(r.src).test(path));
  const id = createHash("sha256")
    .update("/nested/page")
    .digest("hex")
    .slice(0, 24);
  assert.match(
    routeFor("/nested/page/").dest,
    new RegExp("^/_cloakwp-pages/" + id + "\\?"),
  );
  assert.match(routeFor("/new-page").dest, /^\/_isr\?/);
  assert.equal(routeFor("/editor").dest, "/_render");
  assert.equal(routeFor("/_cloakwp-pages/" + id).status, 404);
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
});
