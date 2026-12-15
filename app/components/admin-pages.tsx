import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import {
  formatVnd,
  getDisplayVariant,
  getVariantStatus,
  type Brand,
  type Category,
  type Product,
  type ProductImageRecord,
} from "../lib/catalog";
import { getAdminProductStockOnHand } from "../lib/admin-product-stock";
import {
  DEFAULT_CHECKOUT_RESERVATION_MINUTES,
  MAX_CHECKOUT_RESERVATION_MINUTES,
  MIN_CHECKOUT_RESERVATION_MINUTES,
  formatReservationDuration,
} from "../../shared/reservation";
import { FREE_SHIPPING_LABEL } from "../../shared/promotions";
import { mapApiProduct } from "../lib/catalog-context";
import {
  createDraftVariant,
  mapVariantValidationIssue,
  toEditableVariant,
  validateEditableVariants,
  type EditableVariant,
  type VariantField,
  type VariantFieldErrors,
} from "../lib/product-variants";
import {
  getProductEditPath,
  ProductEditorSaveController,
  type ProductEditorSavePayload,
} from "../lib/product-editor-save";
import {
  AdminShell,
  Icon,
  Price,
  StatusBadge,
  Tag,
  useAdminCronHealth,
} from "./ui";
import { ProductImage } from "./product-image";
import {
  getPaginationItems,
  type PaginatedResponse,
  type PaginationMeta,
} from "../../shared/pagination";
import {
  formatProductImageBytes,
  optimizeAndUploadProductImage,
  processProductImageFilesSequentially,
  validateProductImageFiles,
} from "../lib/image-upload";
import {
  legacyDescriptionToDocument,
  type ProductDescriptionAsset,
  type ProductDescriptionDocument,
} from "../../shared/product-description";
import type { CatalogTagGroup } from "../../shared/tag-groups";
import { ProductDescriptionEditor } from "./lazy-product-description-editor";
import {
  CART_CHECKOUT_STATE_LABELS,
  CART_REQUEST_CHANNEL_LABELS,
  CART_REQUEST_SORT_OPTIONS,
  CART_REQUEST_STATUS_LABELS,
  MESSENGER_DELIVERY_STATUS_LABELS,
  buildAdminCartRequestApiUrl,
  buildAdminCartRequestUrl,
  emptyAdminCartRequestAdvancedFilters,
  formatAdminCartRequestFilterNumber,
  getAdminCartRequestDateRange,
  getAdminCartRequestFilterChips,
  parseAdminCartRequestFilterNumber,
  parseAdminCartRequestUrl,
  removeAdminCartRequestFilter,
  type AdminCartRequestAdvancedFilters,
  type AdminCartRequestDatePreset,
  type AdminCartRequestRow,
  type AdminCartRequestUrlState,
} from "../lib/admin-cart-requests";
import {
  CART_CHECKOUT_STATES,
  CART_REQUEST_CHANNELS,
  CART_REQUEST_STATUSES,
  MESSENGER_DELIVERY_STATUSES,
  type CartCheckoutState,
  type CartRequestChannel,
  type CartRequestStatus,
  type MessengerDeliveryStatus,
} from "../../shared/cart-requests";
import {
  type CronHealthData,
} from "../../shared/cron-health";
import {
  CRON_HEALTH_LABELS,
  formatCronHealthTimestamp,
} from "../lib/cron-health-ui";
import {
  getAdminStoreSettings,
  saveAdminStoreSettings,
} from "../lib/store-settings";
import {
  DEFAULT_STORE_SETTINGS,
  type StoreSettings,
} from "../../shared/store-settings";

type AdminProductStatus = "ALL" | "AVAILABLE" | "OUT_OF_STOCK" | "HIDDEN";
type AdminProductType = "ALL" | "STANDARD" | "COMBO";
type AdminProductRow = Parameters<typeof mapApiProduct>[0] & { status?: string };
type AdminProduct = Product & { adminStatus: string };
type VariantErrors = Record<string, VariantFieldErrors>;
type AdminProductsResponse = Partial<PaginatedResponse<AdminProductRow>>;

function formatReservationRemaining(expiresAt: string | null | undefined, now = Date.now()) {
  if (!expiresAt) return "Chưa bắt đầu giữ hàng";
  const expires = Date.parse(expiresAt);
  if (!Number.isFinite(expires)) return "Không xác định thời hạn";
  const remainingMs = expires - now;
  if (remainingMs <= 0) return "Đã hết hạn";
  return `Còn ${formatReservationDuration(Math.max(1, Math.ceil(remainingMs / 60000)))}`;
}

export function mapAdminProductRow(row: AdminProductRow): AdminProduct {
  const product = mapApiProduct(row);
  const adminStatus =
    row.status ??
    (product.variants.some((variant) => getVariantStatus(variant) === "SELLING")
      ? "AVAILABLE"
      : "OUT_OF_STOCK");
  return { ...product, adminStatus };
}

export function buildAdminProductsUrl(
  page: number,
  query: string,
  status: AdminProductStatus = "ALL",
  productType: AdminProductType = "ALL",
) {
  const params = new URLSearchParams({ limit: "24", page: String(Math.max(1, page)) });
  if (query.trim()) params.set("q", query.trim());
  if (status !== "ALL") params.set("status", status);
  if (productType !== "ALL") params.set("productType", productType);
  return `/api/admin/products?${params.toString()}`;
}

export function adminProductMatchesStatus(
  product: AdminProduct,
  filter: AdminProductStatus,
) {
  return filter === "ALL" || product.adminStatus === filter;
}

const ADMIN_PRODUCTS_CACHE_TTL_MS = 20_000;
const adminProductsCache = new Map<
  string,
  { products: AdminProduct[]; pagination: PaginationMeta; fetchedAt: number }
>();

export function invalidateAdminProductsCache() {
  adminProductsCache.clear();
}

export function AdminProductsPage({
  initialCategories,
  initialListing,
}: {
  initialCategories?: Category[];
  initialListing?: { products: AdminProduct[]; pagination: PaginationMeta } | null;
} = {}) {
  const defaultProductUrl = buildAdminProductsUrl(1, "", "ALL", "ALL");
  const [categories, setCategories] = useState<Category[]>(initialCategories ?? []);
  const [products, setProducts] = useState<AdminProduct[]>(() => {
    if (initialListing) return initialListing.products;
    const cached = adminProductsCache.get(defaultProductUrl);
    if (cached && Date.now() - cached.fetchedAt < ADMIN_PRODUCTS_CACHE_TTL_MS) {
      return cached.products;
    }
    return [];
  });
  const [statusFilter, setStatusFilter] = useState<AdminProductStatus>("ALL");
  const [productTypeFilter, setProductTypeFilter] = useState<AdminProductType>("ALL");
  const [queryInput, setQueryInput] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [pagination, setPagination] = useState<PaginationMeta | null>(() => {
    if (initialListing) return initialListing.pagination;
    const cached = adminProductsCache.get(defaultProductUrl);
    if (cached && Date.now() - cached.fetchedAt < ADMIN_PRODUCTS_CACHE_TTL_MS) {
      return cached.pagination;
    }
    return null;
  });
  const [loading, setLoading] = useState(() => !initialListing && products.length === 0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const hasSsrListingRef = useRef(Boolean(initialListing));
  const hasLoadedOnceRef = useRef(Boolean(initialListing) || products.length > 0);

  useEffect(() => {
    if (queryInput === "") {
      setQuery("");
      return;
    }
    const timer = setTimeout(() => {
      setQuery(queryInput);
    }, 250);
    return () => clearTimeout(timer);
  }, [queryInput]);

  useEffect(() => {
    if (initialCategories !== undefined) return;
    let cancelled = false;
    void fetch("/api/admin/categories", {
      headers: { accept: "application/json" },
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("ADMIN_CATEGORIES_LOAD_FAILED");
        return response.json() as Promise<{ data?: Category[] }>;
      })
      .then((body) => {
        if (!cancelled)
          setCategories(
            (body.data ?? []).map((category) => ({
              ...category,
              isActive: Boolean(category.isActive),
            })),
          );
      })
      .catch(() => {
        if (!cancelled) setCategories([]);
      });
    return () => {
      cancelled = true;
    };
  }, [initialCategories]);

  useEffect(() => {
    const productUrl = productTypeFilter === "ALL"
      ? buildAdminProductsUrl(page, query, statusFilter)
      : buildAdminProductsUrl(page, query, statusFilter, productTypeFilter);

    if (hasSsrListingRef.current && productUrl === defaultProductUrl && initialListing) {
      adminProductsCache.set(productUrl, {
        products: initialListing.products,
        pagination: initialListing.pagination,
        fetchedAt: Date.now(),
      });
      hasSsrListingRef.current = false;
      hasLoadedOnceRef.current = true;
      setLoading(false);
      setIsRefreshing(false);
      return;
    }

    const cached = adminProductsCache.get(productUrl);
    if (cached && Date.now() - cached.fetchedAt < ADMIN_PRODUCTS_CACHE_TTL_MS) {
      hasLoadedOnceRef.current = true;
      setProducts(cached.products);
      setPagination(cached.pagination);
      setLoadError("");
      setLoading(false);
      setIsRefreshing(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setLoadError("");
    if (!hasLoadedOnceRef.current) {
      setLoading(true);
    } else {
      setIsRefreshing(true);
    }
    void fetch(productUrl, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("ADMIN_PRODUCTS_LOAD_FAILED");
        return response.json() as Promise<AdminProductsResponse>;
      })
      .then((body) => {
        if (cancelled) return;
        const rows = Array.isArray(body.data) ? body.data : [];
        if (!body.pagination) throw new Error("ADMIN_PRODUCTS_INVALID_RESPONSE");
        const mapped = rows.map(mapAdminProductRow);
        hasLoadedOnceRef.current = true;
        adminProductsCache.set(productUrl, {
          products: mapped,
          pagination: body.pagination,
          fetchedAt: Date.now(),
        });
        setProducts(mapped);
        setPagination(body.pagination);
        if (body.pagination.page !== page) setPage(body.pagination.page);
      })
      .catch((error) => {
        if (cancelled || controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
          return;
        }
        if (!hasLoadedOnceRef.current) {
          setProducts([]);
          setPagination(null);
        }
        setLoadError("Không tải được danh sách sản phẩm từ D1.");
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
          setIsRefreshing(false);
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [page, query, statusFilter, productTypeFilter, defaultProductUrl, initialListing]);
  const statusTabs: Array<[AdminProductStatus, string]> = [
    ["ALL", "Tất cả"],
    ["AVAILABLE", "Đang bán"],
    ["OUT_OF_STOCK", "Hết hàng"],
    ["HIDDEN", "Đã ẩn"],
  ];
  return (
    <AdminShell title="Sản Phẩm">
      <div className="admin-page-heading">
        <div>
          <h1>Sản phẩm</h1>
          <p>Quản lý thực đơn ăn dặm cho bé</p>
        </div>
        <div className="admin-heading-actions">
          <Link className="btn secondary-btn" to="/admin/combos/new">
            <Icon>tune</Icon> TẠO COMBO
          </Link>
          <Link className="btn primary" to="/admin/products/new">
            <Icon>add</Icon> THÊM SẢN PHẨM
          </Link>
        </div>
      </div>
      <section className="admin-table-card admin-products-table-card">
        <div className="admin-table-tools">
          <div className="admin-tabs">
            {statusTabs.map(([value, label]) => (
              <button
                key={value}
                className={statusFilter === value ? "active" : ""}
                onClick={() => {
                  setPage(1);
                  setStatusFilter(value);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="admin-tabs" aria-label="Lọc loại sản phẩm">
            {([
              ["ALL", "Tất cả loại"],
              ["STANDARD", "Sản phẩm thường"],
              ["COMBO", "Combo"],
            ] as Array<[AdminProductType, string]>).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={productTypeFilter === value ? "active" : ""}
                aria-pressed={productTypeFilter === value}
                onClick={() => {
                  setPage(1);
                  setProductTypeFilter(value);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <label className="admin-search">
            <Icon>search</Icon>
            <input
              value={queryInput}
              onChange={(event) => {
                setQueryInput(event.target.value);
                setPage(1);
              }}
              placeholder="Tìm kiếm sản phẩm..."
            />
          </label>
        </div>
        <div className="table-scroll" style={isRefreshing ? { opacity: 0.65 } : undefined}>
          <table className="admin-products-table">
            <thead>
              <tr>
                <th>Ảnh</th>
                <th>Sản phẩm</th>
                <th>Danh mục</th>
                <th>Phân loại</th>
                <th className="admin-stock-header">Tồn kho</th>
                <th>Giá</th>
                <th>Trạng thái</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {products.length
                ? products.map((product) => {
                    const variant = getDisplayVariant(product);
                    const isCombo = product.productType === "COMBO";
                    const stockOnHand = getAdminProductStockOnHand(product);
                    return (
                      <tr key={product.id}>
                        <td>
                          <ProductImage
                            product={product}
                            className="table-thumb"
                            variant="thumb"
                            width={50}
                            height={50}
                            loading="lazy"
                            decoding="async"
                            alt=""
                          />
                        </td>
                        <td>
                          <b>{product.name}</b>
                          <small>
                            {isCombo ? "Combo" : (variant?.name ?? "Chưa có phân loại")}, {product.shortDescription}
                          </small>
                        </td>
                        <td>
                          <Tag tone="neutral">
                            {(product.categories ?? [product.category])
                              .map((slug) => categories.find((item) => item.slug === slug)?.name)
                              .filter(Boolean)
                              .join(", ") || "Chưa phân loại"}
                          </Tag>
                        </td>
                        <td>{isCombo ? <Tag tone="secondary">COMBO</Tag> : `${product.variants.length} vị`}</td>
                        <td
                          className="admin-stock-cell"
                          title={stockOnHand === null ? "Không theo dõi tồn kho" : undefined}
                          aria-label={stockOnHand === null ? "Không theo dõi tồn kho" : undefined}
                        >
                          {stockOnHand === null ? "—" : stockOnHand.toLocaleString("vi-VN")}
                        </td>
                        <td>
                          <Price value={isCombo ? (product.basePriceVnd ?? 0) : (variant?.priceVnd ?? 0)} />
                        </td>
                        <td>
                          <StatusBadge status={product.adminStatus} />
                        </td>
                        <td>
                          <div className="row-actions">
                            <Link
                              to={isCombo ? `/admin/combos/${product.id}/edit` : `/admin/products/${product.id}/edit`}
                              aria-label="Sửa"
                            >
                              <Icon>edit</Icon>
                            </Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                : !loading && !loadError && (
                    <tr>
                      <td colSpan={8}>
                        <div className="empty-state">
                          <Icon>inventory_2</Icon>
                          <h2>
                            {pagination?.totalItems
                              ? "Không có sản phẩm phù hợp"
                              : "Chưa có sản phẩm"}
                          </h2>
                          <p>
                            {pagination?.totalItems
                              ? "Hãy đổi bộ lọc hoặc từ khóa tìm kiếm."
                              : "Thêm sản phẩm thật đầu tiên cho catalog BabyJoy."}
                          </p>
                        </div>
                      </td>
                    </tr>
                  )}
            </tbody>
          </table>
        </div>
        {loading ? (
          <p className="table-footer">Đang tải danh sách sản phẩm…</p>
        ) : loadError ? (
          <p className="table-footer">{loadError}</p>
        ) : (
          <TableFooter
            pagination={pagination}
            onPageChange={setPage}
          />
        )}
      </section>
    </AdminShell>
  );
}

function TableFooter({
  pagination,
  onPageChange,
  text,
  itemLabel = "sản phẩm",
  emptyText,
}: {
  pagination?: PaginationMeta | null;
  onPageChange?: (page: number) => void;
  text?: string;
  itemLabel?: string;
  emptyText?: string;
}) {
  const page = pagination?.page ?? 1;
  const totalItems = pagination?.totalItems ?? 0;
  const totalPages = pagination?.totalPages ?? 0;
  const start = totalItems === 0 ? 0 : (page - 1) * (pagination?.limit ?? 24) + 1;
  const end = totalItems === 0 ? 0 : Math.min(page * (pagination?.limit ?? 24), totalItems);
  return (
    <div className="table-footer">
      <span>
        {text ?? (totalItems === 0
          ? emptyText ?? `0 ${itemLabel}`
          : `Hiển thị ${start}–${end} trên ${totalItems} ${itemLabel}`)}
      </span>
      {pagination && onPageChange && totalPages > 1 && (
        <div>
          <button
            type="button"
            disabled={!pagination.hasPrevious}
            onClick={() => onPageChange(page - 1)}
            aria-label="Trang trước"
          >
            ‹
          </button>
          {getPaginationItems(page, totalPages).map((item, index) =>
            item === "ellipsis" ? (
              <span key={`ellipsis-${index}`} aria-hidden="true">
                …
              </span>
            ) : (
              <button
                type="button"
                key={item}
                className={item === page ? "active" : ""}
                aria-current={item === page ? "page" : undefined}
                aria-label={`Trang ${item}`}
                onClick={() => onPageChange(item)}
              >
                {item}
              </button>
            ),
          )}
          <button
            type="button"
            disabled={!pagination.hasNext}
            onClick={() => onPageChange(page + 1)}
            aria-label="Trang sau"
          >
            ›
          </button>
        </div>
      )}
    </div>
  );
}

export function ProductEditorPage() {
  const segments = useLocation().pathname.split("/").filter(Boolean);
  const id = segments.at(-1) === "edit" ? segments.at(-2) : undefined;
  const navigate = useNavigate();
  const [classificationCategories, setClassificationCategories] =
    useState<Category[]>([]);
  const [brands, setBrands] = useState<Brand[]>([]);
  const [tagGroups, setTagGroups] = useState<CatalogTagGroup[]>([]);
  const [editing, setEditing] = useState<
    (Product & {
      categoryIds?: string[];
      sortOrder?: number;
      status?: string;
      brandId?: string | null;
    }) | null
  >(null);
  const [images, setImages] = useState<ProductImageRecord[]>([]);
  const [descriptionContent, setDescriptionContent] =
    useState<ProductDescriptionDocument>(() => legacyDescriptionToDocument(""));
  const [descriptionAssets, setDescriptionAssets] = useState<
    ProductDescriptionAsset[]
  >([]);
  const [descriptionUploadSessionId] = useState(() => crypto.randomUUID());
  const [variants, setVariants] = useState<EditableVariant[]>(() => [
    createDraftVariant(),
  ]);
  const [deletedVariantIds, setDeletedVariantIds] = useState<string[]>([]);
  const [variantErrors, setVariantErrors] = useState<VariantErrors>({});
  const [editingVariantClientId, setEditingVariantClientId] = useState<string | null>(
    () => variants[0]?.clientId ?? null,
  );
  const [uploadingVariantId, setUploadingVariantId] = useState<string | null>(null);
  const [featured, setFeatured] = useState(false);
  const [visible, setVisible] = useState(true);
  const [sortOrder, setSortOrder] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const saveControllerRef = useRef<ProductEditorSaveController | null>(null);
  const saveController =
    saveControllerRef.current ?? new ProductEditorSaveController(id);
  saveControllerRef.current = saveController;

  useEffect(() => {
    saveController.setProductId(id);
  }, [id, saveController]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!id) {
        const draft = createDraftVariant();
        setEditing(null);
        setVariants([draft]);
        setDeletedVariantIds([]);
        setVariantErrors({});
        setEditingVariantClientId(draft.clientId);
        setDescriptionContent(legacyDescriptionToDocument(""));
        setDescriptionAssets([]);
        setSortOrder(0);
      }
      const requests: Promise<Response>[] = [
        fetch("/api/admin/tag-groups"),
        fetch("/api/admin/categories"),
        fetch("/api/admin/brands"),
      ];
      if (id) requests.push(fetch(`/api/admin/products/${id}`));
      const [tagGroupsResponse, categoriesResponse, brandsResponse, productResponse] =
        await Promise.all(requests);
      if (cancelled) return;
      if (tagGroupsResponse.ok) {
        const body = (await tagGroupsResponse.json()) as {
          data?: CatalogTagGroup[];
        };
        setTagGroups(body.data ?? []);
      }
      if (categoriesResponse.ok) {
        const body = (await categoriesResponse.json()) as { data?: Category[] };
        setClassificationCategories(
          (body.data ?? []).map((category) => ({
            ...category,
            isActive: Boolean(category.isActive),
          })),
        );
      }
      if (brandsResponse.ok) {
        const body = (await brandsResponse.json()) as { data?: Brand[] };
        setBrands(
          (body.data ?? []).map((brand) => ({
            ...brand,
            isActive: Boolean(brand.isActive),
          })),
        );
      }
      if (id && productResponse?.ok) {
        const body = (await productResponse.json()) as { data: Product };
        const product = body.data as Product & {
          categoryIds?: string[];
          sortOrder?: number;
          status?: string;
          brandId?: string | null;
        };
        setEditing(product);
        setVariants(product.variants.map(toEditableVariant));
        setDeletedVariantIds([]);
        setVariantErrors({});
        setEditingVariantClientId(null);
        setImages(product.images ?? []);
        setDescriptionContent(
          product.descriptionContent ??
            legacyDescriptionToDocument(product.description),
        );
        setDescriptionAssets(product.descriptionAssets ?? []);
        setFeatured(Boolean(product.featured));
        setVisible(product.status !== "HIDDEN");
        setSortOrder(product.sortOrder ?? 0);
      } else if (id) {
        setMessage("Không tải được dữ liệu sản phẩm.");
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [id]);

  const uploadFiles = async (files: FileList | null, makePrimary: boolean) => {
    if (!files?.length) return;
    const selectedFiles = Array.from(files);
    setUploading(true);
    let uploadedCount = 0;
    try {
      validateProductImageFiles(selectedFiles);

      let prependNext = makePrimary;
      const optimizationSummaries: string[] = [];
      await processProductImageFilesSequentially(
        selectedFiles,
        async (file, index, total) => {
          const { response, optimized } =
            await optimizeAndUploadProductImage(file, {
              endpoint: "/api/admin/images",
              onPhase: (phase, result) => {
                if (phase === "optimizing") {
                  setMessage(
                    `Đang xử lý ảnh ${index + 1}/${total}: Đang tối ưu ảnh...`,
                  );
                  return;
                }
                setMessage(
                  `Đang xử lý ảnh ${index + 1}/${total}: Đã tối ưu ${formatProductImageBytes(result?.originalBytes ?? 0)} → ${formatProductImageBytes(result?.optimizedBytes ?? 0)}. Đang tải ảnh lên...`,
                );
              },
            });
          optimizationSummaries.push(
            `${formatProductImageBytes(optimized.originalBytes)} → ${formatProductImageBytes(optimized.optimizedBytes)} (${optimized.width}×${optimized.height})`,
          );
          const body = (await response.json()) as {
            key?: string;
            url?: string;
            error?: { message?: string };
          };
          if (!response.ok || !body.key || !body.url)
            throw new Error(body.error?.message ?? "Tải ảnh lên R2 thất bại.");
          const uploadedImage: ProductImageRecord = {
            r2Key: body.key,
            url: body.url,
            altText: editing?.name ?? "Ảnh sản phẩm BabyJoy",
            sortOrder: 0,
          };
          setImages((current) => {
            const next = prependNext
              ? [uploadedImage, ...current]
              : [...current, uploadedImage];
            return next.map((image, sortOrder) => ({ ...image, sortOrder }));
          });
          prependNext = false;
          uploadedCount += 1;
          setMessage(
            `Đang xử lý ảnh ${index + 1}/${total}: Đã tải ảnh lên`,
          );
        },
      );
      setMessage(
        `Đã tải ${uploadedCount} ảnh lên R2. ${optimizationSummaries.join("; ")} Hãy lưu sản phẩm để gắn ảnh.`,
      );
    } catch (caught) {
      const messageText =
        caught instanceof Error ? caught.message : "Tải ảnh thất bại.";
      setMessage(
        uploadedCount
          ? `Đã tải ${uploadedCount}/${selectedFiles.length} ảnh. ${messageText}`
          : messageText,
      );
    } finally {
      setUploading(false);
    }
  };

  const moveImage = (index: number, offset: number) => {
    setImages((current) => {
      const target = index + offset;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next.map((image, sortOrder) => ({ ...image, sortOrder }));
    });
  };

  const makePrimary = (index: number) => {
    setImages((current) => {
      const next = [...current];
      const [selected] = next.splice(index, 1);
      next.unshift(selected);
      return next.map((image, sortOrder) => ({ ...image, sortOrder }));
    });
  };

  const updateVariant = (
    clientId: string,
    field: VariantField,
    value: string | boolean,
  ) => {
    setVariants((current) =>
      current.map((variant) => {
        if (variant.clientId !== clientId) return variant;
        const next = { ...variant, [field]: value };
        if (field === "stockOnHand") {
          const parsed = Number(value);
          if (next.trackInventory && next.status !== "HIDDEN" && Number.isFinite(parsed) && parsed >= 0) {
            if (parsed === 0) next.status = "OUT_OF_STOCK";
            else if (parsed > 0 && next.status === "OUT_OF_STOCK") next.status = "SELLING";
          }
        } else if (field === "status") {
          if (
            value === "OUT_OF_STOCK" &&
            next.trackInventory &&
            !next.stockManagedByApp &&
            (next.reservedQuantity ?? 0) === 0
          ) {
            next.stockOnHand = "0";
          }
        } else if (field === "trackInventory" && value === true) {
          const parsed = Number(next.stockOnHand);
          if (next.status === "SELLING" && (!Number.isFinite(parsed) || parsed <= 0)) {
            next.status = "OUT_OF_STOCK";
          }
        }
        return next;
      }),
    );
    setVariantErrors((current) => {
      const row = current[clientId];
      if (!row || !row[field]) return current;
      const nextRow = { ...row };
      delete nextRow[field];
      const next = { ...current };
      if (Object.keys(nextRow).length) next[clientId] = nextRow;
      else delete next[clientId];
      return next;
    });
  };

  const updateVariantTag = (
    clientId: string,
    group: CatalogTagGroup,
    tagId: string,
    selected: boolean,
  ) => {
    setVariants((current) =>
      current.map((variant) => {
        if (variant.clientId !== clientId) return variant;
        const groupTagIds = new Set(group.tags.map((tag) => tag.id));
        if (group.assignmentMode === "SINGLE") {
          const nextTagIds = variant.tagIds.filter((id) => !groupTagIds.has(id));
          if (selected) nextTagIds.push(tagId);
          return { ...variant, tagIds: [...new Set(nextTagIds)] };
        }
        const nextTagIds = new Set(variant.tagIds);
        if (selected) nextTagIds.add(tagId);
        else nextTagIds.delete(tagId);
        return { ...variant, tagIds: [...nextTagIds] };
      }),
    );
  };

  const uploadVariantFiles = async (
    clientId: string,
    files: FileList | null,
  ) => {
    if (!files?.length || uploadingVariantId) return;
    const selectedFiles = Array.from(files);
    setUploadingVariantId(clientId);
    let uploadedCount = 0;
    try {
      validateProductImageFiles(selectedFiles);
      await processProductImageFilesSequentially(
        selectedFiles,
        async (file, index, total) => {
          const { response } = await optimizeAndUploadProductImage(file, {
            endpoint: "/api/admin/images",
            onPhase: (phase, optimized) => {
              if (phase === "optimizing") {
                setMessage(
                  `Đang tối ưu ảnh phân loại ${index + 1}/${total}...`,
                );
                return;
              }
              setMessage(
                `Đã tối ưu ${formatProductImageBytes(optimized?.originalBytes ?? 0)} → ${formatProductImageBytes(optimized?.optimizedBytes ?? 0)}. Đang tải ảnh phân loại ${index + 1}/${total}...`,
              );
            },
          });
          const body = (await response.json()) as {
            key?: string;
            url?: string;
            error?: { message?: string };
          };
          if (!response.ok || !body.key || !body.url)
            throw new Error(body.error?.message ?? "Tải ảnh lên R2 thất bại.");
          setVariants((current) =>
            current.map((variant) => {
              if (variant.clientId !== clientId) return variant;
              const nextImage = {
                r2Key: body.key!,
                url: body.url!,
                altText: variant.name || "Ảnh phân loại BabyJoy",
                sortOrder: variant.images.length,
                isPrimary: variant.images.length === 0,
                variantId: variant.id,
              };
              return { ...variant, images: [...variant.images, nextImage] };
            }),
          );
          uploadedCount += 1;
        },
      );
      setMessage(`Đã tải ${uploadedCount} ảnh phân loại. Hãy lưu sản phẩm để gắn ảnh.`);
    } catch (caught) {
      const messageText =
        caught instanceof Error ? caught.message : "Tải ảnh phân loại thất bại.";
      setMessage(
        uploadedCount
          ? `Đã tải ${uploadedCount}/${selectedFiles.length} ảnh phân loại. ${messageText}`
          : messageText,
      );
    } finally {
      setUploadingVariantId(null);
    }
  };

  const updateVariantImageOrder = (
    clientId: string,
    imageIndex: number,
    action: "primary" | "up" | "down" | "delete",
  ) => {
    setVariants((current) =>
      current.map((variant) => {
        if (variant.clientId !== clientId) return variant;
        let images = [...variant.images];
        if (action === "delete") images.splice(imageIndex, 1);
        if (action === "primary" && images[imageIndex]) {
          const [selected] = images.splice(imageIndex, 1);
          images.unshift(selected);
        }
        if (action === "up" && imageIndex > 0)
          [images[imageIndex - 1], images[imageIndex]] = [images[imageIndex], images[imageIndex - 1]];
        if (action === "down" && imageIndex < images.length - 1)
          [images[imageIndex], images[imageIndex + 1]] = [images[imageIndex + 1], images[imageIndex]];
        images = images.map((image, sortOrder) => ({
          ...image,
          sortOrder,
          isPrimary: sortOrder === 0,
        }));
        return { ...variant, images };
      }),
    );
  };

  const moveVariant = (clientId: string, offset: number) => {
    setVariants((current) => {
      const index = current.findIndex((variant) => variant.clientId === clientId);
      const target = index + offset;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const addVariant = () => {
    const draft = createDraftVariant();
    setVariants((current) => [...current, draft]);
    setEditingVariantClientId(draft.clientId);
  };

  const deleteVariant = (variant: EditableVariant) => {
    if (
      !window.confirm(
        `Bạn có chắc muốn xóa phân loại ${variant.name || "mới"}${variant.packageSize ? ` · ${variant.packageSize}` : ""}?${variant.id ? " Dữ liệu có lịch sử sẽ được lưu trữ an toàn." : ""}`,
      )
    ) return;
    setVariants((current) =>
      current.filter((item) => item.clientId !== variant.clientId),
    );
    setVariantErrors((current) => {
      if (!current[variant.clientId]) return current;
      const next = { ...current };
      delete next[variant.clientId];
      return next;
    });
    if (variant.id)
      setDeletedVariantIds((current) =>
        current.includes(variant.id!) ? current : [...current, variant.id!],
      );
  };

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const errors = validateEditableVariants(variants);
    if (!variants.length) {
      setMessage("Sản phẩm cần có ít nhất một phân loại.");
      setVariantErrors({});
      return;
    }
    if (Object.keys(errors).length) {
      setVariantErrors(errors);
      setMessage("Vui lòng kiểm tra thông tin các phân loại.");
      return;
    }
    setMessage("Đang lưu...");
    const form = new FormData(event.currentTarget);
    const payload: ProductEditorSavePayload = {
      name: form.get("name"),
      slug: form.get("slug"),
      brandId: form.get("brandId") || null,
      shortDescription: form.get("shortDescription"),
      description: form.get("description") ?? "",
      descriptionContent,
      descriptionUploadSessionId,
      status: visible ? "AVAILABLE" : "HIDDEN",
      featured,
      sortOrder,
      categoryIds: form.getAll("categoryIds"),
      images: images.map(({ id: imageId, r2Key, altText }, sortOrder) => ({
        id: imageId,
        r2Key,
        altText,
        sortOrder,
      })),
      variants: variants.map((variant) => ({
        ...variant,
        priceVnd: Number(variant.priceVnd),
        compareAtPriceVnd: variant.compareAtPriceVnd.trim()
          ? Number(variant.compareAtPriceVnd)
          : null,
        tagIds: variant.tagIds,
        availability: variant.status === "SELLING" ? "AVAILABLE" : variant.status,
        images: variant.images.map(({ id: imageId, r2Key, altText, isPrimary }, sortOrder) => ({
          id: imageId,
          r2Key,
          altText,
          isPrimary,
          sortOrder,
        })),
      })),
      deletedVariantIds,
    };
    const task = saveController.save(payload);
    if (!task) return;
    setSaving(true);
    try {
      const result = await task;
      if (result.ok) {
        invalidateAdminProductsCache();
        setMessage("Đã lưu sản phẩm và liên kết ảnh R2.");
        if (result.created)
          navigate(getProductEditPath(result.id), { replace: true });
        else {
          // Đồng bộ lại ID server cấp cho draft để lần Save kế tiếp vẫn là UPDATE.
          const response = await fetch(`/api/admin/products/${result.id}`);
          if (response.ok) {
            const body = (await response.json()) as { data?: Product };
            if (body.data) {
              setEditing(body.data);
              setVariants(body.data.variants.map(toEditableVariant));
              setDeletedVariantIds([]);
              setVariantErrors({});
              setDescriptionContent(
                body.data.descriptionContent ??
                  legacyDescriptionToDocument(body.data.description),
              );
              setDescriptionAssets(body.data.descriptionAssets ?? []);
              setSortOrder(body.data.sortOrder ?? 0);
            }
          }
        }
      } else {
        const mappedVariantErrors = mapVariantValidationIssue(
          result.details,
          variants,
          result.message,
        );
        if (Object.keys(mappedVariantErrors).length)
          setVariantErrors((current) => ({ ...current, ...mappedVariantErrors }));
        setMessage(result.message);
      }
    } catch {
      setMessage("Chưa thể lưu sản phẩm. Vui lòng thử lại.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <AdminShell title="Sản Phẩm">
      <form
        className="product-editor"
        onSubmit={save}
        key={editing?.id ?? (id ? "loading" : "new")}
      >
        <div className="editor-heading">
          <div>
            <h1>{editing ? "Sửa sản phẩm" : "Thêm sản phẩm"}</h1>
            <p>Quản lý và cập nhật thông tin sản phẩm mới. {message}</p>
          </div>
          <div>
            <Link to="/admin/products">HỦY</Link>
            <button
              className="btn primary"
              type="submit"
              disabled={saving || uploading || Boolean(uploadingVariantId) || Boolean(id && !editing)}
            >
              <Icon>save</Icon> LƯU SẢN PHẨM
            </button>
            {id && (
              <button
                className="btn"
                type="button"
                onClick={async () => {
                  // Preflight giúp Admin nhìn thấy phạm vi ảnh hưởng trước thao tác không thể hoàn tác.
                  const preflightResponse = await fetch(
                    `/api/admin/products/${id}/delete-preflight`,
                    { headers: { accept: "application/json" } },
                  );
                  const preflight = (await preflightResponse.json().catch(() => ({}))) as {
                    data?: {
                      product?: { name?: string };
                      counts?: {
                        variants?: number;
                        activeCarts?: number;
                        historicalCartLines?: number;
                        comboMemberships?: number;
                        promotionRelationships?: number;
                      };
                      affectedCombos?: Array<{ name?: string }>;
                      r2KeyCount?: number;
                    };
                    error?: { message?: string };
                  };
                  if (!preflightResponse.ok || !preflight.data) {
                    setMessage(
                      preflight.error?.message ??
                        "Chưa thể kiểm tra phạm vi xóa sản phẩm.",
                    );
                    return;
                  }
                  const counts = preflight.data.counts ?? {};
                  const affectedCombos = (preflight.data.affectedCombos ?? [])
                    .map((combo) => combo.name)
                    .filter(Boolean)
                    .join(", ");
                  const impact = [
                    `Variant: ${counts.variants ?? 0}`,
                    `giỏ đang chờ: ${counts.activeCarts ?? 0}`,
                    `dòng lịch sử giữ lại snapshot: ${counts.historicalCartLines ?? 0}`,
                    `liên kết Combo sẽ gỡ: ${counts.comboMemberships ?? 0}`,
                    `khuyến mãi cần rà soát: ${counts.promotionRelationships ?? 0}`,
                    `key ảnh R2 cần dọn sau commit: ${preflight.data.r2KeyCount ?? 0}`,
                  ].join("; ");
                  const comboNote = affectedCombos
                    ? `\nCombo bị ảnh hưởng: ${affectedCombos}.`
                    : "";
                  if (
                    !window.confirm(
                      `XÓA VĨNH VIỄN “${preflight.data.product?.name ?? "sản phẩm này"}”?\n\n${impact}.${comboNote}\n\nGiỏ đang chờ sẽ bị hủy, lịch sử đơn vẫn giữ snapshot. Hành động này không thể hoàn tác.`,
                    )
                  )
                    return;
                  setSaving(true);
                  try {
                    const response = await fetch(`/api/admin/products/${id}`, {
                      method: "DELETE",
                      headers: { "content-type": "application/json" },
                      body: JSON.stringify({ confirmation: "DELETE" }),
                    });
                    const body = (await response.json().catch(() => ({}))) as {
                      error?: { message?: string };
                    };
                    if (response.ok) {
                      invalidateAdminProductsCache();
                      navigate("/admin/products");
                    }
                    else
                      setMessage(
                        body.error?.message ?? "Chưa thể xóa vĩnh viễn sản phẩm.",
                      );
                  } catch {
                    setMessage("Chưa thể xóa vĩnh viễn sản phẩm. Vui lòng thử lại.");
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                <Icon>delete_forever</Icon> XÓA VĨNH VIỄN
              </button>
            )}
          </div>
        </div>
        <div className="editor-grid">
          <div className="editor-main">
            <EditorCard icon="info" title="Thông tin chung">
              <label>
                Tên sản phẩm *
                <input
                  name="name"
                  required
                  defaultValue={editing?.name}
                  placeholder="Nhập tên sản phẩm..."
                />
              </label>
              <div className="form-grid">
                <label>
                  Đường dẫn (Slug)
                  <input
                    name="slug"
                    defaultValue={editing?.slug}
                    placeholder="tu-dong-tao-tu-ten..."
                  />
                </label>
                <label>
                  Thương hiệu
                  <select name="brandId" defaultValue={editing?.brandId ?? ""}>
                    <option value="">Chọn thương hiệu...</option>
                    {brands.map((brand) => (
                      <option key={brand.id} value={brand.id}>
                        {brand.name}{brand.isActive === false ? " (đã ẩn)" : ""}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label>
                Mô tả ngắn
                <textarea
                  name="shortDescription"
                  className="short"
                  defaultValue={editing?.shortDescription}
                  placeholder="Tóm tắt công dụng hoặc đặc điểm nổi bật..."
                />
              </label>
              <div>
                <span>Mô tả chi tiết</span>
                <ProductDescriptionEditor
                  value={descriptionContent}
                  productId={editing?.id}
                  uploadSessionId={descriptionUploadSessionId}
                  assets={descriptionAssets}
                  onChange={setDescriptionContent}
                  onAsset={(asset) =>
                    setDescriptionAssets((current) =>
                      current.some((item) => item.id === asset.id)
                        ? current
                        : [...current, asset],
                    )
                  }
                />
              </div>
            </EditorCard>
            <EditorCard
              icon="view_list"
              title="Phân loại sản phẩm"
              action="+ Thêm phân loại"
              onAction={addVariant}
            >
              <div className="variant-card-list">
                {variants.map((variant, variantIndex) => {
                  const errors = variantErrors[variant.clientId] ?? {};
                  const isEditing = editingVariantClientId === variant.clientId;
                  const primaryImage = variant.images.find((image) => image.isPrimary) ?? variant.images[0];
                  const statusLabel = variant.status === "SELLING"
                    ? "Đang bán"
                    : variant.status === "OUT_OF_STOCK"
                      ? "Hết hàng"
                      : "Đang ẩn";
                  return (
                    <section className={`variant-card ${isEditing ? "editing" : ""}`} key={variant.id ?? variant.clientId}>
                      <div className="variant-card-summary">
                        <div className="variant-card-image">
                          {primaryImage ? <ProductImage image={primaryImage} alt={primaryImage.altText} /> : <Icon>inventory_2</Icon>}
                        </div>
                        <div className="variant-card-copy">
                          <b>{variant.name || "Phân loại mới"}{variant.packageSize ? ` · ${variant.packageSize}` : ""}</b>
                          <small>SKU: {variant.sku || "Chưa nhập"}</small>
                          <strong>{variant.priceVnd ? formatVnd(Number(variant.priceVnd)) : "Chưa có giá"}</strong>
                          <small>Tồn: {variant.trackInventory ? variant.stockOnHand : "Không theo dõi"}</small>
                          <span className={`variant-status variant-status-${variant.status.toLowerCase()}`}>{statusLabel}</span>
                        </div>
                        <div className="variant-card-actions">
                          <button type="button" onClick={() => moveVariant(variant.clientId, -1)} disabled={variantIndex === 0} aria-label={`Đưa ${variant.name || "phân loại"} lên trước`}><Icon>arrow_upward</Icon></button>
                          <button type="button" onClick={() => moveVariant(variant.clientId, 1)} disabled={variantIndex === variants.length - 1} aria-label={`Đưa ${variant.name || "phân loại"} xuống sau`}><Icon>arrow_downward</Icon></button>
                          <button type="button" className="btn" onClick={() => setEditingVariantClientId(isEditing ? null : variant.clientId)} aria-expanded={isEditing}>{isEditing ? "Đóng" : "Sửa"}</button>
                          <button type="button" onClick={() => deleteVariant(variant)} aria-label={`Xóa phân loại ${variant.name || "mới"}`}><Icon>delete</Icon></button>
                        </div>
                      </div>
                      {isEditing && (
                        <div className="variant-row variant-card-editor">
                          <div className="form-grid">
                            <label>Tên phân loại *<input value={variant.name} onChange={(event) => updateVariant(variant.clientId, "name", event.target.value)} aria-invalid={Boolean(errors.name)} />{errors.name && <small className="form-error">{errors.name}</small>}</label>
                            <label>Quy cách<input value={variant.packageSize} onChange={(event) => updateVariant(variant.clientId, "packageSize", event.target.value)} placeholder="Ví dụ: 120g" /></label>
                            <label>SKU *<input value={variant.sku} onChange={(event) => updateVariant(variant.clientId, "sku", event.target.value)} aria-invalid={Boolean(errors.sku)} />{errors.sku && <small className="form-error">{errors.sku}</small>}</label>
                            <label>Giá bán *<input type="number" min="0" step="1" value={variant.priceVnd} onChange={(event) => updateVariant(variant.clientId, "priceVnd", event.target.value)} aria-invalid={Boolean(errors.priceVnd)} />{errors.priceVnd && <small className="form-error">{errors.priceVnd}</small>}</label>
                            <label>Giá gốc / giá so sánh<input type="number" min="0" step="1" value={variant.compareAtPriceVnd} onChange={(event) => updateVariant(variant.clientId, "compareAtPriceVnd", event.target.value)} />{errors.compareAtPriceVnd && <small className="form-error">{errors.compareAtPriceVnd}</small>}</label>
                            <label>Trạng thái<select value={variant.status} onChange={(event) => updateVariant(variant.clientId, "status", event.target.value)} aria-invalid={Boolean(errors.status)}><option value="SELLING">Đang bán</option><option value="OUT_OF_STOCK">Hết hàng</option><option value="HIDDEN">Ẩn</option></select><small className="field-help">{variant.status === "SELLING" ? "Hiển thị và cho phép mua nếu còn hàng." : variant.status === "OUT_OF_STOCK" ? "Vẫn hiển thị nhưng không thể mua." : "Không hiển thị phân loại này trên storefront."}</small></label>
                            <label className="inventory-toggle-label"><input type="checkbox" checked={variant.trackInventory} disabled={variant.stockManagedByApp} onChange={(event) => updateVariant(variant.clientId, "trackInventory", event.target.checked)} /><span>Theo dõi tồn kho</span></label>
                            <label>Số lượng tồn<input type="number" min="0" step="1" value={variant.stockOnHand} readOnly={variant.stockManagedByApp} onChange={(event) => updateVariant(variant.clientId, "stockOnHand", event.target.value)} aria-label="Tồn kho thực tế" aria-invalid={Boolean(errors.stockOnHand)} />{variant.stockManagedByApp && <small className="field-help">Theo app kho: tổng các date còn hạn. Sửa số lượng trên app.</small>}{errors.stockOnHand && <small className="form-error">{errors.stockOnHand}</small>}</label>
                          </div>
                          <small className="inventory-readonly">Đang giữ: {variant.reservedQuantity ?? 0} • Có thể bán: {variant.trackInventory ? Math.max(0, Number(variant.stockOnHand) - (variant.reservedQuantity ?? 0)) : "Không theo dõi"}</small>
                          {tagGroups.length > 0 && (
                            <div className="variant-tag-groups">
                              <b>Thuộc tính phân loại</b>
                              {tagGroups.map((group) => {
                                const selectedTagId = group.tags.find((tag) =>
                                  variant.tagIds.includes(tag.id),
                                )?.id ?? "";
                                return (
                                  <fieldset className="variant-tag-group" key={group.id}>
                                    <legend>{group.displayName}</legend>
                                    {group.assignmentMode === "SINGLE" ? (
                                      <select
                                        aria-label={group.displayName}
                                        value={selectedTagId}
                                        onChange={(event) =>
                                          updateVariantTag(
                                            variant.clientId,
                                            group,
                                            event.target.value,
                                            Boolean(event.target.value),
                                          )
                                        }
                                      >
                                        <option value="">Chưa chọn</option>
                                        {group.tags.map((tag) => (
                                          <option key={tag.id} value={tag.id}>
                                            {tag.displayName ?? tag.name}{tag.isActive === false ? " (đã ẩn)" : ""}
                                          </option>
                                        ))}
                                      </select>
                                    ) : (
                                      <div className="selected-tags">
                                        {group.tags.map((tag) => (
                                          <label className="tag-choice" key={tag.id}>
                                            <input
                                              type="checkbox"
                                              checked={variant.tagIds.includes(tag.id)}
                                              onChange={(event) =>
                                                updateVariantTag(
                                                  variant.clientId,
                                                  group,
                                                  tag.id,
                                                  event.target.checked,
                                                )
                                              }
                                            />
                                            <Tag tone={tag.isActive === false ? "neutral" : "secondary"}>
                                              {tag.displayName ?? tag.name}{tag.isActive === false ? " (đã ẩn)" : ""}
                                            </Tag>
                                          </label>
                                        ))}
                                      </div>
                                    )}
                                  </fieldset>
                                );
            })}
          </div>
                          )}
                          <div className="variant-image-editor">
                            <b>Hình ảnh phân loại</b>
                            <small className="field-help">JPEG, PNG hoặc WebP • Tối đa 30 MB/ảnh. Ảnh lớn sẽ được tự động tối ưu trước khi tải lên.</small>
                            <div className="variant-image-grid">
                              {variant.images.map((image, imageIndex) => (
                                <div className="variant-image-tile" key={image.r2Key}>
                                  <ProductImage image={image} alt={image.altText} />
                                  {image.isPrimary && <span>★ Đại diện</span>}
                                  <div>
                                    <button type="button" disabled={image.isPrimary} onClick={() => updateVariantImageOrder(variant.clientId, imageIndex, "primary")} aria-label="Chọn làm ảnh đại diện"><Icon>star</Icon></button>
                                    <button type="button" disabled={imageIndex === 0} onClick={() => updateVariantImageOrder(variant.clientId, imageIndex, "up")} aria-label="Đưa ảnh lên trước"><Icon>arrow_back</Icon></button>
                                    <button type="button" disabled={imageIndex === variant.images.length - 1} onClick={() => updateVariantImageOrder(variant.clientId, imageIndex, "down")} aria-label="Đưa ảnh xuống sau"><Icon>arrow_forward</Icon></button>
                                    <button type="button" onClick={() => updateVariantImageOrder(variant.clientId, imageIndex, "delete")} aria-label="Gỡ ảnh phân loại"><Icon>delete</Icon></button>
                                  </div>
                                </div>
                              ))}
                              <label className="variant-image-add"><Icon>add_photo_alternate</Icon><span>{uploadingVariantId === variant.clientId ? "Đang tải..." : "Thêm ảnh"}</span><input type="file" multiple accept="image/png,image/jpeg,image/webp" disabled={Boolean(uploadingVariantId)} onChange={(event) => void uploadVariantFiles(variant.clientId, event.target.files)} /></label>
                            </div>
                          </div>
                        </div>
                      )}
                    </section>
                  );
                })}
              </div>
            </EditorCard>
          </div>
          <aside className="editor-side">
            <EditorCard icon="image" title="Hình ảnh">
              <label>Ảnh chính (Ảnh đại diện)</label>
              <label className="upload-box">
                <Icon>add_photo_alternate</Icon>
                <b>Tải ảnh lên</b>
                <span>hoặc kéo thả vào đây</span>
                <small>PNG, JPG, WebP (tối đa 30 MiB/ảnh; tự tối ưu)</small>
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  disabled={uploading}
                  onChange={(event) => void uploadFiles(event.target.files, true)}
                />
              </label>
              {images.length > 0 && (
                <div className="editor-image-list">
                  {images.map((image, index) => (
                    <div key={image.r2Key} className="editor-image-item">
                      <ProductImage image={image} alt={image.altText} />
                      <span>{index === 0 ? "Ảnh chính" : `Ảnh ${index + 1}`}</span>
                      <div>
                        <button
                          type="button"
                          aria-label="Chọn làm ảnh chính"
                          disabled={index === 0}
                          onClick={() => makePrimary(index)}
                        >
                          <Icon>star</Icon>
                        </button>
                        <button
                          type="button"
                          aria-label="Đưa ảnh lên trước"
                          disabled={index === 0}
                          onClick={() => moveImage(index, -1)}
                        >
                          <Icon>arrow_upward</Icon>
                        </button>
                        <button
                          type="button"
                          aria-label="Đưa ảnh xuống sau"
                          disabled={index === images.length - 1}
                          onClick={() => moveImage(index, 1)}
                        >
                          <Icon>arrow_downward</Icon>
                        </button>
                        <button
                          type="button"
                          aria-label="Gỡ ảnh khỏi sản phẩm"
                          onClick={() =>
                            setImages((current) =>
                              current
                                .filter((_, itemIndex) => itemIndex !== index)
                                .map((item, sortOrder) => ({ ...item, sortOrder })),
                            )
                          }
                        >
                          <Icon>delete</Icon>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <label>Thư viện ảnh</label>
              <label className="gallery-add">
                <Icon>add</Icon>
                <input
                  type="file"
                  multiple
                  accept="image/png,image/jpeg,image/webp"
                  disabled={uploading}
                  onChange={(event) => void uploadFiles(event.target.files, false)}
                />
              </label>
            </EditorCard>
            <EditorCard icon="sell" title="Nhóm sản phẩm">
              <label>Nhóm sản phẩm</label>
              <div className="selected-tags taxonomy-choices">
                {classificationCategories.map((category) => (
                  <label key={category.id} className="tag-choice">
                    <input
                      type="checkbox"
                      name="categoryIds"
                      value={category.id}
                      defaultChecked={
                        editing?.categoryIds?.includes(category.id) ??
                        category.slug === editing?.category
                      }
                      disabled={category.isActive === false && !editing?.categoryIds?.includes(category.id)}
                    />
                    <Tag tone={category.isActive === false ? "neutral" : "secondary"}>
                      {category.name}{category.isActive === false ? " (đã ẩn)" : ""}
                    </Tag>
                  </label>
                ))}
              </div>
              <small className="field-help">
                Độ tuổi, đặc điểm và nhãn nổi bật được gán độc lập trong từng phân loại.
              </small>
            </EditorCard>
            <EditorCard icon="visibility" title="Trạng thái hiển thị">
              <Toggle
                label="Đang bán (Hiển thị)"
                description="Cho phép khách hàng mua sản phẩm này"
                value={visible}
                onChange={setVisible}
              />
              <Toggle
                label="Sản phẩm nổi bật"
                description="Gắn huy hiệu nổi bật trên trang chủ"
                value={featured}
                onChange={setFeatured}
              />
              <label>
                Thứ tự hiển thị (Tùy chọn)
                <input
                  name="sortOrder"
                  type="number"
                  min="0"
                  step="1"
                  value={sortOrder}
                  onChange={(event) => setSortOrder(Number(event.target.value))}
                />
                <small className="field-help">
                  Số nhỏ hơn sẽ hiển thị trước. Nhập 0 nếu không thiết lập thứ tự ưu tiên.
                </small>
              </label>
            </EditorCard>
          </aside>
        </div>
      </form>
    </AdminShell>
  );
}

function EditorCard({
  icon,
  title,
  action,
  onAction,
  children,
}: {
  icon: string;
  title: string;
  action?: string;
  onAction?: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="editor-card">
      <div className="editor-card-title">
        <span>
          <Icon>{icon}</Icon>
          <h2>{title}</h2>
        </span>
        {action && <button type="button" onClick={onAction}>{action}</button>}
      </div>
      {children}
    </section>
  );
}

function Toggle({
  label,
  description,
  value,
  onChange,
}: {
  label: string;
  description: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <div className="toggle-row">
      <div>
        <b>{label}</b>
        <small>{description}</small>
      </div>
      <button
        type="button"
        className={`toggle ${value ? "on" : ""}`}
        onClick={() => onChange(!value)}
        aria-pressed={value}
      >
        <span />
      </button>
    </div>
  );
}

function toggleCartRequestFilterValue<T extends string>(
  values: readonly T[],
  value: T,
) {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}

function advancedFiltersFromUrlState(
  state: AdminCartRequestUrlState,
): AdminCartRequestAdvancedFilters {
  return {
    datePreset: state.datePreset,
    dateFrom: state.dateFrom,
    dateTo: state.dateTo,
    statuses: [...state.statuses],
    checkoutStates: [...state.checkoutStates],
    channels: [...state.channels],
    messengerDeliveryStatuses: [...state.messengerDeliveryStatuses],
    subtotalMin: state.subtotalMin,
    subtotalMax: state.subtotalMax,
    itemCountMin: state.itemCountMin,
    itemCountMax: state.itemCountMax,
  };
}

function AdminCartRequestFilterPanel({
  filters,
  onChange,
  onApply,
  onClear,
  onClose,
  errorMessage,
}: {
  filters: AdminCartRequestAdvancedFilters;
  onChange: (filters: AdminCartRequestAdvancedFilters) => void;
  onApply: () => void;
  onClear: () => void;
  onClose: () => void;
  errorMessage: string;
}) {
  const datePresets: Array<[AdminCartRequestDatePreset, string]> = [
    ["today", "Hôm nay"],
    ["yesterday", "Hôm qua"],
    ["sevenDays", "7 ngày gần nhất"],
    ["thirtyDays", "30 ngày gần nhất"],
    ["thisMonth", "Tháng này"],
    ["lastMonth", "Tháng trước"],
    ["custom", "Khoảng ngày tùy chỉnh"],
  ];
  const setPreset = (preset: AdminCartRequestDatePreset) => {
    if (preset === "custom") {
      onChange({ ...filters, datePreset: preset });
      return;
    }
    onChange({
      ...filters,
      datePreset: preset,
      ...getAdminCartRequestDateRange(preset),
    });
  };
  const setDate = (key: "dateFrom" | "dateTo", value: string) =>
    onChange({ ...filters, datePreset: "custom", [key]: value || null });
  const setNumber = (
    key:
      | "subtotalMin"
      | "subtotalMax"
      | "itemCountMin"
      | "itemCountMax",
    value: string,
  ) => onChange({ ...filters, [key]: parseAdminCartRequestFilterNumber(value) });
  return (
    <div className="request-filter-panel" role="dialog" aria-label="Lọc nâng cao">
      <div className="request-filter-panel-heading">
        <div>
          <h2>Lọc nâng cao</h2>
          <p>Kết hợp các điều kiện với tab đang chọn.</p>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Đóng bộ lọc">
          <Icon>close</Icon>
        </button>
      </div>
      <div className="request-filter-grid">
        <fieldset>
          <legend>Thời gian tạo</legend>
          <div className="request-filter-presets">
            {datePresets.map(([value, label]) => (
              <button
                type="button"
                key={value}
                className={filters.datePreset === value ? "active" : ""}
                aria-pressed={filters.datePreset === value}
                onClick={() => setPreset(value)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="request-filter-date-grid">
            <label>
              Từ ngày
              <input
                type="date"
                value={filters.dateFrom ?? ""}
                onChange={(event) => setDate("dateFrom", event.target.value)}
              />
            </label>
            <label>
              Đến ngày
              <input
                type="date"
                value={filters.dateTo ?? ""}
                onChange={(event) => setDate("dateTo", event.target.value)}
              />
            </label>
          </div>
        </fieldset>
        <fieldset>
          <legend>Trạng thái legacy</legend>
          <div className="request-filter-options">
            {CART_REQUEST_STATUSES.map((value: CartRequestStatus) => (
              <label key={value}>
                <input
                  type="checkbox"
                  checked={filters.statuses.includes(value)}
                  onChange={() =>
                    onChange({
                      ...filters,
                      statuses: toggleCartRequestFilterValue(filters.statuses, value),
                    })
                  }
                />
                {CART_REQUEST_STATUS_LABELS[value]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Trạng thái checkout</legend>
          <div className="request-filter-options">
            {CART_CHECKOUT_STATES.map((value: CartCheckoutState) => (
              <label key={value}>
                <input
                  type="checkbox"
                  checked={filters.checkoutStates.includes(value)}
                  onChange={() =>
                    onChange({
                      ...filters,
                      checkoutStates: toggleCartRequestFilterValue(
                        filters.checkoutStates,
                        value,
                      ),
                    })
                  }
                />
                {CART_CHECKOUT_STATE_LABELS[value]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Kênh</legend>
          <div className="request-filter-options">
            {CART_REQUEST_CHANNELS.map((value: CartRequestChannel) => (
              <label key={value}>
                <input
                  type="checkbox"
                  checked={filters.channels.includes(value)}
                  onChange={() =>
                    onChange({
                      ...filters,
                      channels: toggleCartRequestFilterValue(filters.channels, value),
                    })
                  }
                />
                {CART_REQUEST_CHANNEL_LABELS[value]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Trạng thái gửi Messenger</legend>
          <div className="request-filter-options">
            {MESSENGER_DELIVERY_STATUSES.map((value: MessengerDeliveryStatus) => (
              <label key={value}>
                <input
                  type="checkbox"
                  checked={filters.messengerDeliveryStatuses.includes(value)}
                  onChange={() =>
                    onChange({
                      ...filters,
                      messengerDeliveryStatuses: toggleCartRequestFilterValue(
                        filters.messengerDeliveryStatuses,
                        value,
                      ),
                    })
                  }
                />
                {MESSENGER_DELIVERY_STATUS_LABELS[value]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Giá trị giỏ</legend>
          <div className="request-filter-value-grid">
            <label>
              Giá trị từ
              <input
                inputMode="numeric"
                value={formatAdminCartRequestFilterNumber(filters.subtotalMin)}
                onChange={(event) => setNumber("subtotalMin", event.target.value)}
                aria-label="Giá trị giỏ từ"
              />
            </label>
            <label>
              Giá trị đến
              <input
                inputMode="numeric"
                value={formatAdminCartRequestFilterNumber(filters.subtotalMax)}
                onChange={(event) => setNumber("subtotalMax", event.target.value)}
                aria-label="Giá trị giỏ đến"
              />
            </label>
          </div>
        </fieldset>
        <fieldset>
          <legend>Số mặt hàng</legend>
          <div className="request-filter-value-grid">
            <label>
              Từ mặt hàng
              <input
                inputMode="numeric"
                value={formatAdminCartRequestFilterNumber(filters.itemCountMin)}
                onChange={(event) => setNumber("itemCountMin", event.target.value)}
                aria-label="Số mặt hàng từ"
              />
            </label>
            <label>
              Đến mặt hàng
              <input
                inputMode="numeric"
                value={formatAdminCartRequestFilterNumber(filters.itemCountMax)}
                onChange={(event) => setNumber("itemCountMax", event.target.value)}
                aria-label="Số mặt hàng đến"
              />
            </label>
          </div>
        </fieldset>
      </div>
      {errorMessage && <p className="form-error" role="alert">{errorMessage}</p>}
      <div className="request-filter-actions">
        <button type="button" className="btn" onClick={onClear}>Xóa tất cả</button>
        <div>
          <button type="button" className="btn" onClick={onClose}>Hủy</button>
          <button type="button" className="btn primary" onClick={onApply}>Áp dụng bộ lọc</button>
        </div>
      </div>
    </div>
  );
}

export function AdminCartRequestsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const urlState = parseAdminCartRequestUrl(location.search);
  const [searchInput, setSearchInput] = useState(urlState.q);
  const [filterOpen, setFilterOpen] = useState(false);
  const [draftFilters, setDraftFilters] = useState<AdminCartRequestAdvancedFilters>(
    () => advancedFiltersFromUrlState(urlState),
  );
  const [filterError, setFilterError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [requests, setRequests] = useState<AdminCartRequestRow[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadNonce, setReloadNonce] = useState(0);
  const requestSequence = useRef(0);
  const filterChips = getAdminCartRequestFilterChips(urlState);

  useEffect(() => {
    // Browser Back/Forward phải đưa ô tìm kiếm về đúng state trong URL.
    setSearchInput(urlState.q);
  }, [urlState.q]);

  useEffect(() => {
    if (!filterOpen) setDraftFilters(advancedFiltersFromUrlState(urlState));
  }, [filterOpen, location.search]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const normalized = searchInput.trim();
    if (normalized === urlState.q) return;
    const timer = window.setTimeout(() => {
      // Debounce search và reset page để không gửi request theo từng ký tự.
      navigate(
        buildAdminCartRequestUrl({ ...urlState, q: normalized, page: 1 }),
        { replace: true },
      );
    }, 350);
    return () => window.clearTimeout(timer);
  }, [location.search, navigate, searchInput, urlState.q]);

  useEffect(() => {
    const controller = new AbortController();
    const sequence = ++requestSequence.current;
    setLoading(true);
    setLoadError("");
    void fetch(buildAdminCartRequestApiUrl(urlState), {
      headers: { accept: "application/json" },
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("REQUESTS_LOAD_FAILED");
        return response.json() as Promise<{
          data?: AdminCartRequestRow[];
          pagination?: PaginationMeta;
        }>;
      })
      .then((body) => {
        if (sequence !== requestSequence.current) return;
        if (!body.pagination) throw new Error("REQUESTS_INVALID_RESPONSE");
        setRequests(Array.isArray(body.data) ? body.data : []);
        setPagination(body.pagination);
        if (body.pagination.page !== urlState.page) {
          // D1 đã clamp page; URL được thay bằng page chuẩn để không render trang rỗng.
          navigate(
            buildAdminCartRequestUrl({ ...urlState, page: body.pagination.page }),
            { replace: true },
          );
        }
      })
      .catch((caught) => {
        if (controller.signal.aborted || sequence !== requestSequence.current) return;
        setLoadError(
          caught instanceof Error && caught.message === "REQUESTS_INVALID_RESPONSE"
            ? "Dữ liệu danh sách giỏ hàng không hợp lệ."
            : "Không tải được danh sách giỏ hàng từ D1.",
        );
        setPagination(null);
      })
      .finally(() => {
        if (sequence === requestSequence.current) setLoading(false);
      });
    return () => controller.abort();
  }, [location.search, navigate, reloadNonce]);

  const navigateWithState = (next: AdminCartRequestUrlState, replace = false) =>
    navigate(buildAdminCartRequestUrl(next), { replace });
  const applyAdvancedFilters = () => {
    if (
      draftFilters.dateFrom &&
      draftFilters.dateTo &&
      draftFilters.dateFrom > draftFilters.dateTo
    ) {
      setFilterError("Ngày bắt đầu phải trước hoặc cùng ngày kết thúc.");
      return;
    }
    if (
      draftFilters.subtotalMin !== null &&
      draftFilters.subtotalMax !== null &&
      draftFilters.subtotalMax < draftFilters.subtotalMin
    ) {
      setFilterError("Giá trị đến phải lớn hơn hoặc bằng giá trị từ.");
      return;
    }
    if (
      draftFilters.itemCountMin !== null &&
      draftFilters.itemCountMax !== null &&
      draftFilters.itemCountMax < draftFilters.itemCountMin
    ) {
      setFilterError("Số mặt hàng đến phải lớn hơn hoặc bằng số mặt hàng từ.");
      return;
    }
    setFilterError("");
    setFilterOpen(false);
    navigateWithState({ ...urlState, ...draftFilters, page: 1 });
  };
  const clearAdvancedFilters = () => {
    const empty = emptyAdminCartRequestAdvancedFilters();
    setDraftFilters(empty);
    setFilterError("");
    navigateWithState({ ...urlState, ...empty, page: 1 });
  };
  const clearAllFilters = () => {
    const empty = emptyAdminCartRequestAdvancedFilters();
    setSearchInput("");
    navigateWithState({
      ...urlState,
      ...empty,
      q: "",
      sort: null,
      order: "desc",
      page: 1,
    });
  };
  const sortValue = urlState.sort ? `${urlState.sort}:${urlState.order}` : "";
  const hasSearchOrAdvancedFilter = Boolean(urlState.q || filterChips.length);
  return (
    <AdminShell title="Giỏ Hàng Gửi Đến">
      <div className="requests-heading">
        <div>
          <h1>Giỏ hàng gửi đến</h1>
          <p>
            Quản lý yêu cầu giỏ hàng và trạng thái gửi đến kênh liên hệ của
            khách hàng.
          </p>
        </div>
        <label className="admin-search">
          <Icon>search</Icon>
          <input
            value={searchInput}
            aria-label="Tìm kiếm giỏ hàng"
            placeholder="Tìm theo mã GH, tên, SĐT..."
            onChange={(event) => setSearchInput(event.target.value)}
          />
        </label>
        <label className="request-sort-control">
          <span>Sắp xếp</span>
          <select
            aria-label="Sắp xếp giỏ hàng"
            value={sortValue}
            onChange={(event) => {
              const [sort, order] = event.target.value.split(":");
              navigateWithState({
                ...urlState,
                sort: sort ? (sort as AdminCartRequestUrlState["sort"]) : null,
                order: order === "asc" ? "asc" : "desc",
                page: 1,
              });
            }}
          >
            {CART_REQUEST_SORT_OPTIONS.map((option) => (
              <option value={option.value} key={option.value || "default"}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="filter-advanced"
          aria-expanded={filterOpen}
          onClick={() => {
            setDraftFilters(advancedFiltersFromUrlState(urlState));
            setFilterError("");
            setFilterOpen((open) => !open);
          }}
        >
          <Icon>filter_list</Icon>
          <span>Lọc nâng cao{filterChips.length ? ` (${filterChips.length})` : ""}</span>
        </button>
      </div>
      {filterChips.length > 0 && (
        <div className="request-filter-chips" aria-label="Bộ lọc đang áp dụng">
          {filterChips.map((chip) => (
            <button
              type="button"
              className="request-filter-chip"
              key={chip.key}
              onClick={() => navigateWithState(removeAdminCartRequestFilter(urlState, chip.key))}
              aria-label={`Xóa bộ lọc ${chip.label}`}
            >
              <span>{chip.label}</span>
              <Icon>close</Icon>
            </button>
          ))}
          <button type="button" className="request-clear-filters" onClick={clearAdvancedFilters}>
            Xóa tất cả
          </button>
        </div>
      )}
      {filterOpen && (
        <AdminCartRequestFilterPanel
          filters={draftFilters}
          onChange={setDraftFilters}
          onApply={applyAdvancedFilters}
          onClear={clearAdvancedFilters}
          onClose={() => setFilterOpen(false)}
          errorMessage={filterError}
        />
      )}
      <div className="request-tabs">
        <button
          type="button"
          className={urlState.scope === "queue" ? "active" : ""}
          onClick={() => navigateWithState({ ...urlState, scope: "queue", page: 1 })}
        >
          Hàng chờ xử lý
        </button>
        <button
          type="button"
          className={urlState.scope === "share" ? "active" : ""}
          onClick={() => navigateWithState({ ...urlState, scope: "share", page: 1 })}
        >
          Chia sẻ thủ công
        </button>
        <button
          type="button"
          className={urlState.scope === "messenger" ? "active" : ""}
          onClick={() => navigateWithState({ ...urlState, scope: "messenger", page: 1 })}
        >
          Theo dõi Messenger
        </button>
      </div>
      <section className={`admin-table-card request-table${loading ? " is-loading" : ""}`}>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Mã giỏ hàng</th>
                <th>Khách hàng</th>
                <th>Thời gian</th>
                <th>Số mặt hàng</th>
                <th>Tạm tính</th>
                <th>Tổng</th>
                <th>Trạng thái</th>
                <th>Kênh</th>
                <th>Trạng thái gửi</th>
              </tr>
            </thead>
            <tbody>
              {loading && !requests.length ? (
                <tr>
                  <td colSpan={9}>
                    <div className="request-table-state" aria-live="polite">
                      <Icon className="request-table-loading-icon">progress_activity</Icon>
                      <p>Đang tải danh sách giỏ hàng…</p>
                    </div>
                  </td>
                </tr>
              ) : loadError && !requests.length ? (
                <tr>
                  <td colSpan={9}>
                    <div className="request-table-state request-table-error" role="alert">
                      <Icon>error</Icon>
                      <p>{loadError}</p>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setReloadNonce((value) => value + 1)}
                      >
                        Thử lại
                      </button>
                    </div>
                  </td>
                </tr>
              ) : requests.length ? (
                requests.map((request) => (
                  <tr key={request.id}>
                    <td>
                      <Link
                        className="request-code"
                        to={`/admin/cart-requests/${request.id}`}
                      >
                        {request.publicCode}
                      </Link>
                    </td>
                    <td>
                      <b>
                        {request.customerName ||
                          (request.contactChannel === "SHARE"
                            ? "Khách chia sẻ"
                            : "Khách Messenger")}
                      </b>
                      {request.customerPhone ? (
                        <small>
                          <Icon>call</Icon>
                          {request.customerPhone}
                        </small>
                      ) : (
                        <small>
                          {request.contactChannel === "SHARE"
                            ? "Khách tự gửi thông tin tới người bán"
                            : "Trao đổi trực tiếp trên Messenger"}
                        </small>
                      )}
                    </td>
                    <td>
                      {new Date(request.createdAt).toLocaleTimeString("vi-VN", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                      <small>
                        {new Date(request.createdAt).toLocaleDateString("vi-VN")}
                      </small>
                    </td>
                    <td>
                      <Tag tone="neutral">
                        {request.itemLineCount} mặt hàng • SL {request.totalQuantity}
                      </Tag>
                    </td>
                    <td>
                      <Price value={request.subtotalVnd} />
                    </td>
                    <td>
                      <Price value={request.finalTotalVnd ?? request.subtotalVnd} />
                      {(request.shippingFeeVnd ?? 0) > 0 && (
                        <small>+{formatVnd(request.shippingFeeVnd ?? 0)} ship</small>
                      )}
                    </td>
                    <td>
                      <StatusBadge
                        status={
                          request.checkoutState && request.checkoutState !== "LEGACY"
                            ? request.checkoutState
                            : request.status
                        }
                      />
                      {request.checkoutState === "WAITING_SELLER_CONFIRM" && (
                        <small>
                          {formatReservationRemaining(request.reservationExpiresAt, now)}
                        </small>
                      )}
                    </td>
                    <td>
                      <StatusBadge status={request.contactChannel} />
                    </td>
                    <td>
                      <StatusBadge
                        status={
                          request.contactChannel === "SHARE"
                            ? "SHARE_READY"
                            : request.contactChannel === "MESSENGER"
                              ? request.messengerDeliveryStatus === "PENDING"
                                ? request.messengerSessionStatus || "CREATED"
                                : request.messengerDeliveryStatus
                              : "LEGACY"
                        }
                      />
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={9}>
                    <div className="request-table-state">
                      <Icon>shopping_basket</Icon>
                      <h2>
                        {hasSearchOrAdvancedFilter
                          ? "Không tìm thấy giỏ hàng phù hợp"
                          : "Chưa có giỏ hàng"}
                      </h2>
                      <p>
                        {hasSearchOrAdvancedFilter
                          ? "Hãy thử thay đổi từ khóa hoặc bộ lọc."
                          : "Các yêu cầu giỏ hàng mới sẽ xuất hiện ở đây."}
                      </p>
                      {hasSearchOrAdvancedFilter && (
                        <button type="button" className="btn" onClick={clearAllFilters}>
                          Xóa bộ lọc
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {loading ? (
          <div className="table-footer" aria-live="polite">Đang tải danh sách giỏ hàng…</div>
        ) : loadError ? (
          <div className="table-footer request-footer-error" role="alert">{loadError}</div>
        ) : (
          <TableFooter
            pagination={pagination}
            onPageChange={(page) => navigateWithState({ ...urlState, page })}
            itemLabel="giỏ hàng"
            emptyText="0 giỏ hàng"
          />
        )}
      </section>
    </AdminShell>
  );
}

export function AdminCartRequestDetailPage() {
  const requestId =
    useLocation().pathname.split("/").filter(Boolean).at(-1) ??
    "request-canonical";
  const [status, setStatus] = useState("SUBMITTED");
  const [messengerDelivery, setMessengerDelivery] = useState("PENDING");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const [detail, setDetail] = useState<{
    publicCode: string;
    customerName: string | null;
    customerPhone: string | null;
    customerNote?: string | null;
    itemLineCount: number;
    totalQuantity: number;
    subtotalVnd: number;
    promotionDiscountVnd?: number;
    shippingFeeVnd?: number;
    shippingStatus?: "EMPTY_CART" | "STANDARD" | "WAIVED_BY_PROMOTION";
    hasRealizedPromotion?: boolean;
    finalTotalVnd?: number;
    freeShipping?: boolean;
    status: string;
    contactChannel: "LEGACY" | "MESSENGER" | "SHARE";
    messengerDeliveryStatus: string;
    messengerSessionStatus: string | null;
    messengerConfirmedAt: string | null;
    messengerSentAt: string | null;
    messengerAttemptCount: number;
    messengerLastErrorCode: string | null;
    messengerLastError: string | null;
    messengerLastUserInteractionAt: string | null;
    messengerLinked: number;
    createdAt: string;
    updatedAt?: string;
    checkoutState?: string;
    reservationStartedAt?: string | null;
    reservationExpiresAt?: string | null;
    reservationDurationMinutes?: number | null;
    sellerConfirmedAt?: string | null;
    serverNow?: string;
    reservations?: Array<{
      id: string;
      variantId: string;
      quantity: number;
      sourceType: string;
      status: string;
      expiresAt: string;
    }>;
    promotionReservations?: Array<{
      id: string;
      promotionId: string;
      status: string;
      expiresAt: string;
    }>;
    promotions?: Array<{
      promotionId?: string;
      promotionName: string;
      discountAmountVnd: number;
      freeShipping?: boolean;
    }>;
    gifts?: Array<{
      promotionId: string | null;
      productName: string;
      variantName: string;
      quantity: number;
    }>;
    items: Array<{
      id: string;
      productName: string;
      variantName: string;
      imageKey: string | null;
      imageUrl: string;
      priceVnd: number;
      quantity: number;
      lineTotalVnd: number;
      lineType?: "STANDARD" | "COMBO";
      comboComponents?: Array<{
        groupName: string;
        productName: string;
        variantName: string;
        sku: string | null;
        quantity: number;
        priceAdjustmentVnd: number;
      }>;
    }>;
  } | null>(null);
  const [loadError, setLoadError] = useState("");
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const loadDetail = async () => {
    const response = await fetch(`/api/admin/cart-requests/${requestId}`);
    if (!response.ok) throw new Error("REQUEST_LOAD_FAILED");
    const body = (await response.json()) as { data: NonNullable<typeof detail> };
    setDetail(body.data);
    setStatus(body.data.status);
    setMessengerDelivery(body.data.messengerDeliveryStatus);
  };
  useEffect(() => {
    let cancelled = false;
    void loadDetail()
      .then(() => undefined)
      .catch(() => {
        if (!cancelled) setLoadError("Không tải được giỏ hàng từ D1.");
      });
    return () => {
      cancelled = true;
    };
  }, [requestId]);
  const updateStatus = async () => {
    const response = await fetch(
      `/api/admin/cart-requests/${requestId}/status`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status }),
      },
    );
    if (!response.ok) window.alert("Chưa thể cập nhật trạng thái.");
  };
  const retryMessenger = async () => {
    const response = await fetch(
      `/api/admin/cart-requests/${requestId}/retry-messenger`,
      { method: "POST" },
    );
    const body = (await response.json()) as {
      messengerDeliveryStatus?: string;
      error?: { message?: string };
    };
    if (response.ok) setMessengerDelivery("SENT");
    else window.alert(body.error?.message || "Chưa thể gửi lại Messenger.");
  };
  const runReservationAction = async (action: "confirm" | "cancel") => {
    if (actionBusy) return;
    setActionBusy(true);
    setActionError("");
    try {
      const response = await fetch(`/api/admin/cart-requests/${requestId}/${action}`, {
        method: "POST",
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok) throw new Error(body.error?.message || "Chưa thể cập nhật reservation.");
      await loadDetail();
    } catch (caught) {
      setActionError(caught instanceof Error ? caught.message : "Chưa thể cập nhật reservation.");
    } finally {
      setActionBusy(false);
    }
  };
  if (!detail)
    return (
      <AdminShell title="Giỏ Hàng Gửi Đến">
        <div className="empty-state">
          <Icon>{loadError ? "error" : "progress_activity"}</Icon>
          <p>{loadError || "Đang tải dữ liệu giỏ hàng..."}</p>
        </div>
      </AdminShell>
    );
  const displayedStatus =
    detail.checkoutState && detail.checkoutState !== "LEGACY"
      ? detail.checkoutState
      : status;
  const requestPromotions = detail.promotions?.filter(
    (promotion, index, all) =>
      (promotion.discountAmountVnd > 0 || promotion.freeShipping === true) &&
      (!promotion.freeShipping || all.findIndex((candidate) => candidate.freeShipping === true) === index),
  ) ?? [];
  return (
    <AdminShell title="Giỏ Hàng Gửi Đến">
      <div className="request-detail-heading">
        <div>
          <span>
            CHI TIẾT YÊU CẦU • {new Date(detail.createdAt).toLocaleString("vi-VN")}
          </span>
          <h1>
            {detail.publicCode} <StatusBadge status={displayedStatus} />
          </h1>
        </div>
        <div>
          <button className="btn secondary-btn">In Phiếu</button>
          {detail.contactChannel !== "SHARE" && (
            <button className="btn primary">Liên Hệ Khách Hàng</button>
          )}
        </div>
      </div>
      <div className="request-detail-grid">
        <div>
          <section className="detail-admin-card customer-card">
            <div className="card-title">
              <h2>
                <Icon>person</Icon> Thông tin Khách hàng
              </h2>
              <button>Chỉnh sửa</button>
            </div>
            <div className="customer-fields">
              <div>
                <span>Tên khách hàng</span>
                <b>{detail.customerName || (detail.contactChannel === "SHARE" ? "Khách chia sẻ" : "Khách Messenger")}</b>
              </div>
              <div>
                <span>Số điện thoại</span>
                <b>
                  {detail.customerPhone || (detail.contactChannel === "SHARE" ? "Không thu thập" : "Không yêu cầu trước khi xác nhận")}
                  {detail.customerPhone && <Icon>content_copy</Icon>}
                </b>
              </div>
            </div>
            <span>Ghi chú từ khách hàng</span>
            <blockquote>{detail.customerNote || "Không có ghi chú."}</blockquote>
          </section>
          <section className="detail-admin-card interest-card">
            <h2>
              <Icon>shopping_bag</Icon> Sản phẩm Quan tâm
            </h2>
            {detail.items.map((item) => (
                <div className="interest-line" key={item.id}>
                  <ProductImage r2Key={item.imageKey} url={item.imageUrl} alt="" />
                  <div className="request-line-copy">
                    <b>{item.productName}</b>
                    <span>{item.variantName}</span>
                    {item.lineType === "COMBO" && item.comboComponents?.length ? (
                      <ul className="request-combo-components">
                        {item.comboComponents.map((component, componentIndex) => (
                          <li key={`${component.groupName}-${component.productName}-${component.variantName}-${componentIndex}`}>
                            <b>{component.groupName}</b>
                            <span>{component.productName} — {component.variantName} × {component.quantity}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                  <p>
                    <Price value={item.lineTotalVnd} />
                    <span>x{item.quantity}</span>
                  </p>
                </div>
              ))}
            <div className="interest-total">
              <span>
                Tổng cộng: {detail.itemLineCount} mặt hàng ({detail.totalQuantity} sản phẩm)
              </span>
              <div>
                <small>Tạm tính</small>
                <Price value={detail.subtotalVnd} />
              </div>
            </div>
            {detail.shippingStatus === "STANDARD" && (detail.shippingFeeVnd ?? 0) > 0 ? (
              <div className="request-shipping-summary">
                <p><span>Phí vận chuyển</span><strong>+{formatVnd(detail.shippingFeeVnd ?? 0)}</strong></p>
                <p className="request-promotion-total"><span>Tổng</span><Price value={detail.finalTotalVnd ?? detail.subtotalVnd} /></p>
              </div>
            ) : (detail.hasRealizedPromotion && (requestPromotions.length > 0 || detail.freeShipping || (detail.gifts?.length ?? 0) > 0)) && (
              <div className="request-promotion-summary">
                <b>Ưu đãi đang áp dụng</b>
                {requestPromotions.map((promotion) => (
                  <p key={promotion.promotionId ?? promotion.promotionName}>
                    <span>{promotion.promotionName}</span>
                    <strong>
                      {promotion.discountAmountVnd > 0 && `-${formatVnd(promotion.discountAmountVnd)}`}
                      {promotion.freeShipping && (
                        <small>{FREE_SHIPPING_LABEL}</small>
                      )}
                    </strong>
                  </p>
                ))}
                {detail.freeShipping && !requestPromotions.some((promotion) => promotion.freeShipping) && (
                  <p>
                    <span>Khuyến mãi</span>
                    <strong><small>{FREE_SHIPPING_LABEL}</small></strong>
                  </p>
                )}
                {detail.gifts?.map((gift) => (
                  <p key={`${gift.promotionId ?? "gift"}:${gift.productName}:${gift.variantName}`}>
                    <span>🎁 {gift.productName} — {gift.variantName}</span>
                    <strong>x{gift.quantity}</strong>
                  </p>
                ))}
                <p className="request-promotion-total">
                  <span>Tổng</span>
                  <Price value={detail.finalTotalVnd ?? detail.subtotalVnd} />
                </p>
              </div>
            )}
            {detail.shippingStatus !== "EMPTY_CART" &&
              !detail.hasRealizedPromotion &&
              !(detail.shippingStatus === "STANDARD" && (detail.shippingFeeVnd ?? 0) > 0) && (
                <p className="request-promotion-total">
                  <span>Tổng</span>
                  <Price value={detail.finalTotalVnd ?? detail.subtotalVnd} />
                </p>
              )}
          </section>
        </div>
        <aside>
          {(!detail.checkoutState || detail.checkoutState === "LEGACY") ? (
            <section className="status-update-card">
              <h2>Cập nhật Trạng thái</h2>
              <select
                value={status}
                onChange={(event) => setStatus(event.target.value)}
              >
                <option value="SUBMITTED">Mới</option>
                <option value="CONTACTED">Đã liên hệ</option>
                <option value="CONFIRMED">Đã xác nhận</option>
                <option value="COMPLETED">Hoàn thành</option>
                <option value="CANCELLED">Đã hủy</option>
              </select>
              <p>
                Trạng thái hiện tại:{" "}
                <b>
                  <StatusBadge status={status} />
                </b>
                . Chọn trạng thái mới để cập nhật tiến trình xử lý yêu cầu.
              </p>
              <button className="btn primary" onClick={updateStatus}>
                <Icon>update</Icon> CẬP NHẬT TRẠNG THÁI
              </button>
            </section>
          ) : (
            <section className="status-update-card reservation-admin-card">
              <h2>Giữ hàng &amp; ưu đãi</h2>
              <StatusBadge status={detail.checkoutState} />
              {detail.reservationExpiresAt && (
                <p>
                  Hạn xác nhận: <b>{new Date(detail.reservationExpiresAt).toLocaleString("vi-VN")}</b>
                  <br />
                  <strong>{formatReservationRemaining(detail.reservationExpiresAt, now)}</strong>
                </p>
              )}
              {detail.reservationDurationMinutes && (
                <small>Thời lượng đã snapshot: {formatReservationDuration(detail.reservationDurationMinutes)}.</small>
              )}
              <small>
                Đang giữ {detail.reservations?.filter((reservation) => reservation.status === "ACTIVE").length ?? 0} dòng hàng và {detail.promotionReservations?.filter((reservation) => reservation.status === "ACTIVE").length ?? 0} ưu đãi.
              </small>
              {actionError && <p className="form-error" role="alert">{actionError}</p>}
              {detail.checkoutState === "WAITING_SELLER_CONFIRM" && (
                <div className="reservation-admin-actions">
                  <button className="btn primary" disabled={actionBusy} onClick={() => void runReservationAction("confirm")}>
                    <Icon>check</Icon> XÁC NHẬN ĐƠN
                  </button>
                  <button className="btn secondary-btn" disabled={actionBusy} onClick={() => void runReservationAction("cancel")}>
                    <Icon>inventory</Icon> HỦY / GIẢI PHÓNG HÀNG
                  </button>
                </div>
              )}
              {detail.checkoutState === "READY_TO_SEND" && (
                <button className="btn secondary-btn" disabled={actionBusy} onClick={() => void runReservationAction("cancel")}>
                  <Icon>cancel</Icon> HỦY YÊU CẦU
                </button>
              )}
            </section>
          )}
          {detail.contactChannel === "SHARE" ? (
            <section className="channel-card share-admin-card">
              <h2>
                <span className="channel-icon share-icon"><Icon>share</Icon></span>
                Chia sẻ thủ công
              </h2>
              <StatusBadge status="SHARE_READY" />
              <p>Khách tự mở Messenger của người bán.</p>
              <p>
                BabyJoy không xác minh người bán đã nhận. Giỏ hàng và snapshot
                vẫn được giữ nguyên để đối chiếu.
              </p>
            </section>
          ) : detail.contactChannel === "MESSENGER" ? (
            <section className="channel-card messenger-admin-card">
              <h2>
                <span className="channel-icon messenger-icon">M</span> Messenger
              </h2>
              <StatusBadge status={messengerDelivery} />
              <span className="channel-time">
                {detail.messengerSentAt
                  ? new Date(detail.messengerSentAt).toLocaleString("vi-VN")
                  : "Chưa gửi"}
              </span>
              <p>
                Messenger: {detail.messengerLinked ? "Đã liên kết" : "Chưa liên kết"}
              </p>
              <p>
                Xác nhận: {detail.messengerConfirmedAt
                  ? new Date(detail.messengerConfirmedAt).toLocaleString("vi-VN")
                  : "Chưa xác nhận"}
                <br />Số lần gửi: {detail.messengerAttemptCount}
              </p>
              {detail.messengerLastError && (
                <p className="form-error">
                  {detail.messengerLastErrorCode || "MESSENGER_SEND_FAILED"}: {detail.messengerLastError}
                </p>
              )}
              {messengerDelivery === "FAILED" && (
                <button className="btn secondary-btn" onClick={retryMessenger}>
                  <Icon>send</Icon> THỬ GỬI LẠI MESSENGER
                </button>
              )}
            </section>
          ) : (
            <section className="channel-card legacy-channel-card">
              <h2>
                <span className="channel-icon">history</span> Kênh cũ
              </h2>
              <StatusBadge status="LEGACY" />
              <span className="channel-time">
                {new Date(detail.createdAt).toLocaleString("vi-VN")}
              </span>
              <p>Bản ghi này đến từ kênh cũ và chỉ được giữ để đối chiếu lịch sử.</p>
            </section>
          )}
        </aside>
      </div>
    </AdminShell>
  );
}

export function AdminTaxonomyPage({ type }: { type: "categories" | "tags" }) {
  if (type === "tags") return <AdminTagGroupsPage />;
  const isCategories = type === "categories";
  type CategoryStatusFilter = "ALL" | "ACTIVE" | "HIDDEN";
  type CategoryImagePhase =
    | "idle"
    | "selecting"
    | "validating"
    | "uploading"
    | "processing"
    | "success"
    | "error"
    | "deleting";
  type TaxonomyRow = {
    id: string;
    name: string;
    slug: string;
    description?: string;
    imageKey?: string | null;
    imageUrl?: string | null;
    sortOrder: number;
    isActive: number | boolean;
    productCount?: number;
    groupType?: string | null;
  };
  type CategoryProduct = {
    id: string;
    name: string;
    slug: string;
    status: string;
    selected: number | boolean;
  };
  const [rows, setRows] = useState<TaxonomyRow[]>([]);
  const [editing, setEditing] = useState<TaxonomyRow | null>(null);
  const [categoryProducts, setCategoryProducts] = useState<CategoryProduct[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [categoryImageKey, setCategoryImageKey] = useState<string | null>(null);
  const [categoryImageUrl, setCategoryImageUrl] = useState<string | null>(null);
  const [categoryImagePhase, setCategoryImagePhase] =
    useState<CategoryImagePhase>("idle");
  const pendingCategoryImageKeysRef = useRef(new Set<string>());
  const isCategoryImageBusy = [
    "selecting",
    "validating",
    "uploading",
    "processing",
    "deleting",
  ].includes(categoryImagePhase);
  const categoryImagePhaseLabels: Record<CategoryImagePhase, string> = {
    idle: "",
    selecting: "Đang chọn ảnh...",
    validating: "Đang kiểm tra định dạng và kích thước ảnh...",
    uploading: "Đang tải ảnh lên kho lưu trữ...",
    processing: "Đang tối ưu ảnh...",
    success: "Ảnh đã sẵn sàng. Hãy lưu danh mục để áp dụng.",
    error: "Chưa thể xử lý ảnh. Vui lòng thử lại.",
    deleting: "Đang xóa ảnh...",
  };
  const [categoryStatusFilter, setCategoryStatusFilter] =
    useState<CategoryStatusFilter>("ALL");
  const categoryStatusOptions: Array<[CategoryStatusFilter, string]> = [
    ["ALL", "Tất cả"],
    ["ACTIVE", "Đang hoạt động"],
    ["HIDDEN", "Đã ẩn"],
  ];
  const setCategoryImageState = (row: TaxonomyRow | null) => {
    setCategoryImageKey(row?.imageKey ?? null);
    setCategoryImageUrl(row?.imageUrl ?? null);
    setCategoryImagePhase("idle");
  };
  const releasePendingCategoryImages = useCallback(
    async (keys?: readonly string[]) => {
      const targetKeys = [
        ...new Set(keys?.length ? keys : pendingCategoryImageKeysRef.current),
      ];
      for (const key of targetKeys) {
        try {
          const response = await fetch(
            `/api/admin/category-images/${encodeURIComponent(key)}`,
            { method: "DELETE" },
          );
          if (response.ok) pendingCategoryImageKeysRef.current.delete(key);
        } catch {
          // Giữ key trong bộ nhớ để lần chuyển màn hình kế tiếp có thể thử cleanup lại.
        }
      }
    },
    [],
  );
  useEffect(
    () => () => {
      // Dọn các object đã upload nhưng người dùng chưa lưu danh mục khi rời màn hình.
      void releasePendingCategoryImages();
    },
    [releasePendingCategoryImages],
  );
  const loadRows = async () => {
    const response = await fetch(`/api/admin/${type}`);
    if (!response.ok) throw new Error("TAXONOMY_LOAD_FAILED");
    const body = (await response.json()) as { data?: TaxonomyRow[] };
    const data = (body.data ?? []).map((row) => ({
      ...row,
      isActive: Boolean(row.isActive),
    }));
    setRows(data);
    return data;
  };
  useEffect(() => {
    void loadRows().catch(() => setMessage("Không tải được dữ liệu phân loại từ D1."));
  }, [type]);
  const openCategory = async (row: TaxonomyRow) => {
    if (busy || isCategoryImageBusy) return;
    await releasePendingCategoryImages();
    setEditing(row);
    setCategoryImageState(row);
    if (!isCategories) return;
    const response = await fetch(`/api/admin/categories/${row.id}/products`);
    if (!response.ok) {
      setCategoryProducts([]);
      setMessage("Không tải được danh sách sản phẩm trong danh mục.");
      return;
    }
    const body = (await response.json()) as { data?: CategoryProduct[] };
    setCategoryProducts(body.data ?? []);
  };
  const startNewCategory = async () => {
    if (busy || isCategoryImageBusy) return;
    await releasePendingCategoryImages();
    setEditing(null);
    setCategoryProducts([]);
    setCategoryImageState(null);
    setMessage("");
  };
  const toggleCategoryVisibility = async (row: TaxonomyRow) => {
    if (!isCategories || busy || isCategoryImageBusy) return;
    const isActive = Boolean(row.isActive);
    const confirmation = isActive
      ? `Ẩn danh mục "${row.name}"?\n\nDanh mục sẽ không còn hiển thị trên storefront.\nCác sản phẩm thuộc danh mục vẫn được giữ nguyên và có thể khôi phục khi kích hoạt lại.`
      : `Kích hoạt lại danh mục "${row.name}"?\n\nDanh mục sẽ có thể xuất hiện lại trên storefront cùng các sản phẩm đang hợp lệ thuộc danh mục này.`;
    if (!window.confirm(confirmation)) return;

    setBusy(true);
    setMessage(isActive ? "Đang ẩn danh mục..." : "Đang kích hoạt lại danh mục...");
    const stagedImageKey =
      editing?.id === row.id && categoryImageKey &&
      pendingCategoryImageKeysRef.current.has(categoryImageKey)
        ? categoryImageKey
        : null;
    try {
      const response = await fetch(`/api/admin/categories/${row.id}`, {
        method: isActive ? "DELETE" : "PUT",
        ...(isActive
          ? {}
          : {
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                name: row.name,
                slug: row.slug,
                description: row.description ?? "",
                imageKey:
                  editing?.id === row.id
                    ? categoryImageKey
                    : row.imageKey ?? null,
                sortOrder: row.sortOrder,
                isActive: true,
              }),
            }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setMessage(
          body.error?.message ??
            (isActive ? "Chưa thể ẩn danh mục." : "Chưa thể kích hoạt lại danh mục."),
        );
        return;
      }

      if (isActive && stagedImageKey)
        await releasePendingCategoryImages([stagedImageKey]);
      else if (!isActive && stagedImageKey)
        pendingCategoryImageKeysRef.current.delete(stagedImageKey);

      // Luôn đọc lại danh sách authoritative sau khi đổi trạng thái category.
      const refreshedRows = await loadRows();
      if (editing?.id === row.id) {
        const refreshed = refreshedRows.find((item) => item.id === row.id) ?? null;
        setEditing(refreshed);
        setCategoryImageState(refreshed);
      }
      setMessage(isActive ? "Đã ẩn danh mục." : "Đã kích hoạt lại danh mục.");
    } catch {
      setMessage(
        isActive
          ? "Chưa thể ẩn danh mục. Vui lòng thử lại."
          : "Chưa thể kích hoạt lại danh mục. Vui lòng thử lại.",
      );
    } finally {
      setBusy(false);
    }
  };
  const uploadCategoryImage = async (file: File | undefined) => {
    if (!isCategories || !file || busy || isCategoryImageBusy) return;
    setCategoryImagePhase("selecting");
    setBusy(true);
    try {
      setCategoryImagePhase("validating");
      validateProductImageFiles([file]);
      const { response, optimized } = await optimizeAndUploadProductImage(file, {
        endpoint: "/api/admin/category-images",
        onPhase: (phase, result) => {
          if (phase === "optimizing") {
            setCategoryImagePhase("processing");
            return;
          }
          setCategoryImagePhase("uploading");
          setMessage(
            `Đã tối ưu ${formatProductImageBytes(result?.originalBytes ?? 0)} → ${formatProductImageBytes(result?.optimizedBytes ?? 0)}. Đang tải ảnh lên...`,
          );
        },
      });
      const body = (await response.json().catch(() => ({}))) as {
        key?: string;
        url?: string;
        error?: { message?: string };
      };
      if (!response.ok || !body.key || !body.url)
        throw new Error(body.error?.message ?? "Tải ảnh đại diện thất bại.");

      const previousPendingKey = categoryImageKey &&
        pendingCategoryImageKeysRef.current.has(categoryImageKey)
        ? categoryImageKey
        : null;
      pendingCategoryImageKeysRef.current.add(body.key);
      setCategoryImageKey(body.key);
      setCategoryImageUrl(body.url);
      setCategoryImagePhase("success");
      setMessage(
        `Đã tải ảnh ${formatProductImageBytes(optimized.originalBytes)} → ${formatProductImageBytes(optimized.optimizedBytes)} (${optimized.width}×${optimized.height}). Hãy lưu danh mục để áp dụng.`,
      );
      if (previousPendingKey && previousPendingKey !== body.key)
        await releasePendingCategoryImages([previousPendingKey]);
    } catch (caught) {
      setCategoryImagePhase("error");
      setMessage(
        caught instanceof Error
          ? caught.message
          : "Tải ảnh đại diện thất bại. Vui lòng thử lại.",
      );
    } finally {
      setBusy(false);
    }
  };
  const deleteCategoryImage = async () => {
    if (!isCategories || busy || isCategoryImageBusy || !categoryImageKey) return;
    const pendingKey = pendingCategoryImageKeysRef.current.has(categoryImageKey)
      ? categoryImageKey
      : null;
    if (pendingKey) {
      await releasePendingCategoryImages([pendingKey]);
      setCategoryImageState(editing);
      setMessage("Đã hủy ảnh mới; ảnh hiện tại của danh mục vẫn được giữ lại.");
      return;
    }
    if (!editing) {
      setCategoryImageState(null);
      return;
    }
    setBusy(true);
    setCategoryImagePhase("deleting");
    setMessage("Đang xóa ảnh...");
    try {
      const response = await fetch(`/api/admin/categories/${editing.id}/image`, {
        method: "DELETE",
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok)
        throw new Error(body.error?.message ?? "Chưa thể xóa ảnh đại diện.");
      const refreshedRows = await loadRows();
      const refreshed = refreshedRows.find((row) => row.id === editing.id) ?? null;
      setEditing(refreshed);
      setCategoryImageState(refreshed);
      setMessage("Đã xóa ảnh đại diện danh mục.");
    } catch (caught) {
      setCategoryImagePhase("error");
      setMessage(
        caught instanceof Error
          ? caught.message
          : "Chưa thể xóa ảnh đại diện. Vui lòng thử lại.",
      );
    } finally {
      setBusy(false);
    }
  };
  const saveTaxonomyRow = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || isCategoryImageBusy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(
        editing ? `/api/admin/${type}/${editing.id}` : `/api/admin/${type}`,
        {
          method: editing ? "PUT" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: form.get("name"),
            slug: form.get("slug"),
            description: form.get("description"),
            imageKey: isCategories ? categoryImageKey : null,
            sortOrder: Number(form.get("sortOrder")),
            isActive: form.get("isActive") === "on",
            groupType: form.get("groupType") || null,
          }),
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        id?: string;
        error?: { message?: string };
      };
      if (!response.ok) {
        setMessage(body.error?.message ?? "Chưa thể lưu phân loại.");
        if (isCategories) {
          await releasePendingCategoryImages();
          setCategoryImageState(editing);
          setCategoryImagePhase("error");
        }
        return;
      }
      if (isCategories) {
        // Sau khi D1 đã lưu, key không còn là ảnh tạm; không gọi discard để tránh một round-trip thừa.
        if (categoryImageKey)
          pendingCategoryImageKeysRef.current.delete(categoryImageKey);
      }
      if (isCategories && editing) {
        const relationResponse = await fetch(
          `/api/admin/categories/${editing.id}/products`,
          {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              productIds: categoryProducts.filter((item) => item.selected).map((item) => item.id),
            }),
          },
        );
        if (!relationResponse.ok) {
          setMessage("Đã lưu nhóm nhưng chưa thể cập nhật danh sách sản phẩm.");
          return;
        }
      }
      setMessage("Đã lưu phân loại và quan hệ sản phẩm.");
      setEditing(null);
      setCategoryProducts([]);
      setCategoryImageState(null);
      await loadRows();
    } catch {
      if (isCategories) {
        await releasePendingCategoryImages();
        setCategoryImageState(editing);
        setCategoryImagePhase("error");
      }
      setMessage("Chưa thể lưu phân loại. Vui lòng thử lại.");
    } finally {
      setBusy(false);
    }
  };
  const deleteTaxonomyRow = async () => {
    if (!editing || busy || isCategoryImageBusy) return;
    const label = isCategories ? "danh mục" : "tag";
    const confirmation = isCategories
      ? `Xóa vĩnh viễn danh mục "${editing.name}"? Sản phẩm thuộc danh mục này sẽ không bị xóa. Hành động này không thể hoàn tác.`
      : `Xóa vĩnh viễn tag "${editing.name}"? Sản phẩm sử dụng tag này sẽ không bị xóa. Hành động này không thể hoàn tác.`;
    if (!window.confirm(confirmation)) return;

    setBusy(true);
    setMessage("Đang xóa vĩnh viễn...");
    try {
      if (isCategories) await releasePendingCategoryImages();
      const response = await fetch(
        `/api/admin/${type}/${editing.id}/permanent`,
        { method: "DELETE" },
      );
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setMessage(body.error?.message ?? `Chưa thể xóa ${label}.`);
        return;
      }

      // Xóa row tại chỗ để UI không giữ taxonomy đã bị xóa trong lúc refetch.
      setRows((current) => current.filter((row) => row.id !== editing.id));
      setEditing(null);
      setCategoryProducts([]);
      setCategoryImageState(null);
      try {
        await loadRows();
        setMessage(`Đã xóa ${label} vĩnh viễn.`);
      } catch {
        setMessage(`Đã xóa ${label}; danh sách sẽ được làm mới ở lần tải sau.`);
      }
    } catch {
      setMessage(`Chưa thể xóa ${label}. Vui lòng thử lại.`);
    } finally {
      setBusy(false);
    }
  };
  const visibleRows = isCategories
    ? rows.filter((row) =>
        categoryStatusFilter === "ALL" ||
        (categoryStatusFilter === "ACTIVE"
          ? Boolean(row.isActive)
          : !Boolean(row.isActive)),
      )
    : rows;
  return (
    <AdminShell title={isCategories ? "Danh Mục" : "Tags"}>
      <div className="admin-page-heading">
        <div>
          <h1>{isCategories ? "Danh mục" : "Tags"}</h1>
          <p>
            {isCategories
              ? "Quản lý nhóm sản phẩm dinh dưỡng"
              : "Quản lý đặc tính và độ tuổi sản phẩm"}
          </p>
        </div>
        <button
          className="btn primary"
          type="button"
          disabled={busy || isCategoryImageBusy}
          onClick={() => void startNewCategory()}
        >
          <Icon>add</Icon> THÊM {isCategories ? "DANH MỤC" : "TAG"}
        </button>
      </div>
      {isCategories ? (
        <div
          className="filter-tags taxonomy-status-filter"
          role="group"
          aria-label="Lọc trạng thái danh mục"
        >
          <span>Trạng thái:</span>
          {categoryStatusOptions.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={categoryStatusFilter === value ? "active" : ""}
              aria-pressed={categoryStatusFilter === value}
              onClick={() => setCategoryStatusFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      <section className="admin-table-card taxonomy-card">
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Tên</th>
                <th>Slug</th>
                <th>{isCategories ? "Products" : "Nhóm"}</th>
                <th>Thứ tự</th>
                <th>Trạng thái</th>
                <th>Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.length ? visibleRows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <b>{row.name}</b>
                  </td>
                  <td>{row.slug}</td>
                  <td>{isCategories ? (row.productCount ?? 0) : (row.groupType ?? "Đặc tính")}</td>
                  <td>{row.sortOrder}</td>
                  <td>
                    <StatusBadge status={row.isActive ? "ACTIVE" : "HIDDEN"} />
                  </td>
                  <td>
                    <div className="taxonomy-row-actions">
                      <button
                        type="button"
                        disabled={busy || isCategoryImageBusy}
                        aria-label={`Sửa ${row.name}`}
                        title={`Sửa ${row.name}`}
                        onClick={() => void openCategory(row)}
                      >
                      <Icon>edit</Icon>
                      </button>
                      {isCategories ? (
                        <button
                          className="taxonomy-visibility-btn"
                          type="button"
                          disabled={busy || isCategoryImageBusy}
                          onClick={() => void toggleCategoryVisibility(row)}
                        >
                          <Icon>{row.isActive ? "visibility_off" : "restore"}</Icon>
                          {row.isActive ? "ẨN DANH MỤC" : "KÍCH HOẠT LẠI"}
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              )) : (
                <tr>
                  <td colSpan={6}>
                    {isCategories
                      ? "Không có danh mục phù hợp với bộ lọc."
                      : "Không có tag phù hợp."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      <form className="editor-card taxonomy-editor" onSubmit={saveTaxonomyRow} key={editing?.id ?? "new"}>
        <div className="editor-card-title">
          <span><Icon>category</Icon><h2>{editing ? "Sửa phân loại" : "Thêm phân loại"}</h2></span>
        </div>
        <div className="form-grid">
          <label>Tên *<input name="name" required defaultValue={editing?.name} /></label>
          <label>Slug<input name="slug" defaultValue={editing?.slug} /></label>
        </div>
        {isCategories ? (
          <>
            <label>Mô tả<textarea name="description" defaultValue={editing?.description} /></label>
            <section className="taxonomy-image-control" aria-label="Ảnh đại diện danh mục">
              <div className="taxonomy-image-heading">
                <h3>Ảnh đại diện danh mục</h3>
                <p>Ảnh sẽ được kiểm tra và tối ưu tự động trước khi sử dụng.</p>
              </div>
              {categoryImageKey ? (
                <>
                  <div className="taxonomy-image-preview">
                    <ProductImage
                      className="storefront-product-media"
                      r2Key={categoryImageKey}
                      url={categoryImageUrl}
                      alt={editing?.name ?? "Ảnh đại diện danh mục"}
                    />
                  </div>
                  <div className="taxonomy-image-actions">
                    <label className="btn taxonomy-image-picker">
                      <Icon>upload</Icon> THAY ẢNH
                      <input
                        name="file"
                        type="file"
                        accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                        disabled={busy || isCategoryImageBusy}
                        onChange={(event) => {
                          const file = event.currentTarget.files?.[0];
                          event.currentTarget.value = "";
                          void uploadCategoryImage(file);
                        }}
                      />
                    </label>
                    <button
                      className="taxonomy-delete-btn"
                      type="button"
                      disabled={busy || isCategoryImageBusy}
                      onClick={() => void deleteCategoryImage()}
                    >
                      <Icon>delete</Icon> XÓA ẢNH
                    </button>
                  </div>
                </>
              ) : (
                <label className="taxonomy-image-picker taxonomy-image-empty">
                  <Icon>add_photo_alternate</Icon>
                  <span>TẢI ẢNH LÊN</span>
                  <small>JPG, PNG hoặc WebP</small>
                  <input
                    name="file"
                    type="file"
                    accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                    disabled={busy || isCategoryImageBusy}
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      void uploadCategoryImage(file);
                    }}
                  />
                </label>
              )}
              <small className="taxonomy-image-status" role="status" aria-live="polite">
                {categoryImagePhaseLabels[categoryImagePhase]}
              </small>
            </section>
          </>
        ) : (
          <label>Nhóm tag<input name="groupType" defaultValue={editing?.groupType ?? "ATTRIBUTE"} /></label>
        )}
        <div className="form-grid">
          <label>Thứ tự<input name="sortOrder" type="number" defaultValue={editing?.sortOrder ?? rows.length + 1} /></label>
          <label className="taxonomy-status-field">
            <span>{isCategories ? "Trạng thái danh mục" : "Trạng thái tag"}</span>
            <span className="taxonomy-status-checkbox">
              <input
                name="isActive"
                type="checkbox"
                defaultChecked={editing ? Boolean(editing.isActive) : true}
              />
              <span>Đang hoạt động</span>
            </span>
            <small className="field-help">
              {isCategories
                ? editing && !Boolean(editing.isActive)
                  ? "Danh mục đang bị ẩn khỏi storefront nhưng dữ liệu và quan hệ sản phẩm vẫn được giữ lại."
                  : "Danh mục có thể xuất hiện trên storefront."
                : "Tag đang hoạt động có thể được sử dụng trong các lựa chọn sản phẩm."}
            </small>
          </label>
        </div>
        {isCategories && editing && (
          <section className="category-product-manager">
            <h3>Sản phẩm trong nhóm ({categoryProducts.filter((item) => item.selected).length})</h3>
            <div className="selected-tags taxonomy-choices">
              {categoryProducts.map((product) => (
                <label key={product.id} className="category-product-choice">
                  <input
                    type="checkbox"
                    aria-label={`Chọn ${product.name}`}
                    checked={Boolean(product.selected)}
                    onChange={(event) =>
                      setCategoryProducts((current) => current.map((item) =>
                        item.id === product.id ? { ...item, selected: event.target.checked } : item,
                      ))
                    }
                  />
                  <span className="category-product-copy">
                    <span>{product.name}</span>
                    <StatusBadge status={product.status} />
                  </span>
                </label>
              ))}
            </div>
          </section>
        )}
        <div className="editor-heading">
          <span>{message}</span>
          <div>
            {isCategories && editing ? (
              <button
                className="taxonomy-visibility-btn"
                type="button"
                disabled={busy || isCategoryImageBusy}
                onClick={() => void toggleCategoryVisibility(editing)}
              >
                <Icon>{editing.isActive ? "visibility_off" : "restore"}</Icon>
                {editing.isActive ? "ẨN DANH MỤC" : "KÍCH HOẠT LẠI"}
              </button>
            ) : null}
            {editing ? (
              <button
                className="taxonomy-delete-btn"
                type="button"
                disabled={busy || isCategoryImageBusy}
                onClick={() => void deleteTaxonomyRow()}
              >
                <Icon>delete</Icon> XÓA VĨNH VIỄN
              </button>
            ) : null}
            <button
              className="btn primary"
              type="submit"
              disabled={busy || isCategoryImageBusy}
            >
              <Icon>save</Icon> {busy ? "ĐANG XỬ LÝ..." : "LƯU"}
            </button>
          </div>
        </div>
      </form>
    </AdminShell>
  );
}

function AdminTagGroupsPage() {
  const [groups, setGroups] = useState<CatalogTagGroup[]>([]);
  const [editingGroup, setEditingGroup] = useState<CatalogTagGroup | null>(null);
  const [expandedGroupId, setExpandedGroupId] = useState<string | null>(null);
  const [editingTag, setEditingTag] = useState<{
    groupId: string;
    tag: CatalogTagGroup["tags"][number] | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const loadGroups = async () => {
    const response = await fetch("/api/admin/tag-groups");
    if (!response.ok) throw new Error("TAG_GROUP_LOAD_FAILED");
    const body = (await response.json()) as {
      data?: CatalogTagGroup[];
    };
    setGroups(body.data ?? []);
  };

  useEffect(() => {
    void loadGroups().catch(() =>
      setMessage("Không tải được nhóm tag từ D1. Hãy chạy migration mới nhất."),
    );
  }, []);

  const saveGroup = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const response = await fetch(
        editingGroup
          ? `/api/admin/tag-groups/${editingGroup.id}`
          : "/api/admin/tag-groups",
        {
          method: editingGroup ? "PUT" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: form.get("name"),
            slug: form.get("slug"),
            displayName: form.get("displayName"),
            assignmentMode: form.get("assignmentMode"),
            isActive: form.get("isActive") === "on",
            isFilterable: form.get("isFilterable") === "on",
            sortOrder: Number(form.get("sortOrder")),
          }),
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setMessage(body.error?.message ?? "Chưa thể lưu nhóm tag.");
        return;
      }
      setEditingGroup(null);
      await loadGroups();
      setMessage("Đã lưu nhóm tag.");
    } catch {
      setMessage("Chưa thể lưu nhóm tag. Vui lòng thử lại.");
    } finally {
      setBusy(false);
    }
  };

  const saveTag = async (
    event: React.FormEvent<HTMLFormElement>,
    groupId: string,
    tag: CatalogTagGroup["tags"][number] | null,
  ) => {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const response = await fetch(
        tag
          ? `/api/admin/tag-groups/${groupId}/tags/${tag.id}`
          : `/api/admin/tag-groups/${groupId}/tags`,
        {
          method: tag ? "PUT" : "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: form.get("name"),
            slug: form.get("slug"),
            displayName: form.get("displayName"),
            isActive: form.get("isActive") === "on",
            showBadge: form.get("showBadge") === "on",
            sortOrder: Number(form.get("sortOrder")),
          }),
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setMessage(body.error?.message ?? "Chưa thể lưu tag.");
        return;
      }
      setEditingTag(null);
      await loadGroups();
      setMessage("Đã lưu tag.");
    } catch {
      setMessage("Chưa thể lưu tag. Vui lòng thử lại.");
    } finally {
      setBusy(false);
    }
  };

  const toggleGroup = async (group: CatalogTagGroup) => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/tag-groups/${group.id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: group.name,
          slug: group.slug,
          displayName: group.displayName,
          assignmentMode: group.assignmentMode,
          isActive: !group.isActive,
          isFilterable: group.isFilterable,
          sortOrder: group.sortOrder,
        }),
      });
      if (!response.ok) throw new Error("TAG_GROUP_UPDATE_FAILED");
      await loadGroups();
      setMessage(group.isActive ? "Đã ẩn nhóm khỏi storefront." : "Đã kích hoạt nhóm tag.");
    } catch {
      setMessage("Chưa thể đổi trạng thái nhóm tag.");
    } finally {
      setBusy(false);
    }
  };

  const deleteGroup = async (group: CatalogTagGroup) => {
    if (busy || group.systemKey) return;
    if (!window.confirm(`Xóa nhóm "${group.displayName}"? Nhóm chỉ xóa được khi không còn tag.`)) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/tag-groups/${group.id}`, {
        method: "DELETE",
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setMessage(body.error?.message ?? "Chưa thể xóa nhóm tag.");
        return;
      }
      if (expandedGroupId === group.id) setExpandedGroupId(null);
      if (editingGroup?.id === group.id) setEditingGroup(null);
      await loadGroups();
      setMessage("Đã xóa nhóm tag.");
    } catch {
      setMessage("Chưa thể xóa nhóm tag.");
    } finally {
      setBusy(false);
    }
  };

  const toggleTag = async (group: CatalogTagGroup, tag: CatalogTagGroup["tags"][number]) => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/tag-groups/${group.id}/tags/${tag.id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: tag.name,
          slug: tag.slug,
          displayName: tag.displayName ?? tag.name,
          isActive: !tag.isActive,
          showBadge: tag.showBadge,
          sortOrder: tag.sortOrder,
        }),
      });
      if (!response.ok) throw new Error("TAG_UPDATE_FAILED");
      await loadGroups();
      setMessage(tag.isActive ? "Đã ẩn tag." : "Đã kích hoạt tag.");
    } catch {
      setMessage("Chưa thể đổi trạng thái tag.");
    } finally {
      setBusy(false);
    }
  };

  const deleteTag = async (
    group: CatalogTagGroup,
    tag: CatalogTagGroup["tags"][number],
  ) => {
    if (busy || tag.systemKey) return;
    if (!window.confirm(`Xóa tag "${tag.displayName ?? tag.name}"?`)) return;
    setBusy(true);
    try {
      const response = await fetch(`/api/admin/tag-groups/${group.id}/tags/${tag.id}`, {
        method: "DELETE",
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!response.ok) {
        setMessage(body.error?.message ?? "Chưa thể xóa tag.");
        return;
      }
      await loadGroups();
      setMessage("Đã xóa tag; quan hệ variant được dọn theo FK.");
    } catch {
      setMessage("Chưa thể xóa tag.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <AdminShell title="Tags">
      <div className="admin-page-heading">
        <div>
          <h1>Nhóm bộ lọc</h1>
          <p>Quản lý Tag Group và các tag được gán cho từng phân loại.</p>
        </div>
        <button className="btn primary" type="button" onClick={() => setEditingGroup(null)}>
          <Icon>add</Icon> THÊM NHÓM
        </button>
      </div>
      {message && <p className="form-message">{message}</p>}
      <div className="tag-group-admin-list">
        {groups.map((group) => (
          <section className="admin-table-card tag-group-admin-card" key={group.id}>
            <div className="tag-group-admin-heading">
              <button
                type="button"
                className="tag-group-admin-toggle"
                onClick={() => {
                  setExpandedGroupId(expandedGroupId === group.id ? null : group.id);
                  setEditingTag(null);
                }}
                aria-expanded={expandedGroupId === group.id}
              >
                <Icon>{expandedGroupId === group.id ? "expand_less" : "expand_more"}</Icon>
                <span>
                  <b>{group.displayName}</b>
                  <small>{group.tags.length} tags · {group.assignmentMode}</small>
                  <small className="tag-group-admin-tag-summary">
                    {group.tags.map((tag) => tag.displayName ?? tag.name).join(", ")}
                  </small>
                </span>
              </button>
              <div className="tag-group-admin-actions">
                <StatusBadge status={group.isActive ? "ACTIVE" : "HIDDEN"} />
                <span className="tag-group-filter-state">
                  {group.isFilterable ? "Hiển thị storefront" : "Không hiển thị filter"}
                </span>
                <button type="button" onClick={() => setEditingGroup(group)} aria-label={`Sửa ${group.displayName}`}>
                  <Icon>edit</Icon>
                </button>
                <button type="button" disabled={busy} onClick={() => void toggleGroup(group)}>
                  <Icon>{group.isActive ? "visibility_off" : "restore"}</Icon>
                </button>
                {!group.systemKey && (
                  <button type="button" disabled={busy} onClick={() => void deleteGroup(group)} aria-label={`Xóa ${group.displayName}`}>
                    <Icon>delete</Icon>
                  </button>
                )}
              </div>
            </div>
            {expandedGroupId === group.id && (
              <div className="tag-group-admin-content">
                <div className="tag-group-admin-tags">
                  {group.tags.map((tag) => (
                    <div className="tag-group-admin-tag" key={tag.id}>
                      <span>
                        <Tag tone={tag.isActive === false ? "neutral" : "secondary"}>
                          {tag.displayName ?? tag.name}
                        </Tag>
                        {tag.systemKey && <small>{tag.systemKey}</small>}
                      </span>
                      <span className="taxonomy-row-actions">
                        <StatusBadge status={tag.isActive ? "ACTIVE" : "HIDDEN"} />
                        <button type="button" onClick={() => setEditingTag({ groupId: group.id, tag })}>
                          <Icon>edit</Icon>
                        </button>
                        <button type="button" disabled={busy} onClick={() => void toggleTag(group, tag)}>
                          <Icon>{tag.isActive ? "visibility_off" : "restore"}</Icon>
                        </button>
                        {!tag.systemKey && (
                          <button type="button" disabled={busy} onClick={() => void deleteTag(group, tag)}>
                            <Icon>delete</Icon>
                          </button>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
                <button
                  className="outline-add"
                  type="button"
                  onClick={() => setEditingTag({ groupId: group.id, tag: null })}
                >
                  <Icon>add</Icon> Thêm tag
                </button>
                {editingTag?.groupId === group.id && (
                  <form
                    className="tag-group-tag-editor"
                    key={editingTag.tag?.id ?? "new-tag"}
                    onSubmit={(event) => void saveTag(event, group.id, editingTag.tag)}
                  >
                    <div className="form-grid">
                      <label>Tên *<input name="name" required defaultValue={editingTag.tag?.name} /></label>
                      <label>Display name<input name="displayName" defaultValue={editingTag.tag?.displayName ?? editingTag.tag?.name} /></label>
                      <label>Slug<input name="slug" defaultValue={editingTag.tag?.slug} /></label>
                      <label>Thứ tự<input name="sortOrder" type="number" defaultValue={editingTag.tag?.sortOrder ?? group.tags.length + 1} /></label>
                    </div>
                    {editingTag.tag?.systemKey && <small className="field-help">System key: {editingTag.tag.systemKey} (không thể sửa)</small>}
                    <div className="taxonomy-inline-options">
                      <label><input name="isActive" type="checkbox" defaultChecked={editingTag.tag ? editingTag.tag.isActive !== false : true} /> Đang hoạt động</label>
                      <label><input name="showBadge" type="checkbox" disabled={Boolean(editingTag.tag?.systemKey)} defaultChecked={Boolean(editingTag.tag?.showBadge)} /> Hiện badge</label>
                    </div>
                    <button className="btn primary" type="submit" disabled={busy}>LƯU TAG</button>
                  </form>
                )}
              </div>
            )}
          </section>
        ))}
      </div>
      <form className="editor-card taxonomy-editor tag-group-editor" onSubmit={saveGroup} key={editingGroup?.id ?? "new-group"}>
        <div className="editor-card-title">
          <span><Icon>filter_alt</Icon><h2>{editingGroup ? "Sửa nhóm tag" : "Thêm nhóm tag"}</h2></span>
        </div>
        <div className="form-grid">
          <label>Tên hệ thống *<input name="name" required defaultValue={editingGroup?.name} /></label>
          <label>Slug<input name="slug" defaultValue={editingGroup?.slug} /></label>
          <label>Tên hiển thị *<input name="displayName" required defaultValue={editingGroup?.displayName} /></label>
          <label>Thứ tự<input name="sortOrder" type="number" defaultValue={editingGroup?.sortOrder ?? groups.length + 1} /></label>
        </div>
        {editingGroup?.systemKey && <small className="field-help">System key: {editingGroup.systemKey} (không thể sửa)</small>}
        <div className="form-grid">
          <label>Kiểu gán
            <select name="assignmentMode" disabled={Boolean(editingGroup?.systemKey)} defaultValue={editingGroup?.assignmentMode ?? "MULTI"}>
              <option value="SINGLE">SINGLE · một tag/variant</option>
              <option value="MULTI">MULTI · nhiều tag/variant</option>
            </select>
          </label>
          <label className="taxonomy-status-field"><span>Storefront filter</span><span className="taxonomy-status-checkbox"><input name="isFilterable" type="checkbox" disabled={editingGroup?.systemKey === "merchandising"} defaultChecked={editingGroup ? editingGroup.isFilterable : true} /><span>Hiển thị trong bộ lọc</span></span></label>
          <label className="taxonomy-status-field"><span>Trạng thái</span><span className="taxonomy-status-checkbox"><input name="isActive" type="checkbox" defaultChecked={editingGroup ? editingGroup.isActive : true} /><span>Đang hoạt động</span></span></label>
        </div>
        <button className="btn primary" type="submit" disabled={busy}><Icon>save</Icon> LƯU NHÓM</button>
      </form>
    </AdminShell>
  );
}

function formatCronHealthMetric(value: number | null | undefined, suffix = "") {
  return typeof value === "number" ? `${value}${suffix}` : "—";
}

function CronHealthCard({
  data,
  unavailable,
  refresh,
}: {
  data: CronHealthData;
  unavailable: boolean;
  refresh: () => void;
}) {
  const lastRun = data.lastRun;
  return (
    <section className="editor-card settings-card cron-health-card">
      <div className="editor-card-title cron-health-card-title">
        <span>
          <Icon>monitor_heart</Icon>
          <h2>Tình trạng tác vụ giữ hàng</h2>
        </span>
        <span className={`cron-health-status cron-health-status-${data.health.toLowerCase()}`}>
          {CRON_HEALTH_LABELS[data.health]}
        </span>
      </div>
      <p>
        Theo dõi lần chạy gần nhất của tác vụ giải phóng reservation đã hết hạn.
        Trang này chỉ đọc trạng thái và không kích hoạt cleanup.
      </p>
      {unavailable && (
        <p className="cron-health-unavailable">
          Chưa tải được dữ liệu trạng thái. Vui lòng thử lại.
        </p>
      )}
      <dl className="cron-health-metrics">
        <div>
          <dt>Lần chạy gần nhất</dt>
          <dd>{formatCronHealthTimestamp(data.lastAttemptAt)}</dd>
        </div>
        <div>
          <dt>Lần thành công gần nhất</dt>
          <dd>{formatCronHealthTimestamp(data.lastSuccessAt)}</dd>
        </div>
        <div>
          <dt>Bản ghi kiểm tra</dt>
          <dd>{formatCronHealthMetric(lastRun?.candidateCount)}</dd>
        </div>
        <div>
          <dt>Đã giải phóng</dt>
          <dd>{formatCronHealthMetric(lastRun?.releasedCount)}</dd>
        </div>
        <div>
          <dt>Bản ghi lỗi</dt>
          <dd>{formatCronHealthMetric(lastRun?.failedCount)}</dd>
        </div>
        <div>
          <dt>Thời gian xử lý</dt>
          <dd>{formatCronHealthMetric(lastRun?.durationMs, " ms")}</dd>
        </div>
        <div>
          <dt>Lịch chạy</dt>
          <dd>{data.schedule} (mỗi phút)</dd>
        </div>
      </dl>
      <button className="btn secondary-btn" type="button" onClick={refresh}>
        <Icon>refresh</Icon> Làm mới trạng thái
      </button>
    </section>
  );
}

function CronHealthCardFromContext() {
  return <CronHealthCard {...useAdminCronHealth()} />;
}

function sameStoreSettings(left: StoreSettings, right: StoreSettings) {
  return (
    left.displayName === right.displayName &&
    left.contactEmail === right.contactEmail &&
    left.contactPhone === right.contactPhone
  );
}

export function AdminSettingsPage() {
  const [storeSettingsForm, setStoreSettingsForm] = useState<StoreSettings>(
    DEFAULT_STORE_SETTINGS,
  );
  const [storeSettingsInitial, setStoreSettingsInitial] =
    useState<StoreSettings | null>(null);
  const [storeSettingsLoadState, setStoreSettingsLoadState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [storeSettingsSaving, setStoreSettingsSaving] = useState(false);
  const [storeSettingsMessage, setStoreSettingsMessage] = useState("");
  const [storeSettingsError, setStoreSettingsError] = useState("");
  const storeSettingsRequestId = useRef(0);
  const storeSettingsSavingRef = useRef(false);
  const [seller, setSeller] = useState({
    displayName: "",
    label: "Người bán BabyJoy",
    messengerUrl: "",
    avatarKey: "",
    avatarUrl: "",
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [storefrontTtlDays, setStorefrontTtlDays] = useState("15");
  const [storefrontTtlBusy, setStorefrontTtlBusy] = useState(false);
  const [storefrontTtlMessage, setStorefrontTtlMessage] = useState("");
  const [storefrontTtlError, setStorefrontTtlError] = useState("");
  const [checkoutReservationMinutes, setCheckoutReservationMinutes] = useState(
    String(DEFAULT_CHECKOUT_RESERVATION_MINUTES),
  );
  const [checkoutReservationBusy, setCheckoutReservationBusy] = useState(false);
  const [checkoutReservationMessage, setCheckoutReservationMessage] = useState("");
  const [checkoutReservationError, setCheckoutReservationError] = useState("");
  const avatarInput = useRef<HTMLInputElement>(null);
  const storeSettingsDirty = Boolean(
    storeSettingsInitial &&
      !sameStoreSettings(storeSettingsForm, storeSettingsInitial),
  );

  const loadStoreSettings = useCallback(async () => {
    const requestId = ++storeSettingsRequestId.current;
    setStoreSettingsLoadState("loading");
    setStoreSettingsError("");
    try {
      const next = await getAdminStoreSettings();
      if (storeSettingsRequestId.current !== requestId) return;
      setStoreSettingsForm(next);
      setStoreSettingsInitial(next);
      setStoreSettingsMessage("");
      setStoreSettingsLoadState("ready");
    } catch {
      if (storeSettingsRequestId.current !== requestId) return;
      setStoreSettingsLoadState("error");
      setStoreSettingsError("Không tải được thông tin cửa hàng từ D1.");
    }
  }, []);

  useEffect(() => {
    void loadStoreSettings();
  }, [loadStoreSettings]);

  const updateStoreSetting = <K extends keyof StoreSettings>(
    field: K,
    value: StoreSettings[K],
  ) => {
    setStoreSettingsForm((current) => ({ ...current, [field]: value }));
    setStoreSettingsMessage("");
    setStoreSettingsError("");
  };

  const saveStoreSettings = useCallback(async () => {
    if (storeSettingsSavingRef.current || !storeSettingsInitial) return;
    storeSettingsSavingRef.current = true;
    setStoreSettingsSaving(true);
    setStoreSettingsError("");
    setStoreSettingsMessage("");
    try {
      const canonical = await saveAdminStoreSettings(storeSettingsForm);
      setStoreSettingsForm(canonical);
      setStoreSettingsInitial(canonical);
      setStoreSettingsMessage("Đã lưu thông tin cửa hàng.");
    } catch (caught) {
      setStoreSettingsError(
        caught instanceof Error
          ? caught.message
          : "Chưa thể lưu thông tin cửa hàng.",
      );
    } finally {
      storeSettingsSavingRef.current = false;
      setStoreSettingsSaving(false);
    }
  }, [storeSettingsForm, storeSettingsInitial]);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/admin/settings/seller")
      .then(async (response) => {
        if (!response.ok) throw new Error("SETTINGS_LOAD_FAILED");
        return response.json() as Promise<{
          data: {
            displayName: string;
            label: string;
            messengerUrl: string;
            avatarKey: string | null;
            avatarUrl: string | null;
          };
        }>;
      })
      .then((body) => {
        if (!cancelled)
          setSeller({
            ...body.data,
            avatarKey: body.data.avatarKey ?? "",
            avatarUrl: body.data.avatarUrl ?? "",
          });
      })
      .catch(() => {
        if (!cancelled) setError("Không tải được cấu hình người bán từ D1.");
      });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/admin/settings/checkout")
      .then(async (response) => {
        if (!response.ok) throw new Error("CHECKOUT_SETTINGS_LOAD_FAILED");
        return response.json() as Promise<{
          data?: { checkoutReservationMinutes?: number };
        }>;
      })
      .then((body) => {
        const minutes = body.data?.checkoutReservationMinutes;
        if (!cancelled && typeof minutes === "number")
          setCheckoutReservationMinutes(String(minutes));
      })
      .catch(() => {
        if (!cancelled)
          setCheckoutReservationError("Không tải được thời gian giữ hàng.");
      });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    let cancelled = false;
    void fetch("/api/admin/settings")
      .then(async (response) => {
        if (!response.ok) throw new Error("STOREFRONT_SETTINGS_LOAD_FAILED");
        return response.json() as Promise<{
          data?: { storefrontSessionTtlSeconds?: number };
        }>;
      })
      .then((body) => {
        const seconds = body.data?.storefrontSessionTtlSeconds;
        if (!cancelled && typeof seconds === "number")
          setStorefrontTtlDays(String(seconds / 86400));
      })
      .catch(() => {
        if (!cancelled)
          setStorefrontTtlError("Không tải được thời hạn session storefront.");
      });
    return () => {
      cancelled = true;
    };
  }, []);
  const uploadAvatar = async (file: File) => {
    setBusy(true);
    setError("");
    try {
      const { response } = await optimizeAndUploadProductImage(file, {
        endpoint: "/api/admin/images",
        onPhase: (phase, optimized) => {
          if (phase === "optimizing") {
            setMessage("Đang tối ưu ảnh...");
            return;
          }
          setMessage(
            `Đã tối ưu ${formatProductImageBytes(optimized?.originalBytes ?? 0)} → ${formatProductImageBytes(optimized?.optimizedBytes ?? 0)}. Đang tải ảnh lên...`,
          );
        },
      });
      const body = (await response.json()) as {
        key?: string;
        url?: string;
        error?: { message?: string };
      };
      if (!response.ok || !body.key)
        throw new Error(body.error?.message || "Chưa thể tải ảnh đại diện.");
      setSeller((current) => ({
        ...current,
        avatarKey: body.key ?? "",
        avatarUrl: body.url ?? "",
      }));
      setMessage("Ảnh đã tải lên. Hãy lưu cài đặt để áp dụng.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Chưa thể tải ảnh.");
    } finally {
      setBusy(false);
    }
  };
  const save = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/admin/settings/seller", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          displayName: seller.displayName,
          label: seller.label,
          messengerUrl: seller.messengerUrl,
          avatarKey: seller.avatarKey || null,
        }),
      });
      const body = (await response.json()) as {
        data?: typeof seller;
        error?: { message?: string };
      };
      if (!response.ok)
        throw new Error(body.error?.message || "Chưa thể lưu cài đặt.");
      if (body.data)
        setSeller({
          ...body.data,
          avatarKey: body.data.avatarKey ?? "",
          avatarUrl: body.data.avatarUrl ?? "",
        });
      setMessage("Đã lưu liên hệ người bán.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Chưa thể lưu cài đặt.");
    } finally {
      setBusy(false);
    }
  };
  const saveStorefrontTtl = async () => {
    setStorefrontTtlBusy(true);
    setStorefrontTtlError("");
    setStorefrontTtlMessage("");
    try {
      const days = Number(storefrontTtlDays);
      if (!Number.isFinite(days) || days < 1 / 24 || days > 365)
        throw new Error("Thời hạn phải từ 1 giờ đến 365 ngày.");
      const response = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          storefrontSessionTtlSeconds: Math.round(days * 86400),
        }),
      });
      if (!response.ok) {
        const body = (await response.json()) as {
          error?: { message?: string };
        };
        throw new Error(body.error?.message || "Chưa thể lưu thời hạn session.");
      }
      setStorefrontTtlMessage("Đã lưu. Chỉ session cấp mới sẽ dùng TTL này.");
    } catch (caught) {
      setStorefrontTtlError(
        caught instanceof Error ? caught.message : "Chưa thể lưu thời hạn session.",
      );
    } finally {
      setStorefrontTtlBusy(false);
    }
  };
  const saveCheckoutReservation = async () => {
    setCheckoutReservationBusy(true);
    setCheckoutReservationError("");
    setCheckoutReservationMessage("");
    const minutes = Number(checkoutReservationMinutes);
    if (!Number.isSafeInteger(minutes)) {
      setCheckoutReservationError("Thời gian giữ hàng phải là số phút nguyên.");
      setCheckoutReservationBusy(false);
      return;
    }
    if (minutes < MIN_CHECKOUT_RESERVATION_MINUTES) {
      setCheckoutReservationError("Thời gian giữ hàng tối thiểu là 3 phút.");
      setCheckoutReservationBusy(false);
      return;
    }
    if (minutes > MAX_CHECKOUT_RESERVATION_MINUTES) {
      setCheckoutReservationError("Thời gian giữ hàng tối đa là 24 giờ.");
      setCheckoutReservationBusy(false);
      return;
    }
    try {
      const response = await fetch("/api/admin/settings/checkout", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ checkoutReservationMinutes: minutes }),
      });
      const body = (await response.json()) as {
        data?: { checkoutReservationMinutes?: number };
        error?: { message?: string };
      };
      if (!response.ok)
        throw new Error(body.error?.message || "Chưa thể lưu thời gian giữ hàng.");
      if (typeof body.data?.checkoutReservationMinutes === "number")
        setCheckoutReservationMinutes(String(body.data.checkoutReservationMinutes));
      setCheckoutReservationMessage("Đã lưu. Chỉ reservation mới dùng thời gian này.");
    } catch (caught) {
      setCheckoutReservationError(
        caught instanceof Error ? caught.message : "Chưa thể lưu thời gian giữ hàng.",
      );
    } finally {
      setCheckoutReservationBusy(false);
    }
  };
  return (
    <AdminShell title="Cài Đặt">
      <div className="admin-page-heading">
        <div>
          <h1>Cài đặt</h1>
          <p>Cấu hình thông tin công khai của BabyJoy.</p>
        </div>
      </div>
      <section className="editor-card settings-card">
        <div className="editor-card-title">
          <span>
            <Icon>store</Icon>
            <h2>Thông tin cửa hàng</h2>
          </span>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void saveStoreSettings();
          }}
        >
          <label>
            Tên hiển thị
            <input
              name="displayName"
              value={storeSettingsForm.displayName}
              onChange={(event) =>
                updateStoreSetting("displayName", event.target.value)
              }
              disabled={storeSettingsLoadState === "loading" || storeSettingsSaving}
              maxLength={120}
            />
          </label>
          <label>
            Email liên hệ
            <input
              name="contactEmail"
              type="email"
              value={storeSettingsForm.contactEmail}
              onChange={(event) =>
                updateStoreSetting("contactEmail", event.target.value)
              }
              disabled={storeSettingsLoadState === "loading" || storeSettingsSaving}
              maxLength={254}
            />
          </label>
          <label>
            Số điện thoại
            <input
              name="contactPhone"
              value={storeSettingsForm.contactPhone}
              onChange={(event) =>
                updateStoreSetting("contactPhone", event.target.value)
              }
              disabled={storeSettingsLoadState === "loading" || storeSettingsSaving}
              maxLength={64}
            />
          </label>
          {storeSettingsLoadState === "loading" && (
            <p role="status" aria-live="polite">
              Đang tải thông tin cửa hàng…
            </p>
          )}
          {storeSettingsLoadState === "error" && (
            <div>
              <p className="form-error" role="alert">
                {storeSettingsError}
              </p>
              <button
                className="btn secondary-btn"
                type="button"
                onClick={() => void loadStoreSettings()}
                disabled={storeSettingsSaving}
              >
                <Icon>refresh</Icon> THỬ TẢI LẠI
              </button>
            </div>
          )}
          <p>
            Credential kết nối Messenger được quản lý bằng Cloudflare Secret,
            không hiển thị tại đây.
          </p>
          <small role="status" aria-live="polite">
            {storeSettingsDirty ? "Có thay đổi chưa lưu." : "Đã đồng bộ với D1."}
          </small>
          {storeSettingsError && storeSettingsLoadState !== "error" && (
            <p className="form-error" role="alert">
              {storeSettingsError}
            </p>
          )}
          {storeSettingsMessage && (
            <p className="form-success" role="status" aria-live="polite">
              {storeSettingsMessage}
            </p>
          )}
          <button
            className="btn primary"
            type="submit"
            disabled={
              storeSettingsLoadState !== "ready" ||
              storeSettingsSaving ||
              !storeSettingsDirty
            }
          >
            <Icon>{storeSettingsSaving ? "progress_activity" : "save"}</Icon>{" "}
            {storeSettingsSaving ? "ĐANG LƯU..." : "LƯU CÀI ĐẶT"}
          </button>
        </form>
      </section>
      <section className="editor-card settings-card storefront-settings-card">
        <div className="editor-card-title">
          <span>
            <Icon>lock_clock</Icon>
            <h2>Quyền truy cập storefront</h2>
          </span>
        </div>
        <p>
          Session mặc định có thời hạn cố định và không tự gia hạn khi khách
          quay lại website. TTL riêng của từng link có thể đặt tại Link truy cập.
        </p>
        <label>
          Thời hạn session mặc định (ngày)
          <input
            type="number"
            min="0.0416667"
            max="365"
            step="0.0416667"
            value={storefrontTtlDays}
            onChange={(event) => setStorefrontTtlDays(event.target.value)}
          />
        </label>
        {storefrontTtlError && <p className="form-error">{storefrontTtlError}</p>}
        {storefrontTtlMessage && <p className="form-success">{storefrontTtlMessage}</p>}
        <button
          className="btn primary"
          disabled={storefrontTtlBusy}
          onClick={() => void saveStorefrontTtl()}
        >
          <Icon>save</Icon> {storefrontTtlBusy ? "ĐANG LƯU..." : "LƯU THỜI HẠN SESSION"}
        </button>
      </section>
      <section className="editor-card settings-card checkout-reservation-settings-card">
        <div className="editor-card-title">
          <span>
            <Icon>inventory_2</Icon>
            <h2>Giữ hàng khi gửi Messenger</h2>
          </span>
        </div>
        <p>
          Khoảng thời gian sản phẩm và ưu đãi được giữ cho khách sau khi khách bấm gửi
          giỏ hàng qua Messenger. Nếu shop chưa xác nhận trước khi hết thời gian này,
          đơn sẽ tự hết hạn và hàng được trả lại để khách khác có thể mua.
        </p>
        <label>
          Thời gian giữ hàng &amp; ưu đãi (phút)
          <input
            type="number"
            min={MIN_CHECKOUT_RESERVATION_MINUTES}
            max={MAX_CHECKOUT_RESERVATION_MINUTES}
            step="1"
            value={checkoutReservationMinutes}
            onChange={(event) => setCheckoutReservationMinutes(event.target.value)}
          />
        </label>
        <small>Mặc định: {formatReservationDuration(DEFAULT_CHECKOUT_RESERVATION_MINUTES)}. Tương đương: {formatReservationDuration(Number(checkoutReservationMinutes))}.</small>
        {Number(checkoutReservationMinutes) > 60 && (
          <p className="settings-warning">
            Thời gian giữ hàng dài có thể làm giảm số lượng sản phẩm khả dụng cho khách khác.
          </p>
        )}
        {Number(checkoutReservationMinutes) >= 720 && (
          <p className="share-warning">
            Bạn đang giữ hàng trong thời gian dài. Các sản phẩm được khách gửi Messenger có thể bị khóa tồn kho đến khi shop xác nhận hoặc hết hạn.
          </p>
        )}
        {checkoutReservationError && <p className="form-error">{checkoutReservationError}</p>}
        {checkoutReservationMessage && <p className="form-success">{checkoutReservationMessage}</p>}
        <button
          className="btn primary"
          disabled={checkoutReservationBusy}
          onClick={() => void saveCheckoutReservation()}
        >
          <Icon>save</Icon> {checkoutReservationBusy ? "ĐANG LƯU..." : "LƯU THỜI GIAN GIỮ HÀNG"}
        </button>
      </section>
      <CronHealthCardFromContext />
      <section className="editor-card settings-card seller-settings-card">
        <div className="editor-card-title">
          <span>
            <Icon>support_agent</Icon>
            <h2>Liên hệ người bán</h2>
          </span>
        </div>
        <p>Một liên hệ mặc định được hiển thị cho mọi giỏ hàng BabyJoy.</p>
        <div className="seller-settings-avatar">
          {seller.avatarUrl ? (
            <img src={seller.avatarUrl} alt="Ảnh đại diện người bán" />
          ) : (
            <span><Icon>person</Icon></span>
          )}
          <div>
            <button
              className="btn secondary-btn"
              disabled={busy}
              onClick={() => avatarInput.current?.click()}
            >
              TẢI ẢNH TỪ MÁY
            </button>
            <input
              ref={avatarInput}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void uploadAvatar(file);
              }}
            />
          </div>
        </div>
        <label>
          Tên hiển thị
          <input
            value={seller.displayName}
            onChange={(event) => setSeller({ ...seller, displayName: event.target.value })}
            placeholder="Nguyễn A"
          />
        </label>
        <label>
          Nhãn
          <input
            value={seller.label}
            onChange={(event) => setSeller({ ...seller, label: event.target.value })}
            placeholder="Người bán BabyJoy"
          />
        </label>
        <label>
          Messenger URL
          <input
            value={seller.messengerUrl}
            onChange={(event) => setSeller({ ...seller, messengerUrl: event.target.value })}
            placeholder="https://m.me/nguyena"
            inputMode="url"
          />
        </label>
        <label>
          Khóa ảnh R2 hiện có (không bắt buộc)
          <input
            value={seller.avatarKey}
            onChange={(event) => setSeller({ ...seller, avatarKey: event.target.value })}
            placeholder="products/2026-08-28/...webp"
          />
        </label>
        {error && <p className="form-error">{error}</p>}
        {message && <p className="form-success">{message}</p>}
        <div className="seller-settings-actions">
          <button className="btn primary" disabled={busy} onClick={() => void save()}>
            <Icon>save</Icon> {busy ? "ĐANG LƯU..." : "LƯU LIÊN HỆ NGƯỜI BÁN"}
          </button>
          {seller.messengerUrl.startsWith("https://m.me/") && (
            <a className="btn secondary-btn" href={seller.messengerUrl} target="_blank" rel="noreferrer">
              <Icon>open_in_new</Icon> MỞ THỬ MESSENGER
            </a>
          )}
        </div>
      </section>
    </AdminShell>
  );
}
