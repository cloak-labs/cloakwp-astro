export function canonicalVercelPath(pathname, trailingSlash = "ignore") {
    const path = pathname.replace(/\/+$/, "") || "/";
    return trailingSlash === "always" && path !== "/" && !/\.[^/]+$/.test(path)
        ? path + "/"
        : path;
}
