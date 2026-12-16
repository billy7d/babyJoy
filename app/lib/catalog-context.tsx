import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  getCategoryImageUrl,
  getProductImageUrlStrategy,
  PRODUCT_IMAGE_PLACEHOLDER,
} from "../../shared/images";
import type { PaginatedResponse, PaginationMeta } from "../../shared/pagination";
import {
  getVariantStatus,
  categories as fallbackCategories,
  products as fallbackProducts,
  type Category,
  type Brand,
  type Product,
  type ProductImageRecord,
  type Variant,
} from "./catalog";
import type {
  ProductDescriptionAsset,
  ProductDescriptionDocument,
} from "../../shared/product-description";
import type { ComboConfig } from "../../shared/combos";
import {
  isFeaturedCollection,
  type CatalogTag as CatalogFilterTag,
  type CatalogTagGroup,
} from "../../shared/tag-groups";

export type ApiProduct = {
  id: string;
  slug: string;
  name: string;
  brand?: string | null;
  brandId?: string | null;
  brandSlug?: string | null;
  minAgeMonths?: number | null;
  isBestSeller?: number | boolean;
  bestSellerRank?: number | null;
  productType?: "STANDARD" | "COMBO";
  basePriceVnd?: number | null;
  comboConfig?: ComboConfig | null;
  shortDescription?: string;
  description?: string;
  descriptionContent?: ProductDescriptionDocument | null;
  descriptionAssets?: ProductDescriptionAsset[];
  status?: string;
  sortOrder?: number;
  featured?: number | boolean;
  categorySlug?: string | null;
  categoryIds?: string[];
  categorySlugs?: string[];
  tagNames?: string[];
  tagSlugs?: string[];
  matchedVariantId?: string | null;
  variants?: Variant[];
  images?: ProductImageRecord[];
};

type ApiCategory = {
  id: string;
  name: string;
  slug: string;
  description?: string;
  imageKey?: string | null;
  imageUrl?: string | null;
  sortOrder?: number;
  isActive?: number | boolean;
  productCount?: number;
};
type ApiBrand = {
  id: string;
  name: string;
  slug: string;
  sortOrder?: number;
  isActive?: number | boolean;
};
type ApiTag = {
  id: string;
  name: string;
  slug: string;
  groupType?: string | null;
  sortOrder?: number;
  isActive?: number | boolean;
};
export type CatalogTag = { name: string; slug: string };

function normalizeFilterText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

/** Chuẩn hóa option storefront trước khi quyết định có hiển thị section hay không. */
export function normalizeStorefrontFilterOptions(
  value: unknown,
  fallbackGroupId = "",
): CatalogFilterTag[] {
  if (!Array.isArray(value)) return [];
  const seenSlugs = new Set<string>();
  const options: CatalogFilterTag[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const id = normalizeFilterText(record.id);
    const slug = normalizeFilterText(record.slug);
    const name = normalizeFilterText(record.name);
    const displayName = normalizeFilterText(record.displayName) || name;
    const rawGroupId = normalizeFilterText(record.groupId);
    const groupId = rawGroupId || fallbackGroupId;
    if (!id || !slug || !displayName || !groupId) continue;
    if (fallbackGroupId && rawGroupId && rawGroupId !== fallbackGroupId) continue;
    if (record.isActive === false || record.isActive === 0) continue;
    const uniqueKey = slug.toLowerCase();
    if (seenSlugs.has(uniqueKey)) continue;
    seenSlugs.add(uniqueKey);
    options.push({ id, name: name || displayName, displayName, slug, groupId });
  }
  return options;
}

/** Chuẩn hóa dữ liệu tag legacy dùng khi database chưa có bảng tag_groups. */
export function normalizeLegacyTagOptions(value: unknown): CatalogTag[] {
  if (!Array.isArray(value)) return [];
  const seenSlugs = new Set<string>();
  const options: CatalogTag[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const name = normalizeFilterText(record.name);
    const slug = normalizeFilterText(record.slug);
    if (!name || !slug || record.isActive === false || record.isActive === 0)
      continue;
    const uniqueKey = slug.toLowerCase();
    if (seenSlugs.has(uniqueKey)) continue;
    seenSlugs.add(uniqueKey);
    options.push({ name, slug });
  }
  return options;
}

function normalizeStorefrontFilterGroup(value: unknown): CatalogTagGroup | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = normalizeFilterText(record.id);
  const slug = normalizeFilterText(record.slug);
  const name = normalizeFilterText(record.name);
  const displayName = normalizeFilterText(record.displayName) || name;
  if (!id || !slug || !displayName) return null;
  if (
    record.isActive === false ||
    record.isActive === 0 ||
    record.isFilterable === false ||
    record.isFilterable === 0
  )
    return null;
  const assignmentMode = record.assignmentMode === "SINGLE" ? "SINGLE" : "MULTI";
  const sortOrder =
    typeof record.sortOrder === "number" && Number.isFinite(record.sortOrder)
      ? record.sortOrder
      : 0;
  return {
    id,
    name: name || displayName,
    slug,
    systemKey: normalizeFilterText(record.systemKey) || null,
    displayName,
    isActive: true,
    isFilterable: true,
    assignmentMode,
    selectionMode: "MULTI_OR",
    sortOrder,
    tags: normalizeStorefrontFilterOptions(record.tags, id),
  };
}

export function selectStorefrontFilterGroups(value: unknown) {
  const groups = Array.isArray(value)
    ? value
        .map(normalizeStorefrontFilterGroup)
        .filter((group): group is CatalogTagGroup => Boolean(group))
    : [];
  const ageGroup =
    groups.find(
      (group) =>
        group.systemKey === "age" ||
        group.id === "tag-group-age" ||
        group.slug === "do-tuoi",
    ) ?? null;
  const characteristicGroup =
    groups.find(
      (group) =>
        group.id === "tag-group-attributes" ||
        group.slug === "dac-diem" ||
        group.displayName.toLowerCase() === "đặc điểm",
    ) ?? null;
  return {
    ageGroup,
    characteristicGroup:
      characteristicGroup && characteristicGroup.tags.length
        ? characteristicGroup
        : null,
  };
}

export type ProductListParamsOptions = {
  forcedCategory?: string;
  filterGroupsReady?: boolean;
  tagGroupsSupported?: boolean;
  allowedTagIds?: ReadonlySet<string>;
};

/** Loại state filter cũ nhưng vẫn giữ category query khi đó là context điều hướng hợp lệ. */
export function normalizeProductListParams(
  params: URLSearchParams,
  options: ProductListParamsOptions = {},
) {
  const next = new URLSearchParams();
  const copy = (key: string) => {
    const value = params.get(key);
    if (value) next.set(key, value);
  };
  copy("page");
  copy("q");
  const featured = params.get("featured");
  if (featured && isFeaturedCollection(featured)) next.set("featured", featured);
  if (!options.forcedCategory) copy("category");
  const filterGroupsReady = options.filterGroupsReady ?? true;
  const tagGroupsSupported = options.tagGroupsSupported === true;
  if (!filterGroupsReady) {
    copy("age");
    copy("tag");
    copy("tagIds");
  } else if (tagGroupsSupported) {
    const allowedTagIds = options.allowedTagIds ?? new Set<string>();
    const selectedTagIds = [...new Set(
      (params.get("tagIds") ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((value) => value && allowedTagIds.has(value)),
    )];
    if (selectedTagIds.length) next.set("tagIds", selectedTagIds.join(","));
  } else {
    copy("age");
    copy("tag");
  }
  copy("sort");
  return next;
}

export type CuratedVariantsResult = {
  supported: boolean;
  bestSellers: Product[];
  mustTry: Product[];
};

export type CatalogLoadResult = {
  products: Product[];
  categories: Category[];
  brands: Brand[];
  tags: string[];
  tagOptions: CatalogTag[];
  filterGroups: CatalogTagGroup[];
  tagGroupsSupported: boolean;
};
export type CatalogBootstrapPayload = {
  categories?: ApiCategory[];
  brands?: ApiBrand[];
  tags?: ApiTag[];
  tagGroupsSupported?: boolean;
  filterGroups?: CatalogTagGroup[];
  storeSettings?: {
    displayName?: string;
    contactEmail?: string;
    contactPhone?: string;
  } | null;
};
export type CatalogBootstrapResult = Omit<CatalogLoadResult, "products"> & {
  products?: Product[];
};
export type ProductPageResult = {
  products: Product[];
  pagination: PaginationMeta;
};
type CatalogFetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;
type AccessRedirect = (path: string) => void;
type CatalogContextValue = {
  products: Product[];
  categories: Category[];
  brands: Brand[];
  tags: string[];
  tagOptions: CatalogTag[];
  filterGroups: CatalogTagGroup[];
  tagGroupsSupported: boolean;
  loading: boolean;
  refresh: () => Promise<void>;
  mergeProducts: (products: Product[]) => void;
  reconcileLookupProducts: (
    queried: { variantIds: string[]; productIds: string[] },
    nextProducts: Product[],
  ) => void;
};

// Giữ bộ lọc tĩnh khi chạy offline; khi API trả về mảng rỗng thì phải tin dữ liệu D1.
const fallbackTagNames = [
  "Hữu cơ",
  "Không chứa sữa",
  "Không thêm đường",
  "Không biến đổi gen",
];
const fallbackTagOptions: CatalogTag[] = [
  { name: "Hữu cơ", slug: "huu-co" },
  { name: "Không chứa sữa", slug: "khong-chua-sua" },
  { name: "Không thêm đường", slug: "khong-them-duong" },
  { name: "Không biến đổi gen", slug: "khong-bien-doi-gen" },
];

const CatalogContext = createContext<CatalogContextValue | null>(null);

export function mapApiProduct(row: ApiProduct): Product {
  const fallback = fallbackProducts.find(
    (product) => product.id === row.id || product.slug === row.slug,
  );
  const apiCategories = Array.isArray(row.categorySlugs)
    ? row.categorySlugs
    : row.categorySlug !== undefined
      ? [row.categorySlug].filter((slug): slug is string => Boolean(slug))
      : null;
  const mappedCategories =
    apiCategories ??
    fallback?.categories ??
    [fallback?.category ?? ""].filter(Boolean);
  const images = Array.isArray(row.images)
    ? [...row.images].sort((a, b) => a.sortOrder - b.sortOrder)
    : [];
  const variants =
    Array.isArray(row.variants) && row.variants.length
      ? row.variants
      : (fallback?.variants ?? []);
  const defaultVisibleVariant =
    variants.find((variant) => getVariantStatus(variant) === "SELLING") ??
    variants.find((variant) => getVariantStatus(variant) !== "HIDDEN");
  const variantPrimaryImage =
    defaultVisibleVariant?.images?.find((image) => image.isPrimary) ??
    defaultVisibleVariant?.images?.[0];
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    brand: row.brand ?? fallback?.brand ?? "",
    brandId: row.brandId ?? null,
    brandSlug: row.brandSlug ?? null,
    shortDescription: row.shortDescription ?? fallback?.shortDescription ?? "",
    description: row.description ?? fallback?.description ?? "",
    descriptionContent: row.descriptionContent ?? null,
    descriptionAssets: Array.isArray(row.descriptionAssets)
      ? row.descriptionAssets
      : [],
    image: images[0]?.url ?? variantPrimaryImage?.url ?? fallback?.image ?? PRODUCT_IMAGE_PLACEHOLDER,
    imageKey: images[0]?.r2Key ?? variantPrimaryImage?.r2Key ?? null,
    images,
    category:
      apiCategories !== null
        ? apiCategories[0] ?? ""
        : row.categorySlug ?? fallback?.category ?? "",
    categories: mappedCategories,
    categoryIds: row.categoryIds ?? [],
    minAgeMonths: row.minAgeMonths ?? null,
    age:
      row.minAgeMonths === null || row.minAgeMonths === undefined
        ? (fallback?.age ?? "Chưa xác định")
        : `${row.minAgeMonths}+ tháng`,
    isBestSeller: Boolean(row.isBestSeller),
    bestSellerRank: row.bestSellerRank ?? null,
    productType: row.productType === "COMBO" ? "COMBO" : "STANDARD",
    basePriceVnd: row.basePriceVnd ?? null,
    comboConfig: row.comboConfig ?? null,
    status: row.status === "HIDDEN" ? "HIDDEN" : row.status === "OUT_OF_STOCK" ? "OUT_OF_STOCK" : "AVAILABLE",
    sortOrder:
      typeof row.sortOrder === "number" &&
      Number.isSafeInteger(row.sortOrder) &&
      row.sortOrder >= 0
        ? row.sortOrder
        : 0,
    // Mảng rỗng từ API nghĩa là taxonomy đã bị xóa, không được khôi phục fallback cũ.
    tags: Array.isArray(row.tagNames) ? row.tagNames : (fallback?.tags ?? []),
    tagSlugs: Array.isArray(row.tagSlugs) ? row.tagSlugs : (fallback?.tagSlugs ?? []),
    featured: Boolean(row.featured),
    matchedVariantId: row.matchedVariantId ?? null,
    variants,
  };
}

function mapApiCategory(row: ApiCategory): Category {
  const fallback = fallbackCategories.find(
    (category) => category.id === row.id || category.slug === row.slug,
  );
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    imageKey: row.imageKey ?? null,
    imageUrl: row.imageUrl ?? null,
    image:
      row.imageUrl ??
      (row.imageKey
        ? getCategoryImageUrl(
            row.imageKey,
            getProductImageUrlStrategy(import.meta.env.MODE),
          )
        : (fallback?.image ?? PRODUCT_IMAGE_PLACEHOLDER)),
    description: row.description ?? "",
    sortOrder: row.sortOrder ?? 0,
    isActive: row.isActive === undefined ? true : Boolean(row.isActive),
    productCount: row.productCount ?? 0,
  };
}

const productQueryKeys = [
  "q",
  "category",
  "featured",
  "age",
  "tag",
  "tagIds",
  "sort",
] as const;

export function buildProductListUrl(
  params: URLSearchParams,
  forcedCategory?: string,
) {
  const query = new URLSearchParams();
  query.set("page", params.get("page") ?? "1");
  query.set("limit", "24");
  for (const key of productQueryKeys) {
    if (key === "category" && forcedCategory) {
      query.set(key, forcedCategory);
      continue;
    }
    const value = params.get(key);
    if (value) query.set(key, value);
  }
  return `/api/products?${query.toString()}`;
}

function isPaginationMeta(value: unknown): value is PaginationMeta {
  if (!value || typeof value !== "object") return false;
  const pagination = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(pagination.page) &&
    Number.isSafeInteger(pagination.limit) &&
    Number.isSafeInteger(pagination.totalItems) &&
    Number.isSafeInteger(pagination.totalPages) &&
    typeof pagination.hasPrevious === "boolean" &&
    typeof pagination.hasNext === "boolean"
  );
}

function redirectForCatalogAccess(
  response: Response,
  onAccessRequired?: AccessRedirect,
) {
  if (response.status !== 401 && response.status !== 503) return;
  const redirect =
    onAccessRequired ??
    ((path: string) => {
      if (typeof window !== "undefined") window.location.assign(path);
    });
  redirect("/access-required");
}

export async function loadProductPage(
  params: URLSearchParams,
  forcedCategory?: string,
  fetcher: CatalogFetcher = fetch,
  onAccessRequired?: AccessRedirect,
): Promise<ProductPageResult> {
  const response = await fetcher(buildProductListUrl(params, forcedCategory), {
    headers: { accept: "application/json" },
  });
  redirectForCatalogAccess(response, onAccessRequired);
  if (!response.ok) throw new Error("PRODUCT_LIST_LOAD_FAILED");
  const body = (await response.json()) as Partial<PaginatedResponse<ApiProduct>>;
  if (!Array.isArray(body.data) || !isPaginationMeta(body.pagination))
    throw new Error("PRODUCT_LIST_INVALID_RESPONSE");
  return {
    products: body.data.map(mapApiProduct),
    pagination: body.pagination,
  };
}

export class ProductNotFoundError extends Error {
  constructor() {
    super("PRODUCT_NOT_FOUND");
    this.name = "ProductNotFoundError";
  }
}

export async function loadProductBySlug(
  slug: string,
  fetcher: CatalogFetcher = fetch,
  onAccessRequired?: AccessRedirect,
) {
  const response = await fetcher(`/api/products/${encodeURIComponent(slug)}`, {
    headers: { accept: "application/json" },
  });
  redirectForCatalogAccess(response, onAccessRequired);
  if (response.status === 404) throw new ProductNotFoundError();
  if (!response.ok) throw new Error("PRODUCT_DETAIL_LOAD_FAILED");
  const body = (await response.json()) as { data?: ApiProduct };
  if (!body.data || typeof body.data !== "object")
    throw new Error("PRODUCT_DETAIL_INVALID_RESPONSE");
  return mapApiProduct(body.data);
}

export type CartLookupTarget = {
  variantId: string;
  lineType?: "STANDARD" | "COMBO";
  comboProductId?: string;
  productId?: string;
};

/** Tách ID phân loại thường và ID combo duy nhất để hydrate giỏ hàng từ server. */
export function collectCartLookupIds(items: CartLookupTarget[]) {
  const variantIds = new Set<string>();
  const productIds = new Set<string>();
  for (const item of items) {
    if (item.lineType === "COMBO") {
      const productId = (item.comboProductId ?? item.productId ?? "").trim();
      if (productId) productIds.add(productId);
      continue;
    }
    const variantId = item.variantId.trim();
    if (variantId) variantIds.add(variantId);
  }
  return {
    variantIds: [...variantIds].sort(),
    productIds: [...productIds].sort(),
  };
}

function normalizeLookupIds(ids: string[] | undefined) {
  return [...new Set((ids ?? []).map((id) => id.trim()).filter(Boolean))];
}

/** Tải thông tin mới nhất của các sản phẩm đang nằm trong giỏ hàng theo lô tối đa 50 ID. */
export async function loadProductsByLookup(
  lookup: { variantIds?: string[]; productIds?: string[] },
  fetcher: CatalogFetcher = fetch,
  onAccessRequired?: AccessRedirect,
  signal?: AbortSignal,
): Promise<Product[]> {
  const variantIds = normalizeLookupIds(lookup.variantIds);
  const productIds = normalizeLookupIds(lookup.productIds);
  if (!variantIds.length && !productIds.length) return [];

  const chunks: Array<{ variantIds: string[]; productIds: string[] }> = [];
  let vIndex = 0;
  let pIndex = 0;
  while (vIndex < variantIds.length || pIndex < productIds.length) {
    const vTake = Math.min(50, variantIds.length - vIndex);
    const pTake = Math.min(50 - vTake, productIds.length - pIndex);
    chunks.push({
      variantIds: variantIds.slice(vIndex, vIndex + vTake),
      productIds: productIds.slice(pIndex, pIndex + pTake),
    });
    vIndex += vTake;
    pIndex += pTake;
  }

  const byId = new Map<string, Product>();
  for (const chunk of chunks) {
    const response = await fetcher("/api/products/lookup", {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(chunk),
      signal,
    });
    redirectForCatalogAccess(response, onAccessRequired);
    if (!response.ok) throw new Error("PRODUCT_LOOKUP_FAILED");
    const body = (await response.json()) as { data?: ApiProduct[] };
    if (!Array.isArray(body.data))
      throw new Error("PRODUCT_LOOKUP_INVALID_RESPONSE");
    body.data.map(mapApiProduct).forEach((product) => {
      byId.set(product.id, product);
    });
  }
  return [...byId.values()];
}

export async function loadCuratedVariants(
  fetcher: CatalogFetcher = fetch,
  onAccessRequired?: AccessRedirect,
): Promise<CuratedVariantsResult> {
  const response = await fetcher("/api/curated-variants", {
    headers: { accept: "application/json" },
  });
  redirectForCatalogAccess(response, onAccessRequired);
  if (!response.ok) throw new Error("CURATED_VARIANTS_LOAD_FAILED");
  const body = (await response.json()) as {
    supported?: boolean;
    bestSellers?: ApiProduct[];
    mustTry?: ApiProduct[];
  };
  if (!Array.isArray(body.bestSellers) || !Array.isArray(body.mustTry))
    throw new Error("CURATED_VARIANTS_INVALID_RESPONSE");
  return {
    supported: body.supported === true,
    bestSellers: body.bestSellers.map(mapApiProduct),
    mustTry: body.mustTry.map(mapApiProduct),
  };
}

export async function loadCatalogData(
  fetcher: CatalogFetcher = fetch,
  onAccessRequired?: AccessRedirect,
): Promise<CatalogLoadResult> {
  const [productsResponse, categoriesResponse, brandsResponse, tagsResponse] =
    await Promise.all([
      fetcher("/api/products?limit=24", {
        headers: { accept: "application/json" },
      }),
      fetcher("/api/categories", { headers: { accept: "application/json" } }),
      fetcher("/api/brands", { headers: { accept: "application/json" } }),
      fetcher("/api/tags", { headers: { accept: "application/json" } }),
    ]);
  if (
    [productsResponse, categoriesResponse, brandsResponse, tagsResponse].some(
      (response) => response.status === 401 || response.status === 503,
    )
  ) {
    const redirect =
      onAccessRequired ??
      ((path: string) => {
        if (typeof window !== "undefined") window.location.assign(path);
      });
    redirect("/access-required");
  }
  if (
    !productsResponse.ok ||
    !categoriesResponse.ok ||
    !brandsResponse.ok ||
    !tagsResponse.ok
  )
    throw new Error("CATALOG_LOAD_FAILED");
  const productsBody = (await productsResponse.json()) as {
    data?: ApiProduct[];
  };
  const categoriesBody = (await categoriesResponse.json()) as {
    data?: ApiCategory[];
  };
  const brandsBody = (await brandsResponse.json()) as { data?: ApiBrand[] };
  const tagsBody = (await tagsResponse.json()) as {
    data?: ApiTag[];
    tagGroupsSupported?: boolean;
  };
  if (
    !Array.isArray(productsBody.data) ||
    !Array.isArray(categoriesBody.data) ||
    !Array.isArray(brandsBody.data) ||
    !Array.isArray(tagsBody.data)
  )
    throw new Error("CATALOG_INVALID_RESPONSE");
  const tagOptions = tagsBody.data
    .map((tag) => ({ name: tag.name, slug: tag.slug }))
    .filter((tag) => Boolean(tag.name && tag.slug));
  let filterGroups: CatalogTagGroup[] = [];
  let tagGroupsSupported = tagsBody.tagGroupsSupported === true;
  if (tagsBody.tagGroupsSupported === true) {
    const filterGroupsResponse = await fetcher("/api/tag-groups", {
      headers: { accept: "application/json" },
    });
    redirectForCatalogAccess(filterGroupsResponse, onAccessRequired);
    if (filterGroupsResponse.ok) {
      const filterGroupsBody = (await filterGroupsResponse.json()) as {
        supported?: boolean;
        groups?: CatalogTagGroup[];
      };
      if (typeof filterGroupsBody.supported === "boolean")
        tagGroupsSupported = filterGroupsBody.supported;
      if (Array.isArray(filterGroupsBody.groups))
        filterGroups = filterGroupsBody.groups;
    }
  }
  // Chỉ commit toàn bộ snapshot khi các API chính đều thành công và trả đúng mảng dữ liệu.
  return {
    products: productsBody.data.map(mapApiProduct),
    categories: categoriesBody.data.map(mapApiCategory),
    brands: brandsBody.data.map((brand) => ({
      ...brand,
      isActive: brand.isActive === undefined ? true : Boolean(brand.isActive),
    })),
    tags: [...new Set(tagOptions.map((tag) => tag.name))],
    tagOptions,
    filterGroups,
    tagGroupsSupported,
  };
}

export function mapCatalogBootstrapPayload(
  payload: CatalogBootstrapPayload,
): CatalogBootstrapResult {
  const categories = Array.isArray(payload.categories)
    ? payload.categories.map(mapApiCategory)
    : [];
  const brands = Array.isArray(payload.brands)
    ? payload.brands.map((brand) => ({
        ...brand,
        isActive: brand.isActive === undefined ? true : Boolean(brand.isActive),
      }))
    : [];
  const tagOptions = Array.isArray(payload.tags)
    ? payload.tags
        .map((tag) => ({ name: tag.name, slug: tag.slug }))
        .filter((tag) => Boolean(tag.name && tag.slug))
    : [];
  const filterGroups = Array.isArray(payload.filterGroups)
    ? payload.filterGroups
    : [];
  return {
    categories,
    brands,
    tags: [...new Set(tagOptions.map((tag) => tag.name))],
    tagOptions,
    filterGroups,
    tagGroupsSupported: payload.tagGroupsSupported === true,
  };
}

export async function loadCatalogBootstrap(
  fetcher: CatalogFetcher = fetch,
  onAccessRequired?: AccessRedirect,
): Promise<CatalogBootstrapResult> {
  const bootstrapResponse = await fetcher("/api/catalog-bootstrap", {
    headers: { accept: "application/json" },
  });
  redirectForCatalogAccess(bootstrapResponse, onAccessRequired);
  if (bootstrapResponse.status !== 404) {
    if (!bootstrapResponse.ok) throw new Error("CATALOG_LOAD_FAILED");
    const body = (await bootstrapResponse.json()) as {
      data?: CatalogBootstrapPayload;
    };
    const payload = body?.data;
    if (
      !payload ||
      !Array.isArray(payload.categories) ||
      !Array.isArray(payload.brands) ||
      !Array.isArray(payload.tags)
    )
      throw new Error("CATALOG_INVALID_RESPONSE");
    return mapCatalogBootstrapPayload(payload);
  }

  const [categoriesResponse, brandsResponse, tagsResponse] = await Promise.all([
    fetcher("/api/categories", { headers: { accept: "application/json" } }),
    fetcher("/api/brands", { headers: { accept: "application/json" } }),
    fetcher("/api/tags", { headers: { accept: "application/json" } }),
  ]);
  if (
    [categoriesResponse, brandsResponse, tagsResponse].some(
      (response) => response.status === 401 || response.status === 503,
    )
  ) {
    redirectForCatalogAccess(
      categoriesResponse.status === 401 || categoriesResponse.status === 503
        ? categoriesResponse
        : brandsResponse.status === 401 || brandsResponse.status === 503
          ? brandsResponse
          : tagsResponse,
      onAccessRequired,
    );
  }
  if (!categoriesResponse.ok || !brandsResponse.ok || !tagsResponse.ok)
    throw new Error("CATALOG_LOAD_FAILED");
  const categoriesBody = (await categoriesResponse.json()) as {
    data?: ApiCategory[];
  };
  const brandsBody = (await brandsResponse.json()) as { data?: ApiBrand[] };
  const tagsBody = (await tagsResponse.json()) as {
    data?: ApiTag[];
    tagGroupsSupported?: boolean;
  };
  if (
    !Array.isArray(categoriesBody.data) ||
    !Array.isArray(brandsBody.data) ||
    !Array.isArray(tagsBody.data)
  )
    throw new Error("CATALOG_INVALID_RESPONSE");
  let filterGroups: CatalogTagGroup[] = [];
  let tagGroupsSupported = tagsBody.tagGroupsSupported === true;
  if (tagsBody.tagGroupsSupported === true) {
    const filterGroupsResponse = await fetcher("/api/tag-groups", {
      headers: { accept: "application/json" },
    });
    redirectForCatalogAccess(filterGroupsResponse, onAccessRequired);
    if (filterGroupsResponse.ok) {
      const filterGroupsBody = (await filterGroupsResponse.json()) as {
        supported?: boolean;
        groups?: CatalogTagGroup[];
      };
      if (typeof filterGroupsBody.supported === "boolean")
        tagGroupsSupported = filterGroupsBody.supported;
      if (Array.isArray(filterGroupsBody.groups))
        filterGroups = filterGroupsBody.groups;
    }
  }
  return mapCatalogBootstrapPayload({
    categories: categoriesBody.data,
    brands: brandsBody.data,
    tags: tagsBody.data,
    tagGroupsSupported,
    filterGroups,
  });
}

/** Đồng bộ snapshot catalog theo kết quả tra cứu: cập nhật bản mới và gỡ sản phẩm/biến thể đã bị ẩn hoặc xóa. */
export function reconcileCatalogLookupProducts(
  current: Product[],
  queried: { variantIds: string[]; productIds: string[] },
  nextProducts: Product[],
): Product[] {
  const returnedIds = new Set(nextProducts.map((product) => product.id));
  const queriedProductIds = new Set(queried.productIds);
  const queriedVariantIds = new Set(queried.variantIds);

  const retained: Product[] = [];
  for (const product of current) {
    if (returnedIds.has(product.id)) continue;
    if (queriedProductIds.has(product.id)) continue;
    if (product.variants.some((variant) => queriedVariantIds.has(variant.id))) {
      const remainingVariants = product.variants.filter(
        (variant) => !queriedVariantIds.has(variant.id),
      );
      if (remainingVariants.length > 0)
        retained.push({ ...product, variants: remainingVariants });
      continue;
    }
    retained.push(product);
  }

  const byId = new Map(retained.map((product) => [product.id, product]));
  nextProducts.forEach((product) => byId.set(product.id, product));
  return [...byId.values()];
}

export function CatalogProvider({
  children,
  initialBootstrap,
  initialProducts,
}: {
  children: React.ReactNode;
  initialBootstrap?: CatalogBootstrapPayload | null;
  initialProducts?: ApiProduct[] | null;
}) {
  const initialMapped = useMemo(
    () =>
      initialBootstrap ? mapCatalogBootstrapPayload(initialBootstrap) : null,
    [initialBootstrap],
  );
  const [catalogProducts, setCatalogProducts] = useState<Product[]>(() =>
    Array.isArray(initialProducts) ? initialProducts.map(mapApiProduct) : [],
  );
  const [catalogCategories, setCatalogCategories] = useState<Category[]>(
    () => initialMapped?.categories ?? [],
  );
  const [catalogBrands, setCatalogBrands] = useState<Brand[]>(
    () => initialMapped?.brands ?? [],
  );
  const [catalogTags, setCatalogTags] = useState<string[]>(
    () => initialMapped?.tags ?? [],
  );
  const [catalogTagOptions, setCatalogTagOptions] = useState<CatalogTag[]>(
    () => initialMapped?.tagOptions ?? [],
  );
  const [catalogFilterGroups, setCatalogFilterGroups] = useState<CatalogTagGroup[]>(
    () => initialMapped?.filterGroups ?? [],
  );
  const [catalogTagGroupsSupported, setCatalogTagGroupsSupported] = useState(
    () => initialMapped?.tagGroupsSupported ?? false,
  );
  const [loading, setLoading] = useState(!initialMapped);

  const applyCatalogSnapshot = useCallback((catalog: CatalogBootstrapResult) => {
    if (catalog.products) setCatalogProducts(catalog.products);
    setCatalogCategories(catalog.categories);
    setCatalogBrands(catalog.brands);
    setCatalogTags(catalog.tags);
    setCatalogTagOptions(catalog.tagOptions);
    setCatalogFilterGroups(catalog.filterGroups);
    setCatalogTagGroupsSupported(catalog.tagGroupsSupported);
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const catalog = await loadCatalogBootstrap();
      applyCatalogSnapshot(catalog);
    } catch {
      // Chỉ khôi phục fallback tĩnh khi mất kết nối / chưa có dữ liệu máy chủ.
      setCatalogCategories((current) =>
        current.length ? current : fallbackCategories,
      );
      setCatalogTags((current) => (current.length ? current : fallbackTagNames));
      setCatalogTagOptions((current) =>
        current.length ? current : fallbackTagOptions,
      );
      setCatalogProducts((current) =>
        current.length ? current : fallbackProducts,
      );
    } finally {
      setLoading(false);
    }
  }, [applyCatalogSnapshot]);

  const mergeProducts = useCallback((nextProducts: Product[]) => {
    if (!nextProducts.length) return;
    setCatalogProducts((current) => {
      const byId = new Map(current.map((product) => [product.id, product]));
      nextProducts.forEach((product) => byId.set(product.id, product));
      return [...byId.values()];
    });
  }, []);

  const reconcileLookupProducts = useCallback(
    (
      queried: { variantIds: string[]; productIds: string[] },
      nextProducts: Product[],
    ) => {
      setCatalogProducts((current) =>
        reconcileCatalogLookupProducts(current, queried, nextProducts),
      );
    },
    [],
  );

  useEffect(() => {
    if (initialMapped) return;
    void refresh();
  }, [initialMapped, refresh]);
  const value = useMemo(
    () => ({
      products: catalogProducts,
      categories: catalogCategories,
      brands: catalogBrands,
      tags: catalogTags,
      tagOptions: catalogTagOptions,
      filterGroups: catalogFilterGroups,
      tagGroupsSupported: catalogTagGroupsSupported,
      loading,
      refresh,
      mergeProducts,
      reconcileLookupProducts,
    }),
    [
      catalogProducts,
      catalogCategories,
      catalogBrands,
      catalogTags,
      catalogTagOptions,
      catalogFilterGroups,
      catalogTagGroupsSupported,
      loading,
      refresh,
      mergeProducts,
      reconcileLookupProducts,
    ],
  );
  return (
    <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>
  );
}

export function useCatalog() {
  const context = useContext(CatalogContext);
  if (!context)
    throw new Error("useCatalog phải được dùng bên trong CatalogProvider");
  return context;
}
