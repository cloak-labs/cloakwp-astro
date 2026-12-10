import vercel from "@astrojs/vercel";
import type { AstroIntegration } from "astro";
type VercelOptions = NonNullable<Parameters<typeof vercel>[0]>;
export interface CloakWpVercelOptions {
    /** Public on-demand Astro patterns and their build-time entrypoints. */
    prerender: Record<string, string | URL>;
    bypassToken: string;
    expiration?: number | false;
    vercel?: Omit<VercelOptions, "isr" | "middlewareMode" | "edgeMiddleware">;
}
/** Decorate Astro's Vercel adapter with build-time fallbacks for selected public ISR routes. */
export declare function cloakWpVercel({ prerender, bypassToken, expiration, vercel: options, }: CloakWpVercelOptions): AstroIntegration;
export {};
