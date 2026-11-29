/** Regenerate and warm public Vercel ISR entries using the deployment's server-only bypass token. */
export function createVercelRevalidator(options: {
  origin: () => string | undefined;
  bypassToken: () => string | undefined;
  protectionBypass?: () => string | undefined;
  fetch?: typeof fetch;
}) {
  return async (path: string) => {
    const origin = options.origin();
    const token = options.bypassToken();
    if (!origin || !token)
      throw new Error("Vercel ISR credentials are not configured.");
    const base = new URL(origin);
    const target = new URL(path, base);
    if (
      base.protocol !== "https:" ||
      target.origin !== base.origin ||
      !path.startsWith("/") ||
      path.startsWith("//") ||
      path.includes("\\") ||
      target.search ||
      target.hash
    ) {
      throw new Error(
        "Expected a public pathname on the configured Vercel origin.",
      );
    }
    const headers: Record<string, string> = { "x-prerender-revalidate": token };
    const protection = options.protectionBypass?.();
    if (protection) headers["x-vercel-protection-bypass"] = protection;
    const request = options.fetch ?? fetch;
    const normalized = target.pathname.replace(/\/+$/, "") || "/";
    // The native catch-all ISR function keys unseeded entries by their original pathname.
    const paths =
      normalized === "/" || /\.[^/]+$/.test(normalized)
        ? [normalized]
        : [normalized, normalized + "/"];
    await Promise.all(
      paths.map(async (pathname) => {
        const url = new URL(base.origin);
        url.pathname = pathname;
        const response = await request(url, {
          method: "GET",
          headers,
          redirect: "manual",
        });
        await response.body?.pipeTo(new WritableStream());
        // Deleting or unpublishing a page must replace a cached 200 with its 404.
        const regenerated =
          response.headers.get("x-vercel-cache") === "REVALIDATED";
        if (
          !regenerated ||
          (response.status !== 404 &&
            !response.ok &&
            ![301, 302, 307, 308].includes(response.status))
        ) {
          throw new Error(
            "Vercel did not confirm revalidation (HTTP " +
              response.status +
              ")",
          );
        }
      }),
    );
  };
}
