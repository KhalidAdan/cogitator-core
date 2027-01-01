import "@fontsource/chakra-petch/latin-500.css"
import "@fontsource/ibm-plex-mono/latin-500.css"
import "@fontsource/ibm-plex-sans/latin-400.css"
import "@fontsource/ibm-plex-sans/latin-600.css"
import "@fontsource/ibm-plex-sans-condensed/latin-400.css"
import "@fontsource/ibm-plex-sans-condensed/latin-500.css"
import "@fontsource/ibm-plex-sans-condensed/latin-600.css"
import "./styles/app.css"

import { Effect } from "effect"
import {
  Form,
  isRouteErrorResponse,
  Link,
  Links,
  Meta,
  NavLink,
  Outlet,
  Scripts,
  ScrollRestoration,
  useNavigation,
  useRouteLoaderData
} from "react-router"
import { getViewer } from "~/.server/auth/auth"
import { run } from "~/.server/runtime"
import { noteUsage } from "~/.server/usage"
import { isOwner, type Viewer, viewerContext } from "~/viewer"
import type { Route } from "./+types/root"

/** A response that takes extra Set-Cookie headers, even when the original's headers are immutable (a fetched redirect). */
function withCookies(response: Response, cookies: ReadonlyArray<string>): Response {
  if (!cookies.length) return response
  try {
    for (const c of cookies) response.headers.append("Set-Cookie", c)
    return response
  } catch {
    const copy = new Response(response.body, response)
    for (const c of cookies) copy.headers.append("Set-Cookie", c)
    return copy
  }
}

// A form posted from another site never reaches an action: React Router refuses it (its built-in CSRF check).
export const middleware: Route.MiddlewareFunction[] = [
  // Who is asking: every loader and action can read it from the context.
  async ({ request, context }, next) => {
    const { viewer, setCookies } = await getViewer(request)
    context.set(viewerContext, viewer)
    // the usage log records the request as this account's (.server/usage.ts)
    noteUsage({ userId: viewer?.id ?? null })
    return withCookies(await next(), setCookies)
  },
  // Log every request through the Effect logger, with how long it took.
  async ({ request }, next) => {
    const start = performance.now()
    const response = await next()
    const url = new URL(request.url)
    void run(Effect.logDebug(`${request.method} ${url.pathname}${url.search} → ${response.status} in ${Math.round(performance.now() - start)}ms`))
    return response
  }
]

export const loader = ({ context }: Route.LoaderArgs) => ({ viewer: context.get(viewerContext) })

// who is signed in only changes through these actions
export const shouldRevalidate = ({ formAction }: { formAction?: string }) =>
  !!formAction && /\/(sign-in|sign-out|setup)$/.test(new URL(formAction, "http://x").pathname)

export const meta: Route.MetaFunction = () => [
  { title: "Cogitator Core" },
  { name: "description", content: "How many enemy points does each unit remove per point it costs?" }
]

export const links: Route.LinksFunction = () => [{ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" }]

export function Layout({ children }: { children: React.ReactNode }) {
  const data = useRouteLoaderData<typeof loader>("root")
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content="#0d0e0e" />
        <Meta />
        <Links />
      </head>
      <body>
        <Rings />
        <div className="wrap">
          <TopBar viewer={data?.viewer ?? null} />
          {children}
          <footer className="credit">
            Datasheets and rules text are <a href="https://wahapedia.ru/wh40k11ed/the-rules/data-export" rel="noreferrer">powered by Wahapedia</a>;
            if the export is useful to you, consider <a href="https://wahapedia.ru/wh40k11ed/the-rules/author/#Support" rel="noreferrer">supporting the project</a>.
            Points are read from the <a href="https://40k-rules.warhammer-community.com" rel="noreferrer">Munitorum Field Manual</a>. This idea was done
            first at the <a href="https://cullingcogitator.app" rel="noreferrer">Culling Cogitator</a>, give them a look for a productized version that
            is very affordable!
          </footer>
        </div>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  )
}

/** Range rings, 6" apart, behind the top of every page. */
function Rings() {
  const ticks = Array.from({ length: 72 }, (_, i) => {
    const [x, y] = [Math.cos((i * Math.PI) / 36), Math.sin((i * Math.PI) / 36)]
    const at = (r: number) => `${(600 + r * x).toFixed(1)} ${(250 + r * y).toFixed(1)}`
    return `M${at(i % 6 ? 410 : 400)}L${at(420)}`
  })
  return (
    <svg className="rings" viewBox="0 0 760 300" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
      {[1, 2, 3, 4].map((i) => (
        <g key={i}>
          <circle cx="600" cy="250" r={i * 105} />
          <text x={594 - i * 84} y={242 - i * 63} textAnchor="end">
            {`${i * 6}"`}
          </text>
        </g>
      ))}
      <path d={ticks.join("") + "M592 250h16M600 242v16"} />
    </svg>
  )
}

function TopBar({ viewer }: { viewer: Viewer | null }) {
  const navigation = useNavigation()
  return (
    <nav className="topbar" aria-label="Sections">
      <Link to="/" className="brand">
        Cogitator core
      </Link>
      <div className="toplinks">
        <NavLink to="/lists" prefetch="intent">Lists</NavLink>
        {viewer ? (
          <NavLink to="/battle" prefetch="intent">
            Battle
          </NavLink>
        ) : null}
        <NavLink to="/library" prefetch="intent">Rules library</NavLink>
        <NavLink to="/database" prefetch="intent">Database</NavLink>
        {viewer ? (
          <NavLink to="/rules" prefetch="intent">
            Core rules
          </NavLink>
        ) : null}
        {isOwner(viewer) ? <NavLink to="/accounts">Accounts</NavLink> : null}
      </div>
      <span className={"busy" + (navigation.state === "idle" ? "" : " on")} aria-hidden="true" />
      {viewer ? (
        <Form method="post" action="/sign-out" className="who">
          <span title={viewer.email}>{viewer.name}</span>
          <button className="linkbtn" type="submit">
            Sign out
          </button>
        </Form>
      ) : (
        <Link to="/sign-in" className="who">
          Sign in
        </Link>
      )}
    </nav>
  )
}

export default function App() {
  return <Outlet />
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong"
  let detail = "An unexpected error occurred."
  let stack: string | undefined
  if (isRouteErrorResponse(error)) {
    title = error.status === 404 ? "Not found" : `Error ${error.status}`
    detail = (typeof error.data === "object" && error.data?.message) || (typeof error.data === "string" && error.data) || error.statusText || detail
  } else if (import.meta.env.DEV && error instanceof Error) {
    detail = error.message
    stack = error.stack
  }
  return (
    <main>
      <div className="dhead">
        <div>
          <h2>{title}</h2>
          <div className="meta">{detail}</div>
        </div>
      </div>
      <p className="empty">
        <Link to="/">Back to your list</Link>
      </p>
      {stack ? <pre className="stack">{stack}</pre> : null}
    </main>
  )
}
