import memoryCache from "astro/cache/memory";
/** Bypass lookup as well as storage for requests carrying private session state. */
const publicCache = (options) => {
    const provider = memoryCache(options);
    return {
        ...provider,
        onRequest(context, next) {
            const { headers } = context.request;
            if (headers.has("cookie") || headers.has("authorization"))
                return next();
            return provider.onRequest(context, next);
        },
    };
};
export default publicCache;
