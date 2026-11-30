export type TrailingSlash = "always" | "never" | "ignore";

export function canonicalVercelPath(
  pathname: string,
  trailingSlash: TrailingSlash = "ignore",
) {
  const path = pathname.replace(/\/+$/, "") || "/";
  return trailingSlash === "always" && path !== "/" && !/\.[^/]+$/.test(path)
    ? path + "/"
    : path;
}
