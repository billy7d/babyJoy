import { createRequestHandler, RouterContextProvider } from "react-router";
import {
  ssrCatalogContext,
  type SsrCatalogContext,
} from "../app/lib/ssr-context";
import {
  mapCartItemSnapshot,
  type CartComboComponentSnapshot,
  type CartItemSnapshotRow,
} from "./services";
import {
  authorizeAdminRequest,
  type AdminAuthorization,
} from "./access";
import {
  ImageUploadError,
  normalizeProductImages,
  normalizeVariantImages,
  uploadImmutableProductImage,
  uploadProductThumbnailImage,
  validateCategoryImageReference,
  validateAssociatedImages,
} from "./image-service";
import {
  cleanupOrphanedProductDescriptionAssets,
  hasProductDescriptionSchema,
  imageUploadErrorStatus,
  listProductDescriptionAssets,
  mapProductDescriptionAssets,
  prepareProductDescriptionAssetPersistence,
  uploadProductDescriptionAsset,
  validateProductDescriptionAssets,
  ProductDescriptionAssetError,
  type ProductDescriptionAssetRow,
} from "./product-description-assets";
import {
  getCategoryImageUrl,
  getProductImageUrl,
  getProductImageUrlStrategy,
  getPublicImageUrl,
  getThumbnailStorageKey,
  isImmutableCategoryImageKey,
  isLegacyCategoryImageKey,
  normalizeR2Key,
  type ProductImageUrlStrategy,
} from "../shared/images";
import {
  findProductConflict,
  productConflictError,
} from "./product-conflicts";
import {
  getMessengerStatus,
  handleMessengerWebhook,
  retryMessengerDelivery,
  startMessengerCheckout,
} from "./messenger";
import {
  checkoutConfigResponse,
  activateCartShare,
  getAdminSellerSettings,
  getPublicCartShare,
  prepareCartShare,
  saveAdminSellerSettings,
} from "./cart-share";
import {
  cancelInventoryOrder,
  confirmInventoryOrder,
  cleanupExpiredReservations,
  buildInventoryMovementStatement,
  getAdminCheckoutSettings,
  hasDetachedVariantHistorySchema,
  hasInventorySchema,
  hasVariantRetirementSchema,
  listActiveReservations,
  listPromotionReservations,
  mapInventoryError,
  saveAdminCheckoutSettings,
} from "./inventory";
import {
  getAdminCronHealthData,
  runInventoryCleanupCron,
} from "./scheduled-inventory-cleanup";
import {
  evaluateAuthoritativeCart,
  hasPromotionSchema,
  hasShippingSchema,
  loadPromotionHistory,
  PromotionCartError,
  type PromotionCartRequestItem,
} from "./promotions";
import { shippingPricingWriteBlock } from "../shared/shipping";
import { comboLineId, type ComboSelection } from "../shared/combos";
import { consumeRateLimit, RateLimitError } from "./rate-limit";
import {
  deleteAdminPromotion,
  duplicateAdminPromotion,
  getAdminPromotion,
  listAdminPromotions,
  listPromotionOptions,
  saveAdminPromotion,
  updateAdminPromotionStatus,
} from "./promotion-admin";
import {
  addAdminAnalyticsExemption,
  authorizeStorefrontSession,
  createAccessLink,
  deleteAccessLink,
  getStorefrontSettings,
  handleAccessRequest,
  isAccessEndpointPath,
  isAdminHtmlPath,
  isCartShareToken,
  isStorefrontAccessGateEnabled,
  isStorefrontProtectedApiPath,
  isStorefrontProtectedHtmlPath,
  listAccessLinks,
  resetAccessLinkSessions,
  revokeAccessLink,
  rotateAccessLink,
  saveStorefrontSettings,
  storefrontAccessRequiredRedirect,
  storefrontGateMisconfiguredResponse,
  storefrontSessionRequiredResponse,
  testAccessLink,
  updateAccessLink,
  redactPathForLog,
  type AccessSessionAuthorization,
} from "./storefront-access";
import {
  buildPaginationMeta,
  normalizeLimit,
  normalizePage,
} from "../shared/pagination";
import {
  FEATURED_COLLECTIONS,
  isFeaturedCollection,
  type FeaturedCollectionSystemKey,
} from "../shared/tag-groups";
import {
  buildCartRequestListQuery,
  parseCartRequestListParams,
} from "./cart-requests";
import {
  extractProductDescriptionText,
  getProductDescriptionImageNodes,
  normalizeProductDescriptionDocument,
  parseProductDescriptionContent,
  type ProductDescriptionDocument,
  type ProductDescriptionValidationIssue,
} from "../shared/product-description";
import {
  getAdminContentPage,
  listAdminContentPages,
  getPublicContentPage,
  saveAdminContentPage,
} from "./content-pages";
import {
  getAdminStoreSettings,
  getPublicStoreSettings,
  loadStoreSettings,
  saveAdminStoreSettings,
} from "./store-settings";
import { hasVariantMediaSchema } from "./variant-media";
import {
  getComboConfig,
  getComboConfigs,
  hasComboSchema,
  hasProductTypeSchema,
  listAdminComboVariants,
  saveAdminComboConfig,
  saveAdminComboGroup,
  deleteAdminComboGroup,
  saveAdminComboItem,
  deleteAdminComboItem,
  revalidateComboProduct,
  validateAdminComboConfigInput,
} from "./combos";
import {
  cleanupStorageKeys,
  enqueueStorageCleanup,
  getProductDeletePreflight,
  hardDeleteProduct,
  processProductStorageCleanup,
} from "./product-delete";
import {
  getVariantTagMap,
  hasTagGroupSchema,
  listTagGroups,
  validateVariantTagAssignments,
  VariantTagAssignmentError,
} from "./tag-groups";
import {
  handleStockApi,
  isStockApiPath,
  loadStockLinkedVariantIds,
  syncLinkedStock,
} from "./stock";
import {
  batchRead,
  scheduleReadOnlyReservationCleanup,
} from "./schema-cache";

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);
const jsonHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: jsonHeaders });
}

function cloneResponseWithHeaders(response: Response, headers: Headers) {
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function privateNoStoreResponse(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("cache-control", "private, no-store");
  return cloneResponseWithHeaders(response, headers);
}

function error(
  code: string,
  message: string,
  status: number,
  details?: unknown,
) {
  return json({ success: false, error: { code, message, details } }, status);
}

async function readBoundedJson(request: Request, maxBytes = 64 * 1024) {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader !== null) {
    const contentLength = Number(contentLengthHeader);
    if (
      !Number.isSafeInteger(contentLength) ||
      contentLength < 0 ||
      contentLength > maxBytes
    )
      throw new Error("PAYLOAD_TOO_LARGE");
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes)
    throw new Error("PAYLOAD_TOO_LARGE");
  return JSON.parse(text) as unknown;
}

async function readProductDeleteConfirmation(request: Request) {
  try {
    const body = await readBoundedJson(request, 8 * 1024);
    if (!body || typeof body !== "object") return false;
    const value = (body as Record<string, unknown>).confirmation ??
      (body as Record<string, unknown>).confirm;
    return value === "DELETE" || value === "XÓA";
  } catch {
    return false;
  }
}

async function saveAdminComboProduct(
  request: Request,
  env: Env,
  id?: string,
) {
  if (!(await hasComboSchema(env)))
    return error(
      "COMBO_SCHEMA_UNAVAILABLE",
      "Cấu hình Combo chưa sẵn sàng trên cơ sở dữ liệu.",
      409,
    );
  let raw: Record<string, unknown>;
  try {
    const value = await readBoundedJson(request, 512 * 1024);
    raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  } catch {
    return error("VALIDATION_ERROR", "Thông tin Combo chưa hợp lệ.", 422);
  }
  const basePayload = {
    ...raw,
    productType: "COMBO",
    variants: [],
  };
  const config = raw.comboConfig ?? raw.config;
  if (!id && config === undefined)
    return error(
      "COMBO_CONFIG_REQUIRED",
      "Combo mới phải có ít nhất một cấu hình Group hợp lệ.",
      422,
    );
  if (config !== undefined) {
    // Kiểm tra rule và Variant trước khi tạo Product để không sinh bản ghi mồ côi.
    const prepared = await validateAdminComboConfigInput(
      config,
      id ?? "pending-combo",
      env,
    );
    if (prepared.response) return prepared.response;
  }
  const baseResponse = await saveAdminProduct(
    new Request(request.url, {
      method: id ? "PUT" : "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(basePayload),
    }),
    env,
    id,
    true,
  );
  if (!baseResponse.ok) return baseResponse;
  const baseBody = (await baseResponse.json()) as { id?: string };
  const productId = id ?? baseBody.id;
  if (!productId) return error("COMBO_SAVE_FAILED", "Chưa thể tạo Combo.", 409);
  if (config === undefined) return baseResponse;
  const configResponse = await saveAdminComboConfig(
    new Request(request.url, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(config),
    }),
    productId,
    env,
  );
  if (!configResponse.ok) return configResponse;
  const product = await readAdminProductData(
    productId,
    env,
    getProductImageUrlStrategy(env.ENVIRONMENT),
  );
  return json({ success: true, id: productId, product });
}

async function evaluateCart(
  request: Request,
  env: Env,
  preauthorizedStorefront?: AccessSessionAuthorization,
) {
  try {
    await consumeRateLimit(env, request, "cart-evaluate", 60, {
      storefrontSessionId: preauthorizedStorefront?.session?.id,
    });
  } catch (caught) {
    if (caught instanceof RateLimitError)
      return error(caught.code, caught.message, caught.status);
    throw caught;
  }
  let value: unknown;
  try {
    value = await readBoundedJson(request);
  } catch {
    return error("VALIDATION_ERROR", "Thông tin giỏ hàng chưa hợp lệ.", 422);
  }
  if (!value || typeof value !== "object")
    return error("VALIDATION_ERROR", "Thông tin giỏ hàng chưa hợp lệ.", 422);
  const rawItems = (value as { items?: unknown }).items;
  if (!Array.isArray(rawItems) || rawItems.length < 1 || rawItems.length > 50)
    return error("VALIDATION_ERROR", "Thông tin giỏ hàng chưa hợp lệ.", 422);
  const seen = new Set<string>();
  const items: PromotionCartRequestItem[] = [];
  for (const rawItem of rawItems) {
    if (!rawItem || typeof rawItem !== "object")
      return error("VALIDATION_ERROR", "Thông tin giỏ hàng chưa hợp lệ.", 422);
    const row = rawItem as Record<string, unknown>;
    const quantity = Number(row.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99)
      return error("VALIDATION_ERROR", "Thông tin giỏ hàng chưa hợp lệ.", 422);
    const displayedPrice =
      row.displayedPrice === undefined ? undefined : Number(row.displayedPrice);
    if (
      displayedPrice !== undefined &&
      (!Number.isSafeInteger(displayedPrice) || displayedPrice < 0)
    )
      return error("VALIDATION_ERROR", "Thông tin giỏ hàng chưa hợp lệ.", 422);
    if (row.lineType === "COMBO") {
      const comboProductId =
        typeof row.comboProductId === "string" ? row.comboProductId.trim() : "";
      const comboVersion = Number(row.comboVersion);
      const selection = row.selection ?? row.comboSelection;
      if (
        !comboProductId ||
        !Number.isSafeInteger(comboVersion) ||
        comboVersion < 1 ||
        !selection ||
        typeof selection !== "object"
      )
        return error("VALIDATION_ERROR", "Thông tin giỏ hàng chưa hợp lệ.", 422);
      const lineId = comboLineId(comboProductId, selection as ComboSelection);
      if (seen.has(lineId))
        return error("VALIDATION_ERROR", "Thông tin giỏ hàng chưa hợp lệ.", 422);
      seen.add(lineId);
      items.push({
        lineType: "COMBO",
        comboProductId,
        comboVersion,
        selection: selection as ComboSelection,
        quantity,
        displayedPrice,
      });
      continue;
    }
    const variantId = typeof row.variantId === "string" ? row.variantId.trim() : "";
    if (!variantId || seen.has(variantId))
      return error("VALIDATION_ERROR", "Thông tin giỏ hàng chưa hợp lệ.", 422);
    seen.add(variantId);
    items.push({ variantId, quantity, displayedPrice });
  }
  try {
    // Dọn lazy để tồn kho khả dụng không bị khóa bởi reservation đã quá hạn khi cron trễ.
    await cleanupExpiredReservations(env);
    const shippingPricingBlock = shippingPricingWriteBlock(
      await hasShippingSchema(env),
      env.ENVIRONMENT,
    );
    if (shippingPricingBlock)
      return error(
        shippingPricingBlock.code,
        shippingPricingBlock.message,
        shippingPricingBlock.status,
      );
    const result = await evaluateAuthoritativeCart(items, env);
    if (result.unavailable.length)
      return error(
        "VARIANT_UNAVAILABLE",
        "Một số sản phẩm hiện không còn sẵn sàng.",
        409,
        { variantIds: result.unavailable },
      );
    if (result.insufficientStock.length)
      return error(
        "INSUFFICIENT_STOCK",
        "Một số sản phẩm không đủ tồn kho khả dụng.",
        409,
        { variantIds: result.insufficientStock },
      );
    return json({
      success: true,
      subtotalVnd: result.evaluation.subtotalVnd,
      discountTotalVnd: result.evaluation.discountTotalVnd,
      discountedSubtotalVnd: result.evaluation.discountedSubtotalVnd,
      shippingFeeVnd: result.evaluation.shippingFeeVnd,
      shippingStatus: result.evaluation.shippingStatus,
      hasRealizedPromotion: result.evaluation.hasRealizedPromotion,
      finalTotalVnd: result.evaluation.finalTotalVnd,
      freeShipping: result.evaluation.freeShipping,
      totalQuantity: result.evaluation.totalQuantity,
      items: result.evaluation.items.map(({ categoryIds: _categoryIds, ...item }) => item),
      gifts: result.evaluation.gifts,
      appliedPromotions: result.evaluation.appliedPromotions.map(
        ({ giftItems: _giftItems, ...promotion }) => promotion,
      ),
      progress: result.evaluation.progress,
    });
  } catch (caught) {
    if (caught instanceof PromotionCartError)
      return error(caught.code, caught.message, caught.status, {
        variantIds: caught.variantIds,
      });
    throw caught;
  }
}

export async function readCategoriesData(env: Env, includeInactive = false) {
  const result = await env.DB.prepare(
    `SELECT c.id, c.parent_id AS parentId, c.name, c.slug, c.description,
      c.image_key AS imageKey, c.sort_order AS sortOrder, c.is_active AS isActive,
      (SELECT COUNT(*) FROM product_categories pc WHERE pc.category_id = c.id) AS productCount
     FROM categories c ${includeInactive ? "" : "WHERE c.is_active = 1"}
     ORDER BY c.sort_order, c.name`,
  ).all<Record<string, unknown>>();
  const imageUrlStrategy = getProductImageUrlStrategy(env.ENVIRONMENT);
  return result.results.map((row) => {
    const imageKey =
      typeof row.imageKey === "string" ? row.imageKey : null;
    return {
      ...row,
      imageKey,
      imageUrl: imageKey
        ? getCategoryImageUrl(imageKey, imageUrlStrategy)
        : null,
    };
  });
}

async function listCategories(env: Env, includeInactive = false) {
  return json({ data: await readCategoriesData(env, includeInactive) });
}

async function listBrands(env: Env, includeInactive = false) {
  const result = await env.DB.prepare(
    `SELECT id, name, slug, sort_order AS sortOrder, is_active AS isActive
     FROM brands ${includeInactive ? "" : "WHERE is_active = 1"}
     ORDER BY sort_order, name`,
  ).all();
  return json({ data: result.results });
}

async function listTags(env: Env) {
  const [result, tagGroupsSupported] = await Promise.all([
    env.DB.prepare(
      `SELECT id, name, slug, group_type AS groupType, sort_order AS sortOrder,
        is_active AS isActive
       FROM tags
       WHERE is_active = 1
       ORDER BY sort_order, name`,
    ).all(),
    hasTagGroupSchema(env),
  ]);
  return json({ data: result.results, tagGroupsSupported });
}

async function listPublicTagGroups(env: Env) {
  if (!(await hasTagGroupSchema(env)))
    return json({ supported: false, groups: [] });
  const groups = await listTagGroups(env);
  return json({ supported: true, groups });
}

export async function readCatalogBootstrapData(env: Env) {
  const tagGroupsSupported = await hasTagGroupSchema(env);
  const imageUrlStrategy = getProductImageUrlStrategy(env.ENVIRONMENT);
  const [
    [categoriesResult, brandsResult, tagsResult],
    filterGroups,
    storeSettings,
  ] = await Promise.all([
    batchRead(env.DB, [
      env.DB.prepare(
        `SELECT c.id, c.parent_id AS parentId, c.name, c.slug, c.description,
          c.image_key AS imageKey, c.sort_order AS sortOrder, c.is_active AS isActive,
          (SELECT COUNT(*) FROM product_categories pc WHERE pc.category_id = c.id) AS productCount
         FROM categories c WHERE c.is_active = 1
         ORDER BY c.sort_order, c.name`,
      ),
      env.DB.prepare(
        `SELECT id, name, slug, sort_order AS sortOrder, is_active AS isActive
         FROM brands WHERE is_active = 1
         ORDER BY sort_order, name`,
      ),
      env.DB.prepare(
        `SELECT id, name, slug, group_type AS groupType, sort_order AS sortOrder,
          is_active AS isActive
         FROM tags
         WHERE is_active = 1
         ORDER BY sort_order, name`,
      ),
    ]),
    tagGroupsSupported ? listTagGroups(env) : Promise.resolve([]),
    loadStoreSettings(env).catch(() => null),
  ]);

  const categories = (
    (categoriesResult?.results ?? []) as Array<Record<string, unknown>>
  ).map((row) => {
    const imageKey = typeof row.imageKey === "string" ? row.imageKey : null;
    return {
      ...row,
      imageKey,
      imageUrl: imageKey ? getCategoryImageUrl(imageKey, imageUrlStrategy) : null,
    };
  });

  return {
    categories,
    brands: (brandsResult?.results ?? []) as Array<Record<string, unknown>>,
    tags: (tagsResult?.results ?? []) as Array<Record<string, unknown>>,
    tagGroupsSupported,
    filterGroups,
    ...(storeSettings
      ? {
          storeSettings: {
            displayName: storeSettings.displayName,
            contactEmail: storeSettings.contactEmail,
            contactPhone: storeSettings.contactPhone,
          },
        }
      : {}),
  };
}

async function getCatalogBootstrap(env: Env) {
  return json({
    success: true,
    data: await readCatalogBootstrapData(env),
  });
}

function tagGroupWriteError(message = "Thông tin nhóm tag chưa hợp lệ.") {
  return error("VALIDATION_ERROR", message, 422);
}

async function saveTagGroup(request: Request, env: Env, id?: string) {
  if (!(await hasTagGroupSchema(env)))
    return error(
      "TAG_GROUP_SCHEMA_UNAVAILABLE",
      "Nhóm tag chưa sẵn sàng trên cơ sở dữ liệu.",
      409,
    );
  let body: Record<string, unknown>;
  try {
    const value = await readBoundedJson(request);
    if (!value || typeof value !== "object") return tagGroupWriteError();
    body = value as Record<string, unknown>;
  } catch {
    return tagGroupWriteError();
  }
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const displayName =
    typeof body.displayName === "string" ? body.displayName.trim() : name;
  const slug = normalizeSlug(
    typeof body.slug === "string" ? body.slug.trim() : name,
  );
  const assignmentMode = body.assignmentMode;
  const selectionMode = body.selectionMode ?? "MULTI_OR";
  const sortOrder = body.sortOrder === undefined ? 0 : Number(body.sortOrder);
  if (
    !name ||
    name.length > 120 ||
    !displayName ||
    displayName.length > 120 ||
    !slug ||
    (assignmentMode !== undefined &&
      assignmentMode !== "SINGLE" &&
      assignmentMode !== "MULTI") ||
    selectionMode !== "MULTI_OR" ||
    !Number.isSafeInteger(sortOrder)
  )
    return tagGroupWriteError();
  const groupId = id ?? crypto.randomUUID();
  const now = new Date().toISOString();
  const existing = id
    ? await env.DB.prepare(
        "SELECT id, system_key AS systemKey, assignment_mode AS assignmentMode, is_active AS isActive, is_filterable AS isFilterable FROM tag_groups WHERE id = ?",
      )
        .bind(id)
        .first<{
          id: string;
          systemKey: string | null;
          assignmentMode: string;
          isActive: number;
          isFilterable: number;
        }>()
    : null;
  if (id && !existing)
    return error("TAG_GROUP_NOT_FOUND", "Không tìm thấy nhóm tag.", 404);
  if (
    id &&
    body.systemKey !== undefined &&
    body.systemKey !== existing?.systemKey
  )
    return error(
      "SYSTEM_TAG_GROUP_KEY_IMMUTABLE",
      "Không thể thay đổi system key của nhóm tag.",
      409,
    );
  const nextAssignmentMode =
    existing?.systemKey === "age"
      ? "SINGLE"
      : existing?.systemKey === "merchandising"
        ? "MULTI"
        : (assignmentMode as string | undefined) ?? existing?.assignmentMode ?? "MULTI";
  const nextIsFilterable =
    existing?.systemKey === "age"
      ? 1
      : existing?.systemKey === "merchandising"
        ? 0
        : body.isFilterable === undefined
          ? Number(existing?.isFilterable ?? 1)
          : body.isFilterable === false
            ? 0
            : 1;
  const nextIsActive =
    body.isActive === undefined
      ? Number(existing?.isActive ?? 1)
      : body.isActive === false
        ? 0
        : 1;
  if (id && nextAssignmentMode === "SINGLE") {
    const conflict = await env.DB.prepare(
      `SELECT 1
       FROM variant_tags vt
       JOIN tags t ON t.id = vt.tag_id
       WHERE t.group_id = ?
       GROUP BY vt.variant_id
       HAVING COUNT(*) > 1
       LIMIT 1`,
    )
      .bind(groupId)
      .first();
    if (conflict)
      return error(
        "SINGLE_TAG_GROUP_CONFLICT",
        "Không thể chuyển sang SINGLE khi đã có phân loại gắn nhiều tag trong nhóm.",
        409,
      );
  }
  const systemKey = existing?.systemKey ?? null;
  try {
    const statement = id
      ? env.DB.prepare(
          `UPDATE tag_groups
           SET name = ?, slug = ?, display_name = ?, is_active = ?,
             is_filterable = ?, assignment_mode = ?, selection_mode = ?,
             sort_order = ?, updated_at = ?
           WHERE id = ?`,
        ).bind(
          name,
          slug,
          displayName,
          nextIsActive,
          nextIsFilterable,
          nextAssignmentMode,
          selectionMode,
          sortOrder,
          now,
          groupId,
        )
      : env.DB.prepare(
          `INSERT INTO tag_groups
           (id, name, slug, system_key, display_name, is_active, is_filterable,
            assignment_mode, selection_mode, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          groupId,
          name,
          slug,
          systemKey,
          displayName,
          nextIsActive,
          nextIsFilterable,
          nextAssignmentMode,
          selectionMode,
          sortOrder,
          now,
          now,
        );
    const result = await statement.run();
    if (id && !result.meta.changes)
      return error("TAG_GROUP_NOT_FOUND", "Không tìm thấy nhóm tag.", 404);
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (message.includes("UNIQUE"))
      return error("SLUG_CONFLICT", `Slug "${slug}" đã tồn tại.`, 409);
    if (message.includes("SINGLE_TAG_GROUP_CONFLICT"))
      return error(
        "SINGLE_TAG_GROUP_CONFLICT",
        "Không thể chuyển nhóm sang SINGLE khi dữ liệu hiện tại bị trùng assignment.",
        409,
      );
    throw caught;
  }
  return json({ success: true, id: groupId }, id ? 200 : 201);
}

async function saveTagInGroup(
  request: Request,
  env: Env,
  groupId: string,
  id?: string,
) {
  if (!(await hasTagGroupSchema(env)))
    return error(
      "TAG_GROUP_SCHEMA_UNAVAILABLE",
      "Nhóm tag chưa sẵn sàng trên cơ sở dữ liệu.",
      409,
    );
  let body: Record<string, unknown>;
  try {
    const value = await readBoundedJson(request);
    if (!value || typeof value !== "object") return tagGroupWriteError("Thông tin tag chưa hợp lệ.");
    body = value as Record<string, unknown>;
  } catch {
    return tagGroupWriteError("Thông tin tag chưa hợp lệ.");
  }
  const group = await env.DB.prepare("SELECT id FROM tag_groups WHERE id = ?")
    .bind(groupId)
    .first<{ id: string }>();
  if (!group) return error("TAG_GROUP_NOT_FOUND", "Không tìm thấy nhóm tag.", 404);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const displayName =
    typeof body.displayName === "string" ? body.displayName.trim() : name;
  const slug = normalizeSlug(
    typeof body.slug === "string" ? body.slug.trim() : name,
  );
  const sortOrder = body.sortOrder === undefined ? 0 : Number(body.sortOrder);
  if (!name || name.length > 120 || !displayName || displayName.length > 120 || !slug || !Number.isSafeInteger(sortOrder))
    return tagGroupWriteError("Thông tin tag chưa hợp lệ.");
  const tagId = id ?? crypto.randomUUID();
  const existing = id
    ? await env.DB.prepare(
        `SELECT id, group_id AS groupId, system_key AS systemKey,
           featured_section_key AS featuredSectionKey, show_badge AS showBadge
         FROM tags WHERE id = ?`,
      )
        .bind(id)
        .first<{
          id: string;
          groupId: string;
          systemKey: string | null;
          featuredSectionKey: string | null;
          showBadge: number;
        }>()
    : null;
  if (id && !existing)
    return error("TAG_NOT_FOUND", "Không tìm thấy tag.", 404);
  const existingTag = existing!;
  if (id && existingTag.groupId !== groupId)
    return error("TAG_GROUP_MISMATCH", "Tag không thuộc nhóm này.", 422);
  if (
    id &&
    ((body.systemKey !== undefined && body.systemKey !== existingTag.systemKey) ||
      (body.featuredSectionKey !== undefined &&
        body.featuredSectionKey !== existingTag.featuredSectionKey))
  )
    return error(
      "SYSTEM_TAG_KEY_IMMUTABLE",
      "Không thể thay đổi system key hoặc featured section của tag hệ thống.",
      409,
    );
  if (!id && (body.systemKey !== undefined || body.featuredSectionKey !== undefined))
    return error(
      "SYSTEM_TAG_KEY_IMMUTABLE",
      "Tag hệ thống chỉ được tạo bởi migration chuẩn.",
      409,
    );
  const now = new Date().toISOString();
  const showBadge = existingTag?.systemKey
    ? existingTag.showBadge
    : body.showBadge === true
      ? 1
      : 0;
  try {
    const statement = id
      ? env.DB.prepare(
          `UPDATE tags
           SET name = ?, display_name = ?, slug = ?, sort_order = ?,
             is_active = ?, show_badge = ?, updated_at = ?
           WHERE id = ? AND group_id = ?`,
        ).bind(
          name,
          displayName,
          slug,
          sortOrder,
          body.isActive === false ? 0 : 1,
          showBadge,
          now,
          tagId,
          groupId,
        )
      : env.DB.prepare(
          `INSERT INTO tags
           (id, group_id, name, slug, system_key, display_name, sort_order,
            is_active, show_badge, featured_section_key, created_at, updated_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?)`,
        ).bind(
          tagId,
          groupId,
          name,
          slug,
          displayName,
          sortOrder,
          body.isActive === false ? 0 : 1,
          body.showBadge === true ? 1 : 0,
          now,
          now,
        );
    const result = await statement.run();
    if (id && !result.meta.changes)
      return error("TAG_NOT_FOUND", "Không tìm thấy tag.", 404);
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    if (message.includes("UNIQUE"))
      return error("SLUG_CONFLICT", `Slug "${slug}" đã tồn tại.`, 409);
    throw caught;
  }
  return json({ success: true, id: tagId }, id ? 200 : 201);
}

async function deleteTagGroup(id: string, env: Env) {
  if (!(await hasTagGroupSchema(env)))
    return error("TAG_GROUP_SCHEMA_UNAVAILABLE", "Nhóm tag chưa sẵn sàng trên cơ sở dữ liệu.", 409);
  const group = await env.DB.prepare(
    "SELECT id, system_key AS systemKey FROM tag_groups WHERE id = ?",
  )
    .bind(id)
    .first<{ id: string; systemKey: string | null }>();
  if (!group) return error("TAG_GROUP_NOT_FOUND", "Không tìm thấy nhóm tag.", 404);
  if (group.systemKey)
    return error("SYSTEM_TAG_GROUP_PROTECTED", "Không thể xóa nhóm tag hệ thống; hãy tắt nhóm thay vì xóa.", 409);
  const tagCount = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM tags WHERE group_id = ?",
  )
    .bind(id)
    .first<{ count: number }>();
  if (Number(tagCount?.count ?? 0) > 0)
    return error("TAG_GROUP_HAS_TAGS", "Hãy xóa hoặc chuyển các tag trước khi xóa nhóm.", 409);
  await env.DB.prepare("DELETE FROM tag_groups WHERE id = ?").bind(id).run();
  return json({ success: true, id, deleted: true });
}

async function deleteTagInGroup(id: string, groupId: string, env: Env) {
  if (!(await hasTagGroupSchema(env)))
    return error("TAG_GROUP_SCHEMA_UNAVAILABLE", "Nhóm tag chưa sẵn sàng trên cơ sở dữ liệu.", 409);
  const tag = await env.DB.prepare(
    "SELECT id, system_key AS systemKey, group_id AS groupId FROM tags WHERE id = ?",
  )
    .bind(id)
    .first<{ id: string; systemKey: string | null; groupId: string }>();
  if (!tag || tag.groupId !== groupId)
    return error("TAG_NOT_FOUND", "Không tìm thấy tag.", 404);
  if (tag.systemKey)
    return error("SYSTEM_TAG_PROTECTED", "Tag hệ thống không thể xóa; hãy tắt tag thay vì xóa.", 409);
  await env.DB.prepare("DELETE FROM tags WHERE id = ? AND group_id = ?")
    .bind(id, groupId)
    .run();
  return json({ success: true, id, deleted: true });
}

type ProductRow = {
  id: string;
  name: string;
  slug: string;
  brand: string | null;
  brandId: string | null;
  brandSlug: string | null;
  minAgeMonths: number | null;
  isBestSeller: number;
  bestSellerRank: number | null;
  productType: "STANDARD" | "COMBO" | string;
  basePriceVnd: number | null;
  shortDescription: string;
  description: string;
  descriptionContent?: string | null;
  status: string;
  featured: number;
  sortOrder: number;
  categorySlug: string | null;
  matchedVariantId?: string | null;
};
type ProductVariantTagRow = {
  variantId: string;
  id: string;
  name: string;
  displayName: string | null;
  slug: string;
  groupId: string;
  groupName: string;
  groupSlug: string;
  tagSystemKey: string | null;
  groupSystemKey: string | null;
  tagSortOrder: number;
  showBadge: number;
  featuredSectionKey: string | null;
};
type ProductVariantTag = {
  id: string;
  name: string;
  displayName: string;
  slug: string;
  groupId: string;
  groupName: string;
  groupSlug: string;
  systemKey: string | null;
  showBadge: boolean;
  featuredSectionKey: string | null;
};
type ProductVariantRow = {
  productId: string;
  id: string;
  name: string;
  packageSize?: string;
  sku: string | null;
  priceVnd: number;
  compareAtPriceVnd: number | null;
  availability: string;
  sortOrder: number;
  trackInventory?: number;
  stockOnHand?: number;
  reservedQuantity?: number;
  tags?: ProductVariantTag[];
};
type ProductVariantImageRow = {
  variantId: string;
  id: string;
  r2Key: string;
  altText: string;
  sortOrder: number;
  isPrimary: number;
};
type ProductImageRow = {
  productId: string;
  id: string;
  r2Key: string;
  altText: string;
  sortOrder: number;
};
type ProductTagRow = { productId: string; name: string; slug: string };
type ProductCategoryRow = { productId: string; id: string; slug: string; name: string };

function pushToBucket<T>(map: Map<string, T[]>, key: string, item: T) {
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  list.push(item);
}

async function hydrateProducts(
  rows: ProductRow[],
  env: Env,
  imageUrlStrategy: ProductImageUrlStrategy,
  includeDescription = false,
) {
  if (!rows.length) return [];
  const placeholders = rows.map(() => "?").join(",");
  const ids = rows.map((row) => row.id);
  const [
    inventorySchema,
    variantRetirementSchema,
    variantMediaSchema,
    comboSchema,
    tagGroupSchema,
    descriptionSchema,
  ] = await Promise.all([
    hasInventorySchema(env),
    hasVariantRetirementSchema(env),
    hasVariantMediaSchema(env),
    hasComboSchema(env),
    hasTagGroupSchema(env),
    includeDescription ? hasProductDescriptionSchema(env) : Promise.resolve(false),
  ]);
  const inventorySelect = inventorySchema
    ? ", track_inventory AS trackInventory, stock_on_hand AS stockOnHand, reserved_quantity AS reservedQuantity"
    : ", 0 AS trackInventory, 0 AS stockOnHand, 0 AS reservedQuantity";
  const activeVariantWhere = variantRetirementSchema
    ? " AND archived_at IS NULL"
    : "";
  const variantPackageSelect = variantMediaSchema
    ? ", package_size AS packageSize"
    : ", '' AS packageSize";

  const batchStatements: D1PreparedStatement[] = [
    env.DB.prepare(
      `SELECT product_id AS productId, id, name${variantPackageSelect}, sku, price_vnd AS priceVnd, compare_at_price_vnd AS compareAtPriceVnd, availability, sort_order AS sortOrder${inventorySelect} FROM product_variants WHERE product_id IN (${placeholders})${activeVariantWhere} ORDER BY sort_order, id`,
    ).bind(...ids),
    env.DB.prepare(
      `SELECT product_id AS productId, id, r2_key AS r2Key, alt_text AS altText, sort_order AS sortOrder FROM product_images WHERE product_id IN (${placeholders}) ORDER BY sort_order, created_at`,
    ).bind(...ids),
    env.DB.prepare(
      `SELECT pt.product_id AS productId, t.name, t.slug FROM product_tags pt JOIN tags t ON t.id = pt.tag_id WHERE pt.product_id IN (${placeholders}) AND t.is_active = 1 ORDER BY t.sort_order, t.name`,
    ).bind(...ids),
    env.DB.prepare(
      `SELECT pc.product_id AS productId, c.id, c.slug, c.name
       FROM product_categories pc JOIN categories c ON c.id = pc.category_id
       WHERE pc.product_id IN (${placeholders}) AND c.is_active = 1
       ORDER BY c.sort_order, c.name`,
    ).bind(...ids),
  ];

  let variantImagesIndex = -1;
  if (variantMediaSchema) {
    variantImagesIndex = batchStatements.length;
    batchStatements.push(
      env.DB.prepare(
        `SELECT pvi.variant_id AS variantId, pvi.id, pvi.r2_key AS r2Key,
          pvi.alt_text AS altText, pvi.sort_order AS sortOrder, pvi.is_primary AS isPrimary
         FROM product_variant_images pvi
         JOIN product_variants pv ON pv.id = pvi.variant_id
         WHERE pv.product_id IN (${placeholders})
         ORDER BY pvi.variant_id, pvi.is_primary DESC, pvi.sort_order, pvi.created_at, pvi.id`,
      ).bind(...ids),
    );
  }

  let variantTagsIndex = -1;
  if (tagGroupSchema) {
    variantTagsIndex = batchStatements.length;
    batchStatements.push(
      env.DB.prepare(
        `SELECT vt.variant_id AS variantId, t.id, t.name,
           t.display_name AS displayName, t.slug,
           tg.id AS groupId, tg.name AS groupName, tg.slug AS groupSlug,
           t.system_key AS tagSystemKey, tg.system_key AS groupSystemKey,
           t.sort_order AS tagSortOrder, t.show_badge AS showBadge,
           t.featured_section_key AS featuredSectionKey
         FROM variant_tags vt
         JOIN product_variants tag_variant ON tag_variant.id = vt.variant_id
         JOIN tags t ON t.id = vt.tag_id
         JOIN tag_groups tg ON tg.id = t.group_id
         WHERE tag_variant.product_id IN (${placeholders})
           AND t.is_active = 1 AND tg.is_active = 1
         ORDER BY vt.variant_id, tg.sort_order, t.sort_order, t.name, t.id`,
      ).bind(...ids),
    );
  }

  const comboProductIds = comboSchema
    ? rows.filter((row) => row.productType === "COMBO").map((row) => row.id)
    : [];

  const [batchResults, descriptionAssetRows, comboConfigs] = await Promise.all([
    batchRead(env.DB, batchStatements),
    descriptionSchema
      ? listProductDescriptionAssets(env, ids, imageUrlStrategy)
      : Promise.resolve([] as ProductDescriptionAssetRow[]),
    comboProductIds.length
      ? getComboConfigs(comboProductIds, env)
      : Promise.resolve(new Map()),
  ]);

  const variantRows = (batchResults[0]?.results ?? []) as ProductVariantRow[];
  const imageRows = (batchResults[1]?.results ?? []) as ProductImageRow[];
  const tagRows = (batchResults[2]?.results ?? []) as ProductTagRow[];
  const categoryRows = (batchResults[3]?.results ?? []) as ProductCategoryRow[];
  const variantImageRows =
    variantImagesIndex >= 0
      ? ((batchResults[variantImagesIndex]?.results ?? []) as ProductVariantImageRow[])
      : [];
  const variantTagRows =
    variantTagsIndex >= 0
      ? ((batchResults[variantTagsIndex]?.results ?? []) as ProductVariantTagRow[])
      : [];

  const variantsByProduct = new Map<string, ProductVariantRow[]>();
  for (const row of variantRows) pushToBucket(variantsByProduct, row.productId, row);

  const imagesByProduct = new Map<string, ProductImageRow[]>();
  for (const row of imageRows) pushToBucket(imagesByProduct, row.productId, row);

  const tagsByProduct = new Map<string, ProductTagRow[]>();
  for (const row of tagRows) pushToBucket(tagsByProduct, row.productId, row);

  const categoriesByProduct = new Map<string, ProductCategoryRow[]>();
  for (const row of categoryRows) pushToBucket(categoriesByProduct, row.productId, row);

  const variantImagesByVariant = new Map<string, ProductVariantImageRow[]>();
  for (const row of variantImageRows) pushToBucket(variantImagesByVariant, row.variantId, row);

  const variantTagsByVariant = new Map<string, ProductVariantTagRow[]>();
  for (const row of variantTagRows) pushToBucket(variantTagsByVariant, row.variantId, row);

  const descriptionAssetsByProduct = new Map<string, ProductDescriptionAssetRow[]>();
  descriptionAssetRows.forEach((asset) => {
    if (!asset.productId) return;
    pushToBucket(descriptionAssetsByProduct, asset.productId, asset);
  });

  return rows.map((product) => {
    const productVariants = variantsByProduct.get(product.id) ?? [];
    const productImages = imagesByProduct.get(product.id) ?? [];
    const productTags = tagsByProduct.get(product.id) ?? [];
    const productCategories = categoriesByProduct.get(product.id) ?? [];
    return {
      ...product,
      categorySlug: productCategories[0]?.slug ?? product.categorySlug ?? null,
      ...(comboConfigs.has(product.id)
        ? { comboConfig: comboConfigs.get(product.id) }
        : {}),
      variants: productVariants.map(({ productId: _productId, ...variant }) => ({
        ...variant,
        tags: (variantTagsByVariant.get(variant.id) ?? []).map(
          ({ variantId: _variantId, tagSystemKey, groupSystemKey: _groupSystemKey, ...tag }) => ({
            ...tag,
            displayName: tag.displayName ?? tag.name,
            systemKey: tagSystemKey,
            showBadge: Boolean(tag.showBadge),
          }),
        ),
        status:
          variant.availability === "AVAILABLE"
            ? "SELLING"
            : variant.availability,
        trackInventory: Boolean(variant.trackInventory),
        availableQuantity: Math.max(
          0,
          Number(variant.stockOnHand ?? 0) - Number(variant.reservedQuantity ?? 0),
        ),
        inventoryAvailability:
          Number(variant.stockOnHand ?? 0) - Number(variant.reservedQuantity ?? 0) > 0
            ? "AVAILABLE"
            : "OUT_OF_STOCK",
        images: (variantImagesByVariant.get(variant.id) ?? []).map(
          ({ variantId, isPrimary, ...image }) => ({
            ...image,
            variantId,
            isPrimary: Boolean(isPrimary),
            url: getProductImageUrl(image.r2Key, imageUrlStrategy),
          }),
        ),
      })),
      images: productImages.map(({ productId: _productId, ...image }) => ({
        ...image,
        url: getProductImageUrl(image.r2Key, imageUrlStrategy),
      })),
      tagNames: productTags.map((tag) => tag.name),
      tagSlugs: productTags.map((tag) => tag.slug),
      categories: productCategories.map(({ productId: _productId, ...category }) => category),
      categoryIds: productCategories.map((category) => category.id),
      categorySlugs: productCategories.map((category) => category.slug),
      ...(includeDescription
        ? (() => {
            const assets = descriptionAssetsByProduct.get(product.id) ?? [];
            const content = parseProductDescriptionContent(
              product.descriptionContent,
              { assetIds: new Set(assets.map((asset) => asset.id)) },
            );
            if (product.descriptionContent && !content)
              console.error(
                JSON.stringify({
                  message: "invalid product description content",
                  productId: product.id,
                }),
              );
            return {
              descriptionContent: content,
              descriptionAssets: mapProductDescriptionAssets(
                assets,
                imageUrlStrategy,
              ),
            };
          })()
        : {}),
    };
  });
}

type ProductListStatus = "ALL" | "AVAILABLE" | "OUT_OF_STOCK" | "HIDDEN";
type ProductListType = "ALL" | "STANDARD" | "COMBO";
type ProductListSort =
  | "default"
  | "newest"
  | "price_asc"
  | "price_desc"
  | "best_seller";

type ProductListQuery = {
  whereSql: string;
  values: Array<string | number>;
  orderSql: string;
};

const MAX_CATALOG_TEXT_LENGTH = 120;
const MAX_CATALOG_CSV_LENGTH = 2048;
const MAX_CATALOG_CSV_ITEMS = 20;
const MAX_CATALOG_PAGE = 10_000;

function boundedCatalogText(value: string | null) {
  const normalized = (value ?? "").trim();
  return normalized.length <= MAX_CATALOG_TEXT_LENGTH ? normalized : null;
}

function csvQueryValue(value: string | null) {
  const raw = value ?? "";
  if (raw.length > MAX_CATALOG_CSV_LENGTH) return null;
  const values = [
    ...new Set(
      raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
  if (
    values.length > MAX_CATALOG_CSV_ITEMS ||
    values.some((item) => item.length > MAX_CATALOG_TEXT_LENGTH)
  )
    return null;
  return values;
}

function parseBooleanQuery(value: string | null) {
  return value === "1" || value === "true";
}

function parseProductSort(value: string | null): ProductListSort {
  if (
    value === "newest" ||
    value === "price_asc" ||
    value === "price_desc" ||
    value === "best_seller"
  )
    return value;
  return "default";
}

function parseAdminStatus(value: string | null): ProductListStatus {
  if (
    value === "AVAILABLE" ||
    value === "OUT_OF_STOCK" ||
    value === "HIDDEN"
  )
    return value;
  return "ALL";
}

function parseAdminProductType(value: string | null): ProductListType {
  return value === "STANDARD" || value === "COMBO" ? value : "ALL";
}

function buildProductListQuery({
  q,
  categories,
  brands,
  age,
  bestSeller,
  featuredSystemKey,
  tag,
  available,
  sort,
  includeHidden,
  status,
  productType = "ALL",
  inventorySchema,
  variantRetirementSchema,
  comboSchema = false,
  variantTagGroups = [],
  tagGroupSchema = false,
}: {
  q: string;
  categories: string[];
  brands: string[];
  age: number | null;
  bestSeller: boolean;
  featuredSystemKey: FeaturedCollectionSystemKey | null;
  tag: string;
  available: boolean;
  sort: ProductListSort;
  includeHidden: boolean;
  status: ProductListStatus;
  productType?: ProductListType;
  inventorySchema: boolean;
  variantRetirementSchema: boolean;
  comboSchema?: boolean;
  variantTagGroups?: string[][];
  tagGroupSchema?: boolean;
}): ProductListQuery {
  const activeVariantPredicate = (alias: string) =>
    variantRetirementSchema ? ` AND ${alias}.archived_at IS NULL` : "";
  const where = includeHidden
    ? ["1 = 1"]
    : [
        "p.status != 'HIDDEN'",
        comboSchema
          ? `(
              (COALESCE(p.product_type, 'STANDARD') = 'COMBO'
                AND EXISTS (SELECT 1 FROM combo_configs cc WHERE cc.product_id = p.id))
              OR
              (COALESCE(p.product_type, 'STANDARD') = 'STANDARD'
                AND EXISTS (SELECT 1 FROM product_variants pv WHERE pv.product_id = p.id AND pv.availability != 'HIDDEN'${activeVariantPredicate("pv")}))
            )`
          : `EXISTS (SELECT 1 FROM product_variants pv WHERE pv.product_id = p.id AND pv.availability != 'HIDDEN'${activeVariantPredicate("pv")})`,
      ];
  const values: Array<string | number> = [];
  if (includeHidden && status !== "ALL") {
    where.push("p.status = ?");
    values.push(status);
  }
  if (productType !== "ALL") {
    if (!comboSchema) {
      if (productType === "COMBO") where.push("0 = 1");
    } else {
      where.push(
        `COALESCE(p.product_type, 'STANDARD') = ?`,
      );
      values.push(productType);
    }
  }
  if (q) {
    where.push(
      `(p.name LIKE ? OR COALESCE(b.name, p.brand, '') LIKE ? OR EXISTS (SELECT 1 FROM product_variants sv WHERE sv.product_id = p.id AND sv.sku LIKE ?${activeVariantPredicate("sv")}))`,
    );
    values.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (categories.length) {
    const categoryPlaceholders = categories.map(() => "?").join(",");
    where.push(
      `EXISTS (SELECT 1 FROM product_categories spc JOIN categories sc ON sc.id = spc.category_id WHERE spc.product_id = p.id AND sc.is_active = 1 AND sc.slug IN (${categoryPlaceholders}))`,
    );
    values.push(...categories);
  }
  if (brands.length) {
    const brandPlaceholders = brands.map(() => "?").join(",");
    where.push(`b.slug IN (${brandPlaceholders})`);
    values.push(...brands);
  }
  if (!tagGroupSchema && age !== null) {
    where.push("p.min_age_months <= ?");
    values.push(age);
  }
  if (!tagGroupSchema && bestSeller) where.push("p.is_best_seller = 1");
  if (!tagGroupSchema && tag) {
    where.push(
      "EXISTS (SELECT 1 FROM product_tags spt JOIN tags st ON st.id = spt.tag_id WHERE spt.product_id = p.id AND st.is_active = 1 AND st.slug = ?)",
    );
    values.push(tag);
  }
  const sameVariantPredicates: string[] = [];
  if (featuredSystemKey) {
    sameVariantPredicates.push(`EXISTS (
      SELECT 1
      FROM variant_tags featured_vt
      JOIN tags featured_tag ON featured_tag.id = featured_vt.tag_id
      JOIN tag_groups featured_group ON featured_group.id = featured_tag.group_id
      WHERE featured_vt.variant_id = pv.id
        AND featured_tag.system_key = ?
        AND featured_tag.is_active = 1
        AND featured_group.is_active = 1
    )`);
    values.push(featuredSystemKey);
  }
  if (variantTagGroups.length) {
    sameVariantPredicates.push(...variantTagGroups.map((groupTagIds) => {
      const tagPlaceholders = groupTagIds.map(() => "?").join(",");
      values.push(...groupTagIds);
      return `EXISTS (
        SELECT 1
        FROM variant_tags svt
        JOIN tags svt_tag ON svt_tag.id = svt.tag_id
        JOIN tag_groups svt_group ON svt_group.id = svt_tag.group_id
        WHERE svt.variant_id = pv.id
          AND svt.tag_id IN (${tagPlaceholders})
          AND svt_tag.is_active = 1
          AND svt_group.is_active = 1
      )`;
    }));
  }
  if (sameVariantPredicates.length) {
    where.push(
      `EXISTS (
        SELECT 1
        FROM product_variants pv
        WHERE pv.product_id = p.id
          AND pv.availability != 'HIDDEN'
          ${activeVariantPredicate("pv")}
          AND ${sameVariantPredicates.join(" AND ")}
      )`,
    );
  }
  if (available)
    where.push(
      comboSchema
        ? `(
            (COALESCE(p.product_type, 'STANDARD') = 'COMBO'
              AND EXISTS (
                SELECT 1
                FROM combo_groups cag
                JOIN combo_group_items cagi ON cagi.group_id = cag.id
                JOIN product_variants cav ON cav.id = cagi.variant_id
                JOIN products cap ON cap.id = cav.product_id
                WHERE cag.combo_product_id = p.id
                  AND cap.status = 'AVAILABLE'
                  AND cav.availability = 'AVAILABLE'
                  AND ${inventorySchema ? "(cav.track_inventory = 0 OR cav.stock_on_hand > cav.reserved_quantity)" : "1 = 1"}
                  ${activeVariantPredicate("cav")}
              ))
            OR
            (COALESCE(p.product_type, 'STANDARD') = 'STANDARD'
              AND ${inventorySchema
                ? `EXISTS (SELECT 1 FROM product_variants av WHERE av.product_id = p.id AND av.availability = 'AVAILABLE' AND (av.track_inventory = 0 OR av.stock_on_hand > av.reserved_quantity)${activeVariantPredicate("av")})`
                : `EXISTS (SELECT 1 FROM product_variants av WHERE av.product_id = p.id AND av.availability = 'AVAILABLE'${activeVariantPredicate("av")})`})
          )`
        : inventorySchema
          ? `EXISTS (SELECT 1 FROM product_variants av WHERE av.product_id = p.id AND av.availability = 'AVAILABLE' AND (av.track_inventory = 0 OR av.stock_on_hand > av.reserved_quantity)${activeVariantPredicate("av")})`
          : `EXISTS (SELECT 1 FROM product_variants av WHERE av.product_id = p.id AND av.availability = 'AVAILABLE'${activeVariantPredicate("av")})`,
    );

  const eligiblePricePredicate = inventorySchema
    ? "sv.availability = 'AVAILABLE' AND (sv.track_inventory = 0 OR sv.stock_on_hand > sv.reserved_quantity)"
    : "sv.availability = 'AVAILABLE'";
  const price =
    `COALESCE(
      ${comboSchema ? "CASE WHEN COALESCE(p.product_type, 'STANDARD') = 'COMBO' THEN p.base_price_vnd END," : ""}
      (SELECT MIN(sv.price_vnd) FROM product_variants sv WHERE sv.product_id = p.id AND ${eligiblePricePredicate}${activeVariantPredicate("sv")}),
      (SELECT MIN(sv.price_vnd) FROM product_variants sv WHERE sv.product_id = p.id AND sv.availability != 'HIDDEN'${activeVariantPredicate("sv")}),
      0
    )`;
  const orderSql =
    sort === "price_asc"
      ? `${price} ASC, p.sort_order ASC, p.name ASC, p.id ASC`
      : sort === "price_desc"
        ? `${price} DESC, p.sort_order ASC, p.name ASC, p.id ASC`
        : sort === "newest"
          ? "p.created_at DESC, p.id DESC"
          : sort === "best_seller" || bestSeller
            ? tagGroupSchema
              ? `CASE WHEN EXISTS (
                   SELECT 1 FROM product_variants bsv
                   JOIN variant_tags bvt ON bvt.variant_id = bsv.id
                   JOIN tags bst ON bst.id = bvt.tag_id
                   WHERE bsv.product_id = p.id
                     AND bst.system_key = 'best_seller'
                     AND bst.is_active = 1
                     ${activeVariantPredicate("bsv")}
                 ) THEN 0 ELSE 1 END, p.sort_order ASC, p.name ASC, p.id ASC`
              : "p.is_best_seller DESC, COALESCE(p.best_seller_rank, 2147483647) ASC, p.sort_order ASC, p.name ASC, p.id ASC"
            : "CASE WHEN p.sort_order = 0 THEN 1 ELSE 0 END, p.sort_order ASC, p.name ASC, p.id ASC";
  return { whereSql: where.join(" AND "), values, orderSql };
}

function isHydratedVariantPurchasable(variant: {
  status?: string;
  availability: string;
  trackInventory?: boolean;
  availableQuantity?: number;
}) {
  const status =
    variant.status ??
    (variant.availability === "AVAILABLE" ? "SELLING" : variant.availability);
  return (
    status === "SELLING" &&
    (!variant.trackInventory || (variant.availableQuantity ?? 0) > 0)
  );
}

type ProductsPageResult =
  | {
      ok: true;
      data: Awaited<ReturnType<typeof hydrateProducts>> extends Array<infer T>
        ? Array<T & { matchedVariantId?: string | null }>
        : never;
      pagination: ReturnType<typeof buildPaginationMeta>;
    }
  | { ok: false; response: Response };

async function readProductsPageData(
  url: URL,
  env: Env,
  includeHidden = false,
  ctx?: ExecutionContext,
): Promise<ProductsPageResult> {
  const q = boundedCatalogText(url.searchParams.get("q"));
  const tag = boundedCatalogText(url.searchParams.get("tag"));
  const featuredValue = url.searchParams.get("featured");
  const tagIds = csvQueryValue(url.searchParams.get("tagIds"));
  const categories = csvQueryValue(url.searchParams.get("category"));
  const brands = csvQueryValue(url.searchParams.get("brand"));
  const sortValue = url.searchParams.get("sort");
  const productType = parseAdminProductType(url.searchParams.get("productType"));
  if (
    q === null ||
    tag === null ||
    tagIds === null ||
    categories === null ||
    brands === null ||
    (sortValue !== null && sortValue.length > 32)
  )
    return {
      ok: false,
      response: error(
        "VALIDATION_ERROR",
        "Bộ lọc tìm kiếm quá dài hoặc có quá nhiều giá trị.",
        422,
      ),
    };
  if (
    featuredValue !== null &&
    featuredValue !== "" &&
    !isFeaturedCollection(featuredValue)
  )
    return {
      ok: false,
      response: error(
        "INVALID_FEATURED_COLLECTION",
        "Bộ sưu tập nổi bật không hợp lệ.",
        422,
      ),
    };
  const [inventorySchema, variantRetirementSchema, tagGroupSchema, comboSchema] = await Promise.all([
    hasInventorySchema(env),
    hasVariantRetirementSchema(env),
    hasTagGroupSchema(env),
    hasComboSchema(env),
  ]);
  const featuredSystemKey = featuredValue
    ? FEATURED_COLLECTIONS[featuredValue as keyof typeof FEATURED_COLLECTIONS]
    : null;
  if (featuredSystemKey && !tagGroupSchema)
    return {
      ok: false,
      response: error(
        "FEATURED_COLLECTION_UNAVAILABLE",
        "Bộ sưu tập nổi bật chưa sẵn sàng trên cơ sở dữ liệu.",
        409,
      ),
    };
  const imageUrlStrategy = getProductImageUrlStrategy(env.ENVIRONMENT);
  const ageValue = url.searchParams.get("age");
  let age: number | null = null;
  if (!tagGroupSchema && ageValue !== null) {
    const parsedAge = Number(ageValue);
    if (!Number.isSafeInteger(parsedAge) || parsedAge < 0 || parsedAge > 240)
      return {
        ok: false,
        response: error("VALIDATION_ERROR", "Độ tuổi lọc không hợp lệ.", 422),
      };
    age = parsedAge;
  }
  let variantTagGroups: string[][] = [];
  if (tagGroupSchema && tagIds.length) {
    const filterGroups = await listTagGroups(env);
    const groupByTagId = new Map<string, string>();
    filterGroups.forEach((group) =>
      group.tags.forEach((tag) => groupByTagId.set(tag.id, group.id)),
    );
    const selectedByGroup = new Map<string, string[]>();
    for (const tagId of tagIds) {
      const groupId = groupByTagId.get(tagId);
      if (!groupId)
        return {
          ok: false,
          response: error(
            "INVALID_TAG_FILTER",
            "Một lựa chọn bộ lọc không tồn tại hoặc không được hiển thị.",
            422,
            { tagId },
          ),
        };
      const selected = selectedByGroup.get(groupId) ?? [];
      selected.push(tagId);
      selectedByGroup.set(groupId, selected);
    }
    variantTagGroups = [...selectedByGroup.values()];
  }
  // Chặn OFFSET quá lớn nhưng vẫn giữ behavior clamp page hiện tại cho input lỗi.
  const requestedPage = Math.min(
    normalizePage(url.searchParams.get("page")),
    MAX_CATALOG_PAGE,
  );
  const limit = normalizeLimit(url.searchParams.get("limit"));
  await scheduleReadOnlyReservationCleanup(
    env,
    cleanupExpiredReservations,
    ctx,
  );
  const query = buildProductListQuery({
    q,
    categories,
    brands,
    age: tagGroupSchema ? null : age,
    bestSeller: tagGroupSchema
      ? false
      : parseBooleanQuery(url.searchParams.get("bestSeller")),
    featuredSystemKey,
    tag: tagGroupSchema ? "" : tag,
    available: parseBooleanQuery(url.searchParams.get("available")),
    sort: parseProductSort(sortValue),
    includeHidden,
    status: parseAdminStatus(url.searchParams.get("status")),
    productType,
    inventorySchema,
    variantRetirementSchema,
    comboSchema,
    variantTagGroups,
    tagGroupSchema,
  });
  const countSql = `SELECT COUNT(DISTINCT p.id) AS totalItems
     FROM products p LEFT JOIN brands b ON b.id = p.brand_id
     WHERE ${query.whereSql}`;
  const selectSql = `SELECT p.id, p.name, p.slug, COALESCE(b.name, p.brand) AS brand,
      p.brand_id AS brandId, b.slug AS brandSlug, p.min_age_months AS minAgeMonths,
      p.is_best_seller AS isBestSeller, p.best_seller_rank AS bestSellerRank,
      ${comboSchema ? "COALESCE(p.product_type, 'STANDARD')" : "'STANDARD'"} AS productType,
      ${comboSchema ? "p.base_price_vnd" : "NULL"} AS basePriceVnd,
      p.short_description AS shortDescription,
      '' AS description, p.status, p.featured, p.sort_order AS sortOrder,
      NULL AS categorySlug
    FROM products p LEFT JOIN brands b ON b.id = p.brand_id
    WHERE ${query.whereSql} ORDER BY ${query.orderSql} LIMIT ? OFFSET ?`;

  let pagination: ReturnType<typeof buildPaginationMeta>;
  let productRows: ProductRow[];
  if (requestedPage === 1) {
    const [countResult, rowsResult] = await batchRead(env.DB, [
      env.DB.prepare(countSql).bind(...query.values),
      env.DB.prepare(selectSql).bind(...query.values, limit, 0),
    ]);
    const totalItems = Number(
      (countResult?.results?.[0] as { totalItems?: number } | undefined)
        ?.totalItems ?? 0,
    );
    pagination = buildPaginationMeta({
      totalItems,
      requestedPage,
      limit,
    });
    productRows = (rowsResult?.results ?? []) as ProductRow[];
  } else {
    const count = await env.DB.prepare(countSql)
      .bind(...query.values)
      .first<{ totalItems: number }>();
    pagination = buildPaginationMeta({
      totalItems: Number(count?.totalItems ?? 0),
      requestedPage,
      limit,
    });
    const result = await env.DB.prepare(selectSql)
      .bind(
        ...query.values,
        pagination.limit,
        (pagination.page - 1) * pagination.limit,
      )
      .all<ProductRow>();
    productRows = result.results;
  }

  const products = (await hydrateProducts(
    productRows,
    env,
    imageUrlStrategy,
  )) as Array<Awaited<ReturnType<typeof hydrateProducts>>[number] & {
    matchedVariantId?: string | null;
  }>;
  if (!includeHidden)
    products.forEach((product) => {
      product.variants = product.variants.filter(
        (variant) => variant.availability !== "HIDDEN",
      );
    });
  if (variantTagGroups.length || featuredSystemKey) {
    products.forEach((product) => {
      const matchingVariants = product.variants.filter(
        (variant) =>
          (!featuredSystemKey ||
            variant.tags?.some(
              (tag) =>
                tag.systemKey === featuredSystemKey ||
                tag.featuredSectionKey === featuredSystemKey,
            )) &&
          variantTagGroups.every((groupTagIds) =>
            groupTagIds.some((tagId) =>
              variant.tags?.some((tag) => tag.id === tagId),
            ),
          ),
      );
      const matchedVariant =
        matchingVariants.find(isHydratedVariantPurchasable) ??
        matchingVariants[0];
      product.matchedVariantId = matchedVariant?.id ?? null;
    });
  } else products.forEach((product) => (product.matchedVariantId = null));
  return { ok: true, data: products, pagination };
}

async function listProducts(
  request: Request,
  env: Env,
  includeHidden = false,
  ctx?: ExecutionContext,
) {
  const result = await readProductsPageData(
    new URL(request.url),
    env,
    includeHidden,
    ctx,
  );
  if (!result.ok) return result.response;
  return json({ data: result.data, pagination: result.pagination });
}

type ProductBySlugResult =
  | {
      ok: true;
      data: Awaited<ReturnType<typeof hydrateProducts>>[number];
    }
  | { ok: false; status: 404 | 422; response: Response };

async function readProductBySlugData(
  slug: string,
  env: Env,
  imageUrlStrategy: ProductImageUrlStrategy,
  ctx?: ExecutionContext,
): Promise<ProductBySlugResult> {
  if (slug.length > MAX_CATALOG_TEXT_LENGTH)
    return {
      ok: false,
      status: 422,
      response: error("VALIDATION_ERROR", "Định danh sản phẩm quá dài.", 422),
    };
  await scheduleReadOnlyReservationCleanup(
    env,
    cleanupExpiredReservations,
    ctx,
  );
  const [descriptionSchema, comboSchema] = await Promise.all([
    hasProductDescriptionSchema(env),
    hasComboSchema(env),
  ]);
  const product = await env.DB.prepare(
    `SELECT p.id, p.name, p.slug, COALESCE(b.name, p.brand) AS brand,
      p.brand_id AS brandId, b.slug AS brandSlug, p.min_age_months AS minAgeMonths,
      p.is_best_seller AS isBestSeller, p.best_seller_rank AS bestSellerRank,
      ${comboSchema ? "COALESCE(p.product_type, 'STANDARD')" : "'STANDARD'"} AS productType,
      ${comboSchema ? "p.base_price_vnd" : "NULL"} AS basePriceVnd,
      p.short_description AS shortDescription,
      p.description, ${descriptionSchema ? "p.description_content" : "NULL"} AS descriptionContent,
      p.status, p.featured, p.sort_order AS sortOrder,
      NULL AS categorySlug
     FROM products p LEFT JOIN brands b ON b.id = p.brand_id
     WHERE p.slug = ? AND p.status != 'HIDDEN'`,
  )
    .bind(slug)
    .first<ProductRow>();
  if (!product)
    return {
      ok: false,
      status: 404,
      response: error("PRODUCT_NOT_FOUND", "Không tìm thấy sản phẩm.", 404),
    };
  const [hydrated] = await hydrateProducts(
    [product],
    env,
    imageUrlStrategy,
    true,
  );
  if (
    product.productType === "COMBO" &&
    !(hydrated as { comboConfig?: unknown }).comboConfig
  )
    return {
      ok: false,
      status: 404,
      response: error("PRODUCT_NOT_FOUND", "Không tìm thấy sản phẩm.", 404),
    };
  hydrated.variants = hydrated.variants.filter(
    (variant) => variant.availability !== "HIDDEN",
  );
  return { ok: true, data: hydrated };
}

async function getProduct(
  slug: string,
  env: Env,
  imageUrlStrategy: ProductImageUrlStrategy,
  ctx?: ExecutionContext,
) {
  const result = await readProductBySlugData(slug, env, imageUrlStrategy, ctx);
  if (!result.ok) return result.response;
  return json({ data: result.data });
}

function parseLookupIds(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) return null;
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    const normalized = item.trim();
    if (!normalized || normalized.length > MAX_CATALOG_TEXT_LENGTH) return null;
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    ids.push(normalized);
  }
  return ids;
}

/** Tra cứu danh sách sản phẩm công khai theo variantIds/productIds (dùng để hydrate giỏ hàng). */
async function lookupProducts(
  request: Request,
  env: Env,
  ctx?: ExecutionContext,
  preauthorizedStorefront?: AccessSessionAuthorization,
) {
  try {
    await consumeRateLimit(env, request, "products-lookup", 120, {
      storefrontSessionId: preauthorizedStorefront?.session?.id,
    });
  } catch (caught) {
    if (caught instanceof RateLimitError)
      return error(caught.code, caught.message, caught.status);
    throw caught;
  }
  let value: unknown;
  try {
    value = await readBoundedJson(request);
  } catch {
    return error("VALIDATION_ERROR", "Yêu cầu tra cứu sản phẩm chưa hợp lệ.", 422);
  }
  if (!value || typeof value !== "object")
    return error("VALIDATION_ERROR", "Yêu cầu tra cứu sản phẩm chưa hợp lệ.", 422);
  const payload = value as Record<string, unknown>;
  const variantIds = parseLookupIds(payload.variantIds);
  const productIds = parseLookupIds(payload.productIds);
  if (!variantIds || !productIds || variantIds.length + productIds.length > 50)
    return error("VALIDATION_ERROR", "Danh sách mã sản phẩm hoặc phân loại chưa hợp lệ.", 422);
  if (!variantIds.length && !productIds.length)
    return json({ success: true, data: [] });

  await scheduleReadOnlyReservationCleanup(
    env,
    cleanupExpiredReservations,
    ctx,
  );
  const [productTypeSchema, variantRetirementSchema] = await Promise.all([
    hasProductTypeSchema(env),
    hasVariantRetirementSchema(env),
  ]);
  const targetProductIds = new Set(productIds);
  if (variantIds.length) {
    const variantPlaceholders = variantIds.map(() => "?").join(",");
    const variantProductRows = await env.DB.prepare(
      `SELECT DISTINCT product_id AS productId
       FROM product_variants
       WHERE id IN (${variantPlaceholders})
         AND availability != 'HIDDEN'${variantRetirementSchema ? " AND archived_at IS NULL" : ""}`,
    )
      .bind(...variantIds)
      .all<{ productId: string }>();
    for (const row of variantProductRows.results) {
      if (row.productId) targetProductIds.add(row.productId);
    }
  }
  if (!targetProductIds.size)
    return json({ success: true, data: [] });

  const resolvedProductIds = [...targetProductIds];
  const productPlaceholders = resolvedProductIds.map(() => "?").join(",");
  const rowsResult = await env.DB.prepare(
    `SELECT p.id, p.name, p.slug, COALESCE(b.name, p.brand) AS brand,
       p.brand_id AS brandId, b.slug AS brandSlug, p.min_age_months AS minAgeMonths,
       p.is_best_seller AS isBestSeller, p.best_seller_rank AS bestSellerRank,
       ${productTypeSchema ? "COALESCE(p.product_type, 'STANDARD')" : "'STANDARD'"} AS productType,
       ${productTypeSchema ? "p.base_price_vnd" : "NULL"} AS basePriceVnd,
       p.short_description AS shortDescription,
       '' AS description, p.status, p.featured, p.sort_order AS sortOrder,
       NULL AS categorySlug
     FROM products p LEFT JOIN brands b ON b.id = p.brand_id
     WHERE p.id IN (${productPlaceholders}) AND p.status != 'HIDDEN'`,
  )
    .bind(...resolvedProductIds)
    .all<ProductRow>();

  if (!rowsResult.results.length)
    return json({ success: true, data: [] });

  const hydrated = await hydrateProducts(
    rowsResult.results,
    env,
    getProductImageUrlStrategy(env.ENVIRONMENT),
    false,
  );
  const visibleProducts = hydrated
    .filter(
      (product) =>
        product.productType !== "COMBO" ||
        Boolean((product as { comboConfig?: unknown }).comboConfig),
    )
    .map((product) => ({
      ...product,
      variants: product.variants.filter(
        (variant) => variant.availability !== "HIDDEN",
      ),
    }));
  return json({ success: true, data: visibleProducts });
}

type CuratedVariantRow = ProductRow & { featuredVariantId: string };

export async function readCuratedVariantsData(env: Env, limit = 4) {
  const tagGroupSchema = await hasTagGroupSchema(env);
  if (!tagGroupSchema)
    return { supported: false, bestSellers: [] as unknown[], mustTry: [] as unknown[] };
  const [inventorySchema, variantRetirementSchema, productTypeSchema] =
    await Promise.all([
      hasInventorySchema(env),
      hasVariantRetirementSchema(env),
      hasProductTypeSchema(env),
    ]);
  const cappedLimit = Math.min(Math.max(limit, 1), 12);
  const purchasableOrderExpr = inventorySchema
    ? "CASE WHEN pv.availability = 'AVAILABLE' AND (pv.track_inventory = 0 OR pv.stock_on_hand > pv.reserved_quantity) THEN 0 ELSE 1 END"
    : "CASE WHEN pv.availability = 'AVAILABLE' THEN 0 ELSE 1 END";
  const curatedQuerySql = `SELECT DISTINCT p.id, p.name, p.slug, COALESCE(b.name, p.brand) AS brand,
       p.brand_id AS brandId, b.slug AS brandSlug, p.min_age_months AS minAgeMonths,
       p.is_best_seller AS isBestSeller, p.best_seller_rank AS bestSellerRank,
       ${productTypeSchema ? "COALESCE(p.product_type, 'STANDARD')" : "'STANDARD'"} AS productType,
       ${productTypeSchema ? "p.base_price_vnd" : "NULL"} AS basePriceVnd,
       p.short_description AS shortDescription,
       '' AS description, p.status, p.featured, p.sort_order AS sortOrder,
       pv.id AS featuredVariantId,
       NULL AS categorySlug
     FROM product_variants pv
     JOIN products p ON p.id = pv.product_id
     JOIN variant_tags vt ON vt.variant_id = pv.id
     JOIN tags t ON t.id = vt.tag_id
     JOIN tag_groups tg ON tg.id = t.group_id
     LEFT JOIN brands b ON b.id = p.brand_id
     WHERE t.system_key = ?
       AND t.is_active = 1
       AND tg.is_active = 1
       AND p.status != 'HIDDEN'
       AND pv.availability != 'HIDDEN'
       ${variantRetirementSchema ? "AND pv.archived_at IS NULL" : ""}
     ORDER BY ${purchasableOrderExpr}, pv.sort_order, pv.id
     LIMIT ?`;

  const [bestSellerResult, mustTryResult] = await batchRead(env.DB, [
    env.DB.prepare(curatedQuerySql).bind("best_seller", cappedLimit),
    env.DB.prepare(curatedQuerySql).bind("must_try", cappedLimit),
  ]);
  const bestSellerRows = (bestSellerResult?.results ?? []) as CuratedVariantRow[];
  const mustTryRows = (mustTryResult?.results ?? []) as CuratedVariantRow[];

  const uniqueRowsById = new Map<string, CuratedVariantRow>();
  for (const row of [...bestSellerRows, ...mustTryRows]) {
    if (!uniqueRowsById.has(row.id)) uniqueRowsById.set(row.id, row);
  }
  const hydratedProducts = await hydrateProducts(
    [...uniqueRowsById.values()],
    env,
    getProductImageUrlStrategy(env.ENVIRONMENT),
  );
  const hydratedById = new Map(
    hydratedProducts.map((product) => [product.id, product]),
  );
  const mapSection = (rows: CuratedVariantRow[]) =>
    rows
      .map((row) => {
        const product = hydratedById.get(row.id);
        if (!product) return null;
        return {
          ...product,
          variants: product.variants.filter(
            (variant) => variant.availability !== "HIDDEN",
          ),
          matchedVariantId: row.featuredVariantId ?? null,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

  return {
    supported: true,
    bestSellers: mapSection(bestSellerRows),
    mustTry: mapSection(mustTryRows),
  };
}

async function listCuratedVariants(env: Env) {
  return json(await readCuratedVariantsData(env));
}

async function hasDatabaseTable(env: Env, tableName: string) {
  try {
    const row = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
      .bind(tableName)
      .first<{ name: string }>();
    return Boolean(row?.name);
  } catch {
    return false;
  }
}

async function getAdminRequests(request: Request, env: Env) {
  await cleanupExpiredReservations(env);
  const params = parseCartRequestListParams(new URL(request.url).searchParams);
  if (params.invalid.length)
    return error(
      "VALIDATION_ERROR",
      "Bộ lọc giỏ hàng không hợp lệ.",
      422,
      { fields: params.invalid },
    );

  const inventorySchema = await hasInventorySchema(env);
  const promotionSchema = await hasPromotionSchema(env);
  const shippingSchema = await hasShippingSchema(env);
  const messengerSessionSchema = await hasDatabaseTable(
    env,
    "messenger_checkout_sessions",
  );
  const query = buildCartRequestListQuery(params, {
    inventorySchema,
    messengerSessionSchema,
  });
  const count = await env.DB.prepare(
    `SELECT COUNT(*) AS totalItems
     FROM cart_requests cr ${query.whereSql}`,
  )
    .bind(...query.values)
    .first<{ totalItems: number }>();
  const pagination = buildPaginationMeta({
    totalItems: Number(count?.totalItems ?? 0),
    requestedPage: params.page,
    limit: params.limit,
  });
  const inventorySelect = inventorySchema
    ? ", cr.checkout_state AS checkoutState, cr.reservation_started_at AS reservationStartedAt, cr.reservation_expires_at AS reservationExpiresAt, cr.reservation_duration_minutes AS reservationDurationMinutes"
    : ", 'LEGACY' AS checkoutState, NULL AS reservationStartedAt, NULL AS reservationExpiresAt, NULL AS reservationDurationMinutes";
  const sessionSelect = messengerSessionSchema
    ? "(SELECT status FROM messenger_checkout_sessions WHERE cart_request_id = cr.id ORDER BY created_at DESC LIMIT 1)"
    : "NULL";
  const pricingSelect = promotionSchema
    ? ", cr.promotion_discount_vnd AS promotionDiscountVnd, cr.final_total_vnd AS finalTotalVnd"
    : ", 0 AS promotionDiscountVnd, cr.subtotal_vnd AS finalTotalVnd";
  const shippingSelect = shippingSchema
    ? ", cr.shipping_fee_vnd AS shippingFeeVnd"
    : ", 0 AS shippingFeeVnd";
  const result = await env.DB.prepare(
    `SELECT cr.id, cr.public_code AS publicCode, cr.customer_name AS customerName,
      cr.customer_phone AS customerPhone, cr.item_line_count AS itemLineCount,
      cr.total_quantity AS totalQuantity, cr.subtotal_vnd AS subtotalVnd${pricingSelect}${shippingSelect}, cr.status,
      cr.telegram_status AS telegramStatus, cr.contact_channel AS contactChannel,
      cr.messenger_delivery_status AS messengerDeliveryStatus,
      ${sessionSelect} AS messengerSessionStatus,
      cr.created_at AS createdAt${inventorySelect}
     FROM cart_requests cr ${query.whereSql}
     ORDER BY ${query.orderSql} LIMIT ? OFFSET ?`,
  )
    .bind(
      ...query.values,
      pagination.limit,
      (pagination.page - 1) * pagination.limit,
    )
    .all<Record<string, unknown>>();
  return json({ data: result.results, pagination });
}

async function getAdminRequest(id: string, env: Env) {
  await cleanupExpiredReservations(env);
  const [inventorySchema, comboSchema, promotionSchema, shippingSchema] = await Promise.all([
    hasInventorySchema(env),
    hasComboSchema(env),
    hasPromotionSchema(env),
    hasShippingSchema(env),
  ]);
  const pricingSelect = promotionSchema
    ? ", promotion_discount_vnd AS promotionDiscountVnd, final_total_vnd AS storedFinalTotalVnd"
    : ", 0 AS promotionDiscountVnd, subtotal_vnd AS storedFinalTotalVnd";
  const shippingSelect = shippingSchema
    ? ", shipping_fee_vnd AS shippingFeeVnd"
    : ", 0 AS shippingFeeVnd";
  const cartRequest = await env.DB.prepare(
    `SELECT id, public_code AS publicCode, customer_name AS customerName,
      customer_phone AS customerPhone, customer_contact AS customerContact,
      customer_note AS customerNote, item_line_count AS itemLineCount,
      total_quantity AS totalQuantity, subtotal_vnd AS subtotalVnd${pricingSelect}${shippingSelect}, status,
      telegram_status AS telegramStatus, telegram_last_error AS telegramLastError,
      contact_channel AS contactChannel,
      messenger_delivery_status AS messengerDeliveryStatus,
      messenger_confirmed_at AS messengerConfirmedAt,
      messenger_sent_at AS messengerSentAt,
      messenger_attempt_count AS messengerAttemptCount,
      messenger_last_error_code AS messengerLastErrorCode,
      messenger_last_error AS messengerLastError,
      messenger_last_user_interaction_at AS messengerLastUserInteractionAt,
      CASE WHEN messenger_psid IS NULL THEN 0 ELSE 1 END AS messengerLinked,
      (SELECT status FROM messenger_checkout_sessions WHERE cart_request_id = cart_requests.id ORDER BY created_at DESC LIMIT 1) AS messengerSessionStatus,
      (SELECT expires_at FROM messenger_checkout_sessions WHERE cart_request_id = cart_requests.id ORDER BY created_at DESC LIMIT 1) AS messengerExpiresAt,
      created_at AS createdAt, updated_at AS updatedAt${inventorySchema
        ? ", checkout_state AS checkoutState, reservation_started_at AS reservationStartedAt, reservation_expires_at AS reservationExpiresAt, reservation_duration_minutes AS reservationDurationMinutes, seller_confirmed_at AS sellerConfirmedAt"
        : ", 'LEGACY' AS checkoutState, NULL AS reservationStartedAt, NULL AS reservationExpiresAt, NULL AS reservationDurationMinutes, NULL AS sellerConfirmedAt"}
     FROM cart_requests WHERE id = ?`,
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!cartRequest)
    return error("PRODUCT_NOT_FOUND", "Không tìm thấy giỏ hàng.", 404);
  const items = await env.DB.prepare(
    `SELECT id, product_id AS productId, variant_id AS variantId,
       product_name_snapshot AS productName, variant_name_snapshot AS variantName,
       sku_snapshot AS sku, image_key_snapshot AS imageKey,
       unit_price_vnd AS priceVnd, quantity, line_total_vnd AS lineTotalVnd,
       created_at AS createdAt${comboSchema
         ? ", line_type AS lineType, combo_product_id AS comboProductId, combo_version AS comboVersion, combo_selection_json AS comboSelectionJson"
         : ""}
     FROM cart_request_items WHERE cart_request_id = ? ORDER BY created_at, id`,
  )
    .bind(id)
    .all<CartItemSnapshotRow>();
  const comboComponentsByItem = new Map<string, CartComboComponentSnapshot[]>();
  if (comboSchema && items.results.length) {
    const itemIds = items.results.map((item) => item.id);
    const componentRows = await env.DB.prepare(
      `SELECT id, cart_request_item_id AS cartRequestItemId,
         group_id AS groupId, group_name_snapshot AS groupName,
         group_item_id AS groupItemId, variant_id AS variantId,
         product_id AS productId, product_name_snapshot AS productName,
         variant_name_snapshot AS variantName, sku_snapshot AS sku,
         image_key_snapshot AS imageKey, quantity,
         price_adjustment_vnd AS priceAdjustmentVnd, created_at AS createdAt
       FROM cart_request_combo_components
       WHERE cart_request_item_id IN (${itemIds.map(() => "?").join(",")})
       ORDER BY created_at, id`,
    )
      .bind(...itemIds)
      .all<CartComboComponentSnapshot & { cartRequestItemId: string }>();
    componentRows.results.forEach((component) => {
      const current = comboComponentsByItem.get(component.cartRequestItemId) ?? [];
      const { cartRequestItemId: _cartRequestItemId, ...snapshot } = component;
      current.push(snapshot);
      comboComponentsByItem.set(component.cartRequestItemId, current);
    });
  }
  const [reservations, promotionReservations, promotionHistory] = await Promise.all([
    listActiveReservations(id, env),
    listPromotionReservations(id, env),
    loadPromotionHistory(id, env),
  ]);
  return json({
    data: {
      ...cartRequest,
      promotionDiscountVnd: promotionSchema ? promotionHistory.discountAmountVnd : 0,
      finalTotalVnd: promotionSchema
        ? promotionHistory.finalTotalVnd
        : Number(cartRequest.subtotalVnd ?? 0),
      shippingFeeVnd: promotionSchema ? promotionHistory.shippingFeeVnd : 0,
      shippingStatus: promotionSchema
        ? promotionHistory.shippingStatus
        : Number(cartRequest.totalQuantity ?? 0) > 0
          ? "STANDARD"
          : "EMPTY_CART",
      hasRealizedPromotion: promotionSchema ? promotionHistory.hasRealizedPromotion : false,
      freeShipping: promotionSchema ? promotionHistory.freeShipping : false,
      promotions: promotionSchema
        ? promotionHistory.promotions.map(({ configSnapshot: _configSnapshot, ...promotion }) => promotion)
        : [],
      gifts: promotionSchema
        ? promotionHistory.gifts.map(({ imageUrl: _imageUrl, ...gift }) => gift)
        : [],
      serverNow: new Date().toISOString(),
      reservations,
      promotionReservations,
      items: items.results.map((item) =>
        mapCartItemSnapshot({
          ...item,
          ...(comboSchema
            ? { comboComponents: comboComponentsByItem.get(item.id) ?? [] }
            : {}),
        }),
      ),
    },
  });
}

async function updateRequestStatus(request: Request, id: string, env: Env) {
  const body = (await readBoundedJson(request)) as { status?: string };
  const allowed = [
    "SUBMITTED",
    "CONTACTED",
    "CONFIRMED",
    "COMPLETED",
    "CANCELLED",
  ];
  if (!body.status || !allowed.includes(body.status))
    return error("VALIDATION_ERROR", "Trạng thái không hợp lệ.", 422);
  if (await hasInventorySchema(env)) {
    const checkout = await env.DB.prepare(
      "SELECT checkout_state AS checkoutState FROM cart_requests WHERE id = ?",
    )
      .bind(id)
      .first<{ checkoutState: string }>();
    if (!checkout) return error("ORDER_NOT_FOUND", "Không tìm thấy giỏ hàng.", 404);
    if (checkout.checkoutState !== "LEGACY")
      return error(
        "INVALID_ORDER_TRANSITION",
        "Đơn hàng reservation phải dùng thao tác xác nhận hoặc giải phóng riêng.",
        409,
      );
  }
  await env.DB.prepare(
    "UPDATE cart_requests SET status = ?, updated_at = ? WHERE id = ?",
  )
    .bind(body.status, new Date().toISOString(), id)
    .run();
  return json({ success: true, status: body.status });
}

async function uploadImage(request: Request, env: Env) {
  try {
    const result = await uploadImmutableProductImage(
      request,
      env.PRODUCT_IMAGES,
    );
    // API là nơi duy nhất quyết định URL để local dùng /media và production dùng custom domain.
    return json(
      {
        success: true,
        ...result,
        url: getProductImageUrl(
          result.key,
          getProductImageUrlStrategy(env.ENVIRONMENT),
        ),
      },
      201,
    );
  } catch (caught) {
    return imageUploadErrorResponse(caught);
  }
}

async function uploadImageThumbnail(request: Request, env: Env) {
  const url = new URL(request.url);
  const rawSourceKey =
    request.headers.get("x-source-key") ?? url.searchParams.get("sourceKey");
  const normalizedSourceKey = normalizeR2Key(rawSourceKey);
  if (!normalizedSourceKey || !getThumbnailStorageKey(normalizedSourceKey)) {
    return error("VALIDATION_ERROR", "Khóa ảnh gốc không hợp lệ.", 400);
  }
  const existingOriginal = await env.PRODUCT_IMAGES.head(normalizedSourceKey);
  if (!existingOriginal) {
    return error("IMAGE_NOT_FOUND", "Không tìm thấy ảnh gốc để tạo thumbnail.", 404);
  }
  try {
    const result = await uploadProductThumbnailImage(
      request,
      env.PRODUCT_IMAGES,
      normalizedSourceKey,
    );
    return json({ success: true, ...result }, 201);
  } catch (caught) {
    return imageUploadErrorResponse(caught);
  }
}

function imageUploadErrorResponse(caught: unknown): Response {
  if (!(caught instanceof ImageUploadError)) throw caught;
  const status =
    caught.code === "UNSUPPORTED_TYPE"
      ? 415
      : caught.code === "TOO_LARGE"
        ? 413
        : caught.code === "KEY_COLLISION"
          ? 409
          : 422;
  const message =
    caught.code === "UNSUPPORTED_TYPE"
      ? "Định dạng ảnh không được hỗ trợ."
      : caught.code === "TOO_LARGE"
        ? "Không thể tối ưu ảnh này để tải lên. Vui lòng thử ảnh khác hoặc giảm kích thước ảnh."
        : caught.code === "KEY_COLLISION"
          ? "Không thể tạo khóa ảnh duy nhất."
          : "Tệp ảnh đang trống.";
  return error(caught.code, message, status);
}

async function uploadCategoryImage(request: Request, env: Env) {
  try {
    const result = await uploadImmutableProductImage(
      request,
      env.PRODUCT_IMAGES,
      { purpose: "category-representative" },
    );
    return json(
      {
        success: true,
        ...result,
        url: getProductImageUrl(
          result.key,
          getProductImageUrlStrategy(env.ENVIRONMENT),
        ),
      },
      201,
    );
  } catch (caught) {
    return imageUploadErrorResponse(caught);
  }
}

async function discardCategoryImage(key: string, env: Env) {
  let normalized: string | null = null;
  try {
    normalized = normalizeR2Key(decodeURIComponent(key));
  } catch {
    return error(
      "INVALID_CATEGORY_IMAGE",
      "Ảnh đại diện danh mục không hợp lệ.",
      422,
    );
  }
  if (!normalized || !isImmutableCategoryImageKey(normalized))
    return error(
      "INVALID_CATEGORY_IMAGE",
      "Ảnh đại diện danh mục không hợp lệ.",
      422,
    );
  await cleanupCategoryImageKeys([normalized], env);
  return json({ success: true, key: normalized, discarded: true });
}

async function uploadDescriptionImage(request: Request, env: Env) {
  if (!(await hasProductDescriptionSchema(env)))
    return error(
      "DESCRIPTION_SCHEMA_UNAVAILABLE",
      "Mô tả rich chưa sẵn sàng trên cơ sở dữ liệu.",
      409,
    );
  const productId = request.headers.get("x-product-id")?.trim() || null;
  const contentPageSlug =
    request.headers.get("x-content-page-slug")?.trim() || null;
  const uploadSessionId =
    request.headers.get("x-upload-session-id")?.trim() ?? "";
  try {
    const result = await uploadProductDescriptionAsset(
      request,
      env,
      productId,
      uploadSessionId,
      getProductImageUrlStrategy(env.ENVIRONMENT),
      contentPageSlug,
    );
    return json({ success: true, ...result }, 201);
  } catch (caught) {
    if (
      caught instanceof ImageUploadError ||
      caught instanceof ProductDescriptionAssetError
    ) {
      const status = imageUploadErrorStatus(caught);
      const message =
        caught instanceof ImageUploadError && caught.code === "UNSUPPORTED_TYPE"
          ? "Định dạng ảnh không được hỗ trợ."
          : caught instanceof ImageUploadError && caught.code === "TOO_LARGE"
            ? "Không thể tối ưu ảnh này để tải lên. Vui lòng thử ảnh khác hoặc giảm kích thước ảnh."
            : caught instanceof ProductDescriptionAssetError &&
                caught.code === "PRODUCT_NOT_FOUND"
              ? "Không tìm thấy sản phẩm."
              : caught instanceof ProductDescriptionAssetError &&
                  caught.code === "CONTENT_PAGE_NOT_FOUND"
                ? "Không tìm thấy trang nội dung."
                : caught instanceof ProductDescriptionAssetError &&
                  caught.code === "ASSET_OWNERSHIP"
                ? "Asset ảnh mô tả không thuộc sản phẩm này."
                : "Thông tin ảnh mô tả chưa hợp lệ.";
      return error(caught.code, message, status);
    }
    throw caught;
  }
}

type AdminProductInput = {
  productType?: "STANDARD" | "COMBO" | string;
  basePriceVnd?: number | string | null;
  name?: string;
  slug?: string;
  brand?: string;
  brandId?: string | null;
  minAgeMonths?: number | null;
  isBestSeller?: boolean;
  bestSellerRank?: number | null;
  shortDescription?: string;
  description?: string;
  descriptionContent?: unknown;
  descriptionUploadSessionId?: string;
  status?: string;
  featured?: boolean;
  sortOrder?: number;
  categoryId?: string;
  categoryIds?: string[];
  tagIds?: string[];
  images?: Array<{
    id?: string;
    r2Key?: string;
    altText?: string;
    sortOrder?: number;
  }>;
  variants?: Array<{
    id?: string;
    clientId?: string;
    name?: string;
    packageSize?: string;
    sku?: string;
    priceVnd?: number | string;
    compareAtPriceVnd?: number | string | null;
    availability?: string;
    status?: string;
    sortOrder?: number;
    trackInventory?: boolean;
    stockOnHand?: number | string;
    tagIds?: string[];
    images?: Array<{
      id?: string;
      r2Key?: string;
      altText?: string;
      sortOrder?: number;
      isPrimary?: boolean;
    }>;
  }>;
  deletedVariantIds?: string[];
};

type VariantValidationIssue = {
  code: string;
  field?: "name" | "packageSize" | "sku" | "priceVnd" | "compareAtPriceVnd" | "availability" | "status" | "trackInventory" | "stockOnHand" | "images";
  variantId?: string | null;
  clientId?: string | null;
  message: string;
};

class AdminProductValidationError extends Error {
  constructor(
    readonly issue: VariantValidationIssue,
    readonly status = 422,
  ) {
    super(issue.message);
  }
}

class AdminProductDescriptionValidationError extends Error {
  constructor(readonly issues: ProductDescriptionValidationIssue[]) {
    super("INVALID_PRODUCT_DESCRIPTION");
  }
}

function normalizeSlug(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function validateAdminProduct(input: unknown) {
  const invalid = (message = "Thông tin sản phẩm chưa hợp lệ."): never => {
    throw new AdminProductValidationError({ code: "VALIDATION_ERROR", message });
  };
  if (!input || typeof input !== "object") invalid();
  const body = input as AdminProductInput;
  const legacyProductFieldsProvided =
    Object.prototype.hasOwnProperty.call(body, "minAgeMonths") ||
    Object.prototype.hasOwnProperty.call(body, "isBestSeller") ||
    Object.prototype.hasOwnProperty.call(body, "bestSellerRank");
  const legacyProductTaxonomyProvided =
    legacyProductFieldsProvided ||
    Object.prototype.hasOwnProperty.call(body, "tagIds");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const slugInput = typeof body.slug === "string" ? body.slug.trim() : "";
  const slug = normalizeSlug(slugInput || name);
  const productType = body.productType === undefined ? "STANDARD" : body.productType;
  const sortOrder = body.sortOrder === undefined ? 0 : Number(body.sortOrder);
  const rawBasePrice = body.basePriceVnd;
  const basePriceVnd =
    rawBasePrice === null || rawBasePrice === undefined || (typeof rawBasePrice === "string" && !rawBasePrice.trim())
      ? null
      : Number(rawBasePrice);
  const statuses = ["AVAILABLE", "OUT_OF_STOCK", "HIDDEN"];
  if (
    !name ||
    name.length > 180 ||
    !slug ||
    !statuses.includes(body.status ?? "AVAILABLE") ||
    !["STANDARD", "COMBO"].includes(productType) ||
    !Array.isArray(body.variants) ||
    !Number.isSafeInteger(sortOrder) ||
    sortOrder < 0 ||
    (productType === "COMBO" && (!Number.isSafeInteger(basePriceVnd) || (basePriceVnd as number) < 0))
  )
    invalid();
  const rawVariants = body.variants!;
  const variants = rawVariants.map((variant, index) => {
    if (!variant || typeof variant !== "object") invalid();
    const variantName = typeof variant.name === "string" ? variant.name.trim() : "";
    const packageSize = typeof variant.packageSize === "string" ? variant.packageSize.trim() : "";
    const sku = typeof variant.sku === "string" ? variant.sku.trim() : "";
    const rawPrice = variant.priceVnd;
    const priceVnd =
      typeof rawPrice !== "number" && typeof rawPrice !== "string"
        ? Number.NaN
        : typeof rawPrice === "string" && !rawPrice.trim()
          ? Number.NaN
          : Number(rawPrice);
    const rawStatus = variant.status;
    const rawAvailability = variant.availability;
    const availability =
      rawStatus === "SELLING"
        ? "AVAILABLE"
        : rawStatus === "OUT_OF_STOCK" || rawStatus === "HIDDEN"
          ? rawStatus
          : rawStatus !== undefined
            ? "__INVALID__"
            : rawAvailability === undefined
              ? "AVAILABLE"
        : typeof rawAvailability === "string"
          ? rawAvailability
          : "__INVALID__";
    const variantId = typeof variant.id === "string" ? variant.id.trim() : "";
    const clientId =
      typeof variant.clientId === "string" ? variant.clientId.trim() : "";
    const trackInventory =
      variant.trackInventory === undefined
        ? undefined
        : typeof variant.trackInventory === "boolean"
          ? variant.trackInventory
          : null;
    const rawStockOnHand = variant.stockOnHand;
    const stockOnHand =
      rawStockOnHand === undefined
        ? undefined
        : typeof rawStockOnHand === "number" || typeof rawStockOnHand === "string"
          ? Number(rawStockOnHand)
          : Number.NaN;
    const tagIds = variant.tagIds;
    if (
      tagIds !== undefined &&
      (!Array.isArray(tagIds) ||
        tagIds.some((value) => typeof value !== "string" || !value.trim()) ||
        new Set(tagIds).size !== tagIds.length)
    )
      invalid("Danh sách tag của phân loại không hợp lệ.");
    const issue = (code: string, field: VariantValidationIssue["field"], message: string) => {
      throw new AdminProductValidationError({
        code,
        field,
        variantId: variantId || null,
        clientId: clientId || null,
        message,
      });
    };
    if (variant.id !== undefined && (!variantId || typeof variant.id !== "string"))
      throw new AdminProductValidationError({
        code: "VARIANT_OWNERSHIP",
        variantId: variantId || null,
        clientId: clientId || null,
        message: "ID phân loại không hợp lệ.",
      });
    if (!variantName || variantName.length > 180)
      issue("INVALID_VARIANT_NAME", "name", "Tên phân loại là bắt buộc.");
    if (!sku || sku.length > 120)
      issue("INVALID_SKU", "sku", "Mã SKU là bắt buộc.");
    if (packageSize.length > 120)
      issue("INVALID_PACKAGE_SIZE", "packageSize", "Quy cách tối đa 120 ký tự.");
    if (!Number.isSafeInteger(priceVnd) || priceVnd < 0)
      issue("INVALID_PRICE", "priceVnd", "Giá bán phải là số nguyên không âm.");
    if (!statuses.includes(availability))
      issue("INVALID_AVAILABILITY", "availability", "Tình trạng phân loại không hợp lệ.");
    if (trackInventory === null)
      issue("INVALID_INVENTORY", "trackInventory", "Theo dõi tồn kho phải là bật hoặc tắt.");
    if (
      stockOnHand !== undefined &&
      (!Number.isSafeInteger(stockOnHand) || stockOnHand < 0)
    )
      issue("INVALID_STOCK", "stockOnHand", "Tồn kho thực tế phải là số nguyên không âm.");
    const rawCompareAtPrice = variant.compareAtPriceVnd;
    const compareAtPriceVnd =
      rawCompareAtPrice === null ||
      rawCompareAtPrice === undefined ||
      (typeof rawCompareAtPrice === "string" && !rawCompareAtPrice.trim())
        ? null
        : typeof rawCompareAtPrice !== "number" &&
            typeof rawCompareAtPrice !== "string"
          ? Number.NaN
          : Number(rawCompareAtPrice);
    if (
      compareAtPriceVnd !== null &&
      (!Number.isSafeInteger(compareAtPriceVnd) || compareAtPriceVnd < 0)
    )
      issue("INVALID_PRICE", "compareAtPriceVnd", "Giá so sánh không hợp lệ.");
    let images;
    try {
      images = variant.images === undefined
        ? undefined
        : normalizeVariantImages(variant.images);
    } catch {
      issue("INVALID_VARIANT_IMAGES", "images", "Danh sách ảnh phân loại không hợp lệ.");
    }
    return {
      ...variant,
      id: variantId || undefined,
      clientId: clientId || undefined,
      name: variantName,
      packageSize,
      sku,
      priceVnd,
      compareAtPriceVnd,
      availability,
      status: availability === "AVAILABLE" ? "SELLING" : availability,
      trackInventory: trackInventory === null ? undefined : trackInventory,
      stockOnHand,
      tagIds:
        tagIds === undefined
          ? undefined
          : tagIds.map((tagId) => tagId.trim()),
      images,
      sortOrder: Number.isFinite(variant.sortOrder)
        ? Number(variant.sortOrder)
        : index,
    };
  });
  const skuOwners = new Map<string, (typeof variants)[number]>();
  variants.forEach((variant) => {
    const previous = skuOwners.get(variant.sku);
    if (previous) {
      throw new AdminProductValidationError({
        code: "DUPLICATE_SKU",
        field: "sku",
        variantId: variant.id ?? null,
        clientId: variant.clientId ?? null,
        message: "Mã SKU bị trùng trong danh sách phân loại.",
      });
    }
    skuOwners.set(variant.sku, variant);
  });
  const rawDeletedVariantIds = body.deletedVariantIds;
  const deletedVariantIds = Array.isArray(rawDeletedVariantIds)
    ? rawDeletedVariantIds.map((value) =>
        typeof value === "string" ? value.trim() : "",
      )
    : [];
  if (
    (rawDeletedVariantIds !== undefined &&
      !Array.isArray(rawDeletedVariantIds)) ||
    deletedVariantIds.some((value) => !value) ||
    new Set(deletedVariantIds).size !== deletedVariantIds.length
  )
    invalid("Danh sách phân loại cần xóa không hợp lệ.");
  const variantIds = variants.map((variant) => variant.id).filter(Boolean) as string[];
  if (new Set(variantIds).size !== variantIds.length)
    invalid("Mỗi phân loại chỉ được xuất hiện một lần.");
  const categoryIds =
    body.categoryIds ?? (body.categoryId ? [body.categoryId] : undefined);
  if (
    categoryIds !== undefined &&
    (!Array.isArray(categoryIds) ||
      categoryIds.some((value) => typeof value !== "string" || !value.trim()) ||
      new Set(categoryIds).size !== categoryIds.length)
  )
    invalid("Danh sách nhóm sản phẩm không hợp lệ.");
  const brandId = body.brandId?.trim() || null;
  const minAgeMonths =
    body.minAgeMonths === null || body.minAgeMonths === undefined
      ? null
      : Number(body.minAgeMonths);
  const isBestSeller = body.isBestSeller === true;
  const bestSellerRank =
    body.bestSellerRank === null || body.bestSellerRank === undefined
      ? null
      : Number(body.bestSellerRank);
  if (
    (minAgeMonths !== null &&
      (!Number.isSafeInteger(minAgeMonths) || minAgeMonths < 0 || minAgeMonths > 240)) ||
    (isBestSeller &&
      (bestSellerRank === null ||
        !Number.isSafeInteger(bestSellerRank) ||
        bestSellerRank < 1)) ||
    (!isBestSeller && bestSellerRank !== null)
  )
    invalid("Thông tin tuổi hoặc Best seller không hợp lệ.");
  if (
    body.tagIds !== undefined &&
    (!Array.isArray(body.tagIds) ||
      body.tagIds.some((value) => typeof value !== "string" || !value.trim()))
  )
    invalid("Danh sách tag không hợp lệ.");
  const images =
    body.images === undefined ? undefined : normalizeProductImages(body.images);
  const hasDescriptionContent = Object.prototype.hasOwnProperty.call(
    body,
    "descriptionContent",
  );
  let descriptionContent: ProductDescriptionDocument | null | undefined;
  if (hasDescriptionContent) {
    if (body.descriptionContent === null) {
      descriptionContent = null;
    } else {
      const normalized = normalizeProductDescriptionDocument(
        body.descriptionContent,
      );
      if (!normalized.ok)
        throw new AdminProductDescriptionValidationError(normalized.issues);
      descriptionContent = normalized.document;
    }
  }
  const descriptionUploadSessionId =
    body.descriptionUploadSessionId === undefined
      ? undefined
      : typeof body.descriptionUploadSessionId === "string"
        ? body.descriptionUploadSessionId.trim()
        : "";
  if (
    body.descriptionUploadSessionId !== undefined &&
    !descriptionUploadSessionId
  )
    throw new AdminProductDescriptionValidationError([
      {
        path: "$.descriptionUploadSessionId",
        code: "INVALID_UPLOAD_SESSION",
        message: "Phiên tải ảnh mô tả không hợp lệ.",
      },
    ]);
  return {
    ...body,
    name,
    slug,
    status: body.status ?? "AVAILABLE",
    featured: body.featured ? 1 : 0,
    sortOrder,
    variants,
    deletedVariantIds,
    brandId,
    minAgeMonths,
    isBestSeller: isBestSeller ? 1 : 0,
    bestSellerRank,
    categoryIds,
    tagIds: body.tagIds,
    images,
    descriptionContent,
    descriptionUploadSessionId,
    productType,
    basePriceVnd,
    legacyProductFieldsProvided,
    legacyProductTaxonomyProvided,
  };
}

async function readAdminProductData(
  id: string,
  env: Env,
  imageUrlStrategy: ProductImageUrlStrategy,
  ctx?: ExecutionContext,
) {
  await scheduleReadOnlyReservationCleanup(
    env,
    cleanupExpiredReservations,
    ctx,
  );
  const [
    descriptionSchema,
    comboSchema,
    inventorySchema,
    variantRetirementSchema,
    variantMediaSchema,
    tagGroupSchema,
  ] = await Promise.all([
    hasProductDescriptionSchema(env),
    hasComboSchema(env),
    hasInventorySchema(env),
    hasVariantRetirementSchema(env),
    hasVariantMediaSchema(env),
    hasTagGroupSchema(env),
  ]);
  const product = await env.DB.prepare(
    `SELECT p.id, p.name, p.slug, COALESCE(b.name, p.brand) AS brand,
      p.brand_id AS brandId, b.slug AS brandSlug, p.min_age_months AS minAgeMonths,
      p.is_best_seller AS isBestSeller, p.best_seller_rank AS bestSellerRank,
      ${comboSchema ? "COALESCE(p.product_type, 'STANDARD')" : "'STANDARD'"} AS productType,
      ${comboSchema ? "p.base_price_vnd" : "NULL"} AS basePriceVnd,
      p.short_description AS shortDescription,
      p.description, ${descriptionSchema ? "p.description_content" : "NULL"} AS descriptionContent,
      p.status, p.featured, p.sort_order AS sortOrder
     FROM products p LEFT JOIN brands b ON b.id = p.brand_id WHERE p.id = ?`,
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!product) return null;
  const activeVariantWhere = variantRetirementSchema
    ? " AND archived_at IS NULL"
    : "";
  const batchStatements: D1PreparedStatement[] = [
    env.DB.prepare(
      `SELECT id, name, ${variantMediaSchema ? "package_size" : "''"} AS packageSize, sku, price_vnd AS priceVnd, compare_at_price_vnd AS compareAtPriceVnd, availability, sort_order AS sortOrder${inventorySchema
        ? ", track_inventory AS trackInventory, stock_on_hand AS stockOnHand, reserved_quantity AS reservedQuantity"
        : ", 0 AS trackInventory, 0 AS stockOnHand, 0 AS reservedQuantity"}
       FROM product_variants WHERE product_id = ?${activeVariantWhere} ORDER BY sort_order, id`,
    ).bind(id),
    env.DB.prepare(
      "SELECT category_id AS id FROM product_categories WHERE product_id = ?",
    ).bind(id),
    env.DB.prepare(
      "SELECT tag_id AS id FROM product_tags WHERE product_id = ?",
    ).bind(id),
    env.DB.prepare(
      "SELECT id, r2_key AS r2Key, alt_text AS altText, sort_order AS sortOrder FROM product_images WHERE product_id = ? ORDER BY sort_order, created_at",
    ).bind(id),
  ];
  let variantImagesIndex = -1;
  if (variantMediaSchema) {
    variantImagesIndex = batchStatements.length;
    batchStatements.push(
      env.DB.prepare(
        `SELECT pvi.variant_id AS variantId, pvi.id, pvi.r2_key AS r2Key,
          pvi.alt_text AS altText, pvi.sort_order AS sortOrder, pvi.is_primary AS isPrimary
         FROM product_variant_images pvi
         JOIN product_variants pv ON pv.id = pvi.variant_id
         WHERE pv.product_id = ?
         ORDER BY pvi.variant_id, pvi.is_primary DESC, pvi.sort_order, pvi.created_at, pvi.id`,
      ).bind(id),
    );
  }
  const batchResults = await batchRead(env.DB, batchStatements);
  const variantRows = (batchResults[0]?.results ?? []) as Array<Record<string, unknown>>;
  const categoryRows = (batchResults[1]?.results ?? []) as Array<{ id: string }>;
  const tagRows = (batchResults[2]?.results ?? []) as Array<{ id: string }>;
  const imageRows = (batchResults[3]?.results ?? []) as Array<Omit<ProductImageRow, "productId">>;
  const variantImageRows =
    variantImagesIndex >= 0
      ? ((batchResults[variantImagesIndex]?.results ?? []) as ProductVariantImageRow[])
      : [];

  const variantIds = variantRows.map((variant) => String(variant.id));
  const [
    variantTagMap,
    descriptionAssetRows,
    comboConfig,
    stockLinkedVariantIds,
  ] = await Promise.all([
    tagGroupSchema
      ? getVariantTagMap(env, variantIds, { includeInactive: true })
      : Promise.resolve(new Map()),
    descriptionSchema
      ? listProductDescriptionAssets(env, [id], imageUrlStrategy)
      : Promise.resolve([] as ProductDescriptionAssetRow[]),
    comboSchema && product.productType === "COMBO"
      ? getComboConfig(id, env)
      : Promise.resolve(null),
    loadStockLinkedVariantIds(env, variantIds),
  ]);
  const descriptionContent = parseProductDescriptionContent(
    product.descriptionContent,
    { assetIds: new Set(descriptionAssetRows.map((asset) => asset.id)) },
  );
  if (product.descriptionContent && !descriptionContent)
    console.error(
      JSON.stringify({
        message: "invalid admin product description content",
        productId: id,
      }),
    );
  return {
    ...product,
    ...(comboConfig ? { comboConfig } : {}),
    descriptionContent,
    descriptionAssets: mapProductDescriptionAssets(
      descriptionAssetRows,
      imageUrlStrategy,
    ),
    variants: variantRows.map((variant) => ({
      ...variant,
      status:
        variant.availability === "AVAILABLE"
          ? "SELLING"
          : variant.availability,
      trackInventory: Boolean(variant.trackInventory),
      stockManagedByApp: stockLinkedVariantIds.has(String(variant.id)),
      availableQuantity: Math.max(
        0,
        Number(variant.stockOnHand ?? 0) - Number(variant.reservedQuantity ?? 0),
      ),
      tags: variantTagMap.get(String(variant.id)) ?? [],
      images: variantImageRows
        .filter((image) => image.variantId === variant.id)
        .map(({ variantId, isPrimary, ...image }) => ({
          ...image,
          variantId,
          isPrimary: Boolean(isPrimary),
          url: getProductImageUrl(image.r2Key, imageUrlStrategy),
        })),
    })),
    categoryIds: categoryRows.map((item) => item.id),
    tagIds: tagRows.map((item) => item.id),
    images: imageRows.map((image) => ({
      ...image,
      url: getProductImageUrl(image.r2Key, imageUrlStrategy),
    })),
  };
}

function resolveTrackedVariantAvailability(
  availability: string,
  trackInventory: boolean,
  stockOnHand: number,
) {
  if (!trackInventory || availability === "HIDDEN") return availability;
  return stockOnHand > 0 ? "AVAILABLE" : "OUT_OF_STOCK";
}

async function getAdminProduct(
  id: string,
  env: Env,
  imageUrlStrategy: ProductImageUrlStrategy,
  ctx?: ExecutionContext,
) {
  const product = await readAdminProductData(id, env, imageUrlStrategy, ctx);
  if (!product)
    return error("PRODUCT_NOT_FOUND", "Không tìm thấy sản phẩm.", 404);
  return json({ data: product });
}

async function saveAdminProduct(
  request: Request,
  env: Env,
  id?: string,
  allowComboEndpoint = false,
) {
  let body: ReturnType<typeof validateAdminProduct>;
  try {
    body = validateAdminProduct(await readBoundedJson(request, 512 * 1024));
  } catch (caught) {
    if (caught instanceof Error && caught.message === "PAYLOAD_TOO_LARGE")
      return error(
        "PAYLOAD_TOO_LARGE",
        "Dữ liệu sản phẩm vượt giới hạn cho phép.",
        413,
      );
    if (caught instanceof AdminProductDescriptionValidationError)
      return error(
        "INVALID_PRODUCT_DESCRIPTION",
        "Nội dung mô tả sản phẩm chưa hợp lệ.",
        422,
        caught.issues,
      );
    if (caught instanceof AdminProductValidationError)
      return error(
        caught.issue.code,
        caught.issue.message,
        caught.status,
        caught.issue,
      );
    return error("VALIDATION_ERROR", "Thông tin sản phẩm chưa hợp lệ.", 422);
  }
  const productId = id ?? crypto.randomUUID();
  const productTypeSchema = await hasProductTypeSchema(env);
  if (body.productType === "COMBO" && !productTypeSchema)
    return error(
      "COMBO_SCHEMA_UNAVAILABLE",
      "Cấu hình Combo chưa sẵn sàng trên cơ sở dữ liệu.",
      409,
    );
  if (body.productType === "COMBO" && !allowComboEndpoint)
    return error(
      "COMBO_ENDPOINT_REQUIRED",
      "Hãy dùng endpoint quản lý Combo để tạo hoặc sửa Combo.",
      422,
    );
  const existingProduct = id
    ? await env.DB.prepare(
        `SELECT id, min_age_months AS minAgeMonths,
           is_best_seller AS isBestSeller, best_seller_rank AS bestSellerRank,
           ${productTypeSchema ? "COALESCE(product_type, 'STANDARD')" : "'STANDARD'"} AS productType,
           ${productTypeSchema ? "base_price_vnd" : "NULL"} AS basePriceVnd
         FROM products WHERE id = ?`,
      )
        .bind(id)
        .first<{
          id: string;
          minAgeMonths: number | null;
          isBestSeller: number;
          bestSellerRank: number | null;
          productType: string;
          basePriceVnd: number | null;
        }>()
    : null;
  if (id && !existingProduct)
    return error("PRODUCT_NOT_FOUND", "Không tìm thấy sản phẩm.", 404);
  if (id && existingProduct && existingProduct.productType !== body.productType)
    return error(
      "PRODUCT_TYPE_IMMUTABLE",
      "Không thể đổi loại Product sau khi đã tạo.",
      409,
    );

  const descriptionContentProvided = body.descriptionContent !== undefined;
  const descriptionSchema = descriptionContentProvided
    ? await hasProductDescriptionSchema(env)
    : false;
  if (descriptionContentProvided && !descriptionSchema)
    return error(
      "DESCRIPTION_SCHEMA_UNAVAILABLE",
      "Mô tả rich chưa sẵn sàng trên cơ sở dữ liệu.",
      409,
    );
  let descriptionAssetRows: ProductDescriptionAssetRow[] = [];
  if (descriptionContentProvided && body.descriptionContent) {
    try {
      const validation = await validateProductDescriptionAssets(
        env,
        body.descriptionContent,
        productId,
        body.descriptionUploadSessionId ?? null,
      );
      descriptionAssetRows = validation.rows;
      if (
        !id &&
        getProductDescriptionImageNodes(body.descriptionContent).length > 0 &&
        !body.descriptionUploadSessionId
      )
        return error(
          "INVALID_PRODUCT_DESCRIPTION",
          "Ảnh mô tả của sản phẩm mới cần có phiên tải ảnh hợp lệ.",
          422,
        );
    } catch (caught) {
      if (caught instanceof ProductDescriptionAssetError) {
        const status =
          caught.code === "DESCRIPTION_SCHEMA_UNAVAILABLE" ? 409 : 422;
        return error(
          "INVALID_PRODUCT_DESCRIPTION",
          "Một ảnh trong mô tả không hợp lệ hoặc không thuộc sản phẩm này.",
          status,
        );
      }
      throw caught;
    }
  }

  const [inventorySchema, variantRetirementSchema, variantMediaSchema, detachedVariantHistorySchema] = await Promise.all([
    hasInventorySchema(env),
    hasVariantRetirementSchema(env),
    hasVariantMediaSchema(env),
    hasDetachedVariantHistorySchema(env),
  ]);
  const comboSchema = await hasComboSchema(env);
  const tagGroupSchema = await hasTagGroupSchema(env);
  const promotionGiftHistorySchema = await hasDatabaseTable(
    env,
    "cart_request_promotion_gifts",
  );
  const variantMediaRequested = body.variants.some(
    (variant) => Boolean(variant.packageSize) || Boolean(variant.images?.length),
  );
  if (variantMediaRequested && !variantMediaSchema)
    return error(
      "VARIANT_MEDIA_SCHEMA_UNAVAILABLE",
      "Ảnh và quy cách phân loại chưa sẵn sàng trên cơ sở dữ liệu.",
      409,
    );

  // Đọc toàn bộ ID trước transaction để phân biệt rõ update, insert và delete.
  const existingVariants = id
    ? await env.DB.prepare(
        `SELECT id${inventorySchema
          ? ", track_inventory AS trackInventory, stock_on_hand AS stockOnHand, reserved_quantity AS reservedQuantity"
          : ", 0 AS trackInventory, 0 AS stockOnHand, 0 AS reservedQuantity"}${variantRetirementSchema
          ? ", archived_at AS archivedAt"
          : ", NULL AS archivedAt"}
         FROM product_variants WHERE product_id = ?`,
      )
        .bind(productId)
        .all<{
          id: string;
          trackInventory: number;
          stockOnHand: number;
          reservedQuantity: number;
          archivedAt: string | null;
        }>()
    : {
        results: [] as Array<{
          id: string;
          trackInventory: number;
          stockOnHand: number;
          reservedQuantity: number;
          archivedAt: string | null;
        }>,
      };
  const existingVariantImages = variantMediaSchema && id
    ? await env.DB.prepare(
        `SELECT pvi.id, pvi.variant_id AS variantId, pvi.r2_key AS r2Key,
          pvi.created_at AS createdAt
         FROM product_variant_images pvi
         JOIN product_variants pv ON pv.id = pvi.variant_id
         WHERE pv.product_id = ?`,
      ).bind(productId).all<{
        id: string;
        variantId: string;
        r2Key: string;
        createdAt: string;
      }>()
    : { results: [] as Array<{ id: string; variantId: string; r2Key: string; createdAt: string }> };
  const existingVariantImageByOwnerAndKey = new Map(
    existingVariantImages.results.map((image) => [
      `${image.variantId}\u0000${image.r2Key}`,
      image,
    ]),
  );
  const existingVariantIds = new Set(
    existingVariants.results.map((variant) => variant.id),
  );
  const deletedVariantIds = new Set(body.deletedVariantIds);
  const affectedComboProductIds =
    comboSchema && deletedVariantIds.size
      ? (
          await env.DB.prepare(
            `SELECT DISTINCT g.combo_product_id AS productId
             FROM combo_group_items i
             JOIN combo_groups g ON g.id = i.group_id
             WHERE i.variant_id IN (${[...deletedVariantIds].map(() => "?").join(",")})`,
          )
            .bind(...deletedVariantIds)
            .all<{ productId: string }>()
        ).results.map((row) => row.productId)
      : [];
  const historicalVariantIds = new Set<string>();
  if (variantRetirementSchema && id && deletedVariantIds.size) {
    const placeholders = [...deletedVariantIds].map(() => "?").join(",");
    const historicalSources = [
      ...(inventorySchema
        ? [
            "SELECT variant_id FROM inventory_movements",
            "SELECT variant_id FROM inventory_reservations",
          ]
        : []),
      "SELECT variant_id FROM cart_request_items",
      ...(promotionGiftHistorySchema
        ? ["SELECT variant_id FROM cart_request_promotion_gifts"]
        : []),
      ...(comboSchema
        ? ["SELECT variant_id FROM cart_request_combo_components"]
        : []),
    ];
    const historical = await env.DB.prepare(
      `SELECT DISTINCT variant_id AS variantId
       FROM (${historicalSources.join(" UNION ALL ")}) AS history
       WHERE variant_id IN (${placeholders})`,
    )
      .bind(...deletedVariantIds)
      .all<{ variantId: string }>();
    historical.results.forEach((row) => historicalVariantIds.add(row.variantId));
  }
  const activeExistingVariantIds = new Set(
    existingVariants.results
      .filter((variant) => !variant.archivedAt)
      .map((variant) => variant.id),
  );
  if (!id && deletedVariantIds.size)
    return error(
      "VARIANT_OWNERSHIP",
      "Không thể xóa phân loại khi tạo sản phẩm mới.",
      422,
      { code: "VARIANT_OWNERSHIP", field: "deletedVariantIds" },
    );
  for (const variant of body.variants) {
    if (variant.id && !existingVariantIds.has(variant.id))
      return error(
        "VARIANT_OWNERSHIP",
        "Phân loại không thuộc sản phẩm này.",
        422,
        {
          code: "VARIANT_OWNERSHIP",
          field: "variantId",
          variantId: variant.id,
          clientId: variant.clientId ?? null,
          message: "Phân loại không thuộc sản phẩm này.",
        },
      );
    const current = variant.id
      ? existingVariants.results.find((item) => item.id === variant.id)
      : undefined;
    if (current?.archivedAt)
      return error(
        "VARIANT_OWNERSHIP",
        "Phân loại đã được lưu trữ và không còn chỉnh sửa được.",
        422,
        {
          code: "VARIANT_OWNERSHIP",
          field: "variantId",
          variantId: variant.id,
          clientId: variant.clientId ?? null,
          message: "Phân loại đã được lưu trữ và không còn chỉnh sửa được.",
        },
      );
    if (variant.id && deletedVariantIds.has(variant.id))
      return error(
        "VALIDATION_ERROR",
        "Không thể vừa cập nhật vừa xóa cùng một phân loại.",
        422,
        {
          code: "VALIDATION_ERROR",
          field: "variantId",
          variantId: variant.id,
          clientId: variant.clientId ?? null,
          message: "Không thể vừa cập nhật vừa xóa cùng một phân loại.",
        },
      );
  }
  for (const variantId of deletedVariantIds) {
    if (!existingVariantIds.has(variantId))
      return error(
        "VARIANT_OWNERSHIP",
        "Phân loại không thuộc sản phẩm này.",
        422,
        {
          code: "VARIANT_OWNERSHIP",
          field: "deletedVariantIds",
          variantId,
          clientId: null,
          message: "Phân loại không thuộc sản phẩm này.",
        },
      );
  }
  if (inventorySchema && id) {
    const guardedIds = body.variants
      .filter((variant) => variant.id && variant.trackInventory === false)
      .map((variant) => variant.id as string)
      .concat([...deletedVariantIds]);
    if (guardedIds.length) {
      const placeholders = guardedIds.map(() => "?").join(",");
      const active = await env.DB.prepare(
        `SELECT DISTINCT variant_id AS variantId
         FROM inventory_reservations
         WHERE status = 'ACTIVE' AND variant_id IN (${placeholders})`,
      )
        .bind(...guardedIds)
        .all<{ variantId: string }>();
      if (active.results.length)
        return error(
          "INVENTORY_CONFLICT",
          "Không thể tắt theo dõi hoặc xóa phân loại đang được giữ hàng.",
          409,
          { variantIds: active.results.map((row) => row.variantId) },
        );
    }
  }
  const newVariantCount = body.variants.filter((variant) => !variant.id).length;
  const deletedActiveVariantCount = [...deletedVariantIds].filter((variantId) =>
    activeExistingVariantIds.has(variantId),
  ).length;
  const finalVariantCount =
    activeExistingVariantIds.size - deletedActiveVariantCount + newVariantCount;
  if (body.productType === "STANDARD" && finalVariantCount < 1)
    return error(
      "AT_LEAST_ONE_VARIANT",
      "Sản phẩm cần có ít nhất một phân loại.",
      422,
      {
        code: "AT_LEAST_ONE_VARIANT",
        field: "variants",
        message: "Sản phẩm cần có ít nhất một phân loại.",
      },
    );

  if (body.categoryIds !== undefined) {
    const existing = id
      ? await env.DB.prepare(
          "SELECT category_id AS id FROM product_categories WHERE product_id = ?",
        )
          .bind(productId)
          .all<{ id: string }>()
      : { results: [] as Array<{ id: string }> };
    const existingIds = new Set(existing.results.map((item) => item.id));
    if (body.categoryIds.length) {
      const placeholders = body.categoryIds.map(() => "?").join(",");
      const rows = await env.DB.prepare(
        `SELECT id, is_active AS isActive FROM categories WHERE id IN (${placeholders})`,
      )
        .bind(...body.categoryIds)
        .all<{ id: string; isActive: number }>();
      if (
        rows.results.length !== body.categoryIds.length ||
        rows.results.some((item) => !item.isActive && !existingIds.has(item.id))
      )
        return error(
          "INVALID_CATEGORY",
          "Nhóm sản phẩm không tồn tại hoặc đang bị ẩn.",
          422,
        );
    }
  }
  if (body.tagIds !== undefined) {
    const existing = id
      ? await env.DB.prepare(
          "SELECT tag_id AS id FROM product_tags WHERE product_id = ?",
        )
          .bind(productId)
          .all<{ id: string }>()
      : { results: [] as Array<{ id: string }> };
    const existingIds = new Set(existing.results.map((item) => item.id));
    const uniqueTagIds = [...new Set(body.tagIds)];
    if (uniqueTagIds.length !== body.tagIds.length)
      return error(
        "INVALID_TAG",
        "Danh sách nhãn Product không được trùng.",
        422,
      );
    if (uniqueTagIds.length) {
      const placeholders = uniqueTagIds.map(() => "?").join(",");
      const rows = await env.DB.prepare(
        `SELECT id, is_active AS isActive FROM tags WHERE id IN (${placeholders})`,
      )
        .bind(...uniqueTagIds)
        .all<{ id: string; isActive: number }>();
      if (
        rows.results.length !== uniqueTagIds.length ||
        rows.results.some((item) => !item.isActive && !existingIds.has(item.id))
      )
        return error(
          "INVALID_TAG",
          "Nhãn Product không tồn tại hoặc đang bị ẩn.",
          422,
        );
    }
  }
  if (body.brandId) {
    const brand = await env.DB.prepare(
      "SELECT id, is_active AS isActive FROM brands WHERE id = ?",
    )
      .bind(body.brandId)
      .first<{ id: string; isActive: number }>();
    const currentBrand = id
      ? await env.DB.prepare("SELECT brand_id AS brandId FROM products WHERE id = ?")
          .bind(productId)
          .first<{ brandId: string | null }>()
      : null;
    if (!brand || (!brand.isActive && currentBrand?.brandId !== brand.id))
      return error("INVALID_BRAND", "Hãng không tồn tại hoặc đang bị ẩn.", 422);
  }
  const findConflict = () =>
    findProductConflict(env.DB, {
      productId,
      slug: body.slug,
      skus: body.variants
        .map((variant) => variant.sku ?? "")
        .filter(Boolean),
    });
  const existingConflict = await findConflict();
  if (existingConflict) {
    const conflict = productConflictError(existingConflict);
    return error(conflict.code, conflict.message, 409, conflict.details);
  }
  const skuValues = [...new Set(body.variants.map((variant) => variant.sku))];
  if (skuValues.length) {
    const placeholders = skuValues.map(() => "?").join(",");
    const skuRows = await env.DB.prepare(
      `SELECT id, product_id AS productId, sku FROM product_variants WHERE sku IN (${placeholders})`,
    )
      .bind(...skuValues)
      .all<{ id: string; productId: string; sku: string }>();
    for (const row of skuRows.results) {
      if (
        deletedVariantIds.has(row.id) &&
        (!historicalVariantIds.has(row.id) || detachedVariantHistorySchema)
      )
        continue;
      const incoming = body.variants.find((variant) => variant.sku === row.sku);
      const isSameVariant =
        incoming?.id === row.id && row.productId === productId;
      if (isSameVariant) continue;
      return error(
        "DUPLICATE_SKU",
        `SKU "${row.sku}" đã được sử dụng.`,
        409,
        {
          code: "DUPLICATE_SKU",
          field: "sku",
          variantId: incoming?.id ?? null,
          clientId: incoming?.clientId ?? null,
          ownerId: row.productId,
          message: `SKU "${row.sku}" đã được sử dụng.`,
        },
      );
    }
  }
  if (body.images || body.variants.some((variant) => variant.images?.length)) {
    try {
      await validateAssociatedImages(
        [
          ...(body.images ?? []),
          ...body.variants.flatMap((variant) => variant.images ?? []),
        ],
        env.PRODUCT_IMAGES,
      );
    } catch {
      return error(
        "INVALID_IMAGE_REFERENCE",
        "Một ảnh không tồn tại trong R2 hoặc metadata không hợp lệ.",
        422,
      );
    }
  }
  // Phân loại đã ghép với app kho: tồn kho = tổng các date còn hạn trên app, admin không sửa tay số này.
  const stockLinkedVariantIds = inventorySchema
    ? await loadStockLinkedVariantIds(
        env,
        existingVariants.results.map((variant) => variant.id),
      )
    : new Set<string>();
  for (const variant of body.variants)
    if (variant.id && stockLinkedVariantIds.has(variant.id)) {
      variant.stockOnHand = undefined;
      variant.trackInventory = true;
    }
  if (inventorySchema) {
    for (const variant of body.variants) {
      if (!variant.id) continue;
      const current = existingVariants.results.find((item) => item.id === variant.id);
      if (!current) continue;
      const stockOnHand = variant.stockOnHand ?? current.stockOnHand;
      if (stockOnHand < current.reservedQuantity)
        return error(
          "INVENTORY_CONFLICT",
          "Tồn kho thực tế không được thấp hơn số lượng đang giữ.",
          409,
          { variantId: variant.id },
        );
    }
  }
  const persistedVariantIds = body.variants.map(
    (variant) => variant.id ?? crypto.randomUUID(),
  );
  if (tagGroupSchema) {
    try {
      await validateVariantTagAssignments(
        env,
        body.variants
          .map((variant, index) => ({
            variantId: persistedVariantIds[index]!,
            tagIds: variant.tagIds,
          }))
          .filter((assignment) => assignment.tagIds !== undefined),
      );
    } catch (caught) {
      if (caught instanceof VariantTagAssignmentError)
        return error(caught.code, caught.message, 422, caught.details);
      throw caught;
    }
  }
  const now = new Date().toISOString();
  const legacyDescription = body.descriptionContent
    ? extractProductDescriptionText(body.descriptionContent)
    : body.description ?? "";
  const richDescriptionJson = body.descriptionContent
    ? JSON.stringify(body.descriptionContent)
    : null;
  const preserveLegacyProductFields = Boolean(
    !id || body.legacyProductFieldsProvided,
  );
  const legacyMinAgeMonths = preserveLegacyProductFields
    ? body.minAgeMonths
    : (existingProduct?.minAgeMonths ?? null);
  const legacyIsBestSeller = preserveLegacyProductFields
    ? body.isBestSeller
    : (existingProduct?.isBestSeller ?? 0);
  const legacyBestSellerRank = preserveLegacyProductFields
    ? body.bestSellerRank
    : (existingProduct?.bestSellerRank ?? null);
  let productStatement: D1PreparedStatement;
  if (id) {
    const setClauses = [
      "name = ?",
      "slug = ?",
      "brand = CASE WHEN ? IS NULL THEN brand ELSE NULL END",
      "brand_id = ?",
    ];
    const values: Array<string | number | null> = [
      body.name,
      body.slug,
      body.brandId,
      body.brandId,
    ];
    if (preserveLegacyProductFields) {
      setClauses.push(
        "min_age_months = ?",
        "is_best_seller = ?",
        "best_seller_rank = ?",
      );
      values.push(
        legacyMinAgeMonths,
        legacyIsBestSeller,
        legacyBestSellerRank,
      );
    }
    setClauses.push(
      "short_description = ?",
      "description = ?",
      ...(descriptionContentProvided && descriptionSchema
        ? ["description_content = ?"]
        : []),
      "status = ?",
      "featured = ?",
      "sort_order = ?",
      "updated_at = ?",
    );
    values.push(
      body.shortDescription ?? "",
      legacyDescription,
      ...(descriptionContentProvided && descriptionSchema
        ? [richDescriptionJson]
        : []),
      body.status,
      body.featured,
      body.sortOrder,
      now,
      productId,
    );
    if (productTypeSchema) {
      setClauses.splice(4, 0, "product_type = ?", "base_price_vnd = ?");
      values.splice(4, 0, body.productType, body.basePriceVnd);
    }
    productStatement = env.DB.prepare(
      `UPDATE products SET ${setClauses.join(", ")} WHERE id = ?`,
    ).bind(...values);
  } else {
    const columns = [
      "id",
      "name",
      "slug",
      ...(productTypeSchema ? ["product_type", "base_price_vnd"] : []),
      "brand_id",
      "min_age_months",
      "is_best_seller",
      "best_seller_rank",
      "short_description",
      "description",
      ...(descriptionContentProvided && descriptionSchema
        ? ["description_content"]
        : []),
      "status",
      "featured",
      "sort_order",
      "created_at",
      "updated_at",
    ];
    const values: Array<string | number | null> = [
      productId,
      body.name,
      body.slug,
      ...(productTypeSchema ? [body.productType, body.basePriceVnd] : []),
      body.brandId,
      legacyMinAgeMonths,
      legacyIsBestSeller,
      legacyBestSellerRank,
      body.shortDescription ?? "",
      legacyDescription,
      ...(descriptionContentProvided && descriptionSchema
        ? [richDescriptionJson]
        : []),
      body.status,
      body.featured,
      body.sortOrder,
      now,
      now,
    ];
    productStatement = env.DB.prepare(
      `INSERT INTO products (${columns.join(", ")}) VALUES (${columns
        .map(() => "?")
        .join(", ")})`,
    ).bind(...values);
  }
  const descriptionPersistence = descriptionContentProvided
    ? await prepareProductDescriptionAssetPersistence(
        env,
        productId,
        body.descriptionContent ?? null,
        descriptionAssetRows,
        now,
      )
    : { statements: [] as D1PreparedStatement[], removed: [] as ProductDescriptionAssetRow[] };
  const statements = [productStatement, ...descriptionPersistence.statements];
  if (body.categoryIds !== undefined) {
    statements.push(
      env.DB.prepare(
        "DELETE FROM product_categories WHERE product_id = ?",
      ).bind(productId),
    );
    [...new Set(body.categoryIds)].forEach((categoryId) =>
      statements.push(
        env.DB.prepare(
          "INSERT INTO product_categories (product_id, category_id, created_at) VALUES (?, ?, ?)",
        ).bind(productId, categoryId, now),
      ),
    );
  }
  if (body.tagIds !== undefined) {
    statements.push(
      env.DB.prepare("DELETE FROM product_tags WHERE product_id = ?").bind(
        productId,
      ),
    );
    [...new Set(body.tagIds)].forEach((tagId) =>
      statements.push(
        env.DB.prepare(
          "INSERT INTO product_tags (product_id, tag_id) VALUES (?, ?)",
        ).bind(productId, tagId),
      ),
    );
  }
  // DB mới tách FK lịch sử để Variant có thể xóa cứng; DB cũ vẫn retire mềm an toàn.
  [...deletedVariantIds].forEach((variantId) => {
    if (historicalVariantIds.has(variantId) && !detachedVariantHistorySchema)
      statements.push(
        env.DB.prepare(
          "UPDATE product_variants SET availability = 'HIDDEN', archived_at = COALESCE(archived_at, ?), updated_at = ? WHERE id = ? AND product_id = ?",
        ).bind(now, now, variantId, productId),
      );
    else {
      // Gỡ liên kết hiển thị nhưng giữ nguyên snapshot đơn hàng/quà tặng.
      statements.push(
        env.DB.prepare(
          "UPDATE cart_request_items SET variant_id = NULL WHERE variant_id = ?",
        ).bind(variantId),
        ...(promotionGiftHistorySchema
          ? [
              env.DB.prepare(
                "UPDATE cart_request_promotion_gifts SET variant_id = NULL WHERE variant_id = ?",
              ).bind(variantId),
            ]
          : []),
      );
      statements.push(
        env.DB.prepare(
          "DELETE FROM product_variants WHERE id = ? AND product_id = ?",
        ).bind(variantId, productId),
      );
    }
    if (comboSchema)
      statements.push(
        // Gỡ membership hiện tại và tách FK lịch sử trước khi Variant bị xóa cứng.
        env.DB.prepare(
          "UPDATE cart_request_combo_components SET variant_id = NULL WHERE variant_id = ?",
        ).bind(variantId),
        env.DB.prepare("DELETE FROM combo_group_items WHERE variant_id = ?").bind(variantId),
      );
  });
  body.variants.forEach((variant, variantIndex) => {
    const persistedVariantId = persistedVariantIds[variantIndex]!;
    if (variant.id) {
      const current = existingVariants.results.find((item) => item.id === variant.id);
      const trackInventory =
        variant.trackInventory ?? Boolean(current?.trackInventory);
      let stockOnHand = variant.stockOnHand ?? current?.stockOnHand ?? 0;
      if (
        inventorySchema &&
        trackInventory &&
        !stockLinkedVariantIds.has(variant.id) &&
        variant.availability === "OUT_OF_STOCK" &&
        current &&
        current.stockOnHand > 0 &&
        variant.stockOnHand === current.stockOnHand &&
        current.reservedQuantity === 0
      ) {
        stockOnHand = 0;
      }
      const resolvedAvailability = inventorySchema
        ? resolveTrackedVariantAvailability(
            variant.availability,
            trackInventory,
            stockOnHand,
          )
        : variant.availability;
      if (
        inventorySchema &&
        current &&
        stockOnHand !== current.stockOnHand
      )
        statements.push(
          buildInventoryMovementStatement(
            (sql) => env.DB.prepare(sql),
            variant.id,
            stockOnHand > current.stockOnHand ? "RESTOCK" : "MANUAL_ADJUSTMENT",
            stockOnHand - current.stockOnHand,
            current.stockOnHand,
            stockOnHand,
            "Điều chỉnh tồn kho từ Admin.",
            now,
            detachedVariantHistorySchema,
          ),
        );
      statements.push(
        env.DB.prepare(
          variantMediaSchema && inventorySchema
            ? "UPDATE product_variants SET name = ?, package_size = ?, sku = ?, price_vnd = ?, compare_at_price_vnd = ?, availability = ?, track_inventory = ?, stock_on_hand = ?, sort_order = ?, updated_at = ? WHERE id = ? AND product_id = ?"
            : variantMediaSchema
              ? "UPDATE product_variants SET name = ?, package_size = ?, sku = ?, price_vnd = ?, compare_at_price_vnd = ?, availability = ?, sort_order = ?, updated_at = ? WHERE id = ? AND product_id = ?"
            : inventorySchema
            ? "UPDATE product_variants SET name = ?, sku = ?, price_vnd = ?, compare_at_price_vnd = ?, availability = ?, track_inventory = ?, stock_on_hand = ?, sort_order = ?, updated_at = ? WHERE id = ? AND product_id = ?"
            : "UPDATE product_variants SET name = ?, sku = ?, price_vnd = ?, compare_at_price_vnd = ?, availability = ?, sort_order = ?, updated_at = ? WHERE id = ? AND product_id = ?",
        ).bind(
          ...(variantMediaSchema && inventorySchema
            ? [
                variant.name,
                variant.packageSize,
                variant.sku,
                variant.priceVnd,
                variant.compareAtPriceVnd ?? null,
                resolvedAvailability,
                trackInventory ? 1 : 0,
                stockOnHand,
                variant.sortOrder,
                now,
                variant.id,
                productId,
              ]
            : variantMediaSchema
              ? [
                  variant.name,
                  variant.packageSize,
                  variant.sku,
                  variant.priceVnd,
                  variant.compareAtPriceVnd ?? null,
                  resolvedAvailability,
                  variant.sortOrder,
                  now,
                  variant.id,
                  productId,
                ]
            : inventorySchema
            ? [
                variant.name,
                variant.sku,
                variant.priceVnd,
                variant.compareAtPriceVnd ?? null,
                resolvedAvailability,
                trackInventory ? 1 : 0,
                stockOnHand,
                variant.sortOrder,
                now,
                variant.id,
                productId,
              ]
            : [
                variant.name,
                variant.sku,
                variant.priceVnd,
                variant.compareAtPriceVnd ?? null,
                resolvedAvailability,
                variant.sortOrder,
                now,
                variant.id,
                productId,
              ]),
        ),
      );
    } else {
      const trackInventory = variant.trackInventory ?? true;
      const stockOnHand =
        inventorySchema &&
        trackInventory &&
        variant.availability === "OUT_OF_STOCK"
          ? 0
          : variant.stockOnHand ?? 0;
      const resolvedAvailability =
        inventorySchema && variant.stockOnHand !== undefined
          ? resolveTrackedVariantAvailability(
              variant.availability,
              trackInventory,
              stockOnHand,
            )
          : variant.availability;
      statements.push(
        env.DB.prepare(
          variantMediaSchema && inventorySchema
            ? "INSERT INTO product_variants (id, product_id, name, package_size, sku, price_vnd, compare_at_price_vnd, availability, track_inventory, stock_on_hand, reserved_quantity, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)"
            : variantMediaSchema
              ? "INSERT INTO product_variants (id, product_id, name, package_size, sku, price_vnd, compare_at_price_vnd, availability, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
            : inventorySchema
            ? "INSERT INTO product_variants (id, product_id, name, sku, price_vnd, compare_at_price_vnd, availability, track_inventory, stock_on_hand, reserved_quantity, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)"
            : "INSERT INTO product_variants (id, product_id, name, sku, price_vnd, compare_at_price_vnd, availability, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).bind(
          ...(variantMediaSchema && inventorySchema
            ? [
                persistedVariantId,
                productId,
                variant.name,
                variant.packageSize,
                variant.sku,
                variant.priceVnd,
                variant.compareAtPriceVnd ?? null,
                resolvedAvailability,
                trackInventory ? 1 : 0,
                stockOnHand,
                variant.sortOrder,
                now,
                now,
              ]
            : variantMediaSchema
              ? [
                  persistedVariantId,
                  productId,
                  variant.name,
                  variant.packageSize,
                  variant.sku,
                  variant.priceVnd,
                  variant.compareAtPriceVnd ?? null,
                  resolvedAvailability,
                  variant.sortOrder,
                  now,
                  now,
                ]
            : inventorySchema
            ? [
                persistedVariantId,
                productId,
                variant.name,
                variant.sku,
                variant.priceVnd,
                variant.compareAtPriceVnd ?? null,
                resolvedAvailability,
                trackInventory ? 1 : 0,
                stockOnHand,
                variant.sortOrder,
                now,
                now,
              ]
            : [
                persistedVariantId,
                productId,
                variant.name,
                variant.sku,
                variant.priceVnd,
                variant.compareAtPriceVnd ?? null,
                resolvedAvailability,
                variant.sortOrder,
                now,
                now,
              ]),
        ),
      );
      if (inventorySchema)
        statements.push(
          buildInventoryMovementStatement(
            (sql) => env.DB.prepare(sql),
            persistedVariantId,
            "INITIAL_STOCK",
            stockOnHand,
            0,
            stockOnHand,
            "Tồn kho ban đầu từ Admin.",
            now,
            detachedVariantHistorySchema,
          ),
        );
    }
    if (variantMediaSchema && variant.images !== undefined) {
      statements.push(
        env.DB.prepare("DELETE FROM product_variant_images WHERE variant_id = ?").bind(
          persistedVariantId,
        ),
      );
      variant.images.forEach((image) => {
        const existing = existingVariantImageByOwnerAndKey.get(
          `${persistedVariantId}\u0000${image.r2Key}`,
        );
        statements.push(
          env.DB.prepare(
            `INSERT INTO product_variant_images (
              id, variant_id, r2_key, alt_text, sort_order, is_primary, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          ).bind(
            existing?.id ?? crypto.randomUUID(),
            persistedVariantId,
            image.r2Key,
            image.altText,
            image.sortOrder,
            image.isPrimary ? 1 : 0,
            existing?.createdAt ?? now,
            now,
          ),
        );
      });
    }
    if (tagGroupSchema && variant.tagIds !== undefined) {
      statements.push(
        env.DB.prepare("DELETE FROM variant_tags WHERE variant_id = ?").bind(
          persistedVariantId,
        ),
      );
      variant.tagIds.forEach((tagId) =>
        statements.push(
          env.DB.prepare(
            "INSERT INTO variant_tags (variant_id, tag_id) VALUES (?, ?)",
          ).bind(persistedVariantId, tagId),
        ),
      );
    }
  });
  if (body.images !== undefined) {
    const existingImages = id
      ? await env.DB.prepare(
          "SELECT id, r2_key AS r2Key, created_at AS createdAt FROM product_images WHERE product_id = ?",
        )
          .bind(productId)
          .all<{ id: string; r2Key: string; createdAt: string }>()
      : {
          results: [] as Array<{
            id: string;
            r2Key: string;
            createdAt: string;
          }>,
        };
    const existingByKey = new Map(
      existingImages.results.map((image) => [image.r2Key, image]),
    );
    statements.push(
      env.DB.prepare("DELETE FROM product_images WHERE product_id = ?").bind(
        productId,
      ),
    );
    body.images.forEach((image) => {
      const existing = existingByKey.get(image.r2Key);
      statements.push(
        env.DB.prepare(
          "INSERT INTO product_images (id, product_id, r2_key, alt_text, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        ).bind(
          existing?.id ?? crypto.randomUUID(),
          productId,
          image.r2Key,
          image.altText,
          image.sortOrder,
          existing?.createdAt ?? now,
        ),
      );
    });
  }
  try {
    await env.DB.batch(statements);
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : String(caught);
    const inventoryFailure = mapInventoryError(caught);
    if (inventoryFailure) return inventoryFailure;
    if (message.includes("UNIQUE")) {
      const conflict = await findConflict();
      if (conflict) {
        const response = productConflictError(conflict);
        return error(response.code, response.message, 409, response.details);
      }
    }
    return error(
      "VALIDATION_ERROR",
      "Chưa thể lưu sản phẩm.",
      409,
    );
  }
  const revalidatedCombos = comboSchema
    ? await Promise.all(
        [...new Set(affectedComboProductIds)].map((comboProductId) =>
          revalidateComboProduct(comboProductId, env),
        ),
      )
    : [];
  const persistedProduct = await readAdminProductData(
    productId,
    env,
    getProductImageUrlStrategy(env.ENVIRONMENT),
  );
  return json(
    {
      success: true,
      id: productId,
      slug: body.slug,
      product: persistedProduct,
      affectedCombos: revalidatedCombos,
    },
    id ? 200 : 201,
  );
}

async function duplicateAdminProduct(id: string, env: Env) {
  const source = await env.DB.prepare("SELECT * FROM products WHERE id = ?")
    .bind(id)
    .first<Record<string, unknown>>();
  if (!source)
    return error("PRODUCT_NOT_FOUND", "Không tìm thấy sản phẩm.", 404);
  const [inventorySchema, variantRetirementSchema, detachedVariantHistorySchema] = await Promise.all([
    hasInventorySchema(env),
    hasVariantRetirementSchema(env),
    hasDetachedVariantHistorySchema(env),
  ]);
  const tagGroupSchema = await hasTagGroupSchema(env);
  const variants = await env.DB.prepare(
    `SELECT * FROM product_variants WHERE product_id = ?${variantRetirementSchema
      ? " AND archived_at IS NULL"
      : ""} ORDER BY sort_order`,
  )
    .bind(id)
    .all<Record<string, unknown>>();
  const sourceVariantTags = tagGroupSchema
    ? await env.DB.prepare(
        "SELECT variant_id AS variantId, tag_id AS tagId FROM variant_tags WHERE variant_id IN (SELECT id FROM product_variants WHERE product_id = ?)",
      )
        .bind(id)
        .all<{ variantId: string; tagId: string }>()
    : { results: [] as Array<{ variantId: string; tagId: string }> };
  const newId = crypto.randomUUID();
  const suffix = crypto.randomUUID().slice(0, 6);
  const now = new Date().toISOString();
  const descriptionSchema = await hasProductDescriptionSchema(env);
  const statements = [
    env.DB.prepare(
      descriptionSchema
        ? "INSERT INTO products (id, name, slug, brand, short_description, description, description_content, status, featured, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, NULL, 'HIDDEN', 0, ?, ?, ?)"
        : "INSERT INTO products (id, name, slug, brand, short_description, description, status, featured, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'HIDDEN', 0, ?, ?, ?)",
    ).bind(
      newId,
      `${source.name} (Bản sao)`,
      `${source.slug}-copy-${suffix}`,
      source.brand,
      source.short_description,
      source.description,
      source.sort_order,
      now,
      now,
    ),
  ];
  variants.results.forEach((variant) =>
    (() => {
      const variantId = crypto.randomUUID();
      statements.push(
        env.DB.prepare(
          inventorySchema
            ? "INSERT INTO product_variants (id, product_id, name, sku, price_vnd, compare_at_price_vnd, availability, track_inventory, stock_on_hand, reserved_quantity, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'HIDDEN', ?, ?, 0, ?, ?, ?)"
            : "INSERT INTO product_variants (id, product_id, name, sku, price_vnd, compare_at_price_vnd, availability, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'HIDDEN', ?, ?, ?)",
        ).bind(
          ...(inventorySchema
            ? [
                variantId,
                newId,
                variant.name,
                variant.sku ? `${variant.sku}-COPY-${suffix}` : null,
                variant.price_vnd,
                variant.compare_at_price_vnd,
                variant.track_inventory ?? 1,
                variant.stock_on_hand ?? 0,
                variant.sort_order,
                now,
                now,
              ]
            : [
                variantId,
                newId,
                variant.name,
                variant.sku ? `${variant.sku}-COPY-${suffix}` : null,
                variant.price_vnd,
                variant.compare_at_price_vnd,
                variant.sort_order,
                now,
                now,
              ]),
        ),
      );
      if (inventorySchema)
        statements.push(
          buildInventoryMovementStatement(
            (sql) => env.DB.prepare(sql),
            variantId,
            "INITIAL_STOCK",
            Number(variant.stock_on_hand ?? 0),
            0,
            Number(variant.stock_on_hand ?? 0),
            "Tồn kho ban đầu của sản phẩm sao chép.",
            now,
            detachedVariantHistorySchema,
          ),
        );
      if (tagGroupSchema)
        sourceVariantTags.results
          .filter((assignment) => assignment.variantId === variant.id)
          .forEach((assignment) =>
            statements.push(
              env.DB.prepare(
                "INSERT INTO variant_tags (variant_id, tag_id) VALUES (?, ?)",
              ).bind(variantId, assignment.tagId),
            ),
          );
    })(),
  );
  await env.DB.batch(statements);
  return json({ success: true, id: newId }, 201);
}

async function getAdminCategory(id: string, env: Env) {
  const category = await env.DB.prepare(
    `SELECT c.id, c.name, c.slug, c.description, c.image_key AS imageKey,
      c.sort_order AS sortOrder, c.is_active AS isActive,
      (SELECT COUNT(*) FROM product_categories pc WHERE pc.category_id = c.id) AS productCount
     FROM categories c WHERE c.id = ?`,
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!category)
    return error("CATEGORY_NOT_FOUND", "Không tìm thấy nhóm sản phẩm.", 404);
  const imageKey =
    typeof category.imageKey === "string" ? category.imageKey : null;
  return json({
    data: {
      ...category,
      imageKey,
      imageUrl: imageKey
        ? getCategoryImageUrl(
            imageKey,
            getProductImageUrlStrategy(env.ENVIRONMENT),
          )
        : null,
    },
  });
}

async function listAdminCategoryProducts(
  request: Request,
  id: string,
  env: Env,
) {
  const category = await env.DB.prepare(
    "SELECT id, is_active AS isActive FROM categories WHERE id = ?",
  )
    .bind(id)
    .first<{ id: string; isActive: number }>();
  if (!category)
    return error("CATEGORY_NOT_FOUND", "Không tìm thấy nhóm sản phẩm.", 404);
  const q = (new URL(request.url).searchParams.get("q") ?? "").trim();
  const result = await env.DB.prepare(
    `SELECT p.id, p.name, p.slug, p.status,
      CASE WHEN pc.product_id IS NULL THEN 0 ELSE 1 END AS selected
     FROM products p LEFT JOIN product_categories pc
       ON pc.product_id = p.id AND pc.category_id = ?
     WHERE (? = '' OR p.name LIKE ? OR p.slug LIKE ?)
     ORDER BY selected DESC, p.sort_order, p.name LIMIT 200`,
  )
    .bind(id, q, `%${q}%`, `%${q}%`)
    .all();
  return json({ data: result.results });
}

async function replaceAdminCategoryProducts(
  request: Request,
  id: string,
  env: Env,
) {
  const body = (await readBoundedJson(request)) as { productIds?: unknown };
  if (
    !Array.isArray(body.productIds) ||
    body.productIds.some((value) => typeof value !== "string" || !value.trim()) ||
    new Set(body.productIds).size !== body.productIds.length
  )
    return error("VALIDATION_ERROR", "Danh sách sản phẩm không hợp lệ.", 422);
  const category = await env.DB.prepare(
    "SELECT id, is_active AS isActive FROM categories WHERE id = ?",
  )
    .bind(id)
    .first<{ id: string; isActive: number }>();
  if (!category)
    return error("CATEGORY_NOT_FOUND", "Không tìm thấy nhóm sản phẩm.", 404);
  if (!category.isActive) {
    const existing = await env.DB.prepare(
      "SELECT product_id AS id FROM product_categories WHERE category_id = ?",
    )
      .bind(id)
      .all<{ id: string }>();
    const existingIds = new Set(existing.results.map((item) => item.id));
    if (body.productIds.some((productId) => !existingIds.has(productId)))
      return error(
        "CATEGORY_INACTIVE",
        "Không thể gán sản phẩm mới vào nhóm đang ẩn.",
        422,
      );
  }
  if (body.productIds.length) {
    const placeholders = body.productIds.map(() => "?").join(",");
    const products = await env.DB.prepare(
      `SELECT id FROM products WHERE id IN (${placeholders})`,
    )
      .bind(...body.productIds)
      .all<{ id: string }>();
    if (products.results.length !== body.productIds.length)
      return error("INVALID_PRODUCT", "Có sản phẩm không tồn tại.", 422);
  }
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM product_categories WHERE category_id = ?").bind(id),
    ...body.productIds.map((productId) =>
      env.DB.prepare(
        "INSERT INTO product_categories (product_id, category_id, created_at) VALUES (?, ?, ?)",
      ).bind(productId, id, now),
    ),
  ]);
  return json({ success: true, productCount: body.productIds.length });
}

async function removeAdminCategoryProduct(
  categoryId: string,
  productId: string,
  env: Env,
) {
  const result = await env.DB.prepare(
    "DELETE FROM product_categories WHERE category_id = ? AND product_id = ?",
  )
    .bind(categoryId, productId)
    .run();
  if (!result.meta.changes)
    return error("RELATION_NOT_FOUND", "Sản phẩm không thuộc nhóm này.", 404);
  return json({ success: true });
}

async function deactivateAdminCategory(id: string, env: Env) {
  const now = new Date().toISOString();
  const result = await env.DB.prepare(
    "UPDATE categories SET is_active = 0, updated_at = ? WHERE id = ?",
  )
    .bind(now, id)
    .run();
  if (!result.meta.changes)
    return error("CATEGORY_NOT_FOUND", "Không tìm thấy nhóm sản phẩm.", 404);
  return json({ success: true, id, deactivated: true });
}

type TaxonomyKind = "categories" | "tags";

function normalizeCategoryImageKey(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (typeof value !== "string") throw new Error("INVALID_CATEGORY_IMAGE");
  const key = normalizeR2Key(value);
  if (
    !key ||
    (!isLegacyCategoryImageKey(key) && !isImmutableCategoryImageKey(key))
  )
    throw new Error("INVALID_CATEGORY_IMAGE");
  return key;
}

async function cleanupCategoryImageKeys(
  keys: Array<string | null | undefined>,
  env: Env,
  ctx?: ExecutionContext,
) {
  const sourceCategoryKeys = [
    ...new Set(
      keys
        .map((key) => normalizeR2Key(key))
        .filter(
          (key): key is string =>
            Boolean(key && isImmutableCategoryImageKey(key)),
        ),
    ),
  ];
  const managedKeys = [
    ...new Set([
      ...sourceCategoryKeys,
      ...sourceCategoryKeys
        .map((key) => getThumbnailStorageKey(key))
        .filter((key): key is string => Boolean(key)),
    ]),
  ];
  if (!managedKeys.length) return;

  const cleanup = async () => {
    try {
      let queued = false;
      try {
        queued = await enqueueStorageCleanup(managedKeys, env);
      } catch (caught) {
        console.error(
          JSON.stringify({
            event: "category_image_cleanup_queue_failed",
            keyCount: managedKeys.length,
            errorType: caught instanceof Error ? caught.name : "UNKNOWN",
          }),
        );
      }
      if (queued) {
        await processProductStorageCleanup(env);
        return;
      }
      const result = await cleanupStorageKeys(managedKeys, env);
      if (result.pending.length)
        console.error(
          JSON.stringify({
            event: "category_image_cleanup_pending",
            keyCount: result.pending.length,
          }),
        );
    } catch (caught) {
      console.error(
        JSON.stringify({
          event: "category_image_cleanup_failed",
          keyCount: managedKeys.length,
          errorType: caught instanceof Error ? caught.name : "UNKNOWN",
        }),
      );
    }
  };

  if (ctx && typeof ctx.waitUntil === "function") {
    // Chờ nền của Worker tiếp tục cleanup sau khi API đã trả response.
    ctx.waitUntil(cleanup());
    return;
  }
  await cleanup();
}

async function deleteAdminCategoryImage(
  id: string,
  env: Env,
  ctx?: ExecutionContext,
) {
  const category = await env.DB.prepare(
    "SELECT id, image_key AS imageKey FROM categories WHERE id = ?",
  )
    .bind(id)
    .first<{ id: string; imageKey: string | null }>();
  if (!category)
    return error("CATEGORY_NOT_FOUND", "Không tìm thấy nhóm sản phẩm.", 404);
  if (!category.imageKey)
    return json({ success: true, id, imageKey: null, imageUrl: null });

  const now = new Date().toISOString();
  const result = await env.DB.prepare(
    "UPDATE categories SET image_key = NULL, updated_at = ? WHERE id = ? AND image_key = ?",
  )
    .bind(now, id, category.imageKey)
    .run();
  if (!result.meta.changes) {
    const current = await env.DB.prepare(
      "SELECT image_key AS imageKey FROM categories WHERE id = ?",
    )
      .bind(id)
      .first<{ imageKey: string | null }>();
    if (!current)
      return error("CATEGORY_NOT_FOUND", "Không tìm thấy nhóm sản phẩm.", 404);
    if (!current.imageKey)
      return json({ success: true, id, imageKey: null, imageUrl: null });
    return error(
      "CATEGORY_IMAGE_CONFLICT",
      "Ảnh danh mục đã thay đổi. Vui lòng tải lại trang rồi thử lại.",
      409,
    );
  }
  await cleanupCategoryImageKeys([category.imageKey], env, ctx);
  return json({
    success: true,
    id,
    imageKey: null,
    imageUrl: null,
    cleanupScheduled: isImmutableCategoryImageKey(category.imageKey),
  });
}

async function deleteTaxonomy(
  id: string,
  env: Env,
  kind: TaxonomyKind,
  ctx?: ExecutionContext,
) {
  if (kind === "categories") {
    const category = await env.DB.prepare(
      "SELECT id, image_key AS imageKey FROM categories WHERE id = ?",
    )
      .bind(id)
      .first<{ id: string; imageKey: string | null }>();
    if (!category)
      return error("CATEGORY_NOT_FOUND", "Không tìm thấy nhóm sản phẩm.", 404);

    const child = await env.DB.prepare(
      "SELECT id FROM categories WHERE parent_id = ? LIMIT 1",
    )
      .bind(id)
      .first<{ id: string }>();
    if (child)
      return error(
        "CATEGORY_HAS_CHILDREN",
        "Không thể xóa danh mục đang có danh mục con. Hãy chuyển hoặc xóa danh mục con trước.",
        409,
        { childId: child.id },
      );

    // FK product_categories chỉ cascade các dòng quan hệ, không cascade sang products.
    const result = await env.DB.prepare(
      "DELETE FROM categories WHERE id = ? AND NOT EXISTS (SELECT 1 FROM categories WHERE parent_id = ?)",
    )
      .bind(id, id)
      .run();
    if (!result.meta.changes) {
      const concurrentChild = await env.DB.prepare(
        "SELECT id FROM categories WHERE parent_id = ? LIMIT 1",
      )
        .bind(id)
        .first<{ id: string }>();
      if (concurrentChild)
        return error(
          "CATEGORY_HAS_CHILDREN",
          "Không thể xóa danh mục đang có danh mục con. Hãy chuyển hoặc xóa danh mục con trước.",
          409,
          { childId: concurrentChild.id },
        );
      return error("CATEGORY_NOT_FOUND", "Không tìm thấy nhóm sản phẩm.", 404);
    }
    await cleanupCategoryImageKeys([category.imageKey], env, ctx);
    return json({ success: true, id, deleted: true });
  }

  if (await hasTagGroupSchema(env)) {
    const tag = await env.DB.prepare(
      "SELECT system_key AS systemKey FROM tags WHERE id = ?",
    )
      .bind(id)
      .first<{ systemKey: string | null }>();
    if (tag?.systemKey)
      return error(
        "SYSTEM_TAG_PROTECTED",
        "Tag hệ thống không thể xóa; hãy tắt tag thay vì xóa.",
        409,
      );
  }

  const result = await env.DB.prepare("DELETE FROM tags WHERE id = ?")
    .bind(id)
    .run();
  if (!result.meta.changes)
    return error("TAG_NOT_FOUND", "Không tìm thấy tag.", 404);

  // FK product_tags dọn association trong cùng thao tác và giữ nguyên product.
  return json({ success: true, id, deleted: true });
}

async function saveTaxonomy(
  request: Request,
  env: Env,
  kind: "categories" | "tags",
  id?: string,
  ctx?: ExecutionContext,
) {
  const body = (await readBoundedJson(request)) as {
    name?: string;
    slug?: string;
    description?: string;
    imageKey?: string | null;
    groupType?: string;
    sortOrder?: number;
    isActive?: boolean;
    displayName?: string;
  };
  const name = body.name?.trim() ?? "";
  const slug = normalizeSlug(body.slug?.trim() || name);
  if (!name || !slug)
    return error("VALIDATION_ERROR", "Tên và slug không hợp lệ.", 422);
  const rowId = id ?? crypto.randomUUID();
  const now = new Date().toISOString();
  if (kind === "categories") {
    let imageKey: string | null;
    try {
      imageKey = normalizeCategoryImageKey(body.imageKey);
    } catch {
      return error(
        "INVALID_CATEGORY_IMAGE",
        "Ảnh đại diện danh mục không hợp lệ.",
        422,
      );
    }
    const previousCategory = id
      ? await env.DB.prepare(
          "SELECT image_key AS imageKey FROM categories WHERE id = ?",
        )
          .bind(id)
          .first<{ imageKey: string | null }>()
      : null;
    if (imageKey && !isLegacyCategoryImageKey(imageKey)) {
      try {
        await validateCategoryImageReference(imageKey, env.PRODUCT_IMAGES);
      } catch {
        return error(
          "INVALID_CATEGORY_IMAGE",
          "Ảnh đại diện danh mục không tồn tại hoặc không hợp lệ.",
          422,
        );
      }
    }
    const statement = env.DB.prepare(
      id
        ? "UPDATE categories SET name = ?, slug = ?, description = ?, image_key = ?, sort_order = ?, is_active = ?, updated_at = ? WHERE id = ?"
        : "INSERT INTO categories (id, name, slug, description, image_key, sort_order, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
        ...(id
          ? [
              name,
              slug,
              body.description ?? "",
              imageKey,
              body.sortOrder ?? 0,
              body.isActive === false ? 0 : 1,
              now,
              rowId,
            ]
          : [
              rowId,
              name,
              slug,
              body.description ?? "",
              imageKey,
              body.sortOrder ?? 0,
              body.isActive === false ? 0 : 1,
              now,
              now,
            ]),
    );
    try {
      const result = await statement.run();
      if (id && !result.meta.changes) {
        await cleanupCategoryImageKeys([imageKey], env);
        return error("CATEGORY_NOT_FOUND", "Không tìm thấy nhóm sản phẩm.", 404);
      }
      if (
        previousCategory?.imageKey &&
        previousCategory.imageKey !== imageKey
      )
        await cleanupCategoryImageKeys([previousCategory.imageKey], env, ctx);
    } catch (caught) {
      if (imageKey && imageKey !== (previousCategory?.imageKey ?? null))
        await cleanupCategoryImageKeys([imageKey], env);
      if (caught instanceof Error && caught.message.includes("UNIQUE"))
        return error("SLUG_CONFLICT", `Slug "${slug}" đã tồn tại.`, 409);
      throw caught;
    }
  } else {
    const tagGroupSchema = await hasTagGroupSchema(env);
    const defaultGroup = tagGroupSchema
      ? await env.DB.prepare(
          "SELECT id FROM tag_groups WHERE system_key IS NULL ORDER BY sort_order, id LIMIT 1",
        ).first<{ id: string }>()
      : null;
    if (tagGroupSchema && !defaultGroup)
      return error(
        "TAG_GROUP_NOT_FOUND",
        "Không tìm thấy nhóm tag mặc định.",
        409,
      );
    const displayName = body.displayName?.trim() || name;
    const statement = env.DB.prepare(
      tagGroupSchema
        ? id
          ? "UPDATE tags SET name = ?, slug = ?, group_type = ?, display_name = ?, sort_order = ?, is_active = ?, updated_at = ? WHERE id = ?"
          : "INSERT INTO tags (id, group_id, name, slug, group_type, display_name, sort_order, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
        : id
          ? "UPDATE tags SET name = ?, slug = ?, group_type = ?, sort_order = ?, is_active = ?, updated_at = ? WHERE id = ?"
          : "INSERT INTO tags (id, name, slug, group_type, sort_order, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      ...(tagGroupSchema
        ? id
          ? [
              name,
              slug,
              body.groupType ?? null,
              displayName,
              body.sortOrder ?? 0,
              body.isActive === false ? 0 : 1,
              now,
              rowId,
            ]
          : [
              rowId,
              defaultGroup!.id,
              name,
              slug,
              body.groupType ?? null,
              displayName,
              body.sortOrder ?? 0,
              body.isActive === false ? 0 : 1,
              now,
              now,
            ]
        : id
          ? [
              name,
              slug,
              body.groupType ?? null,
              body.sortOrder ?? 0,
              body.isActive === false ? 0 : 1,
              now,
              rowId,
            ]
          : [
              rowId,
              name,
              slug,
              body.groupType ?? null,
              body.sortOrder ?? 0,
              body.isActive === false ? 0 : 1,
              now,
              now,
            ]),
    );
    try {
      const result = await statement.run();
      if (id && !result.meta.changes)
        return error("TAG_NOT_FOUND", "Không tìm thấy tag.", 404);
    } catch (caught) {
      if (caught instanceof Error && caught.message.includes("UNIQUE"))
        return error("SLUG_CONFLICT", `Slug "${slug}" đã tồn tại.`, 409);
      throw caught;
    }
  }
  return json({ success: true, id: rowId }, id ? 200 : 201);
}

async function deleteImage(id: string, env: Env) {
  const image = await env.DB.prepare(
    "SELECT r2_key AS r2Key FROM product_images WHERE id = ?",
  )
    .bind(id)
    .first<{ r2Key: string }>();
  if (!image) return error("PRODUCT_NOT_FOUND", "Không tìm thấy ảnh.", 404);
  // Chỉ xóa liên kết khỏi sản phẩm; object R2 lịch sử được giữ bất biến.
  await env.DB.prepare("DELETE FROM product_images WHERE id = ?")
    .bind(id)
    .run();
  return json({ success: true });
}

function adminAuthorizationError(authorization: AdminAuthorization) {
  if (!authorization.authorized && authorization.reason === "MISSING_CONFIG")
    return error(
      "ACCESS_NOT_CONFIGURED",
      "Cloudflare Access chưa được cấu hình cho production.",
      503,
    );
  return error(
    "UNAUTHORIZED",
    "Cloudflare Access JWT không hợp lệ hoặc còn thiếu.",
    401,
  );
}

async function handleApi(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  preauthorizedAdmin?: AdminAuthorization,
  preauthorizedStorefront?: AccessSessionAuthorization,
) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method === "GET" && path === "/api/storefront/session") {
    const authorization = await authorizeStorefrontSession(request, env);
    if (!authorization.valid) {
      if (authorization.reason === "MISSING_SECRET")
        return storefrontGateMisconfiguredResponse();
      return storefrontSessionRequiredResponse();
    }
    return json({
      authenticated: isStorefrontAccessGateEnabled(env),
      gateEnabled: isStorefrontAccessGateEnabled(env),
    });
  }
  if (request.method === "GET" && path === "/api/store-settings")
    return getPublicStoreSettings(env);
  if (request.method === "GET" && path === "/api/catalog-bootstrap")
    return getCatalogBootstrap(env);
  if (request.method === "GET" && path === "/api/categories")
    return listCategories(env);
  if (request.method === "GET" && path === "/api/tags")
    return listTags(env);
  if (request.method === "GET" && path === "/api/tag-groups")
    return listPublicTagGroups(env);
  if (request.method === "GET" && path === "/api/curated-variants")
    return listCuratedVariants(env);
  if (request.method === "GET" && path === "/api/brands")
    return listBrands(env);
  if (
    request.method === "GET" &&
    (path === "/api/products" || path === "/api/search")
  )
    return listProducts(request, env, false, ctx);
  if (request.method === "POST" && path === "/api/products/lookup")
    return lookupProducts(request, env, ctx, preauthorizedStorefront);
  if (request.method === "GET" && path.startsWith("/api/products/"))
    return getProduct(
      decodeURIComponent(path.slice(14)),
      env,
      getProductImageUrlStrategy(env.ENVIRONMENT),
      ctx,
    );
  if (request.method === "GET" && path === "/api/checkout-config")
    return checkoutConfigResponse(env);
  const publicContentPageMatch = path.match(/^\/api\/content-pages\/([^/]+)$/);
  if (request.method === "GET" && publicContentPageMatch)
    return getPublicContentPage(
      decodeURIComponent(publicContentPageMatch[1]),
      env,
    );
  if (request.method === "POST" && path === "/api/cart/evaluate")
    return evaluateCart(request, env, preauthorizedStorefront);
  if (request.method === "POST" && path === "/api/cart/share/prepare")
    return prepareCartShare(request, env, preauthorizedStorefront);
  if (request.method === "POST" && path === "/api/cart/share/activate")
    return activateCartShare(request, env, preauthorizedStorefront);
  const publicShareMatch = path.match(/^\/api\/cart\/share\/([^/]+)$/);
  if (
    request.method === "GET" &&
    publicShareMatch &&
    isCartShareToken(publicShareMatch[1])
  )
    return getPublicCartShare(decodeURIComponent(publicShareMatch[1]), env, request);
  if (request.method === "POST" && path === "/api/cart/messenger/start")
    return startMessengerCheckout(request, env);
  const messengerStatusMatch = path.match(
    /^\/api\/cart\/messenger\/status\/([^/]+)$/,
  );
  if (request.method === "GET" && messengerStatusMatch)
    return getMessengerStatus(
      request,
      decodeURIComponent(messengerStatusMatch[1]),
      env,
    );
  if (path === "/api/meta/messenger/webhook")
    return handleMessengerWebhook(request, env, ctx);
  let verifiedAdminEmail: string | undefined;
  if (path.startsWith("/api/admin/")) {
    const authorization =
      preauthorizedAdmin ?? (await authorizeAdminRequest(request, env));
    if (!authorization.authorized) {
      return adminAuthorizationError(authorization);
    }
    verifiedAdminEmail =
      typeof authorization.payload?.email === "string"
        ? authorization.payload.email
        : undefined;
  }
  if (request.method === "GET" && path === "/api/admin/content-pages")
    return listAdminContentPages(env);
  const adminContentPageMatch = path.match(
    /^\/api\/admin\/content-pages\/([^/]+)$/,
  );
  if (request.method === "GET" && adminContentPageMatch)
    return getAdminContentPage(
      decodeURIComponent(adminContentPageMatch[1]),
      env,
    );
  if (request.method === "PUT" && adminContentPageMatch)
    return saveAdminContentPage(
      request,
      decodeURIComponent(adminContentPageMatch[1]),
      env,
    );
  if (request.method === "GET" && path === "/api/admin/access-links")
    return listAccessLinks(request, env);
  if (request.method === "POST" && path === "/api/admin/access-links")
    return createAccessLink(request, env, verifiedAdminEmail);
  const accessLinkMatch = path.match(/^\/api\/admin\/access-links\/([^/]+)$/);
  const accessLinkActionMatch = path.match(
    /^\/api\/admin\/access-links\/([^/]+)\/(reset-sessions|rotate|revoke|test)$/,
  );
  if (request.method === "PUT" && accessLinkMatch)
    return updateAccessLink(
      request,
      env,
      decodeURIComponent(accessLinkMatch[1]),
      verifiedAdminEmail,
    );
  if (request.method === "DELETE" && accessLinkMatch)
    return deleteAccessLink(
      request,
      env,
      decodeURIComponent(accessLinkMatch[1]),
      verifiedAdminEmail,
    );
  if (request.method === "POST" && accessLinkActionMatch) {
    const accessLinkId = decodeURIComponent(accessLinkActionMatch[1]);
    const action = accessLinkActionMatch[2];
    if (action === "reset-sessions")
      return resetAccessLinkSessions(
        request,
        env,
        accessLinkId,
        verifiedAdminEmail,
      );
    if (action === "rotate")
      return rotateAccessLink(request, env, accessLinkId, verifiedAdminEmail);
    if (action === "revoke")
      return revokeAccessLink(request, env, accessLinkId, verifiedAdminEmail);
    return testAccessLink(request, env, accessLinkId);
  }
  if (request.method === "GET" && path === "/api/admin/settings")
    return getStorefrontSettings(env);
  if (request.method === "PUT" && path === "/api/admin/settings")
    return saveStorefrontSettings(request, env);
  if (request.method === "GET" && path === "/api/admin/settings/store")
    return getAdminStoreSettings(env);
  if (request.method === "PUT" && path === "/api/admin/settings/store")
    return saveAdminStoreSettings(request, env);
  if (request.method === "GET" && path === "/api/admin/settings/storefront")
    return getStorefrontSettings(env);
  if (request.method === "PUT" && path === "/api/admin/settings/storefront")
    return saveStorefrontSettings(request, env);
  if (request.method === "GET" && path === "/api/admin/settings/checkout")
    return getAdminCheckoutSettings(env);
  if (request.method === "PUT" && path === "/api/admin/settings/checkout")
    return saveAdminCheckoutSettings(request, env);
  if (request.method === "GET" && path === "/api/admin/cron-health")
    return json({ data: await getAdminCronHealthData(env) });
  if (request.method === "GET" && path === "/api/admin/promotions")
    return listAdminPromotions(request, env);
  if (request.method === "GET" && path === "/api/admin/promotions/options")
    return listPromotionOptions(request, env);
  const promotionMatch = path.match(/^\/api\/admin\/promotions\/([^/]+)$/);
  const promotionDuplicateMatch = path.match(
    /^\/api\/admin\/promotions\/([^/]+)\/duplicate$/,
  );
  const promotionStatusMatch = path.match(
    /^\/api\/admin\/promotions\/([^/]+)\/status$/,
  );
  if (request.method === "POST" && path === "/api/admin/promotions")
    return saveAdminPromotion(request, env);
  if (request.method === "GET" && promotionMatch)
    return getAdminPromotion(decodeURIComponent(promotionMatch[1]), env);
  if (request.method === "PUT" && promotionMatch)
    return saveAdminPromotion(request, env, decodeURIComponent(promotionMatch[1]));
  if (request.method === "DELETE" && promotionMatch)
    return deleteAdminPromotion(decodeURIComponent(promotionMatch[1]), env);
  if (request.method === "POST" && promotionDuplicateMatch)
    return duplicateAdminPromotion(
      decodeURIComponent(promotionDuplicateMatch[1]),
      env,
    );
  if (request.method === "PATCH" && promotionStatusMatch)
    return updateAdminPromotionStatus(
      request,
      decodeURIComponent(promotionStatusMatch[1]),
      env,
    );
  if (request.method === "GET" && path === "/api/admin/combo-variants")
    return listAdminComboVariants(request, env);
  if (request.method === "POST" && path === "/api/admin/combos")
    return saveAdminComboProduct(request, env);
  const adminComboMatch = path.match(/^\/api\/admin\/combos\/([^/]+)$/);
  const adminComboConfigMatch = path.match(
    /^\/api\/admin\/combos\/([^/]+)\/config$/,
  );
  const adminComboGroupsMatch = path.match(
    /^\/api\/admin\/combos\/([^/]+)\/groups$/,
  );
  const adminComboGroupMatch = path.match(
    /^\/api\/admin\/combos\/([^/]+)\/groups\/([^/]+)$/,
  );
  if (request.method === "GET" && adminComboMatch)
    return getAdminProduct(
      decodeURIComponent(adminComboMatch[1]),
      env,
      getProductImageUrlStrategy(env.ENVIRONMENT),
      ctx,
    );
  if ((request.method === "PUT" || request.method === "PATCH") && adminComboMatch)
    return saveAdminComboProduct(request, env, decodeURIComponent(adminComboMatch[1]));
  if ((request.method === "PUT" || request.method === "PATCH") && adminComboConfigMatch)
    return saveAdminComboConfig(
      request,
      decodeURIComponent(adminComboConfigMatch[1]),
      env,
    );
  if (request.method === "POST" && adminComboGroupsMatch)
    return saveAdminComboGroup(
      request,
      decodeURIComponent(adminComboGroupsMatch[1]),
      env,
    );
  if ((request.method === "PUT" || request.method === "PATCH") && adminComboGroupMatch)
    return saveAdminComboGroup(
      request,
      decodeURIComponent(adminComboGroupMatch[1]),
      env,
      decodeURIComponent(adminComboGroupMatch[2]),
    );
  if (request.method === "DELETE" && adminComboGroupMatch)
    return deleteAdminComboGroup(decodeURIComponent(adminComboGroupMatch[2]), env);
  const adminComboGroupStandaloneMatch = path.match(
    /^\/api\/admin\/combo-groups\/([^/]+)$/,
  );
  const adminComboGroupItemsMatch = path.match(
    /^\/api\/admin\/combo-groups\/([^/]+)\/items$/,
  );
  if ((request.method === "PUT" || request.method === "PATCH") && adminComboGroupStandaloneMatch)
    return saveAdminComboGroup(
      request,
      "",
      env,
      decodeURIComponent(adminComboGroupStandaloneMatch[1]),
    );
  if (request.method === "POST" && adminComboGroupItemsMatch)
    return saveAdminComboItem(
      request,
      decodeURIComponent(adminComboGroupItemsMatch[1]),
      env,
    );
  if (request.method === "DELETE" && adminComboGroupStandaloneMatch)
    return deleteAdminComboGroup(
      decodeURIComponent(adminComboGroupStandaloneMatch[1]),
      env,
    );
  const adminComboItemMatch = path.match(
    /^\/api\/admin\/combo-group-items\/([^/]+)$/,
  );
  if ((request.method === "PUT" || request.method === "PATCH") && adminComboItemMatch)
    return saveAdminComboItem(
      request,
      "",
      env,
      decodeURIComponent(adminComboItemMatch[1]),
    );
  if (request.method === "DELETE" && adminComboItemMatch)
    return deleteAdminComboItem(decodeURIComponent(adminComboItemMatch[1]), env);
  if (request.method === "GET" && path === "/api/admin/products")
    return listProducts(request, env, true, ctx);
  const productMatch = path.match(/^\/api\/admin\/products\/([^/]+)$/);
  const productDeletePreflightMatch = path.match(
    /^\/api\/admin\/products\/([^/]+)\/delete-preflight$/,
  );
  const duplicateMatch = path.match(
    /^\/api\/admin\/products\/([^/]+)\/duplicate$/,
  );
  if (request.method === "POST" && path === "/api/admin/products")
    return saveAdminProduct(request, env);
  if (request.method === "GET" && productMatch)
    return getAdminProduct(
      productMatch[1],
      env,
      getProductImageUrlStrategy(env.ENVIRONMENT),
      ctx,
    );
  if (request.method === "GET" && productDeletePreflightMatch)
    return getProductDeletePreflight(
      decodeURIComponent(productDeletePreflightMatch[1]),
      env,
    );
  if (request.method === "PUT" && productMatch)
    return saveAdminProduct(request, env, productMatch[1]);
  if (request.method === "DELETE" && productMatch)
    return hardDeleteProduct(
      decodeURIComponent(productMatch[1]),
      env,
      ctx,
      await readProductDeleteConfirmation(request),
    );
  if (request.method === "POST" && duplicateMatch)
    return duplicateAdminProduct(duplicateMatch[1], env);
  if (request.method === "GET" && path === "/api/admin/categories")
    return listCategories(env, true);
  if (request.method === "GET" && path === "/api/admin/brands")
    return listBrands(env, true);
  if (request.method === "GET" && path === "/api/admin/tags") {
    const result = await env.DB.prepare(
      "SELECT id, name, slug, group_type AS groupType, sort_order AS sortOrder, is_active AS isActive FROM tags ORDER BY sort_order, name",
    ).all();
    return json({ data: result.results });
  }
  const adminTagGroupItemMatch = path.match(/^\/api\/admin\/tag-groups\/([^/]+)$/);
  const adminTagGroupTagMatch = path.match(
    /^\/api\/admin\/tag-groups\/([^/]+)\/tags(?:\/([^/]+))?$/,
  );
  if (request.method === "GET" && path === "/api/admin/tag-groups") {
    if (!(await hasTagGroupSchema(env)))
      return json({ data: [], supported: false });
    return json({
      data: await listTagGroups(env, {
        includeInactiveGroups: true,
        includeInactiveTags: true,
      }),
      supported: true,
    });
  }
  if (request.method === "POST" && path === "/api/admin/tag-groups")
    return saveTagGroup(request, env);
  if (request.method === "GET" && adminTagGroupItemMatch) {
    if (!(await hasTagGroupSchema(env)))
      return error(
        "TAG_GROUP_SCHEMA_UNAVAILABLE",
        "Nhóm tag chưa sẵn sàng trên cơ sở dữ liệu.",
        409,
      );
    const groups = await listTagGroups(env, {
      includeInactiveGroups: true,
      includeInactiveTags: true,
    });
    const group = groups.find(
      (item) => item.id === decodeURIComponent(adminTagGroupItemMatch[1]),
    );
    return group
      ? json({ data: group })
      : error("TAG_GROUP_NOT_FOUND", "Không tìm thấy nhóm tag.", 404);
  }
  if (request.method === "PUT" && adminTagGroupItemMatch)
    return saveTagGroup(
      request,
      env,
      decodeURIComponent(adminTagGroupItemMatch[1]),
    );
  if (request.method === "DELETE" && adminTagGroupItemMatch)
    return deleteTagGroup(decodeURIComponent(adminTagGroupItemMatch[1]), env);
  if (adminTagGroupTagMatch) {
    const groupId = decodeURIComponent(adminTagGroupTagMatch[1]);
    const tagId = adminTagGroupTagMatch[2]
      ? decodeURIComponent(adminTagGroupTagMatch[2])
      : undefined;
    if (request.method === "POST" && !tagId)
      return saveTagInGroup(request, env, groupId);
    if (request.method === "PUT" && tagId)
      return saveTagInGroup(request, env, groupId, tagId);
    if (request.method === "DELETE" && tagId)
      return deleteTagInGroup(tagId, groupId, env);
  }
  const categoryMatch = path.match(/^\/api\/admin\/categories\/([^/]+)$/);
  const categoryProductsMatch = path.match(
    /^\/api\/admin\/categories\/([^/]+)\/products$/,
  );
  const categoryProductMatch = path.match(
    /^\/api\/admin\/categories\/([^/]+)\/products\/([^/]+)$/,
  );
  const tagMatch = path.match(/^\/api\/admin\/tags\/([^/]+)$/);
  const permanentTaxonomyMatch = path.match(
    /^\/api\/admin\/(categories|tags)\/([^/]+)\/permanent$/,
  );
  if (request.method === "POST" && path === "/api/admin/categories")
    return saveTaxonomy(request, env, "categories", undefined, ctx);
  if (request.method === "GET" && categoryProductsMatch)
    return listAdminCategoryProducts(request, categoryProductsMatch[1], env);
  if (request.method === "PUT" && categoryProductsMatch)
    return replaceAdminCategoryProducts(request, categoryProductsMatch[1], env);
  if (request.method === "DELETE" && categoryProductMatch)
    return removeAdminCategoryProduct(
      categoryProductMatch[1],
      categoryProductMatch[2],
      env,
    );
  if (request.method === "DELETE" && permanentTaxonomyMatch)
    return deleteTaxonomy(
      permanentTaxonomyMatch[2],
      env,
      permanentTaxonomyMatch[1] === "categories" ? "categories" : "tags",
      ctx,
    );
  const categoryImageObjectMatch = path.match(
    /^\/api\/admin\/category-images\/(.+)$/,
  );
  if (request.method === "POST" && path === "/api/admin/category-images")
    return uploadCategoryImage(request, env);
  if (request.method === "DELETE" && categoryImageObjectMatch)
    return discardCategoryImage(categoryImageObjectMatch[1], env);
  const categoryImageMatch = path.match(
    /^\/api\/admin\/categories\/([^/]+)\/image$/,
  );
  if (request.method === "DELETE" && categoryImageMatch)
    return deleteAdminCategoryImage(
      decodeURIComponent(categoryImageMatch[1]),
      env,
      ctx,
    );
  if (request.method === "GET" && categoryMatch)
    return getAdminCategory(categoryMatch[1], env);
  if (request.method === "PUT" && categoryMatch)
    return saveTaxonomy(request, env, "categories", categoryMatch[1], ctx);
  if (request.method === "DELETE" && categoryMatch)
    return deactivateAdminCategory(categoryMatch[1], env);
  if (request.method === "POST" && path === "/api/admin/tags")
    return saveTaxonomy(request, env, "tags");
  if (request.method === "PUT" && tagMatch)
    return saveTaxonomy(request, env, "tags", tagMatch[1]);
  if (request.method === "GET" && path === "/api/admin/cart-requests")
    return getAdminRequests(request, env);
  if (request.method === "GET" && path === "/api/admin/settings/seller")
    return getAdminSellerSettings(env);
  if (request.method === "PUT" && path === "/api/admin/settings/seller")
    return saveAdminSellerSettings(request, env);
  const requestMatch = path.match(/^\/api\/admin\/cart-requests\/([^/]+)$/);
  if (request.method === "GET" && requestMatch)
    return getAdminRequest(requestMatch[1], env);
  const statusMatch = path.match(
    /^\/api\/admin\/cart-requests\/([^/]+)\/status$/,
  );
  if (request.method === "PATCH" && statusMatch)
    return updateRequestStatus(request, statusMatch[1], env);
  const confirmRequestMatch = path.match(
    /^\/api\/admin\/cart-requests\/([^/]+)\/confirm$/,
  );
  if (request.method === "POST" && confirmRequestMatch)
    return confirmInventoryOrder(decodeURIComponent(confirmRequestMatch[1]), env);
  const cancelRequestMatch = path.match(
    /^\/api\/admin\/cart-requests\/([^/]+)\/cancel$/,
  );
  if (request.method === "POST" && cancelRequestMatch)
    return cancelInventoryOrder(decodeURIComponent(cancelRequestMatch[1]), env);
  const retryMessengerMatch = path.match(
    /^\/api\/admin\/cart-requests\/([^/]+)\/retry-messenger$/,
  );
  if (request.method === "POST" && retryMessengerMatch)
    return retryMessengerDelivery(retryMessengerMatch[1], env);
  if (request.method === "POST" && path === "/api/admin/images")
    return uploadImage(request, env);
  if (request.method === "POST" && path === "/api/admin/images/thumb")
    return uploadImageThumbnail(request, env);
  if (
    request.method === "POST" &&
    path === "/api/admin/product-description-assets"
  )
    return uploadDescriptionImage(request, env);
  const imageMatch = path.match(/^\/api\/admin\/images\/([^/]+)$/);
  if (request.method === "DELETE" && imageMatch)
    return deleteImage(imageMatch[1], env);
  return error("PRODUCT_NOT_FOUND", "Không tìm thấy API.", 404);
}

async function handleMedia(path: string, env: Env) {
  const object = await env.PRODUCT_IMAGES.get(
    decodeURIComponent(path.slice(7)),
  );
  if (!object) return new Response("Not found", { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("etag", object.httpEtag);
  headers.set("cache-control", "public, max-age=31536000, immutable");
  headers.set("deprecation", "true");
  headers.set(
    "link",
    `<${getPublicImageUrl(decodeURIComponent(path.slice(7)))}>; rel="alternate"`,
  );
  return new Response(object.body, { headers });
}

async function handleThumbImage(
  request: Request,
  path: string,
  env: Env,
  ctx?: ExecutionContext,
) {
  let rawKey = "";
  try {
    rawKey = decodeURIComponent(path.slice("/img/thumb/".length));
  } catch {
    return new Response("Not found", { status: 404 });
  }
  const normalizedKey = normalizeR2Key(rawKey);
  const thumbKey = getThumbnailStorageKey(normalizedKey);
  if (!normalizedKey || !thumbKey) {
    return new Response("Not found", { status: 404 });
  }

  const edgeCache =
    typeof caches !== "undefined"
      ? (caches as CacheStorage & { default?: Cache }).default
      : undefined;
  const cacheRequest =
    edgeCache && request.method === "GET"
      ? new Request(new URL(path, request.url).toString(), { method: "GET" })
      : undefined;

  if (edgeCache && cacheRequest) {
    try {
      const cached = await edgeCache.match(cacheRequest);
      if (cached) return cached;
    } catch {
      // Bỏ qua lỗi đọc Cache API cục bộ/node và đọc trực tiếp từ R2.
    }
  }

  const thumbObj = await env.PRODUCT_IMAGES.get(thumbKey);
  const object = thumbObj ?? (await env.PRODUCT_IMAGES.get(normalizedKey));
  if (!object) return new Response("Not found", { status: 404 });

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (thumbObj) {
    if (!headers.has("content-type")) headers.set("content-type", "image/webp");
    headers.set("cache-control", "public, max-age=31536000, immutable");
    headers.set("x-image-variant", "thumb");
  } else {
    headers.set("cache-control", "public, max-age=300");
    headers.set("x-image-variant", "original-fallback");
  }
  if (object.httpEtag) headers.set("etag", object.httpEtag);

  const response = new Response(object.body, { status: 200, headers });
  if (
    edgeCache &&
    cacheRequest &&
    response.status === 200 &&
    typeof ctx?.waitUntil === "function"
  ) {
    try {
      ctx.waitUntil(edgeCache.put(cacheRequest, response.clone()));
    } catch {
      // Cache API put là best-effort.
    }
  }
  return response;
}

function createSsrCatalogContext(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  gateVerified: boolean,
) {
  let bootstrapPromise:
    | Promise<Awaited<ReturnType<typeof readCatalogBootstrapData>>>
    | undefined;
  const getBootstrap = () => {
    if (!bootstrapPromise) bootstrapPromise = readCatalogBootstrapData(env);
    return bootstrapPromise;
  };
  let sellerAvatarPromise: Promise<string | null> | undefined;
  const getSellerAvatarUrl = () => {
    if (!sellerAvatarPromise) {
      sellerAvatarPromise = (async () => {
        try {
          const avatarRow = await env.DB.prepare(
            "SELECT value FROM app_settings WHERE key = 'seller_avatar_key'",
          ).first<{ value: string }>();
          const avatarKey = normalizeR2Key(avatarRow?.value);
          return avatarKey
            ? new URL(
                getProductImageUrl(
                  avatarKey,
                  getProductImageUrlStrategy(env.ENVIRONMENT),
                ),
                request.url,
              ).toString()
            : null;
        } catch {
          return null;
        }
      })();
    }
    return sellerAvatarPromise;
  };
  return {
    gateVerified,
    async loadStoreSettings() {
      try {
        const settings = await loadStoreSettings(env);
        return {
          displayName: settings.displayName,
          contactEmail: settings.contactEmail,
          contactPhone: settings.contactPhone,
        };
      } catch {
        return null;
      }
    },
    loadSellerAvatarUrl: getSellerAvatarUrl,
    async loadCartShareMeta() {
      try {
        const [settings, sellerAvatarUrl] = await Promise.all([
          loadStoreSettings(env),
          getSellerAvatarUrl(),
        ]);
        return {
          displayName: settings.displayName,
          sellerAvatarUrl,
        };
      } catch {
        return { displayName: "", sellerAvatarUrl: null };
      }
    },
    async loadHome() {
      const [bootstrap, curated] = await Promise.all([
        getBootstrap(),
        readCuratedVariantsData(env),
      ]);
      let fallbackFeaturedProducts: unknown[] = [];
      if (!curated.supported) {
        const fallbackUrl = new URL("/api/products?limit=24", request.url);
        const listResult = await readProductsPageData(
          fallbackUrl,
          env,
          false,
          ctx,
        );
        if (listResult.ok) fallbackFeaturedProducts = listResult.data;
      }
      return { bootstrap, curated, fallbackFeaturedProducts };
    },
    async loadCatalogOnly() {
      return { bootstrap: await getBootstrap() };
    },
    async loadProductList(targetUrl: URL, forcedCategory?: string) {
      const apiUrl = new URL("/api/products", targetUrl.origin);
      apiUrl.search = targetUrl.search;
      if (!apiUrl.searchParams.has("page")) apiUrl.searchParams.set("page", "1");
      apiUrl.searchParams.set("limit", "24");
      if (forcedCategory) apiUrl.searchParams.set("category", forcedCategory);
      const [bootstrap, pageResult] = await Promise.all([
        getBootstrap(),
        readProductsPageData(apiUrl, env, false, ctx),
      ]);
      return {
        bootstrap,
        listing: pageResult.ok
          ? { data: pageResult.data, pagination: pageResult.pagination }
          : null,
      };
    },
    async loadProductDetail(slug: string) {
      const [bootstrap, detailResult] = await Promise.all([
        getBootstrap(),
        readProductBySlugData(
          slug,
          env,
          getProductImageUrlStrategy(env.ENVIRONMENT),
          ctx,
        ),
      ]);
      return {
        bootstrap,
        product: detailResult.ok ? detailResult.data : null,
        notFound: !detailResult.ok && detailResult.status === 404,
      };
    },
    async loadAdminProducts(targetUrl: URL) {
      const authorization = await authorizeAdminRequest(request, env);
      if (!authorization.authorized) return null;
      const apiUrl = new URL("/api/admin/products", targetUrl.origin);
      apiUrl.search = targetUrl.search;
      if (!apiUrl.searchParams.has("page")) apiUrl.searchParams.set("page", "1");
      apiUrl.searchParams.set("limit", "24");
      const [categories, pageResult] = await Promise.all([
        readCategoriesData(env, true),
        readProductsPageData(apiUrl, env, true, ctx),
      ]);
      return {
        categories,
        listing: pageResult.ok
          ? { data: pageResult.data, pagination: pageResult.pagination }
          : null,
      };
    },
  } as SsrCatalogContext;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (isAccessEndpointPath(url.pathname))
        return await handleAccessRequest(request, env);
      // App kho (quét mã) tự xác thực bằng key riêng, không đi qua Access admin hay cổng storefront.
      if (isStockApiPath(url.pathname)) return await handleStockApi(request, env);
      if (url.pathname.startsWith("/api/")) {
        let adminAuthorization: AdminAuthorization | undefined;
        let storefrontAuthorization: AccessSessionAuthorization | undefined;
        if (url.pathname.startsWith("/api/admin/")) {
          adminAuthorization = await authorizeAdminRequest(request, env);
          if (!adminAuthorization.authorized)
            return adminAuthorizationError(adminAuthorization);
        }
        if (
          isStorefrontProtectedApiPath(url.pathname, request.method) &&
          isStorefrontAccessGateEnabled(env)
        ) {
          if (!env.STOREFRONT_ACCESS_SECRET?.trim())
            return storefrontGateMisconfiguredResponse();
          storefrontAuthorization = await authorizeStorefrontSession(request, env);
          if (!storefrontAuthorization.valid) {
            if (storefrontAuthorization.reason === "MISSING_SECRET")
              return storefrontGateMisconfiguredResponse();
            return storefrontSessionRequiredResponse();
          }
        }
        const response = await handleApi(
          request,
          env,
          ctx,
          adminAuthorization,
          storefrontAuthorization,
        );
        return adminAuthorization?.authorized
          ? await addAdminAnalyticsExemption(response, request, env)
          : response;
      }
      if (url.pathname.startsWith("/media/"))
        return await handleMedia(url.pathname, env);
      if (url.pathname.startsWith("/img/thumb/"))
        return await handleThumbImage(request, url.pathname, env, ctx);
      const protectedHtml =
        isStorefrontProtectedHtmlPath(url.pathname) &&
        isStorefrontAccessGateEnabled(env);
      if (protectedHtml) {
        if (!env.STOREFRONT_ACCESS_SECRET?.trim())
          return storefrontGateMisconfiguredResponse();
        const authorization = await authorizeStorefrontSession(request, env);
        if (!authorization.valid) {
          if (authorization.reason === "MISSING_SECRET")
            return storefrontGateMisconfiguredResponse();
          return storefrontAccessRequiredRedirect(request, true);
        }
      }
      const gateVerified =
        Boolean(protectedHtml) || !isStorefrontAccessGateEnabled(env);
      const routerContext = new RouterContextProvider();
      routerContext.set(
        ssrCatalogContext,
        createSsrCatalogContext(request, env, ctx, gateVerified),
      );
      const response = await requestHandler(request, routerContext);
      if (/^\/c\/[^/]+$/.test(url.pathname)) {
        const headers = new Headers(response.headers);
        headers.set("x-robots-tag", "noindex, nofollow, noarchive");
        headers.set("referrer-policy", "no-referrer");
        headers.set("cache-control", "private, no-store");
        return cloneResponseWithHeaders(response, headers);
      }
      if (isAdminHtmlPath(url.pathname) || protectedHtml)
        return privateNoStoreResponse(response);
      return response;
    } catch (caught) {
      console.error(
        JSON.stringify({
          message: "unexpected route error",
          path: redactPathForLog(url.pathname),
          errorType: caught instanceof Error ? caught.name : "UNKNOWN",
        }),
      );
      if (url.pathname.startsWith("/api/"))
        return error(
          "SUBMISSION_FAILED",
          "Đã có lỗi máy chủ. Vui lòng thử lại.",
          500,
        );
      return new Response("Đã có lỗi xảy ra.", { status: 500 });
    }
  },
  async scheduled(controller, env) {
    await runInventoryCleanupCron(env, new Date(controller.scheduledTime));
    try {
      await cleanupOrphanedProductDescriptionAssets(
        env,
        new Date(controller.scheduledTime),
      );
    } catch (caught) {
      console.error(
        JSON.stringify({
          message: "product description asset cleanup failed",
          errorType: caught instanceof Error ? caught.name : "UNKNOWN",
        }),
      );
    }
    try {
      await syncLinkedStock(env, new Date(controller.scheduledTime));
    } catch (caught) {
      console.error(
        JSON.stringify({
          event: "stock_sync_failed",
          errorType: caught instanceof Error ? caught.name : "UNKNOWN",
        }),
      );
    }
    try {
      await processProductStorageCleanup(env);
    } catch (caught) {
      console.error(
        JSON.stringify({
          event: "product_storage_cleanup_queue_failed",
          errorType: caught instanceof Error ? caught.name : "UNKNOWN",
        }),
      );
    }
  },
} satisfies ExportedHandler<Env>;
