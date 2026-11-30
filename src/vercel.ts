import vercel from "@astrojs/vercel";
import type { AstroIntegration, AstroConfig, RouteToHeaders } from "astro";
import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalVercelPath } from "./vercel-path.js";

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
  const publicSources = new Map<string, string>();
  let generated: RouteToHeaders = new Map();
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
                "astro:build:generated": ({ routeToHeaders }) => {
                  generated = routeToHeaders;
                },
                "astro:build:done": async ({ assets, dir }) => {
                  await writeFallbacks(
                    fileURLToPath(
                      new URL(".vercel/output/", context.config.root),
                    ),
                    publicSources,
                    generated,
                    assets,
                    dir,
                    context.config,
                  );
                },
              },
            } satisfies AstroIntegration,
          ],
        });
      },
      async "astro:config:done"(context) {
        // Collect the public integration API's concrete paths for both pages and endpoints.
        await hooks["astro:config:done"]?.({
          ...context,
          setAdapter(adapter) {
            context.setAdapter({
              ...adapter,
              adapterFeatures: {
                ...adapter.adapterFeatures,
                staticHeaders: true,
              },
            });
          },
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
          publicSources.set(
            normalizeRegex(
              "^(" + route.patternRegex.source.slice(1, -1) + ")$",
            ),
            pattern,
          );
        }
      },
    },
  };
}

async function writeFallbacks(
  out: string,
  publicSources: Map<string, string>,
  generated: RouteToHeaders,
  assets: Map<string, URL[]>,
  dir: URL,
  config: Pick<AstroConfig, "base" | "trailingSlash">,
) {
  const base = config.base.replace(/\/+$/, "");
  const manifestPath = join(out, "config.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    routes: Route[];
  };
  const nativeConfig = JSON.parse(
    await readFile(join(out, "functions/_isr.prerender-config.json"), "utf8"),
  );
  const publicRoutes = new Map<
    Route,
    { pattern: string; fallbacks: Route[] }
  >();
  for (const rule of manifest.routes) {
    if (!rule.src || !rule.dest?.startsWith("/_isr?")) continue;
    const source = normalizeRegex(rule.src);
    const pattern = publicSources.get(source);
    if (pattern) {
      if (!rule.dest.includes("$1"))
        throw new Error("Missing Vercel ISR path capture.");
      publicRoutes.set(rule, { pattern, fallbacks: [] });
      // The original-path capture is also Vercel's cache key for previously unseen slugs.
      // Give both slash spellings one key when Astro accepts either spelling.
      let routeBody = source.slice(2, -2);
      if (config.trailingSlash === "ignore" && routeBody.endsWith("/?")) {
        routeBody = routeBody.slice(0, -2);
        // An empty optional rest segment on /base/ or /news/ must leave the
        // slash outside the cache key. The site root itself still uses "/".
        const rest = "(?:/(.*?))?";
        if ((base || routeBody !== rest) && routeBody.endsWith(rest)) {
          routeBody = routeBody.slice(0, -rest.length) + "(?:/(.+?))?";
        }
        rule.src = "^(" + escapeRegex(base) + routeBody + ")/?$";
      } else {
        rule.src = "^(" + escapeRegex(base) + routeBody + ")$";
      }
    } else {
      // Request-specific routes (including editor sessions and forms) keep normal SSR.
      rule.dest = "/_render";
      if (base) rule.src = "^" + escapeRegex(base) + source.slice(1);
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
  const outputs = new Set<string>();
  for (const [pattern, urls] of assets) {
    if (pattern === "/" + seeds || pattern.startsWith("/" + seeds + "/")) {
      for (const url of urls)
        outputs.add(relative(fileURLToPath(dir), fileURLToPath(url)));
    }
  }
  let fallbackCount = 0;
  for (const [seedPath, { route, headers }] of generated) {
    if (
      route.pattern !== "/" + seeds &&
      !route.pattern.startsWith("/" + seeds + "/")
    )
      continue;
    const publicPattern = route.pattern.slice(seeds.length + 1) || "/";
    const entry = [...publicRoutes].find(
      ([, value]) => value.pattern === publicPattern,
    );
    if (!entry) throw new Error("Missing public ISR rule for " + publicPattern);
    const [rule, { fallbacks }] = entry;
    // Match the concrete route to Astro's emitted asset, including file and directory builds.
    const relativePath = seedPath.replace(/^\/|\/$/g, "");
    const candidates =
      route.type === "endpoint"
        ? [relativePath]
        : [relativePath + "/index.html", relativePath + ".html"];
    const outputFile = candidates.find((path) => outputs.has(path));
    if (!outputFile) throw new Error("Missing prerender asset for " + seedPath);
    const file = join(out, "static", outputFile);
    const ext = outputFile.split(".").pop()!;
    const publicPath = new URL(
      base + (seedPath.slice(seeds.length + 1) || "/"),
      "https://astro.invalid",
    ).pathname;
    const pathname = canonicalVercelPath(publicPath, config.trailingSlash);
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
        initialHeaders: {
          "Content-Type":
            headers.get("Content-Type") ??
            (types[ext] ?? "application/octet-stream") +
              (types[ext] ? "; charset=utf-8" : ""),
        },
      }),
    );
    // The platform calls an ISR function by its internal path. Keep the official
    // adapter's signed original-path parameter so Astro matches the public route.
    fallbacks.push({
      src:
        pathname === "/"
          ? "^/$"
          : "^" + escapeRegex(pathname.replace(/\/$/, "")) + "/?$",
      dest: rule
        .dest!.replace("/_isr?", "/" + functions + "/" + id + "?")
        .replace("$1", encodeURIComponent(pathname)),
    });
    fallbackCount++;
  }
  if (!fallbackCount)
    throw new Error("The Astro build produced no ISR fallbacks.");
  await rm(seedDir, { recursive: true, force: true });
  manifest.routes.unshift({
    src:
      "^" +
      (base ? "(?:" + escapeRegex(base) + ")?" : "") +
      "/(?:_cloakwp-(?:build|pages)|_isr|_render)(?:/.*)?$",
    status: 404,
  });
  // Keep static files and higher-priority request-specific routes ahead of the fallback.
  manifest.routes = manifest.routes.flatMap((rule) => [
    ...(publicRoutes.get(rule)?.fallbacks ?? []),
    rule,
  ]);
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
}
