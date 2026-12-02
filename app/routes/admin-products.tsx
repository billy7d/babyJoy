import type { ShouldRevalidateFunctionArgs } from "react-router";
import { AdminProductsPage, mapAdminProductRow } from "../components/admin-pages";
import type { Category } from "../lib/catalog";
import type { ApiProduct } from "../lib/catalog-context";
import type { PaginationMeta } from "../../shared/pagination";
import { DEFAULT_STORE_SETTINGS } from "../../shared/store-settings";
import { ssrCatalogContext } from "../lib/ssr-context";
import type { Route } from "./+types/admin-products";

export function meta() {
  return [
    { title: `Quản trị ${DEFAULT_STORE_SETTINGS.displayName}` },
    { name: "robots", content: "noindex,nofollow" },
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

export async function loader({ request, context }: Route.LoaderArgs) {
  const ssrCatalog = context.get(ssrCatalogContext);
  if (!ssrCatalog) return null;
  const data = await ssrCatalog.loadAdminProducts(new URL(request.url));
  if (!data) return null;
  return {
    categories: data.categories,
    listing: data.listing,
  };
}

export default function AdminProductsRoute({ loaderData }: Route.ComponentProps) {
  const initialCategories = loaderData?.categories
    ? loaderData.categories.map((category) => ({
        ...category,
        isActive: Boolean(category.isActive),
      }))
    : undefined;
  const initialListing = loaderData?.listing
    ? {
        products: loaderData.listing.data.map(mapAdminProductRow),
        pagination: loaderData.listing.pagination,
      }
    : null;
  return (
    <AdminProductsPage
      initialCategories={initialCategories}
      initialListing={initialListing}
    />
  );
}
