/** Regenerate and warm public Vercel ISR entries using the deployment's server-only bypass token. */
export declare function createVercelRevalidator(options: {
    origin: () => string | undefined;
    bypassToken: () => string | undefined;
    protectionBypass?: () => string | undefined;
    fetch?: typeof fetch;
}): (path: string) => Promise<void>;
