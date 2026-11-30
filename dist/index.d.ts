import type { APIContext, APIRoute } from "astro";
import { type CloakWpSessionOptions } from "cloakwp/rest";
import { type PreviewModeParams } from "cloakwp/preview";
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
/** Read the signed cookie on the verified public path, including on a private draft route. */
export declare function getCloakWpPreview({ cookies, secret, session, url, }: Pick<APIContext, "url"> & Partial<Pick<APIContext, "cookies" | "session">> & {
    secret?: string;
}): Promise<{
    enabled: boolean;
    pathname: string;
    data: PreviewModeParams;
} | undefined>;
/** Bind the shared CloakWP HTTP contract to Astro cookies and route caching. */
export declare function createCloakWpRouteHandler(options: {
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
}): APIRoute;
export {};
