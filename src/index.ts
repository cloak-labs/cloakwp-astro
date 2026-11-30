import type { APIContext, APIRoute } from "astro";
import { handleCloakWpRequest, type CloakWpSessionOptions } from "cloakwp/rest";
import {
  openPreviewSession,
  previewCookieName,
  sealPreviewSession,
  type PreviewModeParams,
} from "cloakwp/preview";

type Preview = { pathname: string; data: PreviewModeParams; expires: number };
declare global {
  namespace App {
    interface SessionData {
      cloakwpPreview?: Preview;
    }
  }
}

const normalize = (path: string) => path.replace(/\/+$/, "") || "/";

/** Read the signed cookie on the verified public path, including on a private draft route. */
export async function getCloakWpPreview({
  cookies,
  secret,
  session,
  url,
}: Pick<APIContext, "url"> &
  Partial<Pick<APIContext, "cookies" | "session">> & { secret?: string }) {
  const value = cookies?.get(previewCookieName)?.value;
  const preview = value
    ? await openPreviewSession(value, secret)
    : await session?.get("cloakwpPreview");
  if (
    preview &&
    (!("expires" in preview) || Number(preview.expires) > Date.now()) &&
    normalize(preview.pathname) === normalize(url.pathname)
  )
    return { enabled: true, pathname: preview.pathname, data: preview.data };
}

/** Bind the shared CloakWP HTTP contract to Astro cookies and route caching. */
export function createCloakWpRouteHandler(options: {
  secret: () => string | undefined;
  session: () => CloakWpSessionOptions | Promise<CloakWpSessionOptions>;
  /** Optionally scope draft authorization independently of webhook and login credentials. */
  previewSecret?: () => string | undefined;
  revalidationSecret?: () => string | undefined;
  /** Regenerate through a shared cache when running on a platform such as Vercel. */
  revalidatePath?: (path: string) => void | Promise<void>;
  /** Invalidate public indexes once per authenticated batch. */
  indexPaths?: readonly string[];
  previewPathname?: (path: string) => string;
  warmOrigin?: string;
  afterResponse?: (work: () => Promise<void>) => void;
  /** Translate a legacy CMS path to the public route stored in Astro's cache. */
  canonicalPathname?: (path: string) => string;
}): APIRoute {
  const canonical = options.canonicalPathname ?? ((path: string) => path);
  return async ({ request, params, cookies, session, cache }) => {
    const route = (params.route ?? "").split("/").filter(Boolean);
    const secret =
      route[0] === "preview" && options.previewSecret
        ? options.previewSecret()
        : route[0] === "revalidate" && options.revalidationSecret
          ? options.revalidationSecret()
          : options.secret();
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
      secret,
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
        const targets = new Set(
          [...paths.map(canonical), ...(options.indexPaths ?? [])].map(
            normalize,
          ),
        );
        const warm = async () => {
          await Promise.allSettled(
            [...targets].map(async (path) => {
              const url = new URL(path, origin);
              if (url.origin !== origin) return;
              const response = await fetch(url, { redirect: "manual" });
              await response.body?.pipeTo(new WritableStream());
            }),
          );
        };
        if (options.afterResponse) options.afterResponse(warm);
        else setTimeout(() => void warm(), 0);
      },
      async enablePreviewMode({ data, pathname, maxAge }) {
        if (!secret)
          throw new Error("CloakWP preview signing is not configured.");
        const secure = new URL(request.url).protocol === "https:";
        cookies.set(
          previewCookieName,
          await sealPreviewSession({ data, pathname }, secret, maxAge),
          {
            httpOnly: true,
            secure,
            sameSite: secure ? "none" : "lax",
            path: options.previewPathname?.(pathname) ?? pathname,
            maxAge,
          },
        );
      },
      exitPreviewMode(pathname) {
        cookies.delete(previewCookieName, {
          path: options.previewPathname?.(pathname) ?? pathname,
        });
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
