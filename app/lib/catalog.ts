import type {
  ProductDescriptionAsset,
  ProductDescriptionDocument,
} from "../../shared/product-description";
import {
  FEATURED_COLLECTIONS,
  type CatalogTag,
  type FeaturedCollection,
} from "../../shared/tag-groups";
import type { ComboConfig, ComboSelection } from "../../shared/combos";

export type Availability = "AVAILABLE" | "OUT_OF_STOCK" | "HIDDEN";
export type InventoryAvailability = "AVAILABLE" | "OUT_OF_STOCK";
export type VariantStatus = "SELLING" | "OUT_OF_STOCK" | "HIDDEN";

export type VariantImageRecord = ProductImageRecord & {
  isPrimary: boolean;
  variantId: string;
};

export type Variant = {
  id: string;
  name: string;
  packageSize?: string;
  sku: string;
  priceVnd: number;
  compareAtPriceVnd?: number;
  availability: Availability;
  status?: VariantStatus;
  trackInventory?: boolean;
  stockOnHand?: number;
  reservedQuantity?: number;
  availableQuantity?: number;
  /** Admin: tồn kho tính từ các date trên app kho, không sửa tay. */
  stockManagedByApp?: boolean;
  inventoryAvailability?: InventoryAvailability;
  images?: VariantImageRecord[];
  tags?: CatalogTag[];
};

export type VariantFeaturedFlags = {
  bestSeller: boolean;
  mustTry: boolean;
};

export type ProductImageRecord = {
  id?: string;
  r2Key: string;
  altText: string;
  sortOrder: number;
  url: string;
  variantId?: string | null;
};

export type Product = {
  id: string;
  slug: string;
  name: string;
  brand: string;
  brandId?: string | null;
  brandSlug?: string | null;
  shortDescription: string;
  description: string;
  descriptionContent?: ProductDescriptionDocument | null;
  descriptionAssets?: ProductDescriptionAsset[];
  image: string;
  imageKey?: string | null;
  images?: ProductImageRecord[];
  category: string;
  categories?: string[];
  categoryIds?: string[];
  age: string;
  minAgeMonths?: number | null;
  isBestSeller?: boolean;
  bestSellerRank?: number | null;
  productType?: "STANDARD" | "COMBO";
  basePriceVnd?: number | null;
  comboConfig?: ComboConfig | null;
  status?: Availability;
  sortOrder?: number;
  tags: string[];
  tagSlugs?: string[];
  featured?: boolean;
  matchedVariantId?: string | null;
  variants: Variant[];
};

export type ComboCartSelection = ComboSelection;

export type Category = {
  id: string;
  name: string;
  slug: string;
  image: string;
  imageKey?: string | null;
  imageUrl?: string | null;
  description?: string;
  sortOrder?: number;
  isActive?: boolean;
  productCount?: number;
};

export type Brand = {
  id: string;
  name: string;
  slug: string;
  sortOrder?: number;
  isActive?: boolean;
};

export const categories: Category[] = [
  { id: "cat-cereal", name: "Bột ăn dặm", slug: "bot-an-dam", image: "/images/category-cereal.jpg" },
  { id: "cat-snack", name: "Bánh ăn dặm", slug: "banh-an-dam", image: "/images/category-snack.jpg" },
  { id: "cat-porridge", name: "Cháo hữu cơ", slug: "chao-huu-co", image: "/images/category-porridge.jpg" },
  { id: "cat-puree", name: "Trái cây nghiền", slug: "trai-cay-nghien", image: "/images/category-puree.jpg" },
];

export const products: Product[] = [
  {
    id: "prod-little-sprouts",
    slug: "little-sprouts-ca-rot-tao-huu-co",
    name: "Little Sprouts – Cà rốt & Táo nghiền hữu cơ",
    brand: "Little Sprouts",
    shortDescription: "Sự kết hợp nhẹ nhàng giữa cà rốt hữu cơ và táo hữu cơ.",
    description: "Sự kết hợp nhẹ nhàng giữa cà rốt hữu cơ và táo hữu cơ, có vị ngọt tự nhiên và kết cấu mịn phù hợp cho bé từ 6 tháng tuổi.",
    image: "/images/detail-main.jpg",
    category: "bot-an-dam",
    age: "6+ tháng",
    tags: ["Hữu cơ", "Không thêm đường"],
    featured: true,
    variants: [
      { id: "variant-little-120", name: "Hũ 120g", sku: "LS-120", priceVnd: 89000, compareAtPriceVnd: 110000, availability: "AVAILABLE" },
      { id: "variant-little-200", name: "Túi 200g", sku: "LS-200", priceVnd: 129000, availability: "AVAILABLE" },
    ],
  },
  {
    id: "prod-gerber",
    slug: "bot-an-dam-gerber-organic-yen-mach-chuoi",
    name: "Bột ăn dặm Gerber Organic Yến mạch & Chuối",
    brand: "Gerber",
    shortDescription: "Giàu vitamin và chất xơ, hỗ trợ tiêu hóa tốt.",
    description: "Bột ăn dặm hữu cơ mịn, phù hợp cho bé từ 6 tháng.",
    image: "/images/product-gerber.jpg",
    category: "bot-an-dam",
    age: "6+ tháng",
    tags: ["Hữu cơ"],
    featured: true,
    variants: [{ id: "variant-gerber-227", name: "227g", sku: "GER-227", priceVnd: 125000, availability: "AVAILABLE" }],
  },
  {
    id: "prod-rice-apple",
    slug: "banh-gao-an-dam-vi-tao",
    name: "Bánh gạo ăn dặm vị Táo",
    brand: "Nature's First Bites",
    shortDescription: "Tan nhanh trong miệng, giúp bé tập nhai.",
    description: "Bánh gạo hữu cơ vị táo dành cho bé từ 8 tháng.",
    image: "/images/cart-rice-crackers.jpg",
    category: "banh-an-dam",
    age: "8+ tháng",
    tags: ["Không thêm đường"],
    featured: true,
    variants: [{ id: "variant-rice-50", name: "50g", sku: "RICE-50", priceVnd: 68000, availability: "AVAILABLE" }],
  },
  {
    id: "prod-vegetable-puree",
    slug: "rau-cu-qua-nghien-huu-co",
    name: "Rau củ quả nghiền hữu cơ",
    brand: "Sprout",
    shortDescription: "Rau củ hữu cơ xay nhuyễn, dễ tiêu hóa.",
    description: "Rau củ quả hữu cơ phối trộn cân bằng cho bữa ăn nhẹ của bé.",
    image: "/images/cart-puree.jpg",
    category: "trai-cay-nghien",
    age: "6+ tháng",
    tags: ["Hữu cơ", "Không biến đổi gen"],
    variants: [{ id: "variant-puree-120", name: "120g", sku: "PUREE-120", priceVnd: 49000, availability: "AVAILABLE" }],
  },
  {
    id: "prod-hipp",
    slug: "hipp-ca-rot-khoai-tay-nghien",
    name: "Dinh dưỡng đóng lọ HiPP Cà rốt & Khoai tây nghiền",
    brand: "HiPP",
    shortDescription: "Cà rốt và khoai tây hữu cơ nghiền mịn.",
    description: "Thực phẩm bổ sung phù hợp cho giai đoạn làm quen hương vị.",
    image: "/images/product-hipp.jpg",
    category: "trai-cay-nghien",
    age: "4+ tháng",
    tags: ["Hữu cơ"],
    variants: [{ id: "variant-hipp-125", name: "125g", sku: "HIPP-125", priceVnd: 55000, availability: "AVAILABLE" }],
  },
  {
    id: "prod-heinz",
    slug: "heinz-gao-rau-cu",
    name: "Bột ăn dặm Heinz Gạo xay nhuyễn & Rau củ",
    brand: "Heinz",
    shortDescription: "Gạo và rau củ xay nhuyễn.",
    description: "Sản phẩm hiện tạm hết hàng.",
    image: "/images/product-heinz.jpg",
    category: "bot-an-dam",
    age: "4+ tháng",
    tags: [],
    variants: [{ id: "variant-heinz-120", name: "120g", sku: "HEINZ-120", priceVnd: 89000, availability: "OUT_OF_STOCK" }],
  },
  {
    id: "prod-wakodo-rice",
    slug: "banh-gao-lut-wakodo",
    name: "Bánh gạo lứt Gerber vị rau bina & dâu tây",
    brand: "Wakodo",
    shortDescription: "Bánh gạo lứt nhỏ gọn, tan nhanh.",
    description: "Bánh gạo dành cho bé từ 6 tháng.",
    image: "/images/product-wakodo.jpg",
    category: "banh-an-dam",
    age: "6+ tháng",
    tags: ["Không chứa sữa"],
    variants: [{ id: "variant-wakodo-42", name: "42g", sku: "WAK-42", priceVnd: 75000, availability: "AVAILABLE" }],
  },
  {
    id: "prod-baby-oil",
    slug: "dau-olive-extra-virgin-cho-be",
    name: "Dầu Olive Extra Virgin cho bé",
    brand: "Bio Organic",
    shortDescription: "Dầu olive nguyên chất dùng cho bữa ăn dặm.",
    description: "Bổ sung chất béo tốt cho thực đơn của bé.",
    image: "/images/product-oil.jpg",
    category: "gia-vi-cho-be",
    age: "6+ tháng",
    tags: ["Không thêm đường"],
    variants: [{ id: "variant-oil-250", name: "250ml", sku: "OIL-250", priceVnd: 120000, availability: "AVAILABLE" }],
  },
];

export const canonicalVariantIds = ["variant-gerber-227", "variant-rice-50", "variant-puree-120"];

export function formatVnd(value: number): string {
  return `${new Intl.NumberFormat("vi-VN").format(value)} ₫`;
}

export function findVariant(variantId: string) {
  return findVariantInProducts(products, variantId);
}

export function findVariantInProducts(source: Product[], variantId: string) {
  for (const product of source) {
    const variant = product.variants.find((item) => item.id === variantId);
    if (variant) return { product, variant };
  }
  return undefined;
}

/** Chọn phân loại mặc định có thể mua; chỉ dùng phần tử đầu tiên làm phương án cuối. */
export function getDefaultVariant(product: Product) {
  return (
    product.variants.find(isVariantPurchasable) ??
    product.variants.find((variant) => getVariantStatus(variant) !== "HIDDEN") ??
    product.variants.at(0)
  );
}

export function hasPurchasableVariant(product: Product): boolean {
  return product.variants.some(isVariantPurchasable);
}

export function getMatchedVariant(product: Product) {
  const matched = product.matchedVariantId
    ? product.variants.find((variant) => variant.id === product.matchedVariantId)
    : undefined;
  if (matched && isVariantPurchasable(matched)) return matched;
  if (hasPurchasableVariant(product)) return getDefaultVariant(product);
  return matched && getVariantStatus(matched) !== "HIDDEN"
    ? matched
    : getDefaultVariant(product);
}

/** Chọn variant hiển thị trên ProductCard; chỉ xem sản phẩm hết hàng khi mọi variant hiển thị đều hết. */
export function resolveProductCardVariant(product: Product) {
  const visibleVariants = product.variants.filter(
    (item) => getVariantStatus(item) !== "HIDDEN",
  );
  const purchasable = visibleVariants.some(isVariantPurchasable);
  const matchedVariant = product.matchedVariantId
    ? visibleVariants.find((variant) => variant.id === product.matchedVariantId)
    : undefined;
  const displayVariant = getDisplayVariant(product);
  const useMatchedVariant = Boolean(
    matchedVariant && (isVariantPurchasable(matchedVariant) || !purchasable),
  );
  const cardVariant = useMatchedVariant
    ? matchedVariant
    : (displayVariant ?? matchedVariant);
  return {
    visibleVariants,
    hasPurchasableVariant: purchasable,
    cardVariant,
    useMatchedVariant,
  };
}

/** Loại card fallback trùng lặp khi variant curated hết hàng nhưng sản phẩm cha vẫn còn phân loại khác. */
export function dedupeCuratedSectionProducts(items: Product[]): Product[] {
  const productsWithPurchasableMatch = new Set<string>();
  for (const product of items) {
    const resolved = resolveProductCardVariant(product);
    if (resolved.useMatchedVariant && resolved.hasPurchasableVariant) {
      productsWithPurchasableMatch.add(product.id);
    }
  }
  const seenFallbackProductIds = new Set<string>();
  return items.filter((product) => {
    const resolved = resolveProductCardVariant(product);
    if (!resolved.useMatchedVariant && resolved.hasPurchasableVariant) {
      if (
        productsWithPurchasableMatch.has(product.id) ||
        seenFallbackProductIds.has(product.id)
      ) {
        return false;
      }
      seenFallbackProductIds.add(product.id);
    }
    return true;
  });
}

/** Giá đại diện luôn lấy mức thấp nhất đang hiển thị, không khóa vào phần tử đầu tiên. */
export function getDisplayVariant(product: Product) {
  const visible = product.variants.filter(
    (variant) => getVariantStatus(variant) !== "HIDDEN",
  );
  return (
    visible.filter(isVariantPurchasable).sort((left, right) => left.priceVnd - right.priceVnd)[0] ??
    visible.sort((left, right) => left.priceVnd - right.priceVnd)[0] ??
    getDefaultVariant(product)
  );
}

export function isVariantPurchasable(variant: Variant) {
  return (
    getVariantStatus(variant) === "SELLING" &&
    (!variant.trackInventory || (variant.availableQuantity ?? 0) > 0)
  );
}

/** Chuẩn hóa enum public mới nhưng vẫn đọc được payload AVAILABLE cũ. */
export function getVariantStatus(variant: Pick<Variant, "status" | "availability">): VariantStatus {
  return variant.status ?? (variant.availability === "AVAILABLE" ? "SELLING" : variant.availability);
}

/** Ảnh riêng của variant được ưu tiên; sản phẩm cũ tiếp tục dùng gallery Product. */
export function getVariantPrimaryImage(variant: Variant) {
  return variant.images?.find((image) => image.isPrimary) ?? variant.images?.[0];
}

/** Đọc trạng thái merchandising từ tag của chính variant, không suy ra từ Product. */
export function getVariantFeaturedFlags(
  variant: Pick<Variant, "tags">,
): VariantFeaturedFlags {
  const systemKeys = new Set(
    (variant.tags ?? []).flatMap((tag) =>
      [tag.systemKey, tag.featuredSectionKey].filter(
        (value): value is string => Boolean(value),
      ),
    ),
  );
  return {
    bestSeller: systemKeys.has(FEATURED_COLLECTIONS["best-seller"]),
    mustTry: systemKeys.has(FEATURED_COLLECTIONS["must-try"]),
  };
}

export function isVariantInFeaturedCollection(
  variant: Pick<Variant, "tags">,
  collection: FeaturedCollection,
) {
  const systemKey = FEATURED_COLLECTIONS[collection];
  return (variant.tags ?? []).some(
    (tag) =>
      tag.systemKey === systemKey || tag.featuredSectionKey === systemKey,
  );
}

export function getVariantAvailableQuantity(variant: Variant) {
  if (!variant.trackInventory) return null;
  return Math.max(
    0,
    variant.availableQuantity ??
      (variant.stockOnHand ?? 0) - (variant.reservedQuantity ?? 0),
  );
}
