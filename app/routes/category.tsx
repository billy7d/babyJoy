import { useParams, type ShouldRevalidateFunctionArgs } from "react-router";
import { ProductListPage } from "../components/public-pages";
import { StorefrontRouteShell } from "../components/storefront-route-shell";
import {
  mapApiProduct,
  type ApiProduct,
  type CatalogBootstrapPayload,
  type ProductPageResult,
} from "../lib/catalog-context";
import { STORE_BRAND } from "../../shared/branding";
import type { PaginationMeta } from "../../shared/pagination";
import { ssrCatalogContext } from "../lib/ssr-context";
import type { Route } from "./+types/category";

export function meta() {
  return [
    { title: STORE_BRAND },
    { property: "og:title", content: STORE_BRAND },
    { name: "twitter:title", content: STORE_BRAND },
    { name: "description", content: "Đồ ăn dặm hữu cơ, an toàn và đa dạng cho bé." },
  ];
}

export function shouldRevalidate({
  currentUrl,
  nextUrl,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  if (currentUrl.pathname === nextUrl.pathname) return false;
  return defaultShouldRevalidate;
}

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const ssrCatalog = context.get(ssrCatalogContext);
  if (!ssrCatalog) return null;
  const requestUrl = new URL(request.url);
  const data = await ssrCatalog.loadProductList(requestUrl, params.slug);
  return {
    gateVerified: ssrCatalog.gateVerified,
    bootstrap: data.bootstrap,
    listing: data.listing,
    initialQueryKey: requestUrl.searchParams.toString(),
    categorySlug: params.slug,
  };
}

export default function CategoryRoute({ loaderData }: Route.ComponentProps) {
  const params = useParams();
  const categorySlug = loaderData?.categorySlug ?? params.slug;
  const initialListing: ProductPageResult | null = loaderData?.listing
    ? {
        products: loaderData.listing.data.map(mapApiProduct),
        pagination: loaderData.listing.pagination,
      }
    : null;
  return (
    <StorefrontRouteShell
      gateVerified={loaderData?.gateVerified ?? false}
      initialBootstrap={loaderData?.bootstrap}
      initialProducts={loaderData?.listing?.data}
    >
      <ProductListPage
        categorySlug={categorySlug}
        initialListing={initialListing}
        initialQueryKey={loaderData?.initialQueryKey}
      />
    </StorefrontRouteShell>
  );
}
