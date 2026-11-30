import type { CacheProviderFactory } from "astro";
/** Bypass lookup as well as storage for requests carrying private session state. */
declare const publicCache: CacheProviderFactory;
export default publicCache;
