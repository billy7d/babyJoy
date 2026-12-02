import { HomePage } from "../components/public-pages";
import { StorefrontRouteShell } from "../components/storefront-route-shell";
import {
  mapApiProduct,
  type ApiProduct,
  type CatalogBootstrapPayload,
  type CuratedVariantsResult,
} from "../lib/catalog-context";
import { DEFAULT_STORE_SETTINGS } from "../../shared/store-settings";
import { ssrCatalogContext } from "../lib/ssr-context";
import type { Route } from "./+types/home";

export function meta() {
  const brand = DEFAULT_STORE_SETTINGS.displayName;
  return [
    { title: brand },
    { property: "og:title", content: brand },
    { name: "twitter:title", content: brand },
    { name: "description", content: "Đồ ăn dặm hữu cơ, an toàn và đa dạng cho bé." },
  ];
}

export async function loader({ context }: Route.LoaderArgs) {
  const ssrCatalog = context.get(ssrCatalogContext);
  if (!ssrCatalog) return null;
  const data = await ssrCatalog.loadHome();
  return {
    gateVerified: ssrCatalog.gateVerified,
    bootstrap: data.bootstrap,
    curated: data.curated,
    fallbackFeaturedProducts: data.fallbackFeaturedProducts,
  };
}

export default function HomeRoute({ loaderData }: Route.ComponentProps) {
  const initialCurated: CuratedVariantsResult | null = loaderData?.curated
    ? {
        supported: loaderData.curated.supported === true,
        bestSellers: loaderData.curated.bestSellers.map(mapApiProduct),
        mustTry: loaderData.curated.mustTry.map(mapApiProduct),
      }
    : null;
  return (
    <StorefrontRouteShell
      gateVerified={loaderData?.gateVerified ?? false}
      initialBootstrap={loaderData?.bootstrap}
      initialProducts={loaderData?.fallbackFeaturedProducts}
    >
      <HomePage initialCurated={initialCurated} />
    </StorefrontRouteShell>
  );
}
