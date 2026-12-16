import { PublicCartSharePage } from "../components/public-pages";
import { ssrCatalogContext } from "../lib/ssr-context";
import { DEFAULT_STORE_SETTINGS } from "../../shared/store-settings";
import type { Route } from "./+types/cart-share";

export async function loader({ context }: Route.LoaderArgs) {
  const ssrCatalog = context.get(ssrCatalogContext);
  return {
    sharePreview: ssrCatalog ? await ssrCatalog.loadCartShareMeta() : null,
  };
}

export function meta({ loaderData }: Route.MetaArgs) {
  const shareTitle = `Giỏ hàng ${loaderData?.sharePreview?.displayName || DEFAULT_STORE_SETTINGS.displayName}`;
  const shareImage = loaderData?.sharePreview?.sellerAvatarUrl || null;
  return [
    { title: shareTitle },
    { property: "og:title", content: shareTitle },
    { name: "twitter:title", content: shareTitle },
    { property: "og:type", content: "website" },
    ...(shareImage
      ? [
          { property: "og:image", content: shareImage },
          { property: "og:image:secure_url", content: shareImage },
          { name: "twitter:card", content: "summary_large_image" },
          { name: "twitter:image", content: shareImage },
        ]
      : []),
    { name: "robots", content: "noindex,nofollow,noarchive" },
    { name: "referrer", content: "no-referrer" },
  ];
}

export default function CartShareRoute({ loaderData }: Route.ComponentProps) {
  return (
    <PublicCartSharePage
      sellerAvatarUrl={loaderData?.sharePreview?.sellerAvatarUrl ?? null}
    />
  );
}
