# @cloakwp/astro

Connect an Astro frontend to CloakWP’s signed WordPress webhooks, editor previews and session endpoints. The `cloakwp` core verifies requests and defines the response format shared by the Astro and Next.js adapters.

## WordPress routes

Export `createCloakWpRouteHandler(options)` as `ALL` from `src/pages/api/cloakwp/[...route].ts`. Provide `secret` for editor tokens and `session` for the core WordPress session options. A separate `revalidationSecret` can give a deployment access to the publish webhook alone. The handler accepts the WordPress plugin’s signed batched POST at `/api/cloakwp/revalidate`.

With an Astro cache provider enabled, the handler invalidates the page’s two trailing-slash spellings. Set `canonicalPathname` to map a CMS slug to a rewritten public route, and `indexPaths` to refresh shared indexes once per batch. The `@cloakwp/astro/public-cache` provider provides per-process caching for a standalone Node server. Deployments with several instances should supply a shared cache through `revalidatePath`.

For editor previews, configure an Astro session driver and call `getCloakWpPreview({ session, url })` on the editor route. An optional `previewPathname` maps the verified redirect to a separate private route. The session still belongs to the original public pathname.

## Build-time HTML and Vercel ISR

Use `cloakWpVercel` as the Astro adapter. It wraps `@astrojs/vercel` and accepts its image and function settings under `vercel`. Each entry in `prerender` pairs a public on-demand route with a build-time Astro page or endpoint. Dynamic build entries export `getStaticPaths()` to enumerate the published URLs. Both renderers should call the same content loader. The initial HTML or text ships as a Vercel prerender fallback. The runtime renderer handles subsequent edits, new URLs, redirects and removals.

```js
import { defineConfig } from "astro/config";
import { cloakWpVercel } from "@cloakwp/astro/vercel";

export default defineConfig({
  output: "server",
  adapter: cloakWpVercel({
    bypassToken: process.env.CLOAKWP_VERCEL_ISR_TOKEN,
    prerender: { "/[...slug]": "./src/routes/published.astro" },
  }),
});
```

Set the same server-only ISR token at build time and in the deployed function. Configure the webhook handler’s `revalidatePath` with the platform adapter. Use the trusted deployment hostname to refresh that specific deployment.

```js
import { createVercelRevalidator } from "@cloakwp/astro/vercel/revalidate";

const revalidatePath = createVercelRevalidator({
  origin: () => "https://" + process.env.VERCEL_URL,
  bypassToken: () => process.env.CLOAKWP_VERCEL_ISR_TOKEN,
  protectionBypass: () => process.env.VERCEL_AUTOMATION_BYPASS_SECRET,
});
```

Vercel must confirm regeneration before the handler reports success, including when a removed page becomes a 404. WordPress receives the core’s per-path results and can retry a failed batch. Keep editor previews, authentication and forms outside the public ISR routes. [Vercel prerender functions](https://vercel.com/docs/build-output-api/primitives)

## Development

Build with `pnpm build` and run `pnpm test` in a checkout with the sibling `cloakwp` workspace package. This adapter requires the core’s `handleCloakWpRequest` export, available on its development branch following npm 0.6.10. [CloakWP core](https://github.com/cloak-labs/cloakwp-js/tree/dev)
