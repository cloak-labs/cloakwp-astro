import { handleCloakWpRequest } from "cloakwp/rest";
const normalize = (path) => path.replace(/\/+$/, "") || "/";
export async function getCloakWpPreview({ session, url, }) {
    const preview = await session?.get("cloakwpPreview");
    if (preview &&
        preview.expires > Date.now() &&
        normalize(preview.pathname) === normalize(url.pathname)) {
        return { enabled: true, pathname: preview.pathname, data: preview.data };
    }
}
/** Bind CloakWP's standard Request/Response handler to Astro sessions and route caching. */
export function createCloakWpRouteHandler(options) {
    const canonical = options.canonicalPathname ?? ((path) => path);
    return async ({ request, params, session, cache }) => {
        const route = (params.route ?? "").split("/").filter(Boolean);
        const pending = new Map();
        async function invalidate(path) {
            if (options.revalidatePath)
                return options.revalidatePath(path);
            if (!cache.enabled)
                throw new Error("No public route cache is configured.");
            await cache.invalidate({ path });
            if (path !== "/") {
                await cache.invalidate({
                    path: path.endsWith("/") ? normalize(path) : path + "/",
                });
            }
        }
        function invalidateOnce(path) {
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
            secret: route[0] === "revalidate" && options.revalidationSecret
                ? options.revalidationSecret()
                : options.secret(),
            session: route[0] === "auth" ? await options.session() : undefined,
            async revalidatePath(cmsPath) {
                await Promise.all([canonical(cmsPath), ...(options.indexPaths ?? [])].map(invalidateOnce));
            },
            scheduleCacheWarming(paths) {
                if (options.revalidatePath || !options.warmOrigin)
                    return;
                const origin = new URL(options.warmOrigin).origin;
                for (const path of new Set([
                    ...paths.map(canonical),
                    ...(options.indexPaths ?? []),
                ])) {
                    const target = new URL(path, origin);
                    if (target.origin === origin)
                        void fetch(target, { redirect: "manual" })
                            .then((r) => r.arrayBuffer())
                            .catch(() => { });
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
        if (route[0] === "preview" &&
            response.status === 307 &&
            options.previewPathname) {
            response.headers.set("Location", options.previewPathname(response.headers.get("Location")));
        }
        response.headers.set("Cache-Control", "private, no-store");
        return response;
    };
}
