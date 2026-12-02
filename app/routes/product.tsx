import { ProductDetailPage } from "../components/public-pages";
import { StorefrontRouteShell } from "../components/storefront-route-shell";
import {
  mapApiProduct,
  type ApiProduct,
  type CatalogBootstrapPayload,
} from "../lib/catalog-context";
import { DEFAULT_STORE_SETTINGS } from "../../shared/store-settings";
import { ssrCatalogContext } from "../lib/ssr-context";
import type { Route } from "./+types/product";

export function meta() {
  return [
    { title: `Sản phẩm ăn dặm hữu cơ | ${DEFAULT_STORE_SETTINGS.displayName}` },
    { name: "description", content: "Khám phá sản phẩm ăn dặm hữu cơ an toàn cho bé." },
  ];
}

export async function loader({ params, context }: Route.LoaderArgs) {
  const ssrCatalog = context.get(ssrCatalogContext);
  if (!ssrCatalog || !params.slug) return null;
  const data = await ssrCatalog.loadProductDetail(params.slug);
  return {
    gateVerified: ssrCatalog.gateVerified,
    bootstrap: data.bootstrap,
    product: data.product,
    notFound: data.notFound,
    slug: params.slug,
  };
}

export default function ProductRoute({ loaderData }: Route.ComponentProps) {
  const initialProduct = loaderData?.product
    ? mapApiProduct(loaderData.product)
    : null;
  return (
    <StorefrontRouteShell
      gateVerified={loaderData?.gateVerified ?? false}
      initialBootstrap={loaderData?.bootstrap}
      initialProducts={loaderData?.product ? [loaderData.product] : null}
    >
      <ProductDetailPage
        initialProduct={initialProduct}
        initialNotFound={loaderData?.notFound ?? false}
        initialSlug={loaderData?.slug}
      />
    </StorefrontRouteShell>
  );
}
