import type { APIContext, APIRoute } from "astro";
import { type CloakWpSessionOptions } from "cloakwp/rest";
import type { PreviewModeParams } from "cloakwp/preview";
type Preview = {
    pathname: string;
    data: PreviewModeParams;
    expires: number;
};
declare global {
    namespace App {
        interface SessionData {
            cloakwpPreview?: Preview;
        }
    }
}
export declare function getCloakWpPreview({ session, url, }: Pick<APIContext, "session" | "url">): Promise<{
    enabled: boolean;
    pathname: string;
    data: PreviewModeParams;
} | undefined>;
/** Bind CloakWP's standard Request/Response handler to Astro sessions and route caching. */
export declare function createCloakWpRouteHandler(options: {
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
}): APIRoute;
export {};
