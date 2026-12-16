import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  useRouteLoaderData,
} from "react-router";

import type { Route } from "./+types/root";
import "./app.css";
import "./category-image-upload.css";
import "./admin-cart-requests.css";
import "./mobile-cart.css";
import "./cart-summary.css";
// Style promotion được tách riêng để giữ layout cart hiện tại và giới hạn phạm vi ảnh hưởng.
import "./cart-promotions.css";
import "./storefront-product-media.css";
import "./product-description.css";
import "./product-description-heading.css";
import "./product-detail.css";
import "./combo.css";
import "./storefront-nurture-polish.css";
import { StoreSettingsProvider } from "./lib/store-settings";
import { ssrCatalogContext } from "./lib/ssr-context";

export function Layout({ children }: { children: React.ReactNode }) {
  const rootData = useRouteLoaderData<typeof loader>("root");
  const brandLogoUrl = rootData?.brandLogoUrl ?? null;
  return (
    <html lang="vi">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {brandLogoUrl ? (
          <>
            <link rel="icon" href={brandLogoUrl} />
            <link rel="apple-touch-icon" href={brandLogoUrl} />
          </>
        ) : (
          <>
            <link rel="icon" href="/favicon.ico" sizes="any" />
            <link
              rel="icon"
              type="image/png"
              sizes="32x32"
              href="/favicon-32x32.png"
            />
            <link
              rel="apple-touch-icon"
              sizes="180x180"
              href="/apple-touch-icon.png"
            />
          </>
        )}
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export async function loader({ context }: Route.LoaderArgs) {
  const ssrCatalog = context.get(ssrCatalogContext);
  if (!ssrCatalog) return { storeSettings: null, brandLogoUrl: null };
  const [storeSettings, brandLogoUrl] = await Promise.all([
    ssrCatalog.loadStoreSettings(),
    ssrCatalog.loadSellerAvatarUrl(),
  ]);
  return { storeSettings, brandLogoUrl };
}

export function shouldRevalidate() {
  return false;
}

export default function App({ loaderData }: Route.ComponentProps) {
  return (
    <StoreSettingsProvider
      initialSettings={loaderData?.storeSettings}
      initialBrandLogoUrl={loaderData?.brandLogoUrl}
    >
      <Outlet />
    </StoreSettingsProvider>
  );
}

function routeErrorPath() {
  const candidate = (globalThis as { location?: { pathname?: unknown } })
    .location?.pathname;
  return typeof candidate === "string" && candidate ? candidate : "unknown";
}

function redactedRouteErrorPath(path: string) {
  if (path.startsWith("/access/")) return "/access/[REDACTED]";
  return path.slice(0, 200);
}

function reportRouteError(error: unknown) {
  const routeError = isRouteErrorResponse(error);
  const rawType = routeError
    ? "ROUTE_ERROR"
    : error instanceof Error
      ? error.name
      : "UNKNOWN";
  const errorType = /^[A-Za-z0-9_.-]{1,64}$/.test(rawType)
    ? rawType
    : "UNKNOWN";
  console.error(
    JSON.stringify({
      message: "route render error",
      path: redactedRouteErrorPath(routeErrorPath()),
      errorType,
      errorCode: routeError ? `HTTP_${error.status}` : undefined,
    }),
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  reportRouteError(error);
  let message = "Đã có lỗi xảy ra";
  let details = "Ứng dụng chưa thể tải nội dung này.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "404" : "Lỗi";
    details =
      error.status === 404
        ? "Không tìm thấy trang bạn yêu cầu."
        : error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="not-found">
      <h1>{message}</h1>
      <p>{details}</p>
      {stack && (
        <pre className="w-full p-4 overflow-x-auto">
          <code>{stack}</code>
        </pre>
      )}
    </main>
  );
}
