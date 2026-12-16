import { Fragment, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import {
  dedupeCuratedSectionProducts,
  findVariantInProducts,
  formatVnd,
  getDefaultVariant,
  getDisplayVariant,
  getVariantFeaturedFlags,
  isVariantInFeaturedCollection,
  getVariantPrimaryImage,
  getVariantAvailableQuantity,
  isVariantPurchasable,
  type Category,
  type Product,
  type ProductImageRecord,
} from "../lib/catalog";

export type DetailGalleryImage = ProductImageRecord & {
  variantId: string | null;
};

/** Gộp ảnh chung và ảnh variant theo thứ tự, giữ owner để gallery đồng bộ ngược selector. */
export function buildVariantGallery(product: Product): DetailGalleryImage[] {
  const common = (product.images?.length
    ? product.images
    : [{ r2Key: "", altText: product.name, sortOrder: 0, url: product.image }]
  ).map((image) => ({ ...image, variantId: null }));
  const variantImages = product.variants.flatMap((variant) =>
    (variant.images ?? []).map((image) => ({ ...image, variantId: variant.id })),
  );
  return [...common, ...variantImages];
}

/** Ảnh chung giữ nguyên variant; ảnh có owner chỉ đổi selector khi owner khác. */
export function resolveGallerySelection(
  images: DetailGalleryImage[],
  requestedIndex: number,
  currentVariantId: string,
) {
  if (!images.length) return { imageIndex: 0, variantId: currentVariantId };
  const imageIndex = (requestedIndex + images.length) % images.length;
  return {
    imageIndex,
    variantId: images[imageIndex]?.variantId ?? currentVariantId,
  };
}

type ProductFilterOption = {
  id: string;
  label: string;
};

type MobileFilterSelection = {
  tagIds: string[];
  age: string;
  tag: string;
};

// Đây là tập giá trị legacy đã có trong contract age cũ, chỉ dùng khi tag group chưa được hỗ trợ.
const legacyAgeFilterOptions = ["6", "7", "10", "12"];
import {
  buildProductListUrl,
  collectCartLookupIds,
  loadProductBySlug,
  loadProductPage,
  loadProductsByLookup,
  loadCuratedVariants,
  ProductNotFoundError,
  normalizeLegacyTagOptions,
  normalizeProductListParams,
  selectStorefrontFilterGroups,
  type CuratedVariantsResult,
  type ProductPageResult,
  useCatalog,
} from "../lib/catalog-context";

const PRODUCT_PAGE_CACHE_TTL_MS = 20_000;
const productPageCache = new Map<
  string,
  { result: ProductPageResult; cachedAt: number }
>();

function readCachedProductPage(key: string): ProductPageResult | null {
  const entry = productPageCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt >= PRODUCT_PAGE_CACHE_TTL_MS) {
    productPageCache.delete(key);
    return null;
  }
  return entry.result;
}

function writeCachedProductPage(key: string, result: ProductPageResult) {
  if (productPageCache.size >= 50) {
    const oldestKey = productPageCache.keys().next().value;
    if (oldestKey) productPageCache.delete(oldestKey);
  }
  productPageCache.set(key, { result, cachedAt: Date.now() });
}
import { cartStorageKey, parseStoredCart, useCart, type CartLine } from "../lib/cart";
import {
  useCartPromotionEvaluation,
  type CartPromotionResult,
} from "../lib/promotions";
import {
  cartFingerprint,
  clearPendingMessengerCart,
  getMessengerSubmissionToken,
  readPendingMessengerCart,
  writePendingMessengerCart,
  type PendingMessengerCart,
} from "../lib/messenger-checkout";
import {
  activateCartShareWithRecovery,
  buildPreparedCartShare,
  cartShareFingerprint,
  cartShareErrorMessage,
  copyCartText,
  CartShareApiError,
  getCartShareSubmissionToken,
  prepareCartShareWithRecovery,
  recordSellerMessengerOpened,
  readPreparedCartShare,
  runWithCurrentPreparedCartShare,
  writePreparedCartShare,
  type CartShareApiIssue,
  type PreparedCartShare,
  type SellerContact,
} from "../lib/cart-share";
import { useStoreSettings } from "../lib/store-settings";
import { searchCatalog } from "../lib/search";
import { getPaginationItems } from "../../shared/pagination";
import { isFeaturedCollection } from "../../shared/tag-groups";
import {
  DEFAULT_CHECKOUT_RESERVATION_MINUTES,
  formatReservationDuration,
} from "../../shared/reservation";
import { FREE_SHIPPING_LABEL } from "../../shared/promotions";
import {
  calculateComboSalePrice,
  formatComboGroupSelectionRule,
  getComboDisplayPrices,
  validateComboSelection,
  type ComboConfig,
  type ComboGroup,
  type ComboSelection,
} from "../../shared/combos";
import { ProductImage } from "./product-image";
import { ProductRichDescription } from "./product-rich-description";
import {
  cartDetails,
  Icon,
  Price,
  ProductCard,
  PublicShell,
  QuantityStepper,
  Tag,
} from "./ui";

function CategoryImage({
  category,
  alt = "",
  className = "",
}: {
  category: Category;
  alt?: string;
  className?: string;
}) {
  return (
    <ProductImage
      className={className}
      r2Key={category.imageKey}
      url={category.imageUrl}
      legacySrc={category.image}
      alt={alt}
      loading="lazy"
    />
  );
}

export function HomePage({
  initialCurated = null,
}: {
  initialCurated?: CuratedVariantsResult | null;
}) {
  const { products, categories, mergeProducts } = useCatalog();
  const { displayName } = useStoreSettings();
  const [curated, setCurated] = useState<CuratedVariantsResult | null>(
    () => initialCurated,
  );
  const skipInitialCuratedRef = useRef(Boolean(initialCurated));
  useEffect(() => {
    if (skipInitialCuratedRef.current) {
      skipInitialCuratedRef.current = false;
      return;
    }
    let cancelled = false;
    void loadCuratedVariants()
      .then((result) => {
        if (cancelled) return;
        setCurated(result);
        if (!result.supported && products.length === 0) {
          void loadProductPage(new URLSearchParams("limit=24"))
            .then((pageResult) => {
              if (!cancelled) mergeProducts(pageResult.products);
            })
            .catch(() => undefined);
        }
      })
      .catch(() => {
        if (!cancelled) setCurated(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const curatedSupported = curated?.supported === true;
  const bestSellers = curatedSupported
    ? dedupeCuratedSectionProducts(curated?.bestSellers ?? [])
    : [];
  const mustTry = curatedSupported
    ? dedupeCuratedSectionProducts(curated?.mustTry ?? [])
    : [];
  const featured = (curatedSupported
    ? bestSellers
    : products.filter((product) => product.featured)
  ).slice(0, 4);
  const featuredHeading = curatedSupported ? "Best Seller" : "Sản phẩm nổi bật";
  const featuredLink = curatedSupported
    ? "/shop?featured=best-seller"
    : "/shop";
  return (
    <PublicShell>
      <section className="hero">
        <picture>
          <source media="(max-width: 639px)" srcSet="/images/hero-mobile.webp" type="image/webp" />
          <source srcSet="/images/hero-desktop.webp" type="image/webp" />
          <source media="(max-width: 639px)" srcSet="/images/hero-mobile.jpg" />
          <img
            src="/images/hero-desktop.jpg"
            alt="Các sản phẩm ăn dặm cho bé"
            fetchPriority="high"
            decoding="async"
          />
        </picture>
        <div className="hero-content">
          <div className="hero-ctas">
            <Link className="btn primary" to="/shop">
              Xem sản phẩm <Icon>arrow_forward</Icon>
            </Link>
            <Link className="btn secondary-btn" to="/categories">
              Xem danh mục
            </Link>
          </div>
        </div>
      </section>
      <section className="mobile-categories section">
        <div className="section-heading">
          <h2>Danh mục dinh dưỡng</h2>
          <Link to="/categories">
            Xem tất cả <Icon>arrow_forward</Icon>
          </Link>
        </div>
        <div className="category-row">
          {categories.map((category) => (
            <Link key={category.id} to={`/category/${category.slug}`}>
              <CategoryImage
                category={category}
                className="storefront-product-media category-row-image"
              />
              <span>{category.name}</span>
            </Link>
          ))}
        </div>
      </section>
      <section className="journey section">
        <div className="center-heading">
          <h2>Hành trình ăn dặm dễ dàng</h2>
          <p>
            Chỉ với 3 bước đơn giản để mang bữa ăn ngon lành đến cho bé yêu.
          </p>
        </div>
        <div className="journey-grid">
          {[
            [
              "01",
              "search",
              "Chọn sản phẩm",
              "Khám phá đa dạng các loại bột, bánh ăn dặm hữu cơ, giàu dinh dưỡng phù hợp với từng giai đoạn của bé.",
            ],
            [
              "02",
              "shopping_cart",
              "Thêm vào giỏ",
              "Lựa chọn số lượng và thêm vào giỏ hàng những sản phẩm mẹ ưng ý nhất cho thực đơn của bé.",
            ],
            [
              "03",
              "send",
              "Gửi cho người bán",
              "Kiểm tra tạm tính và gửi giỏ hàng để người bán liên hệ xác nhận.",
            ],
          ].map(([number, icon, title, text]) => (
            <article key={number}>
              <div className="step-icon">
                <Icon>{icon}</Icon>
              </div>
              <b>{number}</b>
              <h3>{title}</h3>
              <p>{text}</p>
            </article>
          ))}
        </div>
      </section>
      <section className="featured section">
        <div className="section-heading">
          <div>
            <h2>{featuredHeading}</h2>
            <p>Những hương vị được các bé yêu thích nhất.</p>
          </div>
          <Link to={featuredLink}>
            Xem tất cả <Icon>arrow_forward</Icon>
          </Link>
        </div>
        <div className="product-grid">
          {featured.length === 0 ? (
            <div className="empty-state product-empty-state">
              <Icon>{curatedSupported ? "search_off" : "inventory_2"}</Icon>
              <h2>{curatedSupported ? "Chưa có sản phẩm Best Seller" : "Chưa có sản phẩm"}</h2>
              <p>
                {curatedSupported
                  ? "Hiện chưa có variant nào được đánh dấu Best Seller."
                  : `${displayName} đang chuẩn bị danh sách sản phẩm mới.`}
              </p>
              {!curatedSupported && (
                <Link className="btn primary" to="/shop">
                  Xem cửa hàng
                </Link>
              )}
            </div>
          ) : (
            featured.map((product) => (
              <ProductCard
                key={`${product.id}-${product.matchedVariantId ?? "default"}`}
                product={product}
                compact
                priority={featured.indexOf(product) < 4}
              />
            ))
          )}
        </div>
      </section>
      {curatedSupported && (
        <section className="featured section must-try-section">
          <div className="section-heading">
            <div>
              <h2>Must Try</h2>
              <p>Những lựa chọn mới đáng để mẹ thử cho bé.</p>
            </div>
            <Link to="/shop?featured=must-try">
              Xem tất cả <Icon>arrow_forward</Icon>
            </Link>
          </div>
          <div className="product-grid">
            {mustTry.length === 0 ? (
              <div className="empty-state product-empty-state">
                <Icon>search_off</Icon>
                <h2>Chưa có sản phẩm Must Try</h2>
                <p>Hiện chưa có variant nào được đánh dấu Must Try.</p>
              </div>
            ) : (
              mustTry.map((product) => (
                <ProductCard key={`${product.id}-${product.matchedVariantId ?? "default"}`} product={product} compact />
              ))
            )}
          </div>
        </section>
      )}
    </PublicShell>
  );
}

export function applyFilters(
  source: Product[],
  categories: Category[],
  params: URLSearchParams,
  forcedCategory?: string,
) {
  const q = params.get("q") ?? "";
  const selectedCategories = (forcedCategory ?? params.get("category") ?? "")
    .split(",")
    .filter(Boolean);
  const selectedBrands = (params.get("brand") ?? "").split(",").filter(Boolean);
  const age = Number.parseInt(params.get("age") ?? "", 10);
  const bestSeller = params.get("bestSeller") === "1";
  const featuredParam = params.get("featured");
  const featuredCollection =
    featuredParam && isFeaturedCollection(featuredParam)
      ? featuredParam
      : null;
  const tag = params.get("tag");
  const available = params.get("available");
  const sort = params.get("sort") ?? "default";
  const searchSource = q
    ? searchCatalog(source, categories, q).products
    : source;
  const filtered = searchSource.filter((product) => {
    const isCombo = product.productType === "COMBO";
    const productMinAge =
      product.minAgeMonths ?? Number.parseInt(product.age, 10);
    return (
      (!selectedCategories.length ||
        selectedCategories.some((category) =>
          (product.categories ?? [product.category]).includes(category),
        )) &&
      (!selectedBrands.length ||
        selectedBrands.some(
          (brand) => product.brandSlug === brand || product.brand === brand,
        )) &&
      (!Number.isFinite(age) ||
        (Number.isFinite(productMinAge) && productMinAge <= age)) &&
      (!featuredCollection ||
        product.variants.some((variant) =>
          isVariantInFeaturedCollection(variant, featuredCollection),
        )) &&
      (!bestSeller || product.isBestSeller) &&
      (!tag || product.tags.includes(tag) || product.tagSlugs?.includes(tag)) &&
      (!available ||
        (isCombo
          ? product.status === "AVAILABLE" && Boolean(product.comboConfig)
          : product.variants.some((variant) => isVariantPurchasable(variant))))
    );
  });
  return filtered.sort((a, b) => {
    const aPrice = a.productType === "COMBO"
      ? a.basePriceVnd ?? Number.MAX_SAFE_INTEGER
      : getDisplayVariant(a)?.priceVnd ?? Number.MAX_SAFE_INTEGER;
    const bPrice = b.productType === "COMBO"
      ? b.basePriceVnd ?? Number.MAX_SAFE_INTEGER
      : getDisplayVariant(b)?.priceVnd ?? Number.MAX_SAFE_INTEGER;
    if (sort === "price_asc") return aPrice - bPrice;
    if (sort === "price_desc") return bPrice - aPrice;
    if (sort === "newest") return b.id.localeCompare(a.id);
    if (sort === "best_seller")
      return (
        (a.bestSellerRank ?? Number.MAX_SAFE_INTEGER) -
        (b.bestSellerRank ?? Number.MAX_SAFE_INTEGER)
      );
    return 0;
  });
}

export function ProductListPage({
  searchMode = false,
  categorySlug,
  initialListing = null,
  initialQueryKey,
}: {
  searchMode?: boolean;
  categorySlug?: string;
  initialListing?: ProductPageResult | null;
  initialQueryKey?: string;
}) {
  const {
    categories,
    tagOptions,
    filterGroups,
    tagGroupsSupported,
    loading: catalogLoading,
    mergeProducts,
  } = useCatalog();
  const { displayName } = useStoreSettings();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [mobileFilters, setMobileFilters] = useState(false);
  const mobileFilterTriggerRef = useRef<HTMLButtonElement>(null);
  const initialRequestUrl = useMemo(
    () =>
      initialListing && initialQueryKey !== undefined
        ? buildProductListUrl(new URLSearchParams(initialQueryKey), categorySlug)
        : null,
    [categorySlug, initialListing, initialQueryKey],
  );
  if (initialListing && initialRequestUrl && !readCachedProductPage(initialRequestUrl)) {
    writeCachedProductPage(initialRequestUrl, initialListing);
  }
  const [listing, setListing] = useState<ProductPageResult | null>(
    () => initialListing,
  );
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const skipInitialListingUrlRef = useRef<string | null>(initialRequestUrl);
  const requestSeqRef = useRef(0);
  const { ageGroup, characteristicGroup } = useMemo(
    () => selectStorefrontFilterGroups(filterGroups),
    [filterGroups],
  );
  const legacyCharacteristicOptions = useMemo(
    () => normalizeLegacyTagOptions(tagOptions),
    [tagOptions],
  );
  const ageFilterOptions = useMemo<ProductFilterOption[]>(
    () =>
      tagGroupsSupported
        ? (ageGroup?.tags ?? []).map((tag) => ({
            id: tag.id,
            label: tag.displayName ?? tag.name,
          }))
        : legacyAgeFilterOptions.map((value) => ({
            id: value,
            label: `${value}m+`,
          })),
    [ageGroup, tagGroupsSupported],
  );
  const characteristicFilterOptions = useMemo<ProductFilterOption[]>(
    () =>
      tagGroupsSupported
        ? (characteristicGroup?.tags ?? []).map((tag) => ({
            id: tag.id,
            label: tag.displayName ?? tag.name,
          }))
        : legacyCharacteristicOptions.map((item) => ({
            id: item.slug,
            label: item.name,
          })),
    [characteristicGroup, legacyCharacteristicOptions, tagGroupsSupported],
  );
  const allowedTagIds = useMemo(
    () =>
      new Set(
        [...(ageGroup?.tags ?? []), ...(characteristicGroup?.tags ?? [])].map(
          (tag) => tag.id,
        ),
      ),
    [ageGroup, characteristicGroup],
  );
  const filterParamsOptions = useMemo(
    () => ({
      forcedCategory: categorySlug,
      filterGroupsReady: !catalogLoading,
      tagGroupsSupported,
      allowedTagIds,
    }),
    [allowedTagIds, catalogLoading, categorySlug, tagGroupsSupported],
  );
  const queryKey = params.toString();
  const hasDeferredFilterParams =
    params.has("age") || params.has("tag") || params.has("tagIds");
  const normalizedParams = useMemo(
    () => normalizeProductListParams(new URLSearchParams(queryKey), filterParamsOptions),
    [filterParamsOptions, queryKey],
  );
  const normalizedQueryKey = normalizedParams.toString();
  useEffect(() => {
    if (catalogLoading && hasDeferredFilterParams) return;
    if (!catalogLoading && normalizedQueryKey !== queryKey) {
      setParams(normalizedParams, { replace: true });
      return;
    }
    const requestUrl = buildProductListUrl(
      new URLSearchParams(normalizedQueryKey),
      categorySlug,
    );
    if (
      skipInitialListingUrlRef.current &&
      skipInitialListingUrlRef.current === requestUrl &&
      initialListing
    ) {
      skipInitialListingUrlRef.current = null;
      mergeProducts(initialListing.products);
      setListing(initialListing);
      return;
    }
    skipInitialListingUrlRef.current = null;
    const cached = readCachedProductPage(requestUrl);
    if (cached) {
      mergeProducts(cached.products);
      setListing(cached);
      setLoadError("");
      setIsRefreshing(false);
      return;
    }
    let cancelled = false;
    const requestSeq = ++requestSeqRef.current;
    setIsRefreshing(true);
    setLoadError("");
    void loadProductPage(new URLSearchParams(normalizedQueryKey), categorySlug)
      .then((result) => {
        if (cancelled || requestSeqRef.current !== requestSeq) return;
        writeCachedProductPage(requestUrl, result);
        mergeProducts(result.products);
        setListing(result);
        const requestedPage = Number(
          new URLSearchParams(normalizedQueryKey).get("page"),
        );
        const normalizedRequestedPage =
          Number.isSafeInteger(requestedPage) && requestedPage >= 1
            ? requestedPage
            : 1;
        if (result.pagination.page !== normalizedRequestedPage) {
          const canonicalParams = new URLSearchParams(normalizedQueryKey);
          canonicalParams.set("page", String(result.pagination.page));
          setParams(canonicalParams, { replace: true });
        }
      })
      .catch(() => {
        if (!cancelled && requestSeqRef.current === requestSeq) {
          setLoadError("Không tải được danh sách sản phẩm từ D1.");
        }
      })
      .finally(() => {
        if (!cancelled && requestSeqRef.current === requestSeq) {
          setIsRefreshing(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [
    catalogLoading,
    categorySlug,
    hasDeferredFilterParams,
    initialListing,
    mergeProducts,
    normalizedParams,
    normalizedQueryKey,
    queryKey,
    setParams,
  ]);

  const setFilter = (
    key: "age" | "tag" | "tagIds" | "sort" | "q",
    value: string,
  ) => {
    const next = normalizeProductListParams(params, filterParamsOptions);
    if (value) next.set(key, value);
    else next.delete(key);
    // Mọi thay đổi bộ lọc/sort phải quay về trang đầu của tập kết quả mới.
    next.set("page", "1");
    setParams(next);
  };
  const setPage = (page: number) => {
    const next = normalizeProductListParams(params, filterParamsOptions);
    next.set("page", String(page));
    setParams(next);
  };
  const toggleTagFilter = (tagId: string) => {
    const selected = new Set(
      (normalizedParams.get("tagIds") ?? "").split(",").filter(Boolean),
    );
    if (selected.has(tagId)) selected.delete(tagId);
    else selected.add(tagId);
    setFilter("tagIds", [...selected].join(","));
  };
  const clearProductFilters = () => {
    const next = new URLSearchParams();
    for (const key of ["q", "sort"] as const) {
      const value = params.get(key);
      if (value) next.set(key, value);
    }
    next.set("page", "1");
    if (categorySlug) {
      navigate(`/shop?${next.toString()}`);
      return;
    }
    setParams(next);
  };
  const featuredCollectionParam = normalizedParams.get("featured");
  const featuredTitle =
    featuredCollectionParam === "best-seller"
      ? "Best Seller"
      : featuredCollectionParam === "must-try"
        ? "Must Try"
        : null;
  const title = featuredTitle
    ? featuredTitle
    : searchMode
      ? `Kết quả tìm kiếm${params.get("q") ? ` cho “${params.get("q")}”` : ""}`
    : categorySlug
      ? (categories.find((item) => item.slug === categorySlug)?.name ??
        "Sản phẩm ăn dặm")
      : "Sản phẩm ăn dặm";
  const totalItems = listing?.pagination.totalItems ?? 0;
  const hasFilters = Boolean(
    categorySlug ||
      normalizedParams.get("q") ||
      normalizedParams.get("category") ||
      normalizedParams.get("age") ||
      normalizedParams.get("tag") ||
      normalizedParams.get("tagIds") ||
      normalizedParams.get("featured"),
  );
  const selectedTagIds = useMemo(
    () =>
      new Set(
        (normalizedParams.get("tagIds") ?? "").split(",").filter(Boolean),
      ),
    [normalizedParams],
  );
  const isShopListingPage = !searchMode && !categorySlug;

  // Desktop /shop chỉ thay presentation theo Stitch; state và handler filter vẫn là canonical.
  const isDesktopFilterSelected = (
    option: ProductFilterOption,
    key: "age" | "tag",
  ) =>
    tagGroupsSupported
      ? selectedTagIds.has(option.id)
      : normalizedParams.get(key) === option.id;
  const toggleDesktopFilter = (
    option: ProductFilterOption,
    key: "age" | "tag",
  ) => {
    if (tagGroupsSupported) {
      toggleTagFilter(option.id);
      return;
    }
    const currentValue = normalizedParams.get(key);
    setFilter(key, currentValue === option.id ? "" : option.id);
  };
  const renderDesktopFilterOptions = (
    options: ProductFilterOption[],
    key: "age" | "tag",
  ) =>
    options.map((option) => {
      const selected = isDesktopFilterSelected(option, key);
      return (
        <button
          type="button"
          className={`shop-filter-option${selected ? " active" : ""}`}
          key={option.id}
          aria-pressed={selected}
          onClick={() => toggleDesktopFilter(option, key)}
        >
          <span>{option.label}</span>
          {selected && <Icon>check</Icon>}
        </button>
      );
    });
  const filters = isShopListingPage ? (
    <div className="filters-inner shop-desktop-filter">
      {ageFilterOptions.length > 0 && (
        <section className="shop-filter-card shop-age-filter-card filter-section age-filter-section">
          <div className="shop-filter-card-content">
            <div className="shop-filter-heading">
              <h3>
                <Icon>child_care</Icon>
                <span>Độ tuổi cho bé</span>
              </h3>
            </div>
            <p className="shop-filter-description">
              Chọn giai đoạn phát triển của bé
            </p>
            <div
              className="filter-tags shop-filter-options age-filter-options"
              aria-label="Lọc theo độ tuổi"
            >
              {renderDesktopFilterOptions(ageFilterOptions, "age")}
            </div>
            <div className="shop-filter-clear-wrap">
              <button
                type="button"
                className="clear-filter shop-filter-clear"
                onClick={clearProductFilters}
              >
                <Icon>restart_alt</Icon>
                <span>Xóa bộ lọc</span>
              </button>
            </div>
          </div>
        </section>
      )}
      {characteristicFilterOptions.length > 0 && (
        <section className="shop-filter-card shop-characteristic-filter-card filter-section characteristic-filter-section">
          <div className="shop-filter-card-content">
            <div className="shop-filter-heading">
              <h3>
                <Icon>verified</Icon>
                <span>Đặc tính</span>
              </h3>
            </div>
            <p className="shop-filter-description">
              Tiêu chuẩn dinh dưỡng &amp; an toàn
            </p>
            <div
              className="filter-tags shop-filter-options characteristic-filter-options"
              aria-label="Lọc theo đặc điểm"
            >
              {renderDesktopFilterOptions(characteristicFilterOptions, "tag")}
            </div>
          </div>
        </section>
      )}
      {ageFilterOptions.length === 0 && (
        <button
          type="button"
          className="clear-filter shop-filter-clear shop-filter-clear-standalone"
          onClick={clearProductFilters}
        >
          <Icon>restart_alt</Icon>
          <span>Xóa bộ lọc</span>
        </button>
      )}
    </div>
  ) : (
    <div className="filters-inner">
      {tagGroupsSupported ? (
        <>
          {ageFilterOptions.length > 0 && (
            <section className="filter-section age-filter-section">
              <h3>Độ tuổi</h3>
              <div
                className="filter-tags age-filter-options"
                aria-label="Lọc theo độ tuổi"
              >
                {ageFilterOptions.map((option) => (
                  <button
                    type="button"
                    className={selectedTagIds.has(option.id) ? "active" : ""}
                    key={option.id}
                    aria-pressed={selectedTagIds.has(option.id)}
                    onClick={() => toggleTagFilter(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </section>
          )}
          {characteristicFilterOptions.length > 0 && (
            <section className="filter-section characteristic-filter-section">
              <h3>Đặc điểm</h3>
              <div
                className="filter-tags characteristic-filter-options"
                aria-label="Lọc theo đặc điểm"
              >
                {characteristicFilterOptions.map((option) => (
                  <button
                    type="button"
                    className={selectedTagIds.has(option.id) ? "active" : ""}
                    key={option.id}
                    aria-pressed={selectedTagIds.has(option.id)}
                    onClick={() => toggleTagFilter(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      ) : (
        <>
          {ageFilterOptions.length > 0 && (
            <section className="filter-section age-filter-section">
              <h3>Độ tuổi</h3>
              <div
                className="filter-tags age-filter-options"
                aria-label="Lọc theo độ tuổi"
              >
                {ageFilterOptions.map((option) => (
                  <button
                    type="button"
                    className={
                      normalizedParams.get("age") === option.id ? "active" : ""
                    }
                    key={option.id}
                    aria-pressed={normalizedParams.get("age") === option.id}
                    onClick={() =>
                      setFilter(
                        "age",
                        normalizedParams.get("age") === option.id ? "" : option.id,
                      )
                    }
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </section>
          )}
          {characteristicFilterOptions.length > 0 && (
            <section className="filter-section characteristic-filter-section">
              <h3>Đặc điểm</h3>
              <div
                className="filter-tags characteristic-filter-options"
                aria-label="Lọc theo đặc điểm"
              >
                {characteristicFilterOptions.map((option) => (
                  <button
                    type="button"
                    className={
                      normalizedParams.get("tag") === option.id ? "active" : ""
                    }
                    key={option.id}
                    aria-pressed={normalizedParams.get("tag") === option.id}
                    onClick={() =>
                      setFilter(
                        "tag",
                        normalizedParams.get("tag") === option.id ? "" : option.id,
                      )
                    }
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      <button
        className="clear-filter"
        onClick={clearProductFilters}
      >
        Xóa bộ lọc
      </button>
    </div>
  );
  const applyMobileFilters = ({ tagIds, age, tag }: MobileFilterSelection) => {
    const next = normalizeProductListParams(params, filterParamsOptions);
    if (tagGroupsSupported) {
      if (tagIds.length) next.set("tagIds", tagIds.join(","));
      else next.delete("tagIds");
      next.delete("age");
      next.delete("tag");
    } else {
      next.delete("tagIds");
      if (age) next.set("age", age);
      else next.delete("age");
      if (tag) next.set("tag", tag);
      else next.delete("tag");
    }
    // Apply luôn quay về trang đầu nhưng giữ nguyên query, category và sort hiện hành.
    next.set("page", "1");
    setParams(next);
    setMobileFilters(false);
  };
  return (
    <PublicShell
      mobileHeaderAction={
        <button
          ref={mobileFilterTriggerRef}
          className="mobile-filter-trigger"
          type="button"
          aria-haspopup="dialog"
          aria-expanded={mobileFilters}
          aria-controls="mobile-filter-sheet"
          onClick={() => setMobileFilters(true)}
        >
          <Icon>child_care</Icon>
          <span>Lọc độ tuổi</span>
        </button>
      }
    >
      <div
        className={`listing-shell${isShopListingPage ? " shop-listing-page" : ""}`}
      >
        <div className="breadcrumbs">
          Trang chủ <Icon>chevron_right</Icon> Sản phẩm
        </div>
        <div className="listing-title">
          <div>
            <h1>{title}</h1>
            <p>{listing ? `${totalItems} sản phẩm dinh dưỡng cho bé` : "Đang tải sản phẩm…"}</p>
          </div>
          <label className="sort">
            Sắp xếp theo:{" "}
            <select
              value={params.get("sort") ?? "default"}
              onChange={(event) => setFilter("sort", event.target.value)}
            >
              <option value="default">Mặc định</option>
              <option value="newest">Mới nhất</option>
              <option value="price_asc">Giá thấp đến cao</option>
              <option value="price_desc">Giá cao đến thấp</option>
              <option value="best_seller">Best seller</option>
            </select>
          </label>
        </div>
        <div className="mobile-list-status">
          <span>
            {listing ? `Hiển thị ${totalItems} sản phẩm` : "Đang tải sản phẩm…"}
          </span>
          <button
            onClick={() =>
              setFilter(
                "sort",
                params.get("sort") === "price_asc" ? "price_desc" : "price_asc",
              )
            }
          >
            <Icon>sort</Icon> Sắp xếp
          </button>
        </div>
        <div className="listing-content">
          <aside className="filter-sidebar">{filters}</aside>
          <div className="listing-products" aria-busy={isRefreshing}>
            {listing?.products.length ? (
              <div
                className="product-grid listing-grid"
                style={isRefreshing ? { opacity: 0.68, transition: "opacity 120ms ease" } : undefined}
              >
                {listing.products.map((product, index) => (
                  <ProductCard key={product.id} product={product} priority={index < 4} />
                ))}
              </div>
            ) : listing && !loadError ? (
              <div className="empty-state product-empty-state">
                <Icon>{hasFilters ? "search_off" : "inventory_2"}</Icon>
                <h2>{hasFilters ? "Không tìm thấy sản phẩm phù hợp" : "Chưa có sản phẩm"}</h2>
                <p>
                  {hasFilters
                    ? "Hãy thử từ khóa hoặc bộ lọc khác."
                    : `${displayName} đang chuẩn bị danh sách sản phẩm mới.`}
                </p>
              </div>
            ) : loadError ? (
              <div className="empty-state product-empty-state" role="alert">
                <Icon>error</Icon>
                <h2>Không thể tải sản phẩm</h2>
                <p>{loadError}</p>
              </div>
            ) : (
              <div className="empty-state product-empty-state" role="status">
                <Icon>progress_activity</Icon>
                <h2>Đang tải sản phẩm…</h2>
              </div>
            )}
            {listing && listing.pagination.totalPages > 1 && !loadError && (
              <nav className="pagination" aria-label="Phân trang">
                <button
                  type="button"
                  disabled={!listing.pagination.hasPrevious}
                  onClick={() => setPage(listing.pagination.page - 1)}
                  aria-label="Trang trước"
                >
                  ‹
                </button>
                {getPaginationItems(
                  listing.pagination.page,
                  listing.pagination.totalPages,
                ).map((item, index) =>
                  item === "ellipsis" ? (
                    <span key={`ellipsis-${index}`} aria-hidden="true">
                      …
                    </span>
                  ) : (
                    <button
                      type="button"
                      key={item}
                      className={
                        item === listing.pagination.page ? "active" : ""
                      }
                      aria-current={
                        item === listing.pagination.page ? "page" : undefined
                      }
                      aria-label={`Trang ${item}`}
                      onClick={() => setPage(item)}
                    >
                      {item}
                    </button>
                  ),
                )}
                <button
                  type="button"
                  disabled={!listing.pagination.hasNext}
                  onClick={() => setPage(listing.pagination.page + 1)}
                  aria-label="Trang sau"
                >
                  ›
                </button>
              </nav>
            )}
          </div>
        </div>
      </div>
      <MobileFilterSheet
        open={mobileFilters}
        onRequestClose={() => setMobileFilters(false)}
        onApply={applyMobileFilters}
        ageOptions={ageFilterOptions}
        characteristicOptions={characteristicFilterOptions}
        tagGroupsSupported={tagGroupsSupported}
        activeTagIds={selectedTagIds}
        activeAge={normalizedParams.get("age") ?? ""}
        activeTag={normalizedParams.get("tag") ?? ""}
        returnFocusRef={mobileFilterTriggerRef}
      />
    </PublicShell>
  );
}

function MobileFilterSheet({
  open,
  onRequestClose,
  onApply,
  ageOptions,
  characteristicOptions,
  tagGroupsSupported,
  activeTagIds,
  activeAge,
  activeTag,
  returnFocusRef,
}: {
  open: boolean;
  onRequestClose: () => void;
  onApply: (selection: MobileFilterSelection) => void;
  ageOptions: ProductFilterOption[];
  characteristicOptions: ProductFilterOption[];
  tagGroupsSupported: boolean;
  activeTagIds: ReadonlySet<string>;
  activeAge: string;
  activeTag: string;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const [mounted, setMounted] = useState(false);
  const [closing, setClosing] = useState(false);
  const [draftTagIds, setDraftTagIds] = useState<string[]>([]);
  const [draftAge, setDraftAge] = useState("");
  const [draftTag, setDraftTag] = useState("");
  const panelRef = useRef<HTMLDivElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeSequenceRef = useRef(0);
  const wasOpenRef = useRef(false);
  const openRef = useRef(open);
  const mountedRef = useRef(mounted);
  const requestCloseRef = useRef(onRequestClose);
  openRef.current = open;
  mountedRef.current = mounted;
  requestCloseRef.current = onRequestClose;

  useEffect(() => {
    const wasOpen = wasOpenRef.current;
    wasOpenRef.current = open;
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open) {
      // Vô hiệu hóa callback đóng cũ trước khi mở lại panel.
      closeSequenceRef.current += 1;
      if (!wasOpen) {
        setMounted(true);
        setClosing(false);
        setDraftTagIds([...activeTagIds]);
        setDraftAge(activeAge);
        setDraftTag(activeTag);
      }
      return;
    }
    if (!wasOpen || !mounted) return;
    setClosing(true);
    const closeSequence = ++closeSequenceRef.current;
    const closeTimer = setTimeout(() => {
      if (closeSequenceRef.current !== closeSequence) return;
      closeTimerRef.current = null;
      setMounted(false);
      setClosing(false);
      returnFocusRef.current?.focus();
    }, 300);
    closeTimerRef.current = closeTimer;
    return () => {
      clearTimeout(closeTimer);
      if (closeTimerRef.current === closeTimer) closeTimerRef.current = null;
    };
  }, [open, returnFocusRef]);

  useEffect(() => {
    if (!mounted || !open) return;
    const frame = window.requestAnimationFrame(() => closeButtonRef.current?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [mounted, open]);

  useEffect(() => {
    if (!mounted) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [mounted]);

  useEffect(() => {
    // Listener ổn định tránh khoảng trống WebKit sau khi panel được mount lại.
    const onKeyDown = (event: KeyboardEvent) => {
      if (!openRef.current || !mountedRef.current) return;
      if (event.key === "Escape") {
        event.preventDefault();
        requestCloseRef.current();
        return;
      }
      if (event.key !== "Tab" || !panelRef.current) return;
      const focusable = Array.from(
        panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled])',
        ),
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  if (!mounted) return null;

  const ageIds = new Set(ageOptions.map((option) => option.id));
  const isAgeSelected = (id: string) =>
    tagGroupsSupported ? draftTagIds.includes(id) : draftAge === id;
  const isAllAges = tagGroupsSupported
    ? draftTagIds.every((id) => !ageIds.has(id))
    : !draftAge;
  const selectedCount = tagGroupsSupported
    ? draftTagIds.length
    : Number(Boolean(draftAge)) + Number(Boolean(draftTag));

  const toggleAge = (option: ProductFilterOption) => {
    if (!tagGroupsSupported) {
      setDraftAge((current) => (current === option.id ? "" : option.id));
      return;
    }
    setDraftTagIds((current) =>
      current.includes(option.id)
        ? current.filter((id) => id !== option.id)
        : [...current, option.id],
    );
  };

  const clearAge = () => {
    if (tagGroupsSupported) {
      setDraftTagIds((current) => current.filter((id) => !ageIds.has(id)));
    } else {
      setDraftAge("");
    }
  };

  const clearDraft = () => {
    setDraftTagIds([]);
    setDraftAge("");
    setDraftTag("");
  };

  return (
    <div className={`mobile-filter-sheet ${closing ? "is-closing" : "is-open"}`}>
      <div
        className="mobile-filter-backdrop"
        aria-hidden="true"
        onClick={onRequestClose}
      />
      <div
        ref={panelRef}
        id="mobile-filter-sheet"
        className="mobile-filter-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mobile-filter-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mobile-filter-handle" aria-hidden="true" />
        <header className="mobile-filter-header">
          <div>
            <h2 id="mobile-filter-title">Bộ lọc</h2>
            <p>Tùy chỉnh sản phẩm phù hợp cho bé yêu</p>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className="mobile-filter-close"
            aria-label="Đóng bộ lọc"
            onClick={onRequestClose}
          >
            <Icon>close</Icon>
          </button>
        </header>
        <div className="mobile-filter-body">
          {ageOptions.length > 0 && (
            <section className="mobile-filter-section age-filter-section">
              <div className="mobile-filter-section-heading">
                <h3>Độ tuổi cho bé</h3>
                <p>Chọn giai đoạn phát triển của bé</p>
              </div>
              <div
                className="filter-tags age-filter-options"
                aria-label="Lọc theo độ tuổi"
              >
                <button
                  type="button"
                  className={`mobile-filter-chip${isAllAges ? " selected" : ""}`}
                  aria-pressed={isAllAges}
                  onClick={clearAge}
                >
                  {isAllAges && <Icon>check</Icon>}
                  <span>Tất cả</span>
                </button>
                {ageOptions.map((option) => (
                  <button
                    type="button"
                    className={`mobile-filter-chip${isAgeSelected(option.id) ? " selected" : ""}`}
                    key={option.id}
                    aria-pressed={isAgeSelected(option.id)}
                    onClick={() => toggleAge(option)}
                  >
                    {isAgeSelected(option.id) && <Icon>check</Icon>}
                    <span>{option.label}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {characteristicOptions.length > 0 && (
            <section className="mobile-filter-section characteristic-filter-section">
              <div className="mobile-filter-section-heading">
                <h3>Đặc tính &amp; Dinh dưỡng</h3>
                <p>Tiêu chuẩn an toàn và dinh dưỡng cho bé</p>
              </div>
              <div
                className="filter-tags characteristic-filter-options"
                aria-label="Lọc theo đặc tính và dinh dưỡng"
              >
                {characteristicOptions.map((option) => {
                  const selected = tagGroupsSupported
                    ? draftTagIds.includes(option.id)
                    : draftTag === option.id;
                  return (
                    <button
                      type="button"
                      className={`mobile-filter-chip${selected ? " selected" : ""}`}
                      key={option.id}
                      aria-pressed={selected}
                      onClick={() => {
                        if (tagGroupsSupported) {
                          setDraftTagIds((current) =>
                            current.includes(option.id)
                              ? current.filter((id) => id !== option.id)
                              : [...current, option.id],
                          );
                        } else {
                          setDraftTag((current) =>
                            current === option.id ? "" : option.id,
                          );
                        }
                      }}
                    >
                      {selected && <Icon>check</Icon>}
                      <span>{option.label}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}
        </div>
        <footer className="mobile-filter-actions">
          <button
            type="button"
            className="mobile-filter-clear"
            onClick={clearDraft}
          >
            Xóa bộ lọc
          </button>
          <button
            type="button"
            className="mobile-filter-apply"
            onClick={() =>
              onApply({
                tagIds: [...draftTagIds],
                age: draftAge,
                tag: draftTag,
              })
            }
          >
            <span>Áp dụng</span>
            <span className="mobile-filter-count">{selectedCount} bộ lọc</span>
          </button>
        </footer>
      </div>
    </div>
  );
}

export function CategoriesPage() {
  const { categories } = useCatalog();
  return (
    <PublicShell>
      <section className="categories-page section">
        <h1>Danh mục dinh dưỡng</h1>
        <p>Khám phá sản phẩm phù hợp với từng bữa ăn của bé.</p>
        <div className="category-overview">
          {categories.map((category) => (
            <Link key={category.id} to={`/category/${category.slug}`}>
              <div className="category-card-media">
                <CategoryImage
                  category={category}
                  alt={category.name}
                  className="storefront-product-media"
                />
              </div>
              <div className="category-card-body">
                <h2>{category.name}</h2>
                <span className="category-card-cta">
                  Xem sản phẩm
                  <Icon className="category-card-arrow">arrow_forward</Icon>
                </span>
              </div>
            </Link>
          ))}
        </div>
      </section>
    </PublicShell>
  );
}

function ComboSelectionBuilder({
  product,
  onAdded,
}: {
  product: Product;
  onAdded: () => void;
}) {
  const { addComboItem } = useCart();
  const config = product.comboConfig;
  const [selectedGroupId, setSelectedGroupId] = useState("");
  const [selectedQuantities, setSelectedQuantities] = useState<Record<string, number>>({});
  const [quantity, setQuantity] = useState(1);
  const [message, setMessage] = useState("");
  useEffect(() => {
    setSelectedGroupId(config?.groupMode === "ONE_OF_GROUPS" ? "" : "");
    setSelectedQuantities({});
    setQuantity(1);
    setMessage("");
  }, [config?.configVersion, config?.groupMode]);
  if (!config) {
    return <p className="form-error" role="alert">Combo chưa được cấu hình đầy đủ.</p>;
  }
  const selection: ComboSelection = {
    configVersion: config.configVersion,
    ...(config.groupMode === "ONE_OF_GROUPS" && selectedGroupId
      ? { selectedGroupId }
      : {}),
    items: Object.entries(selectedQuantities)
      .filter(([, itemQuantity]) => itemQuantity > 0)
      .map(([groupItemId, itemQuantity]) => {
        const groupItem = config.groups
          .flatMap((group) => group.items)
          .find((item) => item.id === groupItemId);
        return {
          groupItemId,
          variantId: groupItem?.variantId ?? "",
          quantity: itemQuantity,
        };
      }),
  };
  const validation = validateComboSelection(config, selection);
  const { salePriceVnd: unitPrice, compareAtPriceVnd: compareUnitPrice } =
    getComboDisplayPrices(
      product.basePriceVnd ?? 0,
      config.compareAtPriceVnd,
      validation.priceAdjustment,
    );
  const selectedGroup = config.groupMode === "ONE_OF_GROUPS"
    ? config.groups.find((group) => group.id === selectedGroupId)
    : undefined;
  const visibleGroups = selectedGroup ? [selectedGroup] : config.groupMode === "ALL_GROUPS" ? config.groups : [];
  const setItemQuantity = (group: ComboGroup, groupItemId: string, nextQuantity: number) => {
    setSelectedQuantities((current) => {
      const next = { ...current };
      if (nextQuantity <= 0) delete next[groupItemId];
      else next[groupItemId] = Math.min(
        group.items.find((item) => item.id === groupItemId)?.maxQuantity ?? 99,
        nextQuantity,
      );
      return next;
    });
  };
  const add = () => {
    if (!validation.ok || product.status === "HIDDEN") return;
    addComboItem(product, selection, quantity);
    setMessage("Đã thêm Combo vào giỏ hàng.");
    onAdded();
  };
  return (
    <div className="combo-builder" aria-label="Tùy chọn Combo">
      <div className="combo-base-price">
        <span>Giá Combo</span>
        <span className="combo-price-values">
          <Price value={unitPrice} />
          {compareUnitPrice !== null && compareUnitPrice > unitPrice && (
            <del>{formatVnd(compareUnitPrice)}</del>
          )}
        </span>
      </div>
      {config.groupMode === "ONE_OF_GROUPS" && (
        <div className="combo-group-picker" role="tablist" aria-label="Chọn Group">
          {config.groups.map((group) => (
            <button
              key={group.id}
              type="button"
              className={`variant-button${selectedGroupId === group.id ? " active" : ""}`}
              onClick={() => {
                setSelectedGroupId(group.id);
                setSelectedQuantities({});
              }}
              role="tab"
              aria-selected={selectedGroupId === group.id}
            >
              {group.name}
            </button>
          ))}
        </div>
      )}
      {visibleGroups.map((group) => {
        const selectedCount = group.items.reduce(
          (sum, item) => sum + (selectedQuantities[item.id] ? 1 : 0),
          0,
        );
        const selectedTotal = group.items.reduce(
          (sum, item) => sum + (selectedQuantities[item.id] ?? 0),
          0,
        );
        return (
          <section className="combo-group" key={group.id}>
            <div className="field-heading">
              <span>{group.name}</span>
              <small>{formatComboGroupSelectionRule(group)}</small>
            </div>
            {group.description && <p>{group.description}</p>}
            <div className="combo-items">
              {group.items.map((item) => {
                const currentQuantity = selectedQuantities[item.id] ?? 0;
                const distinctLimitReached =
                  group.selectionType === "CHOOSE" &&
                  currentQuantity === 0 &&
                  selectedCount >= group.maxSelect;
                const quantityLimitReached =
                  group.selectionType === "CHOOSE_QUANTITY" &&
                  selectedTotal >= group.maxSelect;
                return (
                  <div className="combo-item" key={item.id}>
                    <div>
                      <b>{item.productName ?? "Sản phẩm"}</b>
                      <span>{item.variantName ?? item.sku ?? "Variant"}</span>
                      {item.priceAdjustment !== 0 && (
                        <small>
                          {item.priceAdjustment > 0 ? "+" : ""}{formatVnd(item.priceAdjustment)} / món
                        </small>
                      )}
                    </div>
                    {group.selectionType === "FIXED" ? (
                      <strong>× {item.fixedQuantity}</strong>
                    ) : (
                      <div className="combo-item-stepper" aria-label={`Số lượng ${item.variantName ?? item.sku ?? "variant"}`}>
                        <button
                          type="button"
                          onClick={() => setItemQuantity(group, item.id, currentQuantity - 1)}
                          disabled={currentQuantity <= 0}
                          aria-label="Giảm số lượng"
                        >−</button>
                        <span>{currentQuantity}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setItemQuantity(
                              group,
                              item.id,
                              currentQuantity === 0 ? Math.max(1, item.minQuantity) : currentQuantity + 1,
                            )
                          }
                          disabled={distinctLimitReached || quantityLimitReached || currentQuantity >= item.maxQuantity}
                          aria-label="Tăng số lượng"
                        >+</button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
      {validation.errors.length > 0 && (
        <ul className="form-error combo-errors" role="alert">
          {validation.errors.map((error, index) => (
            <li key={`${index}-${error}`}>{error}</li>
          ))}
        </ul>
      )}
      <div className="detail-quantity">
        <span>Số lượng Combo</span>
        <QuantityStepper value={quantity} onChange={setQuantity} maxQuantity={99} />
      </div>
      <button className="btn primary add-cart" type="button" onClick={add} disabled={!validation.ok || product.status !== "AVAILABLE"}>
        <Icon>shopping_bag</Icon> THÊM COMBO VÀO GIỎ
      </button>
      {message && <p className="form-success" role="status">{message}</p>}
    </div>
  );
}

function ComboProductDetailPage({
  product,
  displayName,
  totalQuantity,
}: {
  product: Product;
  displayName: string;
  totalQuantity: number;
}) {
  const [toast, setToast] = useState(false);
  const images = buildVariantGallery(product);
  const [selectedImage, setSelectedImage] = useState(0);
  const showAdded = () => {
    setToast(true);
    window.setTimeout(() => setToast(false), 1800);
  };
  return (
    <PublicShell hideMobileNav>
      <article className="detail-page combo-detail-page">
        <div className="detail-media">
          <div className="detail-main-image-wrap">
            <ProductImage className="detail-main-image" product={product} image={images[selectedImage]} />
          </div>
          {images.length > 1 && (
            <div className="detail-thumbs" aria-label="Chọn ảnh Combo">
              {images.map((image, index) => (
                <button key={`${image.r2Key}-${index}`} type="button" className={index === selectedImage ? "active" : ""} onClick={() => setSelectedImage(index)}>
                  <ProductImage product={product} image={image} alt="" loading="lazy" />
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="detail-info">
          <div className="detail-breadcrumbs">Trang chủ <Icon>chevron_right</Icon> Combo</div>
          <div className="detail-tags"><Tag tone="primary">COMBO</Tag></div>
          <h1>{product.name}</h1>
          <p>{product.shortDescription || product.description}</p>
          <ComboSelectionBuilder product={product} onAdded={showAdded} />
          <div className="detail-benefits">
            <div><Icon>inventory_2</Icon><b>Giữ hàng theo món thật</b><small>Trừ tồn kho từng Variant component</small></div>
            <div><Icon>local_offer</Icon><b>Ưu đãi chính xác</b><small>Khuyến mãi tính theo một dòng Combo</small></div>
            <div><Icon>local_shipping</Icon><b>Xác nhận giao hàng</b><small>Người bán xác nhận</small></div>
          </div>
        </div>
        <section className="nutrition detail-description-section" aria-label="Mô tả Combo">
          <div className="detail-description-card">
            <ProductRichDescription content={product.descriptionContent} assets={product.descriptionAssets} fallback={product.description} />
          </div>
        </section>
      </article>
      {toast && <div className="toast"><Icon>check_circle</Icon> Đã thêm Combo vào giỏ</div>}
      <div className="mobile-add-bar" aria-label="Giỏ hàng"><Link className="btn secondary-btn" to="/cart">Xem giỏ hàng ({totalQuantity})</Link></div>
    </PublicShell>
  );
}

export function ProductDetailPage({
  initialProduct = null,
  initialNotFound = false,
  initialSlug,
}: {
  initialProduct?: Product | null;
  initialNotFound?: boolean;
  initialSlug?: string;
} = {}) {
  const { displayName, brandLogoUrl } = useStoreSettings();
  const { mergeProducts } = useCatalog();
  const location = useLocation();
  const slug = decodeURIComponent(
    location.pathname.split("/").filter(Boolean).at(-1) ?? "",
  );
  const hasInitialDataForSlug =
    initialSlug === slug && (Boolean(initialProduct) || initialNotFound);
  const initialSelectedVariant = useMemo(() => {
    if (!hasInitialDataForSlug || !initialProduct) return undefined;
    const requestedVariantId = new URLSearchParams(location.search).get("variant");
    return (
      (requestedVariantId
        ? initialProduct.variants.find((item) => item.id === requestedVariantId)
        : undefined) ?? getDefaultVariant(initialProduct)
    );
  }, [hasInitialDataForSlug, initialProduct, location.search]);
  const [product, setProduct] = useState<Product | null>(() =>
    hasInitialDataForSlug ? initialProduct : null,
  );
  const [detailError, setDetailError] = useState<"not-found" | "load" | "">(() =>
    hasInitialDataForSlug && initialNotFound ? "not-found" : "",
  );
  const [loading, setLoading] = useState(() => !hasInitialDataForSlug);
  const [variantId, setVariantId] = useState(
    () => initialSelectedVariant?.id ?? "",
  );
  const [quantity, setQuantity] = useState(1);
  const [toast, setToast] = useState(false);
  const [selectedImage, setSelectedImage] = useState(() => {
    if (!hasInitialDataForSlug || !initialProduct) return 0;
    const primary = initialSelectedVariant
      ? getVariantPrimaryImage(initialSelectedVariant)
      : undefined;
    if (!primary) return 0;
    const gallery = buildVariantGallery(initialProduct);
    return Math.max(0, gallery.findIndex((image) => image.r2Key === primary.r2Key));
  });
  const swipeStartX = useRef<number | null>(null);
  const selectedVariantIdRef = useRef(initialSelectedVariant?.id ?? "");
  const skipInitialDetailSlugRef = useRef(
    hasInitialDataForSlug ? slug : null,
  );
  const { addItem, totalQuantity } = useCart();
  const navigate = useNavigate();
  useEffect(() => {
    if (skipInitialDetailSlugRef.current === slug) {
      skipInitialDetailSlugRef.current = null;
      if (initialProduct) mergeProducts([initialProduct]);
      return;
    }
    skipInitialDetailSlugRef.current = null;
    let cancelled = false;
    setLoading(true);
    setProduct(null);
    setDetailError("");
    void loadProductBySlug(slug)
      .then((loadedProduct) => {
        if (cancelled) return;
        mergeProducts([loadedProduct]);
        setProduct(loadedProduct);
      })
      .catch((caught) => {
        if (cancelled) return;
        setDetailError(
          caught instanceof ProductNotFoundError ? "not-found" : "load",
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialProduct, mergeProducts, slug]);
  useEffect(() => {
    const defaultVariant = product ? getDefaultVariant(product) : undefined;
    const requestedVariantId = new URLSearchParams(location.search).get("variant");
    const requestedVariant = requestedVariantId
      ? product?.variants.find((item) => item.id === requestedVariantId)
      : undefined;
    const nextVariantId = requestedVariant?.id ?? defaultVariant?.id ?? "";
    selectedVariantIdRef.current = nextVariantId;
    setVariantId(nextVariantId);
    setQuantity(1);
    const gallery = product ? buildVariantGallery(product) : [];
    const selectedInitialVariant = requestedVariant ?? defaultVariant;
    const primary = selectedInitialVariant
      ? getVariantPrimaryImage(selectedInitialVariant)
      : undefined;
    setSelectedImage(
      primary
        ? Math.max(0, gallery.findIndex((image) => image.r2Key === primary.r2Key))
        : 0,
    );
  }, [location.search, product]);
  if (loading) {
    return (
      <PublicShell hideMobileNav>
        <section className="empty-state" role="status">
          <Icon>progress_activity</Icon>
          <h1>Đang tải sản phẩm…</h1>
        </section>
      </PublicShell>
    );
  }
  if (detailError || !product) {
    return (
      <PublicShell hideMobileNav>
        <section className="empty-state" role={detailError === "load" ? "alert" : undefined}>
          <Icon>{detailError === "load" ? "error" : "inventory_2"}</Icon>
          <h1>
            {detailError === "not-found"
              ? "Không tìm thấy sản phẩm"
              : detailError === "load"
                ? "Không thể tải sản phẩm"
                : "Chưa có sản phẩm"}
          </h1>
          <p>
            {detailError === "not-found"
              ? "Sản phẩm có thể đã được gỡ khỏi danh sách."
              : detailError === "load"
                ? "Vui lòng thử lại sau."
                : `${displayName} đang chuẩn bị danh sách sản phẩm mới.`}
          </p>
          <Link className="btn primary" to="/shop">
            Về cửa hàng
          </Link>
        </section>
      </PublicShell>
    );
  }
  if (product.productType === "COMBO")
    return (
      <ComboProductDetailPage
        product={product}
        displayName={displayName}
        totalQuantity={totalQuantity}
      />
    );
  const variant =
    product.variants.find((item) => item.id === variantId) ??
    getDefaultVariant(product);
  const variantTags = variant?.tags ?? [];
  const hasVariantTagPayload = variant?.tags !== undefined;
  const variantPurchasable = Boolean(variant && isVariantPurchasable(variant));
  const productImages = buildVariantGallery(product);
  const selectVariant = (nextVariantId: string) => {
    selectedVariantIdRef.current = nextVariantId;
    setVariantId(nextVariantId);
    setQuantity(1);
    const nextVariant = product.variants.find((item) => item.id === nextVariantId);
    const primary = nextVariant ? getVariantPrimaryImage(nextVariant) : undefined;
    if (!primary) {
      // Variant chưa có ảnh riêng thì quay về ảnh chung, tránh giữ ảnh của variant trước.
      const commonImageIndex = productImages.findIndex((image) => image.variantId === null);
      setSelectedImage(commonImageIndex >= 0 ? commonImageIndex : 0);
      return;
    }
    const imageIndex = productImages.findIndex(
      (image) => image.variantId === nextVariantId && image.r2Key === primary.r2Key,
    );
    if (imageIndex >= 0) setSelectedImage(imageIndex);
  };
  const selectGalleryImage = (index: number) => {
    const next = resolveGallerySelection(productImages, index, selectedVariantIdRef.current);
    setSelectedImage(next.imageIndex);
    if (next.variantId !== selectedVariantIdRef.current) {
      selectedVariantIdRef.current = next.variantId;
      setVariantId(next.variantId);
      setQuantity(1);
    }
  };
  const add = () => {
    const currentVariant =
      product.variants.find((item) => item.id === selectedVariantIdRef.current) ??
      getDefaultVariant(product);
    if (!currentVariant || !isVariantPurchasable(currentVariant)) return;
    addItem(currentVariant.id, quantity, product);
    setToast(true);
    window.setTimeout(() => setToast(false), 2200);
  };
  const goBack = () => {
    const historyIndex =
      typeof window !== "undefined" &&
      typeof window.history.state?.idx === "number"
        ? window.history.state.idx
        : 0;
    if (historyIndex > 0) {
      navigate(-1);
      return;
    }
    navigate("/shop");
  };
  return (
    <PublicShell hideMobileNav productDetail>
      <header className="product-detail-header" aria-label="Điều hướng sản phẩm">
        <button type="button" aria-label="Quay lại" onClick={goBack}>
          <Icon>arrow_back_ios_new</Icon>
        </button>
        <div className="product-detail-shop">
          <span className="product-detail-avatar">
            <img
              src={brandLogoUrl || "/images/logo.png"}
              alt=""
              className={brandLogoUrl ? "brand-avatar" : undefined}
            />
          </span>
          <span className="product-detail-shop-name">{displayName}</span>
        </div>
        <Link
          className="product-detail-cart"
          to="/cart"
          aria-label={`Giỏ hàng, ${totalQuantity} sản phẩm`}
        >
          <Icon>shopping_cart</Icon>
          {totalQuantity > 0 && (
            <span className="product-detail-cart-badge">
              {totalQuantity > 9 ? "10+" : totalQuantity}
            </span>
          )}
        </Link>
      </header>
      <article className="detail-page">
        <div className="detail-gallery">
          <div
            className="detail-main-image-wrap"
            onPointerDown={(event) => {
              swipeStartX.current = event.clientX;
            }}
            onPointerUp={(event) => {
              if (swipeStartX.current === null) return;
              const distance = event.clientX - swipeStartX.current;
              swipeStartX.current = null;
              if (Math.abs(distance) >= 45)
                selectGalleryImage(selectedImage + (distance < 0 ? 1 : -1));
            }}
          >
            <ProductImage
              className="detail-main-image"
              product={product}
              image={productImages[selectedImage]}
            />
            {productImages.length > 1 && (
              <>
                <button type="button" className="gallery-nav previous" aria-label="Ảnh trước" onClick={() => selectGalleryImage(selectedImage - 1)}><Icon>chevron_left</Icon></button>
                <button type="button" className="gallery-nav next" aria-label="Ảnh sau" onClick={() => selectGalleryImage(selectedImage + 1)}><Icon>chevron_right</Icon></button>
              </>
            )}
          </div>
          {productImages.length > 1 && (
            <div className="detail-thumbs" aria-label="Chọn ảnh sản phẩm">
              {productImages.map((image, index) => (
                <button
                  key={`${image.r2Key || image.url}-${index}`}
                  type="button"
                  className={index === selectedImage ? "active" : ""}
                  onClick={() => selectGalleryImage(index)}
                  aria-current={index === selectedImage ? "true" : undefined}
                  aria-label={`Xem ảnh ${index + 1}${image.variantId ? " của phân loại" : " chung"}`}
                >
                  <ProductImage
                    product={product}
                    image={image}
                    alt=""
                    loading={index === selectedImage ? "eager" : "lazy"}
                  />
                </button>
              ))}
            </div>
          )}
          </div>
          <div className="detail-info">
          <div className="detail-breadcrumbs">
            Trang chủ <Icon>chevron_right</Icon> {product.brand || "Sản phẩm"}{" "}
            <Icon>chevron_right</Icon> {product.name}
          </div>
          <div className="detail-tags">
            {variantTags.length
              ? variantTags.map((tag) => (
                  <Tag key={tag.id} tone={tag.showBadge ? "primary" : "secondary"}>
                    {tag.displayName ?? tag.name}
                  </Tag>
                ))
              : !hasVariantTagPayload && product.tags.map((tag) => <Tag key={tag}>{tag}</Tag>)}
            {!variantTags.length && !hasVariantTagPayload && product.age !== "Chưa xác định" && <Tag tone="primary">{product.age}</Tag>}
          </div>
          <h1>{product.name}</h1>
          <p>{product.shortDescription || product.description}</p>
          <div className="detail-price">
            <Price value={variant?.priceVnd ?? 0} />
            {variant?.compareAtPriceVnd && (
              <del>{formatVnd(variant.compareAtPriceVnd)}</del>
            )}
          </div>
          <div className="variant-block" id="guide">
            <div className="field-heading">
              <span>Chọn quy cách</span>
              <a href="#guide">Hướng dẫn chọn loại</a>
            </div>
            <div className="variant-buttons">
              {product.variants.map((item) => {
                const featuredFlags = getVariantFeaturedFlags(item);
                const badges = [
                  featuredFlags.bestSeller
                    ? { key: "best-seller", label: "BEST SELLER" }
                    : null,
                  featuredFlags.mustTry
                    ? { key: "must-try", label: "MUST TRY" }
                    : null,
                ].filter((badge): badge is { key: string; label: string } => Boolean(badge));
                const variantLabel = `${item.name}${item.packageSize ? ` · ${item.packageSize}` : ""}`;
                const statusLabel = !isVariantPurchasable(item)
                  ? "Hết hàng"
                  : "";
                const accessibleLabel = [
                  variantLabel,
                  ...badges.map((badge) => badge.label),
                  statusLabel,
                ]
                  .filter(Boolean)
                  .join(", ");
                return (
                  <div
                    key={item.id}
                    className={`variant-option${badges.length ? " has-variant-badges" : ""}${badges.length > 1 ? " has-multiple-variant-badges" : ""}`}
                  >
                    {badges.length > 0 && (
                      <span className="variant-badge-cluster" aria-hidden="true">
                        {badges.map((badge) => (
                          <span className={`variant-badge variant-badge-${badge.key}`} key={badge.key}>
                            {badge.label}
                          </span>
                        ))}
                      </span>
                    )}
                    <button
                      type="button"
                      className={`variant-button${variantId === item.id ? " active" : ""}`}
                      onClick={() => selectVariant(item.id)}
                      aria-pressed={variantId === item.id}
                      aria-label={accessibleLabel}
                    >
                      {getVariantPrimaryImage(item) && (
                        <ProductImage image={getVariantPrimaryImage(item)} alt="" loading="lazy" />
                      )}
                      {variantLabel}
                      {statusLabel ? ` — ${statusLabel}` : ""}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="detail-quantity">
            <span>Số lượng</span>
            <QuantityStepper
              value={quantity}
              onChange={setQuantity}
              availability={variant?.availability}
              maxQuantity={variant ? getVariantAvailableQuantity(variant) : null}
            />
            <small>
              {variantPurchasable
                ? "Còn hàng"
                : variant?.availability === "OUT_OF_STOCK"
                  ? "Tạm hết hàng"
                  : variant
                    ? "Tạm hết hàng"
                    : "Không bán"
              }
            </small>
          </div>
          <button
            className="btn primary add-cart"
            onClick={add}
            disabled={!variantPurchasable}
          >
            <Icon>shopping_bag</Icon> THÊM VÀO GIỎ
          </button>
          <div className="detail-benefits">
            <div>
              <Icon>eco</Icon>
              <b>Hữu cơ</b>
              <small>Chứng nhận EU</small>
            </div>
            <div>
              <Icon>no_drinks</Icon>
              <b>Không thêm đường</b>
              <small>Ngọt tự nhiên</small>
            </div>
            <div>
              <Icon>local_shipping</Icon>
              <b>Xác nhận giao hàng</b>
              <small>Người bán xác nhận</small>
            </div>
          </div>
        </div>
        <section className="nutrition detail-description-section" aria-label="Mô tả sản phẩm">
          <div className="detail-description-card">
            <ProductRichDescription
              content={product.descriptionContent}
              assets={product.descriptionAssets}
              fallback={product.description}
            />
          </div>
        </section>
      </article>
      <div className="mobile-add-bar">
        <QuantityStepper
            value={quantity}
            onChange={setQuantity}
            availability={variant?.availability}
            maxQuantity={variant ? getVariantAvailableQuantity(variant) : null}
        />
        <button
          className="btn primary"
          onClick={add}
          disabled={!variantPurchasable}
        >
          <Icon>shopping_bag</Icon> THÊM VÀO GIỎ
        </button>
      </div>
      {toast && (
        <div className="toast">
          <Icon>check_circle</Icon> Đã thêm vào giỏ
        </div>
      )}
    </PublicShell>
  );
}

function useCartProductsHydration(items: CartLine[], hydrated: boolean) {
  const { reconcileLookupProducts } = useCatalog();
  const lookup = useMemo(() => collectCartLookupIds(items), [items]);
  const [resolvedTokens, setResolvedTokens] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  const unresolvedVariantIds = useMemo(
    () => lookup.variantIds.filter((id) => !resolvedTokens.has(`v:${id}`)),
    [lookup.variantIds, resolvedTokens],
  );
  const unresolvedProductIds = useMemo(
    () => lookup.productIds.filter((id) => !resolvedTokens.has(`p:${id}`)),
    [lookup.productIds, resolvedTokens],
  );
  const unresolvedKey = useMemo(
    () => JSON.stringify({ v: unresolvedVariantIds, p: unresolvedProductIds }),
    [unresolvedVariantIds, unresolvedProductIds],
  );

  useEffect(() => {
    if (!hydrated) return;
    if (!unresolvedVariantIds.length && !unresolvedProductIds.length) {
      setError("");
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setError("");
    void loadProductsByLookup(
      {
        variantIds: unresolvedVariantIds,
        productIds: unresolvedProductIds,
      },
      fetch,
      undefined,
      controller.signal,
    )
      .then((loadedProducts) => {
        if (cancelled || controller.signal.aborted) return;
        reconcileLookupProducts(
          {
            variantIds: unresolvedVariantIds,
            productIds: unresolvedProductIds,
          },
          loadedProducts,
        );
        setResolvedTokens((current) => {
          const next = new Set(current);
          unresolvedVariantIds.forEach((id) => next.add(`v:${id}`));
          unresolvedProductIds.forEach((id) => next.add(`p:${id}`));
          return next;
        });
        setError("");
      })
      .catch(() => {
        if (cancelled || controller.signal.aborted) return;
        setError("Chưa thể kiểm tra tình trạng sản phẩm trong giỏ.");
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [hydrated, unresolvedKey, attempt, reconcileLookupProducts]);

  const hasUnresolved =
    unresolvedVariantIds.length > 0 || unresolvedProductIds.length > 0;
  const ready = hydrated && !error && !hasUnresolved;
  const loading = hydrated && hasUnresolved && !error;
  const retry = () => {
    setError("");
    setAttempt((current) => current + 1);
  };
  return { ready, loading, error, retry };
}

const CART_PROGRESS_STEPS = [
  { number: 1, label: "Chọn sản phẩm" },
  { number: 2, label: "Kiểm tra giỏ hàng" },
  { number: 3, label: "Gửi qua Messenger" },
] as const;

/** Chỉ báo trực quan 3 bước đặt hàng (thuần UI, không tương tác). */
function CartProgressBar({ currentStep }: { currentStep: 2 | 3 }) {
  return (
    <div className="cart-progress" aria-label="Tiến trình đặt hàng">
      {CART_PROGRESS_STEPS.map((step, index) => {
        const isDone = step.number < currentStep;
        const isActive = step.number === currentStep;
        return (
          <Fragment key={step.number}>
            {index > 0 && (
              <div
                className={`cart-step-line line-${index}${step.number <= currentStep ? " is-done" : ""}`}
                aria-hidden="true"
              />
            )}
            <div
              className={`cart-step${isDone ? " is-done" : ""}${isActive ? " is-active" : ""}`}
              aria-current={isActive ? "step" : undefined}
            >
              <span className="cart-step-dot" aria-hidden="true">
                {isDone ? <Icon>check</Icon> : step.number}
              </span>
              <span>{step.label}</span>
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}

export function CartPage() {
  const cart = useCart();
  const { products } = useCatalog();
  const { displayName } = useStoreSettings();
  const cartProducts = useCartProductsHydration(cart.items, cart.hydrated);
  const lines = cartDetails(cart.items, products);
  const hasUnavailableLine = lines.some((line) => line.unavailable);
  const hasInsufficientStockLine = lines.some((line) => line.insufficientStock);
  const promotion = useCartPromotionEvaluation(
    cart.items,
    cart.hydrated,
    cartProducts.ready && !hasUnavailableLine && !hasInsufficientStockLine,
  );
  const authoritativePromotion = promotion.quoteReady ? promotion.data : null;
  const evaluatedByVariant = new Map(
    authoritativePromotion?.items.map((item) => [item.variantId, item]) ?? [],
  );
  const giftCount = authoritativePromotion?.gifts.length ?? 0;
  return (
    <PublicShell hideMobileNav>
      <section className="cart-page">
        {lines.length > 0 && <CartProgressBar currentStep={2} />}
        <div className="cart-heading">
          <div>
            <h1>Giỏ hàng của bạn</h1>
            <p className="mobile-only">
              {cart.totalQuantity} món ngon đang chờ được thưởng thức!
            </p>
          </div>
          <span>{lines.length + giftCount} mặt hàng</span>
        </div>
        {lines.length === 0 ? (
          <div className="empty-state">
            <Icon>shopping_basket</Icon>
            <h2>Giỏ hàng đang trống</h2>
            <p>Khám phá các món ăn dặm phù hợp cho bé.</p>
            <Link className="btn primary" to="/shop">
              Xem sản phẩm
            </Link>
          </div>
        ) : (
          <div className="cart-layout">
            <div className="cart-items">
              {lines.map(({ product, variant, quantity, lineTotal, unavailable, insufficientStock, maxAvailableQuantity, imageKey, imageUrl, lineType, comboSelection }) => {
                const evaluated = evaluatedByVariant.get(variant.id);
                const shownLineTotal = evaluated?.lineTotalVnd ?? lineTotal;
                const showUnavailable = cartProducts.ready && unavailable;
                const showInsufficientStock =
                  cartProducts.ready && !showUnavailable && insufficientStock;
                return (
                  <article
                    className={`cart-item ${showUnavailable || showInsufficientStock ? "cart-item-unavailable" : ""}`}
                    key={variant.id}
                  >
                    <ProductImage
                      className="storefront-product-media"
                      product={product}
                      image={getVariantPrimaryImage(variant)}
                      r2Key={imageKey}
                      url={imageUrl}
                    />
                    <div className="cart-item-info">
                      <h2>{product.name}</h2>
                      <Tag>{lineType === "COMBO" ? "COMBO" : `${variant.name}${variant.packageSize ? ` · ${variant.packageSize}` : ""}`}</Tag>
                      {lineType === "COMBO" && comboSelection && product.comboConfig && (
                        <p className="combo-cart-selection">
                          {comboSelection.items?.length
                            ? comboSelection.items
                                .map((selected) =>
                                  product.comboConfig?.groups
                                    .flatMap((group) => group.items)
                                    .find((item) => item.id === selected.groupItemId)?.variantName,
                                )
                                .filter(Boolean)
                                .join(" · ")
                            : "Các món cố định trong Combo"}
                        </p>
                      )}
                      {showUnavailable && (
                        <p className="form-error" role="alert">
                          {lineType === "COMBO" ? "Combo này" : "Phân loại này"} không còn khả dụng. Bạn có thể xóa khỏi giỏ hàng.
                        </p>
                      )}
                      {showInsufficientStock && (
                        <p className="form-error" role="alert">
                          {maxAvailableQuantity !== null
                            ? `Số lượng vượt tồn kho hiện có (chỉ còn ${maxAvailableQuantity}). Vui lòng giảm số lượng.`
                            : "Số lượng vượt tồn kho hiện có. Vui lòng giảm số lượng."}
                        </p>
                      )}
                      <button
                        className="remove-line"
                        type="button"
                        aria-label={`Xóa ${product.name} khỏi giỏ hàng`}
                        onClick={() => cart.removeItem(variant.id)}
                      >
                        <Icon>delete</Icon>
                        <span>Xóa</span>
                      </button>
                      <div className="unit-price">
                        <span>Đơn giá</span>
                        <Price value={evaluated?.priceVnd ?? variant.priceVnd} />
                        <span className="mobile-only unit-price-suffix">/ sản phẩm</span>
                      </div>
                      {evaluated && evaluated.discountAmountVnd > 0 && (
                        <small className="cart-line-discount">
                          <span className="cart-line-discount-desktop">
                            Tiết kiệm {formatVnd(evaluated.discountAmountVnd)}
                          </span>
                          <span className="mobile-only cart-line-discount-mobile">
                            <span>TIẾT KIỆM ĐƯỢC</span>
                            <b>-{formatVnd(evaluated.discountAmountVnd)}</b>
                          </span>
                        </small>
                      )}
                    </div>
                    <QuantityStepper
                      variantId={variant.id}
                      value={quantity}
                      availability={showUnavailable ? "OUT_OF_STOCK" : variant.availability}
                      maxQuantity={maxAvailableQuantity}
                    />
                    <div className="line-total">
                      <span>Thành tiền</span>
                      <Price value={shownLineTotal} />
                    </div>
                  </article>
                );
              })}
              {authoritativePromotion?.gifts.map((gift) => (
                <article className="cart-item promotion-gift-cart-item" key={`${gift.promotionId}-${gift.variantId}`}>
                  <ProductImage
                    className="storefront-product-media"
                    r2Key={gift.imageKey}
                    alt={gift.productName}
                  />
                  <div className="cart-item-info">
                    <h2>{gift.productName}</h2>
                    <Tag tone="primary">Quà tặng khuyến mãi</Tag>
                    <p className="promotion-gift-meta">{gift.variantName} × {gift.quantity}</p>
                    <small>Không thể chỉnh sửa số lượng quà tặng.</small>
                  </div>
                  <div className="line-total promotion-gift-total">
                    <span>Giá quà</span>
                    <Price value={0} />
                  </div>
                </article>
              ))}
            </div>
            <CartSummary
              lines={lines}
              promotion={promotion.data}
              quoteReady={promotion.quoteReady}
              promotionLoading={promotion.loading}
              promotionError={promotion.error}
              catalogReady={cartProducts.ready}
              catalogLoading={cartProducts.loading}
              catalogError={cartProducts.error}
              onRetryCatalog={cartProducts.retry}
            />
          </div>
        )}
        <footer className="mobile-cart-footer" aria-label="Thông tin cửa hàng">
          <div className="mobile-cart-footer-brand">
            <span aria-hidden="true">👶</span>
            <span>{displayName}</span>
          </div>
          <p>Đồng hành cùng mẹ trong hành trình ăn dặm hạnh phúc của bé yêu.</p>
        </footer>
      </section>
    </PublicShell>
  );
}

function CartSummary({
  lines,
  promotion,
  quoteReady,
  promotionLoading,
  promotionError,
  catalogReady,
  catalogLoading,
  catalogError,
  onRetryCatalog,
}: {
  lines: ReturnType<typeof cartDetails>;
  promotion: CartPromotionResult | null;
  quoteReady: boolean;
  promotionLoading: boolean;
  promotionError: string;
  catalogReady: boolean;
  catalogLoading: boolean;
  catalogError: string;
  onRetryCatalog: () => void;
}) {
  const cart = useCart();
  const checkoutConfig = useCheckoutConfig();
  const hasUnavailable = lines.some((line) => line.unavailable);
  const hasInsufficientStock = lines.some((line) => line.insufficientStock);
  const subtotalVnd = quoteReady ? promotion?.subtotalVnd ?? 0 : 0;
  const finalTotalVnd = quoteReady ? promotion?.finalTotalVnd ?? 0 : 0;
  const isFreeShippingApplied = (
    item: CartPromotionResult["appliedPromotions"][number],
  ) => item.freeShipping === true;
  const giftByPromotion = new Map<string, CartPromotionResult["gifts"]>();
  promotion?.gifts.forEach((gift) => {
    const current = giftByPromotion.get(gift.promotionId) ?? [];
    current.push(gift);
    giftByPromotion.set(gift.promotionId, current);
  });
  const appliedPromotions = promotion?.appliedPromotions.filter(
    (item) =>
      item.discountAmountVnd > 0 ||
      isFreeShippingApplied(item) ||
      (giftByPromotion.get(item.promotionId)?.length ?? 0) > 0,
  ) ?? [];
  const hasAppliedPromotion = Boolean(
    quoteReady &&
      promotion?.hasRealizedPromotion &&
      appliedPromotions.length,
  );
  return (
    <aside className="cart-summary">
      <h2>Tóm tắt giỏ hàng</h2>
      <div className="cart-total-quantity-row">
        <span>Tổng số lượng</span>
        <b>{cart.totalQuantity}</b>
      </div>
      <div className="subtotal">
        <span>Tạm tính</span>
        {quoteReady ? <Price value={subtotalVnd} /> : <span aria-label="Đang chờ báo giá">—</span>}
      </div>
      {quoteReady && promotion?.shippingStatus === "STANDARD" && (promotion.shippingFeeVnd ?? 0) > 0 && (
        <div className="shipping-fee-row">
          <span>Phí vận chuyển</span>
          <strong>+{formatVnd(promotion?.shippingFeeVnd ?? 0)}</strong>
        </div>
      )}
      {hasAppliedPromotion && promotion?.shippingStatus === "WAIVED_BY_PROMOTION" && (
        <div className="promotion-breakdown">
          <b>Ưu đãi đang áp dụng</b>
          {appliedPromotions.map((item) => {
            const freeShipping = isFreeShippingApplied(item);
            const gifts = giftByPromotion.get(item.promotionId) ?? [];
            return (
              <div className="promotion-breakdown-row" key={item.promotionId}>
                <span className="promotion-breakdown-name">{item.promotionName}</span>
                <span className="promotion-breakdown-value">
                  {freeShipping && (
                    <>
                      <span>{FREE_SHIPPING_LABEL}</span>
                    </>
                  )}
                  {!freeShipping && item.discountAmountVnd > 0 && (
                    <strong>-{formatVnd(item.discountAmountVnd)}</strong>
                  )}
                  {gifts.map((gift) => (
                    <small key={`${gift.productId}:${gift.variantId}`}>
                      🎁 {gift.productName} × {gift.quantity}
                    </small>
                  ))}
                </span>
              </div>
            );
          })}
        </div>
      )}
      <div className="cart-final-total">
        <span>Tổng</span>
        {quoteReady ? <Price value={finalTotalVnd} /> : <span aria-label="Đang chờ báo giá">—</span>}
      </div>
      {quoteReady && promotion?.progress.length ? (
        <PromotionProgressGroup progress={promotion.progress} />
      ) : null}
      {catalogLoading && (
        <p className="promotion-loading" role="status">
          <Icon>sync</Icon> Đang kiểm tra tình trạng sản phẩm...
        </p>
      )}
      {catalogError && (
        <div className="info-box" role="alert">
          <Icon>error</Icon>
          <span>{catalogError}</span>
          <button
            className="btn secondary-btn"
            type="button"
            onClick={onRetryCatalog}
          >
            Thử lại
          </button>
        </div>
      )}
      {promotionLoading && (
        <p className="promotion-loading" role="status">
          <Icon>sync</Icon> Đang kiểm tra khuyến mãi...
        </p>
      )}
      {promotionError && (!catalogReady || (!hasUnavailable && !hasInsufficientStock)) && (
        <p className="info-box" role="status">
          <Icon>info</Icon> Chưa thể tải ưu đãi mới nhất. Khi chốt giỏ hàng, hệ thống sẽ kiểm tra lại.
        </p>
      )}
      {checkoutConfig?.enabled === true ? (
        <DirectSellerShareControls
          lines={lines}
          seller={checkoutConfig.seller}
          reservationMinutes={checkoutConfig.reservationMinutes}
          quoteReady={quoteReady}
          catalogReady={catalogReady}
          catalogError={catalogError}
        />
      ) : checkoutConfig?.messengerCheckoutEnabled === true ? (
        <MessengerCheckoutControls
          lines={lines}
          quoteReady={quoteReady}
          catalogReady={catalogReady}
          catalogError={catalogError}
        />
      ) : checkoutConfig ? (
        <p className="info-box">
          <Icon>info</Icon>Kênh xác nhận giỏ hàng hiện chưa sẵn sàng. Vui lòng
          quay lại sau.
        </p>
      ) : (
        <button className="btn primary" disabled>
          ĐANG TẢI KÊNH XÁC NHẬN...
        </button>
      )}
      <small>
        <Icon>lock</Icon> Thông tin của bạn được bảo mật an toàn
      </small>
    </aside>
  );
}

function PromotionProgressGroup({
  progress,
}: {
  progress: CartPromotionResult["progress"];
}) {
  const [expanded, setExpanded] = useState(false);
  const hasMobileOverflow = progress.length > 2;
  const hasDesktopOverflow = progress.length > 3;
  if (!progress.length) return null;
  return (
    <div
      className={`promotion-progress promotion-progress-group${expanded ? " is-expanded" : ""}`}
      data-has-desktop-overflow={hasDesktopOverflow ? "true" : "false"}
      aria-live="polite"
    >
      <div className="promotion-progress-list">
        {progress.map((item) => (
          <div className="promotion-progress-item" key={`${item.promotionId}:${item.kind}`}>
            <Icon>local_offer</Icon>
            <p>{item.message}</p>
          </div>
        ))}
      </div>
      {hasMobileOverflow && (
        <button
          className="promotion-progress-toggle"
          type="button"
          aria-expanded={expanded}
          aria-label={expanded ? "Thu gọn ưu đãi" : "Xem thêm ưu đãi"}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? (
            <>
              Thu gọn <Icon>expand_less</Icon>
            </>
          ) : (
            <>
              <span className="promotion-progress-toggle-mobile">
                Xem thêm {progress.length - 2} ưu đãi
              </span>
              {hasDesktopOverflow && (
                <span className="promotion-progress-toggle-desktop">
                  Xem thêm {progress.length - 3} ưu đãi
                </span>
              )}
              <Icon>expand_more</Icon>
            </>
          )}
        </button>
      )}
    </div>
  );
}

type CheckoutConfig = {
  mode: "DIRECT_SELLER_SHARE";
  enabled: boolean;
  seller: SellerContact | null;
  reservationMinutes: number;
  messengerCheckoutEnabled?: boolean;
};

function useCheckoutConfig() {
  const [config, setConfig] = useState<CheckoutConfig | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/checkout-config")
      .then(async (response) => {
        if (!response.ok) throw new Error("CHECKOUT_CONFIG_FAILED");
        return response.json() as Promise<CheckoutConfig>;
      })
      .then((body) => {
        if (!cancelled) setConfig(body);
      })
      .catch(() => {
        if (!cancelled)
          setConfig({
            mode: "DIRECT_SELLER_SHARE",
            enabled: false,
            seller: null,
            reservationMinutes: DEFAULT_CHECKOUT_RESERVATION_MINUTES,
            messengerCheckoutEnabled: false,
          });
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return config;
}

type PriceChange = {
  variantId: string;
  displayedPrice: number;
  currentPrice: number;
};

function findCurrentCartPrice(
  variantId: string,
  products: Product[],
  fallback?: number,
) {
  return findVariantInProducts(products, variantId)?.variant.priceVnd ?? fallback;
}

/** Chuyển snapshot giỏ hàng sang request item; Combo không được giả làm Variant. */
function cartRequestItemFromLine(line: CartLine, products: Product[]) {
  if (line.lineType === "COMBO") {
    const comboProduct = products.find((product) => product.id === line.comboProductId);
    const selection = line.comboSelection ?? { items: [] };
    const validation = comboProduct?.comboConfig
      ? validateComboSelection(comboProduct.comboConfig, selection)
      : null;
    const livePrice =
      comboProduct && validation?.ok
        ? calculateComboSalePrice(
            comboProduct.basePriceVnd ?? 0,
            validation.priceAdjustment,
          )
        : line.priceVnd;
    return {
      lineType: "COMBO" as const,
      comboProductId: line.comboProductId ?? line.productId ?? "",
      comboVersion: line.comboVersion ?? comboProduct?.comboConfig?.configVersion ?? 1,
      selection,
      quantity: line.quantity,
      displayedPrice: livePrice,
    };
  }
  return {
    variantId: line.variantId,
    quantity: line.quantity,
    displayedPrice: findCurrentCartPrice(line.variantId, products, line.priceVnd),
  };
}

function DirectSellerShareControls({
  lines,
  seller,
  reservationMinutes,
  quoteReady,
  catalogReady,
  catalogError,
}: {
  lines: ReturnType<typeof cartDetails>;
  seller: SellerContact | null;
  reservationMinutes: number;
  quoteReady: boolean;
  catalogReady: boolean;
  catalogError: string;
}) {
  const cart = useCart();
  const { products } = useCatalog();
  const navigate = useNavigate();
  const fingerprint = cartShareFingerprint(cart.items);
  const prepared = readPreparedCartShare();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [priceChanges, setPriceChanges] = useState<PriceChange[]>([]);
  const stale = Boolean(prepared && prepared.fingerprint !== fingerprint);
  const hasUnavailable = lines.some((line) => line.unavailable);
  const hasInsufficientStock = lines.some((line) => line.insufficientStock);

  const showGuide = async (value: PreparedCartShare) => {
    const copied = await copyCartText(value.share.copyText);
    const next = { ...value, clipboardStatus: copied ? "COPIED" : "FAILED" } as const;
    writePreparedCartShare(next);
    console[copied ? "info" : "warn"](
      JSON.stringify({
        event: copied ? "checkout_cart_copied" : "checkout_cart_copy_failed",
        publicCode: value.cartRequest.code,
      }),
    );
    navigate(`/cart/guide/${encodeURIComponent(value.cartRequest.code)}`);
  };

  const prepare = async (acceptCurrentPrices = false, forceNew = false) => {
    setBusy(true);
    setMessage("");
    setPriceChanges([]);
    try {
      if (!catalogReady)
        throw new Error(catalogError || "Đang kiểm tra tình trạng sản phẩm trong giỏ.");
      if (!quoteReady) throw new Error("Đang chờ báo giá chính xác từ hệ thống.");
      if (!lines.length) throw new Error("Giỏ hàng đang trống.");
      if (hasUnavailable)
        throw new Error("Có phân loại không còn khả dụng. Vui lòng xóa khỏi giỏ hàng.");
      if (hasInsufficientStock)
        throw new Error("Có sản phẩm vượt tồn kho khả dụng. Vui lòng giảm số lượng.");
      if (!seller) throw new Error("Người bán chưa được cấu hình.");
      const result = await prepareCartShareWithRecovery({
        fingerprint,
        forceNew,
        acceptCurrentPrices,
        items: lines.map((line) =>
          cartRequestItemFromLine(line as CartLine, products),
        ),
      });
      const value = buildPreparedCartShare(
        fingerprint,
        result.submissionToken,
        result.response,
      );
      if (result.recovered) {
        console.info(
          JSON.stringify({
            event: "cancelled_checkout_recovered",
            ...(prepared?.cartRequest.code
              ? { oldPublicCode: prepared.cartRequest.code }
              : {}),
            newPublicCode: value.cartRequest.code,
          }),
        );
      }
      writePreparedCartShare(value);
      await showGuide(value);
    } catch (caught) {
      if (
        caught instanceof CartShareApiError &&
        caught.code === "PRICE_CHANGED" &&
        caught.issue.items?.length
      ) {
        setPriceChanges(caught.issue.items);
        setMessage("Giá của một số sản phẩm vừa thay đổi.");
      } else {
        setMessage(cartShareErrorMessage(caught, "Chưa thể chốt giỏ hàng."));
      }
    } finally {
      setBusy(false);
    }
  };

  if (!prepared || stale || !catalogReady || hasUnavailable || hasInsufficientStock || !quoteReady) {
    return (
      <div className="direct-share-checkout">
        <p className="direct-share-help">
          {/* Biểu tượng chỉ bổ sung cho policy box mobile; thời lượng vẫn lấy từ runtime. */}
          <span className="mobile-only cart-policy-icon"><Icon>info</Icon></span>
          <span>
            Sản phẩm và ưu đãi chưa được giữ ở bước này. Sau khi gửi giỏ hàng qua Messenger,
            sản phẩm và ưu đãi sẽ được giữ tối đa {formatReservationDuration(reservationMinutes)} để shop xác nhận.
          </span>
        </p>
        {stale && (
          <p className="share-warning" role="alert">
            Giỏ hàng đã thay đổi. Vui lòng chốt lại trước khi gửi.
          </p>
        )}
        {catalogReady && hasUnavailable && (
          <p className="share-warning" role="alert">
            Có phân loại không còn khả dụng. Vui lòng xóa khỏi giỏ hàng trước khi chốt.
          </p>
        )}
        {catalogReady && !hasUnavailable && hasInsufficientStock && (
          <p className="share-warning" role="alert">
            Có sản phẩm vượt tồn kho khả dụng. Vui lòng giảm số lượng trước khi chốt.
          </p>
        )}
        {message && <p className="form-error">{message}</p>}
        {priceChanges.length > 0 && (
          <div className="price-change-list">
            {priceChanges.map((change) => {
              const line = lines.find(
                ({ variant }) => variant.id === change.variantId,
              );
              return (
                <p key={change.variantId}>
                  <b>{line?.product.name ?? change.variantId}</b>
                  <span>
                    {formatVnd(change.displayedPrice)} → {formatVnd(change.currentPrice)}
                  </span>
                </p>
              );
            })}
            <button
              className="btn secondary-btn"
              disabled={busy || !quoteReady}
              onClick={() => void prepare(true)}
            >
              XÁC NHẬN GIÁ MỚI
            </button>
          </div>
        )}
        <div className="mobile-cart-checkout-dock">
          <button
            className="btn primary direct-prepare"
            type="button"
            disabled={busy || !catalogReady || Boolean(catalogError) || hasUnavailable || hasInsufficientStock || !quoteReady}
            onClick={() => void prepare(false, stale)}
          >
            {busy || (!catalogReady && !catalogError) ? "ĐANG KIỂM TRA..." : "CHỐT GIỎ HÀNG"}
            <Icon className="mobile-only cart-checkout-arrow">arrow_forward</Icon>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="prepared-share" role="status">
      <p>
        Giỏ hàng này đã được chốt và sẵn sàng gửi cho {prepared.seller.displayName}.
        {prepared.cartRequest.checkoutState === "WAITING_SELLER_CONFIRM"
          ? ` Hàng và ưu đãi đang được giữ đến ${prepared.cartRequest.reservationExpiresAt ? new Date(prepared.cartRequest.reservationExpiresAt).toLocaleString("vi-VN") : "khi shop xác nhận"}.`
          : " Sản phẩm và ưu đãi chưa được giữ ở bước này; sau khi gửi, thời gian giữ sẽ theo cấu hình hiện tại của shop."}
      </p>
      <div className="mobile-cart-checkout-dock">
        <button className="btn primary messenger-primary" type="button" disabled={busy} onClick={() => void showGuide(prepared)}>
          <Icon>arrow_forward</Icon> TIẾP TỤC GỬI GIỎ HÀNG
        </button>
      </div>
    </div>
  );
}

type MessengerStartResult = {
  success: true;
  code: string;
  messengerUrl: string;
  statusToken: string;
  expiresAt: string;
  messengerStatus: string;
  cartRequest: PendingMessengerCart["cartRequest"];
};

function MessengerCheckoutControls({
  lines,
  quoteReady,
  catalogReady,
  catalogError,
}: {
  lines: ReturnType<typeof cartDetails>;
  quoteReady: boolean;
  catalogReady: boolean;
  catalogError: string;
}) {
  const { displayName } = useStoreSettings();
  const cart = useCart();
  const { products } = useCatalog();
  const navigate = useNavigate();
  const fingerprint = cartFingerprint(cart.items);
  const [pending, setPending] = useState<PendingMessengerCart | null>(() =>
    readPendingMessengerCart(),
  );
  const [status, setStatus] = useState(
    pending ? "AWAITING_USER" : "",
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const hasUnavailable = lines.some((line) => line.unavailable);
  const hasInsufficientStock = lines.some((line) => line.insufficientStock);

  const completeSentCart = (value: PendingMessengerCart) => {
    // Chỉ xóa đúng snapshot đã submit; thay đổi mới của khách luôn được giữ lại.
    if (cartFingerprint(cart.items) === value.fingerprint) cart.clear();
    window.sessionStorage.setItem(
      "babyjoy.lastSubmittedCart.v1",
      JSON.stringify({ ...value.cartRequest, contactChannel: "MESSENGER" }),
    );
    clearPendingMessengerCart();
    setPending(null);
    navigate(`/cart/success/${encodeURIComponent(value.code)}`);
  };

  const checkStatus = async (quiet = false) => {
    const value = pending ?? readPendingMessengerCart();
    if (!value) return;
    if (!quiet) setBusy(true);
    setMessage("");
    try {
      const response = await fetch(
        `/api/cart/messenger/status/${encodeURIComponent(value.code)}`,
        { headers: { authorization: `Bearer ${value.statusToken}` } },
      );
      const body = (await response.json()) as {
        status?: string;
        error?: { message?: string };
      };
      if (!response.ok || !body.status)
        throw new Error(body.error?.message || "Chưa thể kiểm tra trạng thái.");
      setStatus(body.status);
      if (body.status === "SENT") completeSentCart(value);
      else if (body.status === "FAILED")
        setMessage(`${displayName} chưa gửi được giỏ hàng qua Messenger. Giỏ hàng của bạn vẫn được giữ lại.`);
    } catch (caught) {
      if (!quiet)
        setMessage(
          caught instanceof Error
            ? caught.message
            : "Chưa thể kiểm tra trạng thái Messenger.",
        );
    } finally {
      if (!quiet) setBusy(false);
    }
  };

  useEffect(() => {
    if (!pending || pending.fingerprint !== fingerprint) return;
    const refresh = () => void checkStatus(true);
    const visible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [pending, fingerprint]);

  const openMessenger = (url: string) => {
    // Điều hướng same-tab ổn định trên cả mobile và desktop, không phụ thuộc popup.
    if (!catalogReady || hasUnavailable || hasInsufficientStock || !quoteReady) return;
    window.location.assign(url);
  };

  const start = async (forceNew = false) => {
    setBusy(true);
    setMessage("");
    try {
      if (!catalogReady)
        throw new Error(catalogError || "Đang kiểm tra tình trạng sản phẩm trong giỏ.");
      if (!quoteReady) throw new Error("Đang chờ báo giá chính xác từ hệ thống.");
      if (!lines.length) throw new Error("Giỏ hàng đang trống.");
      if (hasUnavailable)
        throw new Error("Có phân loại không còn khả dụng. Vui lòng xóa khỏi giỏ hàng.");
      if (hasInsufficientStock)
        throw new Error("Có sản phẩm vượt tồn kho khả dụng. Vui lòng giảm số lượng.");
      if (forceNew) {
        clearPendingMessengerCart();
        setPending(null);
      }
      const submissionToken = getMessengerSubmissionToken(
        fingerprint,
        forceNew,
      );
      const response = await fetch("/api/cart/messenger/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          submissionToken,
          items: lines.map((line) =>
            cartRequestItemFromLine(line as CartLine, products),
          ),
        }),
      });
      const body = (await response.json()) as
        | MessengerStartResult
        | { error?: { message?: string } };
      if (!response.ok || !("success" in body)) {
        const failure = "error" in body ? body.error : undefined;
        throw new Error(failure?.message || "Chưa thể tạo phiên Messenger.");
      }
      const value: PendingMessengerCart = {
        code: body.code,
        messengerUrl: body.messengerUrl,
        statusToken: body.statusToken,
        expiresAt: body.expiresAt,
        fingerprint,
        cartRequest: body.cartRequest,
      };
      writePendingMessengerCart(value);
      setPending(value);
      setStatus(body.messengerStatus);
      openMessenger(body.messengerUrl);
    } catch (caught) {
      setMessage(
        caught instanceof Error
          ? caught.message
          : "Chưa thể mở Messenger. Giỏ hàng của bạn vẫn được giữ lại.",
      );
    } finally {
      setBusy(false);
    }
  };

  if (pending && pending.fingerprint === fingerprint) {
    const expired = status === "EXPIRED";
    return (
      <div className="messenger-pending" role="status">
        <Icon>{expired ? "schedule" : "forum"}</Icon>
        <b>
          {expired
            ? "Phiên xác nhận Messenger đã hết hạn."
            : status === "IDENTIFIED"
              ? "Messenger đã được nhận diện"
              : status === "CONFIRMED" || status === "SENDING"
                ? `${displayName} đang gửi giỏ hàng`
                : "Đang chờ xác nhận trên Messenger"}
        </b>
        {catalogReady && hasUnavailable ? (
          <p className="form-error" role="alert">
            Phiên này có phân loại không còn khả dụng. Vui lòng quay lại giỏ hàng và xóa dòng đó.
          </p>
        ) : catalogReady && hasInsufficientStock ? (
          <p className="form-error" role="alert">
            Có sản phẩm vượt tồn kho khả dụng. Vui lòng quay lại giỏ hàng và giảm số lượng.
          </p>
        ) : !expired && (
          <p>
            Mở Messenger, xác nhận giỏ hàng và quay lại {displayName}. Shop sẽ nhận
            giỏ hàng ngay trong cuộc trò chuyện của bạn.
          </p>
        )}
        {message && <p className="form-error">{message}</p>}
        {expired ? (
          <button className="btn primary" disabled={busy || !catalogReady || Boolean(catalogError) || !quoteReady} onClick={() => void start(true)}>
            XÁC NHẬN LẠI
          </button>
        ) : (
          <div className="messenger-actions">
            <button className="btn primary" disabled={!catalogReady || Boolean(catalogError) || hasUnavailable || hasInsufficientStock || !quoteReady} onClick={() => openMessenger(pending.messengerUrl)}>
              MỞ MESSENGER
            </button>
            <button className="btn secondary-btn" disabled={busy} onClick={() => void checkStatus()}>
              {busy ? "ĐANG KIỂM TRA..." : "KIỂM TRA TRẠNG THÁI"}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="messenger-checkout">
      <p className="info-box">
        <Icon>forum</Icon>Shop sẽ nhận giỏ hàng và tư vấn trực tiếp với bạn trên
        Messenger.
      </p>
      {message && <p className="form-error">{message}</p>}
      {catalogReady && hasUnavailable && (
        <p className="share-warning" role="alert">
          Có phân loại không còn khả dụng. Vui lòng xóa khỏi giỏ hàng trước khi gửi.
        </p>
      )}
      {catalogReady && !hasUnavailable && hasInsufficientStock && (
        <p className="share-warning" role="alert">
          Có sản phẩm vượt tồn kho khả dụng. Vui lòng giảm số lượng trước khi gửi.
        </p>
      )}
      <div className="mobile-cart-checkout-dock">
        <button className="btn primary" type="button" disabled={busy || !catalogReady || Boolean(catalogError) || hasUnavailable || hasInsufficientStock || !quoteReady} onClick={() => void start()}>
          {busy ? "ĐANG TẠO PHIÊN..." : !catalogReady && !catalogError ? "ĐANG KIỂM TRA..." : "XÁC NHẬN QUA MESSENGER"} <Icon>send</Icon>
        </button>
      </div>
    </div>
  );
}

type PublicCartShareDto = {
  code: string;
  createdAt: string;
  itemLineCount: number;
  totalQuantity: number;
  subtotalVnd: number;
  promotionDiscountVnd?: number;
  shippingFeeVnd?: number;
  shippingStatus?: "EMPTY_CART" | "STANDARD" | "WAIVED_BY_PROMOTION";
  hasRealizedPromotion?: boolean;
  finalTotalVnd?: number;
  freeShipping?: boolean;
  checkoutState?: string;
  reservationStartedAt?: string | null;
  reservationExpiresAt?: string | null;
  reservationDurationMinutes?: number | null;
  orderExpired?: boolean;
  reservationMessage?: string;
  promotions?: Array<{
    promotionName: string;
    discountAmountVnd: number;
    freeShipping?: boolean;
  }>;
  items: Array<{
    productName: string;
    variantName: string;
    imageUrl: string;
    unitPriceVnd: number;
    quantity: number;
    lineTotalVnd: number;
    lineType?: "STANDARD" | "COMBO";
    comboComponents?: Array<{
      groupName: string;
      productName: string;
      variantName: string;
      sku: string | null;
      imageUrl: string;
      quantity: number;
      priceAdjustmentVnd: number;
    }>;
    isPromotionGift?: boolean;
    promotionId?: string;
  }>;
};

type ActivationIssue = CartShareApiIssue;

export function PublicCartSharePage({
  sellerAvatarUrl,
}: {
  sellerAvatarUrl?: string | null;
} = {}) {
  const { displayName, brandLogoUrl } = useStoreSettings();
  const resolvedAvatarUrl = sellerAvatarUrl || brandLogoUrl || null;
  const { pathname } = useLocation();
  const token = pathname.split("/").filter(Boolean).at(-1) ?? "";
  const [data, setData] = useState<PublicCartShareDto | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const publicPromotions = data?.promotions?.filter(
    (promotion, index, all) =>
      (promotion.discountAmountVnd > 0 || promotion.freeShipping === true) &&
      (!promotion.freeShipping || all.findIndex((candidate) => candidate.freeShipping === true) === index),
  ) ?? [];
  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/cart/share/${encodeURIComponent(token)}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("CART_SHARE_UNAVAILABLE");
        return response.json() as Promise<PublicCartShareDto>;
      })
      .then((body) => {
        if (!cancelled) setData(body);
      })
      .catch(() => {
        if (!cancelled) setUnavailable(true);
      });
    return () => {
      cancelled = true;
    };
  }, [token]);
  return (
    <main className="public-share-page">
      <Link to="/" className="share-brand" aria-label={`${displayName} - Trang chủ`}>
        <img
          src={resolvedAvatarUrl || "/images/logo.png"}
          alt=""
          className={resolvedAvatarUrl ? "share-brand-avatar" : undefined}
        />
        <span>{displayName}</span>
      </Link>
      {unavailable ? (
        <section className="share-unavailable">
          <Icon>link_off</Icon>
          <h1>Liên kết giỏ hàng không còn khả dụng.</h1>
          <Link className="btn primary" to="/shop">XEM SẢN PHẨM</Link>
        </section>
      ) : !data ? (
        <section className="share-unavailable">
          <Icon>progress_activity</Icon>
          <p>Đang tải giỏ hàng...</p>
        </section>
      ) : (
        <article className="public-share-card">
          <header>
            <span>GIỎ HÀNG</span>
            <h1>{data.code}</h1>
            <small>{new Date(data.createdAt).toLocaleString("vi-VN")}</small>
            {data.orderExpired ? (
              <p className="share-warning">{data.reservationMessage || "Đơn này đã hết thời gian giữ hàng."}</p>
            ) : data.reservationExpiresAt ? (
              <p className="reservation-active-note">
                Hàng và ưu đãi được giữ đến {new Date(data.reservationExpiresAt).toLocaleString("vi-VN")}.
              </p>
            ) : null}
          </header>
          <div className="public-share-items">
            {data.items.map((item, index) => (
              <section
                className={item.isPromotionGift ? "promotion-gift-share-item" : ""}
                key={`${item.productName}-${item.variantName}-${index}`}
              >
                <img className="storefront-product-media" src={item.imageUrl} alt="" />
                <p>
                  <b>{item.productName}</b>
                  <span>{item.variantName}</span>
                  <small>
                    {item.isPromotionGift
                      ? `Quà tặng khuyến mãi · 0 ₫ × ${item.quantity}`
                      : `${formatVnd(item.unitPriceVnd)} × ${item.quantity}`}
                  </small>
                </p>
                {item.lineType === "COMBO" && item.comboComponents?.length ? (
                  <ul className="share-combo-components">
                    {item.comboComponents.map((component, componentIndex) => (
                      <li key={`${component.groupName}-${component.productName}-${component.variantName}-${componentIndex}`}>
                        <span>
                          <b>{component.groupName}</b>
                          {component.productName} — {component.variantName}
                        </span>
                        <small>× {component.quantity}</small>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <Price value={item.lineTotalVnd} />
              </section>
            ))}
          </div>
          <footer>
            <p><span>Tổng số lượng</span><b>{data.totalQuantity}</b></p>
            <p><span>Tạm tính</span><Price value={data.subtotalVnd} /></p>
            {data.shippingStatus === "STANDARD" && (data.shippingFeeVnd ?? 0) > 0 && (
              <p><span>Phí vận chuyển</span><b>+{formatVnd(data.shippingFeeVnd ?? 0)}</b></p>
            )}
            {publicPromotions.map((promotion) => (
              <p key={promotion.promotionName}>
                <span>{promotion.promotionName}</span>
                <b className="promotion-value">
                  {promotion.discountAmountVnd > 0
                    ? `-${formatVnd(promotion.discountAmountVnd)}`
                    : FREE_SHIPPING_LABEL}
                </b>
              </p>
            ))}
            {data.freeShipping && !publicPromotions.some((promotion) => promotion.freeShipping) && (
              <p><span>Khuyến mãi</span><b className="promotion-value">{FREE_SHIPPING_LABEL}</b></p>
            )}
            {(data.promotionDiscountVnd ?? 0) > 0 && (
              <p><span>Khuyến mãi</span><b className="promotion-value">-{formatVnd(data.promotionDiscountVnd ?? 0)}</b></p>
            )}
            <p className="share-final-total"><span>Tổng</span><Price value={data.finalTotalVnd ?? data.subtotalVnd} /></p>
          </footer>
        </article>
      )}
    </main>
  );
}

export function CartShareGuidePage() {
  const navigate = useNavigate();
  const cart = useCart();
  const { products } = useCatalog();
  const cartProducts = useCartProductsHydration(cart.items, cart.hydrated);
  const code = decodeURIComponent(
    useLocation().pathname.split("/").filter(Boolean).at(-1) ?? "",
  );
  const [prepared, setPrepared] = useState<PreparedCartShare | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"COPIED" | "FAILED">("FAILED");
  const [copyFeedback, setCopyFeedback] = useState("");
  const [clickGuardStale, setClickGuardStale] = useState(false);
  const [activationBusy, setActivationBusy] = useState(false);
  const activationBusyRef = useRef(false);
  const [activationError, setActivationError] = useState("");
  const [activationIssue, setActivationIssue] = useState<ActivationIssue | null>(null);
  const checkoutConfig = useCheckoutConfig();
  const manualTextRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const value = readPreparedCartShare();
    if (value?.cartRequest.code === code) {
      setPrepared(value);
      setCopyStatus(value.clipboardStatus ?? "FAILED");
    }
    setLoaded(true);
  }, [code]);

  const copyAgain = async () => {
    if (!prepared) return;
    const copied = await copyCartText(prepared.share.copyText);
    const status = copied ? "COPIED" : "FAILED";
    setCopyStatus(status);
    setCopyFeedback(copied ? "Đã sao chép" : "Chưa thể sao chép tự động");
    writePreparedCartShare({ ...prepared, clipboardStatus: status });
    if (!copied) {
      window.setTimeout(() => {
        manualTextRef.current?.focus();
        manualTextRef.current?.select();
      });
    }
    console[copied ? "info" : "warn"](
      JSON.stringify({
        event: copied ? "checkout_copy_again" : "checkout_cart_copy_failed",
        publicCode: prepared.cartRequest.code,
      }),
    );
  };

  // Chờ CartProvider đọc localStorage và hydrate thông tin sản phẩm trước khi kết luận snapshot đã cũ/hỏng.
  if (!loaded || !cart.hydrated || (cart.items.length > 0 && cartProducts.loading))
    return <main className="cart-guide-loading">Đang mở hướng dẫn…</main>;
  if (!prepared) {
    return (
      <main className="cart-guide-unavailable">
        <Icon>content_paste_off</Icon>
        <h1>
          {activationError
            ? "Chưa thể tạo lượt chốt giỏ hàng mới"
            : "Chưa có giỏ hàng để gửi"}
        </h1>
        <p>
          {activationError
            ? "Vui lòng quay lại giỏ hàng để kiểm tra và chốt lại theo thông tin hiện tại."
            : "Vui lòng quay lại giỏ hàng và chọn Chốt giỏ hàng."}
        </p>
        {activationError && (
          <p className="form-error" role="alert">
            {activationError}
          </p>
        )}
        <Link className="btn primary" to="/cart">Quay lại giỏ hàng</Link>
      </main>
    );
  }
  if (cart.items.length > 0 && cartProducts.error) {
    return (
      <main className="cart-guide-unavailable">
        <Icon>wifi_off</Icon>
        <h1>Chưa thể kiểm tra tình trạng sản phẩm trong giỏ</h1>
        <p>{cartProducts.error}</p>
        <div className="cart-guide-actions">
          <button className="btn primary" type="button" onClick={cartProducts.retry}>
            Thử lại
          </button>
          <Link className="btn secondary-btn" to="/cart">QUAY LẠI GIỎ HÀNG</Link>
        </div>
      </main>
    );
  }

  const hasUnavailable = cartDetails(cart.items, products).some(
    (line) => line.unavailable,
  );
  if (hasUnavailable) {
    return (
      <main className="cart-guide-unavailable">
        <Icon>inventory_2</Icon>
        <h1>Phân loại trong giỏ không còn khả dụng</h1>
        <p>
          Một phân loại đã bị xóa hoặc tạm ngưng sau khi chốt giỏ. Vui lòng
          quay lại giỏ hàng, xóa dòng này và chốt lại trước khi gửi cho shop.
        </p>
        <Link className="btn primary" to="/cart">QUAY LẠI GIỎ HÀNG</Link>
      </main>
    );
  }

  const currentFingerprint = cartShareFingerprint(cart.items);
  const stale = clickGuardStale || prepared.fingerprint !== currentFingerprint;
  if (stale) {
    return (
      <main className="cart-guide-unavailable">
        <Icon>sync_problem</Icon>
        <h1>Giỏ hàng đã thay đổi</h1>
        <p>
          Giỏ hàng hiện tại không còn giống với giỏ hàng đã chốt trước đó.
          Vui lòng quay lại giỏ hàng và chốt lại trước khi gửi cho shop.
        </p>
        <Link className="btn primary" to="/cart">QUAY LẠI GIỎ HÀNG</Link>
      </main>
    );
  }

  const activateAndOpenMessenger = async (acceptCurrentPrices = false) => {
    if (activationBusyRef.current || activationBusy || !prepared) return;
    setActivationError("");
    setActivationIssue(null);
    const oldPublicCode = prepared.cartRequest.code;
    // Đọc lại localStorage tại thời điểm click để chặn thay đổi từ tab khác.
    const latestItems = parseStoredCart(window.localStorage.getItem(cartStorageKey));
    const allowed = runWithCurrentPreparedCartShare(prepared, latestItems,
      () => undefined,
      () => !cartDetails(latestItems, products).some((line) => line.unavailable),
    );
    if (!allowed) {
      setClickGuardStale(true);
      return;
    }
    // Ref khóa đồng bộ cả click kép trước khi React kịp render lại nút disabled.
    activationBusyRef.current = true;
    setActivationBusy(true);
    try {
      const submissionToken =
        prepared.submissionToken ?? getCartShareSubmissionToken(prepared.fingerprint);
      const result = await activateCartShareWithRecovery({
        fingerprint: prepared.fingerprint,
        submissionToken,
        acceptCurrentPrices,
        items: latestItems.map((item) =>
          cartRequestItemFromLine(item, products),
        ),
        onRecoveryStarted: () => {
          setPrepared(null);
          setCopyStatus("FAILED");
          setCopyFeedback("");
        },
        onRecoveredPrepare: (response, freshSubmissionToken) => {
          const recovered = buildPreparedCartShare(
            cartShareFingerprint(latestItems),
            freshSubmissionToken,
            response,
          );
          setPrepared(recovered);
          setCopyStatus("FAILED");
          setCopyFeedback("");
          writePreparedCartShare(recovered);
        },
      });
      if (result.recovered) {
        console.info(
          JSON.stringify({
            event: "cancelled_checkout_recovered",
            oldPublicCode,
            newPublicCode: result.response.cartRequest.code,
          }),
        );
      }
      const next = buildPreparedCartShare(
        cartShareFingerprint(latestItems),
        result.submissionToken,
        result.response,
      );
      setPrepared(next);
      writePreparedCartShare(next);
      const copied = await copyCartText(next.share.copyText);
      const copyState = copied ? "COPIED" : "FAILED";
      setCopyStatus(copyState);
      writePreparedCartShare({ ...next, clipboardStatus: copyState });
      if (!copied) {
        setActivationError("Chưa thể sao chép tự động. Hãy sao chép nội dung bên dưới trước khi mở Messenger.");
        window.setTimeout(() => {
          manualTextRef.current?.focus();
          manualTextRef.current?.select();
        });
        return;
      }
      // Kiểm tra fingerprint lần cuối ngay trước các side effect analytics/navigation.
      const latestBeforeNavigation = parseStoredCart(
        window.localStorage.getItem(cartStorageKey),
      );
      const allowed = runWithCurrentPreparedCartShare(
        next,
        latestBeforeNavigation,
        () => {
          recordSellerMessengerOpened(next.cartRequest.code);
          console.info(
            JSON.stringify({
              event: "checkout_messenger_click",
              publicCode: next.cartRequest.code,
            }),
          );
          const messengerUrl = next.seller.messengerUrl || prepared.seller.messengerUrl;
          window.location.assign(messengerUrl);
        },
        () => !cartDetails(latestBeforeNavigation, products).some((line) => line.unavailable),
      );
      if (!allowed) setClickGuardStale(true);
    } catch (caught) {
      if (caught instanceof CartShareApiError) {
        setActivationIssue(caught.issue);
        setActivationError(
          cartShareErrorMessage(caught, "Chưa thể giữ hàng trước khi mở Messenger."),
        );
      } else {
        setActivationError(
          cartShareErrorMessage(
            caught,
            "Chưa thể giữ hàng trước khi mở Messenger.",
          ),
        );
      }
    } finally {
      activationBusyRef.current = false;
      setActivationBusy(false);
    }
  };
  const copied = copyStatus === "COPIED";
  const reservationMinutes =
    prepared.cartRequest.reservationDurationMinutes ??
    checkoutConfig?.reservationMinutes ??
    DEFAULT_CHECKOUT_RESERVATION_MINUTES;
  return (
    <main className="cart-guide-page">
      <header className="cart-guide-mobile-header">
        <button type="button" onClick={() => navigate(-1)} aria-label="Quay lại giỏ hàng">
          <Icon>arrow_back</Icon>
        </button>
        <span>Gửi giỏ hàng cho shop</span>
      </header>
      <CartProgressBar currentStep={3} />
      <div className="cart-guide-layout">
        <section className="cart-guide-instructions">
          <div className={`cart-guide-check ${copied ? "copied" : "failed"}`}>
            <Icon>{copied ? "check" : "content_paste_off"}</Icon>
          </div>
          <div className="cart-guide-heading">
            <h1>{copied ? "Giỏ hàng đã được sao chép" : "Chưa thể tự động sao chép giỏ hàng"}</h1>
            <p>
              {copied ? "Chỉ còn 2 bước để gửi đơn cho " : "Hãy sao chép lại giỏ hàng trước khi mở Messenger của "}
              <strong>{prepared.seller.displayName}</strong>
            </p>
            {prepared.cartRequest.checkoutState === "WAITING_SELLER_CONFIRM" ? (
              <p className="reservation-active-note">
                Đã giữ hàng trong {formatReservationDuration(reservationMinutes)}; hạn xác nhận: {prepared.cartRequest.reservationExpiresAt ? new Date(prepared.cartRequest.reservationExpiresAt).toLocaleString("vi-VN") : "đang cập nhật"}.
              </p>
            ) : (
              <p className="reservation-pending-note">
                Sản phẩm và ưu đãi chưa được giữ ở bước này. Sau khi bạn bấm gửi, hệ thống sẽ giữ tối đa {formatReservationDuration(reservationMinutes)} để shop xác nhận.
              </p>
            )}
            <span className="cart-guide-mnemonic">Mở → Dán → Gửi</span>
          </div>
          <div className="cart-guide-steps">
            <article>
              <span>1</span>
              <div>
                <h2>Mở Messenger</h2>
                <p>Nhấn nút Nhắn shop bên dưới để mở cuộc trò chuyện với {prepared.seller.displayName}.</p>
              </div>
            </article>
            <article>
              <span>2</span>
              <div>
                <h2>Dán giỏ hàng và gửi</h2>
                <p>Trong Messenger, nhấn giữ ô nhập tin nhắn → chọn <b>Dán</b> → nhấn <b>Gửi</b>.</p>
              </div>
            </article>
          </div>
          {!copied && (
            <label className="cart-guide-manual-copy">
              <span>Nếu trình duyệt vẫn chặn sao chép, nhấn giữ nội dung bên dưới và chọn Sao chép.</span>
              <textarea ref={manualTextRef} readOnly value={prepared.share.copyText} aria-label="Nội dung giỏ hàng để sao chép thủ công" />
            </label>
          )}
          <GuideActions
            copied={copied}
            feedback={copyFeedback}
            onCopy={() => void copyAgain()}
            onMessenger={() => void activateAndOpenMessenger()}
            onConfirmChanges={() => void activateAndOpenMessenger(true)}
            busy={activationBusy}
            error={activationError}
            issue={activationIssue}
            products={products}
            reservationMinutes={reservationMinutes}
          />
        </section>
        <MessengerGuideIllustration seller={prepared.seller} />
      </div>
      <div className="cart-guide-mobile-actions">
        <GuideActions
          copied={copied}
          feedback={copyFeedback}
          onCopy={() => void copyAgain()}
          onMessenger={() => void activateAndOpenMessenger()}
          onConfirmChanges={() => void activateAndOpenMessenger(true)}
          busy={activationBusy}
          error={activationError}
          issue={activationIssue}
          products={products}
          reservationMinutes={reservationMinutes}
        />
      </div>
    </main>
  );
}

function GuideActions({
  copied,
  feedback,
  onCopy,
  onMessenger,
  onConfirmChanges,
  busy,
  error,
  issue,
  products,
  reservationMinutes,
}: {
  copied: boolean;
  feedback: string;
  onCopy: () => void;
  onMessenger: () => void;
  onConfirmChanges: () => void;
  busy: boolean;
  error: string;
  issue: ActivationIssue | null;
  products: Product[];
  reservationMinutes: number;
}) {
  const changedPrices =
    issue?.items?.map((change) => ({
      ...change,
      productName:
        findVariantInProducts(products, change.variantId)?.product.name ?? change.variantId,
    })) ?? [];
  const unavailableVariants =
    issue?.variantIds?.map(
      (variantId) => findVariantInProducts(products, variantId)?.product.name ?? variantId,
    ) ?? [];
  const hasActivationChange =
    issue?.code === "PRICE_CHANGED" || issue?.code === "PROMOTION_CHANGED";
  return (
    <div className="cart-guide-actions">
      <span>Mở Messenger → Dán → Gửi</span>
      <button type="button" className="btn primary" disabled={busy} onClick={onMessenger}>
        <Icon>chat_bubble</Icon> {busy ? "ĐANG GIỮ HÀNG..." : `Gửi ngay để giữ hàng & ưu đãi ${formatReservationDuration(reservationMinutes)}`}
      </button>
      {error && <p className="form-error" role="alert">{error}</p>}
      {hasActivationChange && (
        <div className="activation-change-card" role="alert">
          <b>Giỏ hàng vừa có thay đổi</b>
          {changedPrices.map((change) => (
            <p key={change.variantId}>
              <span>{change.productName}</span>
              <span>{formatVnd(change.displayedPrice)} → {formatVnd(change.currentPrice)}</span>
            </p>
          ))}
          {issue?.discountTotalVnd !== undefined && issue.discountTotalVnd > 0 && (
            <p>
              <span>Khuyến mãi hiện tại</span>
              <span>-{formatVnd(issue.discountTotalVnd)}</span>
            </p>
          )}
          {issue?.shippingStatus === "STANDARD" && (issue.shippingFeeVnd ?? 0) > 0 && (
            <p>
              <span>Phí vận chuyển hiện tại</span>
              <span>+{formatVnd(issue.shippingFeeVnd ?? 0)}</span>
            </p>
          )}
          {issue?.freeShipping && (
            <p>
              <span>Ưu đãi hiện tại</span>
              <span>{FREE_SHIPPING_LABEL}</span>
            </p>
          )}
          {issue?.finalTotalVnd !== undefined && (
            <p>
              <span>Tổng hiện tại</span>
              <b>{formatVnd(issue.finalTotalVnd)}</b>
            </p>
          )}
          {issue?.gifts?.length ? (
            <p>
              <span>Quà tặng hiện tại</span>
              <span>{issue.gifts.map((gift) => `${gift.productName ?? "Quà tặng"} × ${gift.quantity}`).join(", ")}</span>
            </p>
          ) : null}
          <button type="button" className="btn secondary-btn" disabled={busy} onClick={onConfirmChanges}>
            XÁC NHẬN THAY ĐỔI &amp; GIỮ HÀNG
          </button>
        </div>
      )}
      {issue?.code === "INSUFFICIENT_STOCK" && unavailableVariants.length > 0 && (
        <div className="activation-change-card" role="alert">
          <b>Một số sản phẩm vừa hết hàng hoặc không còn đủ số lượng</b>
          <p>{unavailableVariants.join(", ")}</p>
          <span>Vui lòng quay lại giỏ hàng để giảm số lượng hoặc xóa sản phẩm trước khi gửi.</span>
        </div>
      )}
      <p className={copied ? "copy-ready" : "copy-warning"} role="status">
        <Icon>{copied ? "check_circle" : "error"}</Icon>
        {copied ? "Giỏ hàng đã được sao chép sẵn" : "Giỏ hàng chưa được sao chép"}
      </p>
      <button type="button" className="cart-guide-copy-again" onClick={onCopy}>
        {feedback || "Sao chép lại giỏ hàng"}
      </button>
    </div>
  );
}

function MessengerGuideIllustration({ seller }: { seller: SellerContact }) {
  return (
    <section className="messenger-guide" aria-label="Minh họa cách dán và gửi giỏ hàng trong Messenger">
      <h2>Hướng dẫn nhanh: Nhấn giữ → Dán → Gửi</h2>
      <div
        className="messenger-mockup"
        data-animation="finger-touch-long-press-paste-send"
      >
        <header>
          {seller.avatarUrl ? <img src={seller.avatarUrl} alt="" /> : <span><Icon>storefront</Icon></span>}
          <p><b>{seller.displayName}</b><small>● Đang hoạt động</small></p>
        </header>
        <div className="messenger-chat">
          <p>🛒 Chi tiết giỏ hàng của bạn...</p>
        </div>
        <div className="messenger-paste-tip" data-animation-step="paste-menu">
          Dán <Icon>content_paste</Icon>
        </div>
        <span
          className="messenger-paste-ping"
          data-animation-step="paste-ping"
          aria-hidden="true"
        />
        <div className="messenger-input" data-animation-step="input">
          <span className="messenger-input-action" aria-hidden="true"><Icon>add_circle</Icon></span>
          <span className="messenger-input-copy messenger-input-copy-placeholder">Nhắn tin...</span>
          <span className="messenger-input-copy messenger-input-copy-populated">[Đơn hàng]...</span>
          <span
            className="messenger-finger"
            data-animation-step="finger-touch-long-press"
            aria-hidden="true"
          >
            <svg className="messenger-finger-icon" fill="currentColor" viewBox="0 0 24 24">
              <path d="M9 11.24V7.5C9 6.12 10.12 5 11.5 5S14 6.12 14 7.5v3.74c1.21-.81 2-2.18 2-3.74C16 5.01 13.99 3 11.5 3S7 5.01 7 7.5c0 1.56.79 2.93 2 3.74zm9.84 4.63l-4.54-2.26c-.17-.07-.35-.11-.54-.11H13v-6c0-.83-.67-1.5-1.5-1.5S10 6.67 10 7.5v10.74l-3.43-.72c-.08-.01-.15-.03-.24-.03-.31 0-.59.13-.79.33l-.79.8 4.94 4.94c.27.27.65.44 1.06.44h6.79c.75 0 1.33-.55 1.44-1.28l.75-5.27c.01-.07.02-.14.02-.2 0-.62-.38-1.16-.91-1.38z" />
            </svg>
          </span>
          <span className="messenger-touch-pulse" data-animation-step="touch-pulse" aria-hidden="true" />
          <span className="messenger-send" data-animation-step="send" aria-hidden="true"><Icon>send</Icon></span>
        </div>
      </div>
      <p className="messenger-caption"><Icon>touch_app</Icon> Nhấn giữ khung chat để dán</p>
    </section>
  );
}

export function SuccessPage() {
  const { displayName } = useStoreSettings();
  const code = decodeURIComponent(
    useLocation().pathname.split("/").filter(Boolean).at(-1) ??
      "GH-260825-X7K2",
  );
  const [data, setData] = useState({
    code,
    itemLineCount: 3,
    totalQuantity: 4,
    subtotalVnd: 367000,
    promotionDiscountVnd: 0,
    shippingFeeVnd: 0,
    shippingStatus: "STANDARD" as const,
    hasRealizedPromotion: false,
    finalTotalVnd: 367000,
    freeShipping: false,
    createdAt: "2026-08-25T15:12:00+07:00",
    contactChannel: "LEGACY",
  });
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const raw = window.sessionStorage.getItem("babyjoy.lastSubmittedCart.v1");
    if (raw) {
      try {
        setData(JSON.parse(raw) as typeof data);
      } catch {
        /* Dữ liệu demo được giữ nếu session không hợp lệ. */
      }
    }
  }, []);
  const copy = async () => {
    await navigator.clipboard.writeText(data.code);
    setCopied(true);
  };
  return (
    <PublicShell hideMobileNav>
      <section className="success-page">
        <article className="success-card">
          <div className="success-icon">
            <Icon>check</Icon>
          </div>
          <h1>
            {data.contactChannel === "MESSENGER"
              ? "Giỏ hàng đã được gửi qua Messenger"
              : "Đã gửi giỏ hàng"}
          </h1>
          <p>
            {data.contactChannel === "MESSENGER"
              ? `${displayName} đã gửi chi tiết giỏ hàng vào cuộc trò chuyện Messenger của bạn. Shop sẽ tư vấn và xác nhận hàng ngay tại đó.`
              : "Người bán sẽ liên hệ với bạn để xác nhận tình trạng sản phẩm, phí giao hàng và phương thức thanh toán."}
          </p>
          <div className="success-data">
            <div className="cart-code">
              <span>MÃ GIỎ HÀNG CỦA BẠN</span>
              <button onClick={copy}>
                <b>{data.code}</b>
                <Icon>{copied ? "check" : "content_copy"}</Icon>
              </button>
            </div>
            <div className="request-meta">
              <div>
                <span>Thời gian gửi</span>
                <b>25/08/2026 • 15:12</b>
              </div>
              <div>
                <span>Số lượng</span>
                <b>
                  {data.itemLineCount} mặt hàng, Tổng số lượng:{" "}
                  {data.totalQuantity}
                </b>
              </div>
              <div className="meta-total">
                <span>Tạm tính</span>
                <Price value={data.subtotalVnd} />
              </div>
              {data.shippingStatus === "STANDARD" && (data.shippingFeeVnd ?? 0) > 0 && (
                <div className="meta-promotion">
                  <span>Phí vận chuyển</span>
                  <b>+{formatVnd(data.shippingFeeVnd ?? 0)}</b>
                </div>
              )}
              {data.promotionDiscountVnd > 0 && (
                <div className="meta-promotion">
                  <span>Khuyến mãi</span>
                  <b>-{formatVnd(data.promotionDiscountVnd)}</b>
                </div>
              )}
              {data.freeShipping && (
                <div className="meta-promotion">
                  <span>Ưu đãi vận chuyển</span>
                  <b>{FREE_SHIPPING_LABEL}</b>
                </div>
              )}
              {data.finalTotalVnd !== undefined && (
                <div className="meta-total">
                  <span>Tổng</span>
                  <Price value={data.finalTotalVnd} />
                </div>
              )}
            </div>
          </div>
          <p className="mobile-success-note">
            <Icon>info</Icon>Người bán sẽ liên hệ với bạn để xác nhận tình trạng
            sản phẩm, phí giao hàng và phương thức thanh toán.
          </p>
          <div className="success-actions">
            <Link className="btn secondary-btn" to="/cart">
              <Icon>receipt_long</Icon> XEM LẠI GIỎ HÀNG
            </Link>
            <Link className="btn primary" to="/shop">
              <Icon>shopping_bag</Icon> TIẾP TỤC XEM SẢN PHẨM
            </Link>
          </div>
        </article>
      </section>
    </PublicShell>
  );
}
