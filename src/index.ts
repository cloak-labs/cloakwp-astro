import type { APIContext, APIRoute } from "astro";
import { handleCloakWpRequest, type CloakWpSessionOptions } from "cloakwp/rest";
import type { PreviewModeParams } from "cloakwp/preview";

type Preview = { pathname: string; data: PreviewModeParams; expires: number };
declare global {
  namespace App {
    interface SessionData {
      cloakwpPreview?: Preview;
    }
  }
}

const normalize = (path: string) => path.replace(/\/+$/, "") || "/";

export async function getCloakWpPreview({
  session,
  url,
}: Pick<APIContext, "session" | "url">) {
  const preview = await session?.get("cloakwpPreview");
  if (
    preview &&
    preview.expires > Date.now() &&
    normalize(preview.pathname) === normalize(url.pathname)
  ) {
    return { enabled: true, pathname: preview.pathname, data: preview.data };
  }
}

/** Bind CloakWP's standard Request/Response handler to Astro sessions and route caching. */
export function createCloakWpRouteHandler(options: {
  secret: () => string | undefined;
  session: () => CloakWpSessionOptions | Promise<CloakWpSessionOptions>;
  revalidationSecret?: () => string | undefined;
  /** Regenerate through a shared cache when running on a platform such as Vercel. */
  revalidatePath?: (path: string) => void | Promise<void>;
  /** Invalidate public indexes once per authenticated batch. */
  indexPaths?: readonly string[];
  previewPathname?: (path: string) => string;
  warmOrigin?: string;
  /** Translate a legacy CMS path to the public route stored in Astro's cache. */
  canonicalPathname?: (path: string) => string;
}): APIRoute {
  const canonical = options.canonicalPathname ?? ((path: string) => path);
  return async ({ request, params, session, cache }) => {
    const route = (params.route ?? "").split("/").filter(Boolean);
    const pending = new Map<string, Promise<void>>();
    async function invalidate(path: string) {
      if (options.revalidatePath) return options.revalidatePath(path);
      if (!cache.enabled)
        throw new Error("No public route cache is configured.");
      await cache.invalidate({ path });
      if (path !== "/") {
        await cache.invalidate({
          path: path.endsWith("/") ? normalize(path) : path + "/",
        });
      }
    }
    function invalidateOnce(path: string) {
      const key = normalize(path);
      let result = pending.get(key);
      if (!result) {
        result = invalidate(path);
        pending.set(key, result);
      }
      return result;
    }
    const response = await handleCloakWpRequest(request, {
      route,
      secret:
        route[0] === "revalidate" && options.revalidationSecret
          ? options.revalidationSecret()
          : options.secret(),
      session: route[0] === "auth" ? await options.session() : undefined,
      async revalidatePath(cmsPath) {
        await Promise.all(
          [canonical(cmsPath), ...(options.indexPaths ?? [])].map(
            invalidateOnce,
          ),
        );
      },
      scheduleCacheWarming(paths) {
        if (options.revalidatePath || !options.warmOrigin) return;
        const origin = new URL(options.warmOrigin).origin;
        for (const path of new Set([
          ...paths.map(canonical),
          ...(options.indexPaths ?? []),
        ])) {
          const target = new URL(path, origin);
          if (target.origin === origin)
            void fetch(target, { redirect: "manual" })
              .then((r) => r.arrayBuffer())
              .catch(() => {});
        }
      },
      async enablePreviewMode({ data, pathname, maxAge }) {
        if (!session)
          throw new Error("CloakWP previews require an Astro session driver");
        await session.regenerate();
        session.set("cloakwpPreview", {
          data,
          pathname,
          expires: Date.now() + maxAge * 1000,
        });
      },
      exitPreviewMode() {
        session?.delete("cloakwpPreview");
      },
    });
    if (
      route[0] === "preview" &&
      response.status === 307 &&
      options.previewPathname
    ) {
      response.headers.set(
        "Location",
        options.previewPathname(response.headers.get("Location")!),
      );
    }
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  };
}
