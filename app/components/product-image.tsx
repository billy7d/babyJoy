import { useEffect, useState, type ImgHTMLAttributes } from "react";
import {
  PRODUCT_IMAGE_PLACEHOLDER,
  THUMBNAIL_BASE_PATH,
  getProductImageUrl,
  getProductImageUrlStrategy,
  getProductThumbnailUrl,
  getThumbnailStorageKey,
} from "../../shared/images";
import type { Product, ProductImageRecord } from "../lib/catalog";

// DTO mới ưu tiên URL do API dựng; strategy build chỉ là fallback cho DTO cũ còn mỗi r2Key.
const CLIENT_IMAGE_URL_STRATEGY = getProductImageUrlStrategy(import.meta.env.MODE);

export type ProductImageVariant = "thumb" | "card" | "detail";

type ProductImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "src"> & {
  r2Key?: string | null;
  url?: string | null;
  legacySrc?: string | null;
  product?: Product;
  image?: ProductImageRecord;
  variant?: ProductImageVariant;
};

function resolveOriginalSource({
  r2Key,
  url,
  legacySrc,
}: Pick<ProductImageProps, "r2Key" | "url" | "legacySrc">) {
  if (r2Key) return url || getProductImageUrl(r2Key, CLIENT_IMAGE_URL_STRATEGY);
  return url || legacySrc || PRODUCT_IMAGE_PLACEHOLDER;
}

function initialSource({
  r2Key,
  url,
  legacySrc,
  variant = "detail",
}: Pick<ProductImageProps, "r2Key" | "url" | "legacySrc" | "variant">) {
  if (
    (variant === "thumb" || variant === "card") &&
    r2Key &&
    getThumbnailStorageKey(r2Key)
  ) {
    return getProductThumbnailUrl(r2Key);
  }
  return resolveOriginalSource({ r2Key, url, legacySrc });
}

export function ProductImage({
  r2Key,
  url,
  legacySrc,
  product,
  image,
  variant = "detail",
  className = "",
  alt,
  ...props
}: ProductImageProps) {
  r2Key = image?.r2Key ?? r2Key ?? product?.imageKey;
  url = image?.url ?? url ?? product?.images?.[0]?.url;
  legacySrc = legacySrc ?? product?.image;
  alt = alt ?? image?.altText ?? product?.name ?? "";
  const resolved = initialSource({ r2Key, url, legacySrc, variant });
  const originalFallback = resolveOriginalSource({ r2Key, url, legacySrc });
  const [source, setSource] = useState(resolved);
  useEffect(() => setSource(resolved), [resolved]);
  const placeholder = source === PRODUCT_IMAGE_PLACEHOLDER;
  return (
    <img
      {...props}
      className={`${className}${placeholder ? " product-image-placeholder" : ""}`.trim()}
      src={source}
      alt={alt}
      onError={(event) => {
        if (
          source.startsWith(`${THUMBNAIL_BASE_PATH}/`) &&
          originalFallback &&
          originalFallback !== source &&
          originalFallback !== PRODUCT_IMAGE_PLACEHOLDER
        ) {
          setSource(originalFallback);
          return;
        }
        // Gỡ handler trước khi đổi sang placeholder để không tạo vòng lặp onError vô hạn.
        event.currentTarget.onerror = null;
        setSource(PRODUCT_IMAGE_PLACEHOLDER);
      }}
    />
  );
}
