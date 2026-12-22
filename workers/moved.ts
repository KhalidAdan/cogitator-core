/** Where the app was until it got its own subdomain: khld.dev/cogitator-core (D-65). */
const OLD_BASE = "/cogitator-core"

/**
 * Where a request for one of the app's old addresses should go, or null if it
 * isn't one. `site` is where the app is now, e.g. https://cogitator.khld.dev.
 * The rest of the path always starts with a slash, so nothing in it can change
 * which site the browser is sent to.
 */
export function movedTo(requestUrl: string, site: string): string | null {
  const { pathname, search } = new URL(requestUrl)
  if (pathname !== OLD_BASE && !pathname.startsWith(`${OLD_BASE}/`)) return null
  return `${site}${pathname.slice(OLD_BASE.length) || "/"}${search}`
}
