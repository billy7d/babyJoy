import { CategoriesPage } from "../components/public-pages";
import { StorefrontRouteShell } from "../components/storefront-route-shell";
import type { CatalogBootstrapPayload } from "../lib/catalog-context";
import { STORE_BRAND } from "../../shared/branding";
import { ssrCatalogContext } from "../lib/ssr-context";
import type { Route } from "./+types/categories";

export function meta() {
  return [
    { title: STORE_BRAND },
    { property: "og:title", content: STORE_BRAND },
    { name: "twitter:title", content: STORE_BRAND },
    { name: "description", content: "Đồ ăn dặm hữu cơ, an toàn và đa dạng cho bé." },
  ];
}

export async function loader({ context }: Route.LoaderArgs) {
  const ssrCatalog = context.get(ssrCatalogContext);
  if (!ssrCatalog) return null;
  const data = await ssrCatalog.loadCatalogOnly();
  return {
    gateVerified: ssrCatalog.gateVerified,
    bootstrap: data.bootstrap,
  };
}

export default function CategoriesRoute({ loaderData }: Route.ComponentProps) {
  return (
    <StorefrontRouteShell
      gateVerified={loaderData?.gateVerified ?? false}
      initialBootstrap={loaderData?.bootstrap}
    >
      <CategoriesPage />
    </StorefrontRouteShell>
  );
}
