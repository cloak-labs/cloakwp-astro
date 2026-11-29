import vercel from "@astrojs/vercel";
import type { AstroIntegration } from "astro";
import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const seeds = "_cloakwp-build";
const functions = "_cloakwp-pages";
const escapeRegex = (path: string) =>
  path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const normalizeRegex = (source: string) => source.replaceAll("\\/", "/");

type Route = { src?: string; dest?: string; handle?: string; status?: number };
type VercelOptions = NonNullable<Parameters<typeof vercel>[0]>;
export interface CloakWpVercelOptions {
  /** Public on-demand Astro patterns and their build-time entrypoints. */
  prerender: Record<string, string | URL>;
  bypassToken: string;
  expiration?: number | false;
  vercel?: Omit<VercelOptions, "isr" | "middlewareMode" | "edgeMiddleware">;
}
const types: Record<string, string> = {
  html: "text/html",
  xml: "application/xml",
  txt: "text/plain",
};

/** Decorate Astro's Vercel adapter with build-time fallbacks for selected public ISR routes. */
export function cloakWpVercel({
  prerender,
  bypassToken,
  expiration = 86400,
  vercel: options,
}: CloakWpVercelOptions): AstroIntegration {
  if (!bypassToken)
    throw new Error("A server-side Vercel ISR bypass token is required.");
  const adapter = vercel({ ...options, isr: { expiration, bypassToken } });
  const hooks = adapter.hooks;
  const publicSources = new Set<string>();
  return {
    ...adapter,
    hooks: {
      ...hooks,
      async "astro:config:setup"(context) {
        await hooks["astro:config:setup"]?.(context);
        for (const [pattern, entrypoint] of Object.entries(prerender)) {
          context.injectRoute({
            pattern: "/" + seeds + (pattern === "/" ? "" : pattern),
            entrypoint,
            prerender: true,
          });
        }
        // The upstream adapter registers its static-output copy in this hook.
        // Run after that copy so the archive contains only ISR fallbacks for these pages.
        context.updateConfig({
          integrations: [
            {
              name: "cloakwp:vercel-prerender",
              hooks: {
                "astro:build:done": async () => {
                  await writeFallbacks(
                    fileURLToPath(
                      new URL(".vercel/output/", context.config.root),
                    ),
                    publicSources,
                  );
                },
              },
            },
          ],
        });
      },
      async "astro:routes:resolved"(context) {
        await hooks["astro:routes:resolved"]?.(context);
        publicSources.clear();
        for (const pattern of Object.keys(prerender)) {
          const route = context.routes.find(
            (r) => r.pattern === pattern && !r.isPrerendered,
          );
          if (!route)
            throw new Error("Missing public on-demand Astro route " + pattern);
          // @astrojs/vercel wraps the whole match to forward the original path as $1.
          publicSources.add(
            normalizeRegex(
              "^(" + route.patternRegex.source.slice(1, -1) + ")$",
            ),
          );
        }
      },
    },
  };
}

async function writeFallbacks(out: string, publicSources: Set<string>) {
  const manifestPath = join(out, "config.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    routes: Route[];
  };
  const nativeConfig = JSON.parse(
    await readFile(join(out, "functions/_isr.prerender-config.json"), "utf8"),
  );
  const publicRoutes = new Map<
    Route,
    { pattern: RegExp; fallbacks: Route[] }
  >();
  for (const rule of manifest.routes) {
    if (!rule.src || !rule.dest?.startsWith("/_isr?")) continue;
    const source = normalizeRegex(rule.src);
    if (publicSources.has(source)) {
      if (!rule.dest.includes("$1"))
        throw new Error("Missing Vercel ISR path capture.");
      publicRoutes.set(rule, { pattern: new RegExp(source), fallbacks: [] });
    } else {
      // Request-specific routes (including editor sessions and forms) keep normal SSR.
      rule.dest = "/_render";
    }
  }
  const filesystem = manifest.routes.findIndex(
    (rule) => rule.handle === "filesystem",
  );
  if (
    filesystem < 0 ||
    !publicRoutes.size ||
    publicRoutes.size !== publicSources.size
  ) {
    throw new Error(
      "The Vercel adapter did not emit the expected public ISR routes.",
    );
  }
  const seedDir = join(out, "static", seeds);
  const fnDir = join(out, "functions", functions);
  await mkdir(fnDir, { recursive: true });
  let fallbackCount = 0;
  for (const entry of await readdir(seedDir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const location = relative(seedDir, file).split(sep).join("/");
    const ext = entry.name.split(".").pop()!;
    if (!types[ext])
      throw new Error("Unexpected prerender content type " + location);
    const pathname =
      "/" + location.replace(/(?:^|\/)index\.html$/, "").replace(/\.html$/, "");
    const publicPath = encodeURI(pathname);
    const route = [...publicRoutes.entries()].find(
      ([, route]) =>
        route.pattern.test(publicPath) || route.pattern.test(publicPath + "/"),
    );
    if (!route) throw new Error("No public ISR route accepts " + pathname);
    const [rule, { fallbacks }] = route;
    const id = createHash("sha256").update(pathname).digest("hex").slice(0, 24);
    const asset = join(fnDir, id);
    const fallback = asset + ".prerender-fallback." + ext;
    await rename(file, fallback);
    await symlink(
      relative(dirname(asset), join(out, "functions/_isr.func")),
      asset + ".func",
      "dir",
    );
    await writeFile(
      asset + ".prerender-config.json",
      JSON.stringify({
        ...nativeConfig,
        fallback: basename(fallback),
        initialHeaders: { "Content-Type": types[ext] + "; charset=utf-8" },
      }),
    );
    // The platform calls an ISR function by its internal path. Keep the official
    // adapter's signed original-path parameter so Astro matches the public route.
    fallbacks.push({
      src: pathname === "/" ? "^/$" : "^" + escapeRegex(publicPath) + "/?$",
      dest: rule
        .dest!.replace("/_isr?", "/" + functions + "/" + id + "?")
        .replace("$1", encodeURIComponent(pathname)),
    });
    fallbackCount++;
  }
  if (!fallbackCount)
    throw new Error("The Astro build produced no ISR fallbacks.");
  await rm(seedDir, { recursive: true });
  manifest.routes.splice(filesystem, 0, {
    src: "^/(?:_cloakwp-(?:build|pages)|_isr|_render)(?:/.*)?$",
    status: 404,
  });
  // Keep static files and higher-priority request-specific routes ahead of the fallback.
  manifest.routes = manifest.routes.flatMap((rule) => [
    ...(publicRoutes.get(rule)?.fallbacks ?? []),
    rule,
  ]);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
}
