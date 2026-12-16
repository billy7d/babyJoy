import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Link, NavLink, useNavigate } from "react-router";
import type { Availability, Product, Variant } from "../lib/catalog";
import {
  findVariantInProducts,
  formatVnd,
  getDefaultVariant,
  getDisplayVariant,
  getMatchedVariant,
  getVariantAvailableQuantity,
  getVariantPrimaryImage,
  getVariantStatus,
  isVariantPurchasable,
} from "../lib/catalog";
import { useCatalog } from "../lib/catalog-context";
import { useCart } from "../lib/cart";
import { ProductImage } from "./product-image";
import type { CartLine } from "../lib/cart";
import { PRODUCT_IMAGE_PLACEHOLDER } from "../../shared/images";
import {
  calculateComboSalePrice,
  getComboDisplayPrices,
  validateComboConfig,
  validateComboSelection,
} from "../../shared/combos";
import { useStoreSettings } from "../lib/store-settings";
import {
  buildCronHealthData,
  CRON_HEALTH_STATUSES,
  CRON_RUN_OUTCOMES,
  type CronHealthData,
  type CronHealthStatus,
} from "../../shared/cron-health";
import { getCronHealthWarning } from "../lib/cron-health-ui";

export function Icon({
  children,
  className = "",
}: {
  children: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={`material-symbols-outlined ${className}`}
    >
      {children}
    </span>
  );
}

export function Logo() {
  const { displayName, brandLogoUrl } = useStoreSettings();
  return (
    <Link to="/" className="brand" aria-label={`${displayName} - Trang chủ`}>
      <img
        src={brandLogoUrl || "/images/logo.png"}
        alt=""
        className={brandLogoUrl ? "brand-avatar" : undefined}
      />
      <span>{displayName}</span>
    </Link>
  );
}

export function PublicHeader({
  mobileAction,
}: {
  mobileAction?: React.ReactNode;
}) {
  const { totalQuantity } = useCart();
  const navigate = useNavigate();
  return (
    <header className="public-header">
      <div className="header-inner">
        <Logo />
        <nav className="desktop-nav" aria-label="Điều hướng chính">
          <NavLink to="/">Trang chủ</NavLink>
          <NavLink to="/shop">Sản phẩm</NavLink>
          <NavLink to="/categories">Danh mục</NavLink>
        </nav>
        <form
          className="header-search"
          onSubmit={(event) => {
            event.preventDefault();
            const value = new FormData(event.currentTarget).get("q");
            navigate(`/search?q=${encodeURIComponent(String(value ?? ""))}`);
          }}
        >
          <Icon>search</Icon>
          <input
            name="q"
            aria-label="Tìm kiếm"
            placeholder="Tìm kiếm đồ ăn dặm cho bé..."
          />
        </form>
        {mobileAction && (
          <div className="mobile-header-action">{mobileAction}</div>
        )}
        <Link
          className="cart-link"
          to="/cart"
          aria-label={`Giỏ hàng, ${totalQuantity} sản phẩm`}
        >
          <Icon>shopping_cart</Icon>
          {totalQuantity > 0 && <b>{totalQuantity}</b>}
        </Link>
      </div>
    </header>
  );
}

export function MobileBottomNav() {
  const { totalQuantity } = useCart();
  const links = [
    ["/", "home", "Trang chủ"],
    ["/shop", "grid_view", "Sản phẩm"],
    ["/categories", "category", "Danh mục"],
    ["/cart", "shopping_basket", "Giỏ hàng"],
  ];
  return (
    <nav className="mobile-bottom" aria-label="Điều hướng di động">
      {links.map(([to, icon, label]) => (
        <MobileNavLink
          key={to}
          to={to}
          icon={icon}
          label={label}
          badge={to === "/cart" ? totalQuantity : 0}
        />
      ))}
    </nav>
  );
}

function MobileNavLink({
  to,
  icon,
  label,
  badge = 0,
}: {
  to: string;
  icon: string;
  label: string;
  badge?: number;
}) {
  return (
    <NavLink to={to} end={to === "/"}>
      <span className="nav-icon">
        <Icon>{icon}</Icon>
        {badge > 0 && <b>{badge}</b>}
      </span>
      <small>{label}</small>
    </NavLink>
  );
}

export function PublicFooter() {
  const { displayName, contactEmail, contactPhone } = useStoreSettings();
  return (
    <footer className="public-footer">
      <div className="footer-grid">
        <div>
          <Logo />
          <p>Đồng hành cùng mẹ trong hành trình ăn dặm hạnh phúc của bé yêu.</p>
        </div>
        <div>
          <h4>Hỗ trợ</h4>
          <Link to="/shipping-policy">Chính sách vận chuyển</Link>
          <Link to="/buying-guide">Hướng dẫn mua hàng</Link>
          <Link to="/returns-refunds">Đổi trả & Hoàn tiền</Link>
        </div>
        <div>
          <h4>Liên hệ</h4>
          <p>
            <Icon>mail</Icon> {contactEmail || "Chưa cập nhật"}
          </p>
          <p>
            <Icon>call</Icon> {contactPhone || "Chưa cập nhật"}
          </p>
        </div>
      </div>
      <div className="copyright">
        © 2024 {displayName} - Dinh dưỡng trọn vẹn cho bé yêu.
      </div>
    </footer>
  );
}

export function PublicShell({
  children,
  hideMobileNav = false,
  productDetail = false,
  mobileHeaderAction,
}: {
  children: React.ReactNode;
  hideMobileNav?: boolean;
  productDetail?: boolean;
  mobileHeaderAction?: React.ReactNode;
}) {
  return (
    <>
      <div className={`public-shell-content${productDetail ? " public-shell-product-detail" : ""}`}>
        <PublicHeader mobileAction={mobileHeaderAction} />
        <main className="public-main">{children}</main>
        <PublicFooter />
        {!hideMobileNav && <MobileBottomNav />}
      </div>
    </>
  );
}

export function Price({
  value,
  className = "",
}: {
  value: number;
  className?: string;
}) {
  return <span className={`price ${className}`}>{formatVnd(value)}</span>;
}

export function Tag({
  children,
  tone = "secondary",
}: {
  children: React.ReactNode;
  tone?: "secondary" | "primary" | "error" | "neutral";
}) {
  return <span className={`tag tag-${tone}`}>{children}</span>;
}

export function ProductCard({
  product,
  compact = false,
  priority = false,
}: {
  product: Product;
  compact?: boolean;
  priority?: boolean;
}) {
  const isCombo = product.productType === "COMBO";
  const matchedVariant = getMatchedVariant(product);
  const displayVariant = getDisplayVariant(product) ?? matchedVariant;
  const cardVariant = product.matchedVariantId ? matchedVariant : displayVariant;
  const visibleVariants = product.variants.filter(
    (item) => getVariantStatus(item) !== "HIDDEN",
  );
  const unavailable = isCombo
    ? product.status === "HIDDEN" || !product.comboConfig
    : !cardVariant || !isVariantPurchasable(cardVariant);
  const variantTags = cardVariant?.tags ?? [];
  const hasVariantTagPayload = cardVariant?.tags !== undefined;
  const cardTags = variantTags.length
    ? variantTags
        .filter((tag) => tag.showBadge)
        .concat(variantTags.filter((tag) => !tag.showBadge).slice(0, 1))
    : hasVariantTagPayload
      ? []
      : [
          ...(product.isBestSeller
            ? [{ name: "BEST SELLER", displayName: "BEST SELLER", id: "legacy-best-seller", showBadge: true }]
            : []),
          ...product.tags.slice(0, 1).map((name) => ({ name, displayName: name, id: name, showBadge: false })),
        ];
  const productLink = product.matchedVariantId
    ? `/product/${product.slug}?variant=${encodeURIComponent(product.matchedVariantId)}`
    : `/product/${product.slug}`;
  const comboDisplayPrices = isCombo
    ? getComboDisplayPrices(
        product.basePriceVnd ?? 0,
        product.comboConfig?.compareAtPriceVnd,
      )
    : null;
  const cardPriceVnd = isCombo
    ? comboDisplayPrices?.salePriceVnd ?? 0
    : cardVariant?.priceVnd ?? 0;
  const cardCompareAtPriceVnd = isCombo
    ? comboDisplayPrices?.compareAtPriceVnd ?? null
    : cardVariant?.compareAtPriceVnd ?? null;
  return (
    <article
      className={`product-card ${compact ? "compact" : ""} ${unavailable ? "unavailable" : ""}`}
    >
      <Link to={productLink} className="product-image">
        <ProductImage
          className="storefront-product-media"
          product={product}
          image={cardVariant ? getVariantPrimaryImage(cardVariant) : undefined}
          variant="card"
          loading={priority ? "eager" : "lazy"}
          decoding="async"
          fetchPriority={priority ? "high" : undefined}
        />
        <span className="product-tags">
          {isCombo && <Tag tone="primary">COMBO</Tag>}
          {cardTags.map((tag) => (
            <Tag key={tag.id} tone={tag.showBadge ? "primary" : "secondary"}>
              {tag.displayName ?? tag.name}
            </Tag>
          ))}
          {unavailable && <Tag tone="error">Hết hàng</Tag>}
          {!variantTags.length && !hasVariantTagPayload && <Tag tone="neutral">{product.age}</Tag>}
        </span>
        </Link>
        <div className="product-body">
          <Link to={productLink}>
            <h3>{product.name}</h3>
          </Link>
        {cardVariant && product.matchedVariantId && (
          <small className="product-variant-label">
            {cardVariant.name}{cardVariant.packageSize ? ` · ${cardVariant.packageSize}` : ""}
          </small>
        )}
        {!compact && <p>{product.shortDescription}</p>}
        <div className="product-foot">
          {visibleVariants.length > 1 && !product.matchedVariantId && <small className="price-prefix">Từ</small>}
          <span className="product-card-price">
            <Price value={cardPriceVnd} />
            {cardCompareAtPriceVnd !== null && cardCompareAtPriceVnd > cardPriceVnd && (
              <del>{formatVnd(cardCompareAtPriceVnd)}</del>
            )}
          </span>
          {isCombo ? (
            <Link className="inline-cart-add" to={productLink}>
              {unavailable ? "Chưa sẵn sàng" : "Xem Combo"}
            </Link>
          ) : (
            <InlineCartControl product={product} variant={cardVariant} />
          )}
        </div>
      </div>
    </article>
  );
}

export function InlineCartControl({ product, variant: requestedVariant }: { product: Product; variant?: Variant }) {
  const cart = useCart();
  const variant = requestedVariant ?? getMatchedVariant(product);
  if (!variant) return null;
  const quantity =
    cart.items.find((item) => item.variantId === variant.id)?.quantity ?? 0;
  const unavailable = !isVariantPurchasable(variant);
  if (quantity === 0) {
    return (
      <button
        type="button"
        className="inline-cart-add"
        disabled={unavailable}
        onClick={() => cart.incrementItem(variant.id, product)}
        aria-label={`Thêm ${product.name} vào giỏ hàng`}
      >
        {unavailable ? "Hết hàng" : "Thêm giỏ hàng"}
      </button>
    );
  }
  return (
    <div className="inline-cart-quantity" aria-label={`Số lượng ${product.name}: ${quantity}`}>
      <button
        type="button"
        aria-label={`Giảm số lượng ${product.name}`}
        onClick={() => cart.decrementItem(variant.id)}
      >
        <Icon>remove</Icon>
      </button>
      <strong aria-live="polite">{quantity}</strong>
      <button
        type="button"
        aria-label={`Tăng số lượng ${product.name}`}
        disabled={isInlineCartIncrementDisabled(variant.availability, quantity, variant)}
        onClick={() => cart.incrementItem(variant.id, product)}
      >
        <Icon>add</Icon>
      </button>
    </div>
  );
}

export function isInlineCartIncrementDisabled(
  availability: Availability,
  quantity: number,
  variant?: Pick<Variant, "trackInventory" | "availableQuantity" | "stockOnHand" | "reservedQuantity">,
) {
  const available = variant?.trackInventory
    ? Math.max(0, variant.availableQuantity ?? (variant.stockOnHand ?? 0) - (variant.reservedQuantity ?? 0))
    : 99;
  return availability !== "AVAILABLE" || quantity >= 99 || quantity >= available;
}

export function QuantityStepper({
  variantId,
  value,
  onChange,
  availability,
  maxQuantity,
}: {
  variantId?: string;
  value: number;
  onChange?: (value: number) => void;
  availability?: Availability;
  maxQuantity?: number | null;
}) {
  const cart = useCart();
  const update = (next: number) =>
    onChange ? onChange(next) : variantId && cart.setQuantity(variantId, next);
  return (
    <div className="quantity-stepper">
      <button
        type="button"
        aria-label="Giảm số lượng"
        disabled={value <= 1}
        onClick={() => update(Math.max(1, value - 1))}
      >
        <Icon>remove</Icon>
      </button>
      <span aria-live="polite">{value}</span>
      <button
        type="button"
        aria-label="Tăng số lượng"
        disabled={
          (availability !== undefined && availability !== "AVAILABLE") ||
          (maxQuantity !== null &&
            maxQuantity !== undefined &&
            value >= maxQuantity)
        }
        onClick={() => update(Math.min(99, value + 1))}
      >
        <Icon>add</Icon>
      </button>
    </div>
  );
}

const adminLinks = [
  ["/admin/products", "restaurant_menu", "Sản phẩm"],
  ["/admin/combos/new", "tune", "Combo"],
  ["/admin/promotions", "local_offer", "Khuyến mãi"],
  ["/admin/content-pages", "article", "Trang nội dung"],
  ["/admin/categories", "category", "Danh mục"],
  ["/admin/tags", "sell", "Tags"],
  ["/admin/cart-requests", "shopping_basket", "Giỏ hàng gửi đến"],
  ["/admin/access-links", "key", "Link truy cập"],
  ["/admin/settings", "settings", "Cài đặt"],
];

export type AdminCronHealthContextValue = {
  data: CronHealthData;
  unavailable: boolean;
  refresh: () => void;
};

const defaultAdminCronHealth: AdminCronHealthContextValue = {
  data: buildCronHealthData(null),
  unavailable: true,
  refresh: () => undefined,
};

const AdminCronHealthContext = createContext<AdminCronHealthContextValue>(
  defaultAdminCronHealth,
);

function isCronHealthData(value: unknown): value is CronHealthData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const lastRun = data.lastRun;
  let validRun = lastRun === null;
  if (lastRun && typeof lastRun === "object" && !Array.isArray(lastRun)) {
    const run = lastRun as Record<string, unknown>;
    const counts = [
      run.durationMs,
      run.candidateCount,
      run.releasedCount,
      run.failedCount,
    ];
    validRun =
      CRON_RUN_OUTCOMES.includes(
        run.outcome as (typeof CRON_RUN_OUTCOMES)[number],
      ) &&
      typeof run.scheduledAt === "string" &&
      Number.isFinite(Date.parse(run.scheduledAt)) &&
      typeof run.completedAt === "string" &&
      Number.isFinite(Date.parse(run.completedAt)) &&
      counts.every(
        (item) =>
          typeof item === "number" && Number.isSafeInteger(item) && item >= 0,
      ) &&
      typeof run.candidateCount === "number" &&
      typeof run.releasedCount === "number" &&
      typeof run.failedCount === "number" &&
      run.candidateCount === run.releasedCount + run.failedCount;
  }
  const validTimestamp = (item: unknown) =>
    item === null ||
    (typeof item === "string" && Number.isFinite(Date.parse(item)));
  return (
    data.job === "inventory_expiry_cleanup" &&
    data.schedule === "* * * * *" &&
    data.expectedIntervalSeconds === 60 &&
    data.staleAfterSeconds === 300 &&
    CRON_HEALTH_STATUSES.includes(data.health as CronHealthStatus) &&
    validTimestamp(data.lastAttemptAt) &&
    validTimestamp(data.lastSuccessAt) &&
    validRun
  );
}

function useAdminCronHealthPolling() {
  const [data, setData] = useState<CronHealthData>(defaultAdminCronHealth.data);
  const [unavailable, setUnavailable] = useState(true);
  const pendingRequest = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    pendingRequest.current?.abort();
    const controller = new AbortController();
    pendingRequest.current = controller;
    try {
      const response = await fetch("/api/admin/cron-health", {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("CRON_HEALTH_LOAD_FAILED");
      const body = (await response.json()) as { data?: unknown };
      if (!isCronHealthData(body.data)) throw new Error("CRON_HEALTH_INVALID");
      if (controller.signal.aborted) return;
      setData(body.data);
      setUnavailable(false);
    } catch {
      if (controller.signal.aborted) return;
      setData(buildCronHealthData(null));
      setUnavailable(true);
    } finally {
      if (pendingRequest.current === controller) pendingRequest.current = null;
    }
  }, []);
  useEffect(() => {
    void load();
    const interval = window.setInterval(() => void load(), 60_000);
    return () => {
      window.clearInterval(interval);
      pendingRequest.current?.abort();
      pendingRequest.current = null;
    };
  }, [load]);
  return {
    data,
    unavailable,
    refresh: () => void load(),
  } satisfies AdminCronHealthContextValue;
}

export function useAdminCronHealth() {
  return useContext(AdminCronHealthContext);
}

function AdminCronHealthWarning({
  status,
  onDismiss,
}: {
  status: CronHealthStatus;
  onDismiss: () => void;
}) {
  const message = getCronHealthWarning(status);
  if (!message) return null;
  return (
    <div
      className={`admin-cron-health-warning admin-cron-health-warning-${status.toLowerCase()}`}
      role="alert"
    >
      <Icon>{status === "DEGRADED" ? "warning" : "error"}</Icon>
      <span>{message}</span>
      <button type="button" onClick={onDismiss} aria-label="Ẩn cảnh báo">
        <Icon>close</Icon>
      </button>
    </div>
  );
}

export function AdminShell({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const cronHealth = useAdminCronHealthPolling();
  const [warningDismissed, setWarningDismissed] = useState(false);
  useEffect(() => {
    setWarningDismissed(false);
  }, [cronHealth.data.health, cronHealth.data.lastAttemptAt]);
  return (
    <AdminCronHealthContext.Provider value={cronHealth}>
      <div className="admin-shell">
        <aside className="admin-sidebar">
          <Logo />
          <nav>
            {adminLinks.map(([to, icon, label]) => (
              <NavLink key={to} to={to}>
                <Icon>{icon}</Icon>
                {label}
              </NavLink>
            ))}
          </nav>
        </aside>
        <section className="admin-workspace">
          <header className="admin-top">
            <h2>{title}</h2>
            <div>
              <Icon>search</Icon>
              <Icon>notifications</Icon>
              <span className="admin-avatar">
                <Icon>person</Icon>
              </span>
            </div>
          </header>
          <main className="admin-main">
            {!warningDismissed && (
              <AdminCronHealthWarning
                status={cronHealth.data.health}
                onDismiss={() => setWarningDismissed(true)}
              />
            )}
            {children}
          </main>
        </section>
      </div>
    </AdminCronHealthContext.Provider>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    AVAILABLE: "Đang bán",
    OUT_OF_STOCK: "Hết hàng",
    HIDDEN: "Đã ẩn",
    SUBMITTED: "Mới",
    CONTACTED: "Đã liên hệ",
    CONFIRMED: "Đã xác nhận",
    COMPLETED: "Hoàn thành",
    CANCELLED: "Đã hủy",
    READY_TO_SEND: "Chờ khách gửi",
    WAITING_SELLER_CONFIRM: "Chờ shop xác nhận",
    SENT: "Đã gửi",
    FAILED: "Gửi lỗi",
    NOT_APPLICABLE: "Không áp dụng",
    PENDING: "Chờ xác nhận",
    SENDING: "Đang gửi",
    CREATED: "Chờ xác nhận",
    IDENTIFIED: "Đã nhận diện",
    EXPIRED: "Hết hạn",
    ACTIVE: "Đang hoạt động",
    REVOKED: "Đã khóa",
    MESSENGER: "Messenger",
    LEGACY: "Kênh cũ",
    SHARE: "Chia sẻ thủ công",
    SHARE_READY: "Đã tạo giỏ chia sẻ",
    PUBLISHED: "Đang hiển thị",
    DRAFT: "Bản nháp",
    INACTIVE: "Đã tắt",
    ARCHIVED: "Đã archive",
  };
  return (
    <span className={`status status-${status.toLowerCase()}`}>
      {map[status] ?? status}
    </span>
  );
}

export function cartDetails(
  items: CartLine[],
  products: Product[],
) {
  type TrackedVariantDemand = {
    variantId: string;
    quantity: number;
    availableQuantity: number;
  };
  const totalDemandByVariant = new Map<string, number>();
  const availableByVariant = new Map<string, number>();
  const rowDemands: TrackedVariantDemand[][] = [];

  const rows = items.flatMap((line) => {
    if (line.lineType === "COMBO") {
      const combo =
        products.find(
          (product) =>
            product.id === line.comboProductId && product.productType === "COMBO",
        ) ?? products.find((product) => product.id === line.comboProductId);
      if (combo?.comboConfig) {
        const configValid = validateComboConfig(combo.comboConfig).ok;
        const versionMatches =
          (line.comboVersion === undefined ||
            line.comboVersion === combo.comboConfig.configVersion) &&
          (line.comboSelection?.configVersion === undefined ||
            line.comboSelection.configVersion === combo.comboConfig.configVersion);
        const selectionValidation = validateComboSelection(
          combo.comboConfig,
          line.comboSelection,
        );
        const groupItemById = new Map(
          combo.comboConfig.groups.flatMap((group) =>
            group.items.map((item) => [item.id, item] as const),
          ),
        );
        let componentUnavailable = false;
        const perComboVariantDemand = new Map<string, number>();
        const trackedAvailableByVariant = new Map<string, number>();
        for (const component of selectionValidation.components) {
          const groupItem = groupItemById.get(component.groupItemId);
          if (
            !groupItem ||
            (groupItem.availability !== undefined &&
              groupItem.availability !== "AVAILABLE") ||
            (groupItem.productStatus !== undefined &&
              groupItem.productStatus !== "AVAILABLE")
          ) {
            componentUnavailable = true;
          }
          perComboVariantDemand.set(
            component.variantId,
            (perComboVariantDemand.get(component.variantId) ?? 0) +
              component.quantity,
          );
          if (
            groupItem?.availableQuantity !== null &&
            groupItem?.availableQuantity !== undefined
          ) {
            const existingAvail = trackedAvailableByVariant.get(
              component.variantId,
            );
            trackedAvailableByVariant.set(
              component.variantId,
              existingAvail === undefined
                ? groupItem.availableQuantity
                : Math.min(existingAvail, groupItem.availableQuantity),
            );
          }
        }
        let maxComboQty: number | null = null;
        for (const [componentVariantId, availableQty] of trackedAvailableByVariant) {
          const perComboQty = perComboVariantDemand.get(componentVariantId) ?? 0;
          if (perComboQty <= 0) continue;
          const possible = Math.floor(availableQty / perComboQty);
          maxComboQty =
            maxComboQty === null ? possible : Math.min(maxComboQty, possible);
        }
        const comboUnavailable =
          (combo.status !== undefined && combo.status !== "AVAILABLE") ||
          !configValid ||
          !versionMatches ||
          !selectionValidation.ok ||
          componentUnavailable ||
          (maxComboQty !== null && maxComboQty < 1);
        const livePriceVnd = selectionValidation.ok
          ? calculateComboSalePrice(
              combo.basePriceVnd ?? 0,
              selectionValidation.priceAdjustment,
            )
          : (line.priceVnd ?? combo.basePriceVnd ?? 0);
        const insufficientStock =
          !comboUnavailable && maxComboQty !== null && line.quantity > maxComboQty;
        const variant: Variant = {
          id: line.variantId,
          name: line.variantName ?? "Combo",
          sku: line.sku ?? "",
          priceVnd: livePriceVnd,
          availability: comboUnavailable
            ? combo.status === "OUT_OF_STOCK"
              ? "OUT_OF_STOCK"
              : "HIDDEN"
            : "AVAILABLE",
        };
        const demands: TrackedVariantDemand[] = [];
        if (!comboUnavailable) {
          for (const [componentVariantId, availableQty] of trackedAvailableByVariant) {
            const perComboQty = perComboVariantDemand.get(componentVariantId) ?? 0;
            const totalQty = perComboQty * line.quantity;
            if (totalQty > 0) {
              demands.push({
                variantId: componentVariantId,
                quantity: totalQty,
                availableQuantity: availableQty,
              });
              totalDemandByVariant.set(
                componentVariantId,
                (totalDemandByVariant.get(componentVariantId) ?? 0) + totalQty,
              );
              const prevAvail = availableByVariant.get(componentVariantId);
              availableByVariant.set(
                componentVariantId,
                prevAvail === undefined
                  ? availableQty
                  : Math.min(prevAvail, availableQty),
              );
            }
          }
        }
        rowDemands.push(demands);
        return [
          {
            product: combo,
            variant,
            ...line,
            unavailable: comboUnavailable,
            insufficientStock,
            maxAvailableQuantity: maxComboQty,
            lineTotal: variant.priceVnd * line.quantity,
          },
        ];
      }
      const variant: Variant = {
        id: line.variantId,
        name: line.variantName ?? "Combo",
        sku: line.sku ?? "",
        priceVnd: line.priceVnd ?? combo?.basePriceVnd ?? 0,
        availability: combo?.status === "OUT_OF_STOCK" ? "OUT_OF_STOCK" : "HIDDEN",
      };
      const product: Product = combo ?? {
        id: line.comboProductId ?? line.productId ?? `removed-${line.variantId}`,
        slug: "",
        name: line.productName ?? "Combo không còn tồn tại",
        brand: "",
        shortDescription: "",
        description: "",
        image: line.imageUrl ?? PRODUCT_IMAGE_PLACEHOLDER,
        category: "",
        age: "",
        tags: [],
        variants: [],
        productType: "COMBO",
        basePriceVnd: line.priceVnd ?? 0,
      };
      rowDemands.push([]);
      return [
        {
          product,
          variant,
          ...line,
          unavailable: true,
          insufficientStock: false,
          maxAvailableQuantity: null as number | null,
          lineTotal: variant.priceVnd * line.quantity,
        },
      ];
    }
    const found = findVariantInProducts(products, line.variantId);
    if (found) {
      const productUnavailable =
        found.product.status !== undefined &&
        found.product.status !== "AVAILABLE";
      const unavailable = productUnavailable || !isVariantPurchasable(found.variant);
      const availableQty = getVariantAvailableQuantity(found.variant);
      const insufficientStock =
        !unavailable && availableQty !== null && line.quantity > availableQty;
      const demands: TrackedVariantDemand[] = [];
      if (!unavailable && availableQty !== null) {
        demands.push({
          variantId: found.variant.id,
          quantity: line.quantity,
          availableQuantity: availableQty,
        });
        totalDemandByVariant.set(
          found.variant.id,
          (totalDemandByVariant.get(found.variant.id) ?? 0) + line.quantity,
        );
        const prevAvail = availableByVariant.get(found.variant.id);
        availableByVariant.set(
          found.variant.id,
          prevAvail === undefined
            ? availableQty
            : Math.min(prevAvail, availableQty),
        );
      }
      rowDemands.push(demands);
      return [
        {
          ...found,
          ...line,
          unavailable,
          insufficientStock,
          maxAvailableQuantity: availableQty,
          lineTotal: found.variant.priceVnd * line.quantity,
        },
      ];
    }
    const variant = {
      id: line.variantId,
      name: line.variantName ?? "Phân loại không còn tồn tại",
      sku: line.sku ?? "",
      priceVnd: line.priceVnd ?? 0,
      availability: "HIDDEN" as const,
    };
    const product: Product = {
      id: line.productId ?? `removed-${line.variantId}`,
      slug: "",
      name: line.productName ?? "Sản phẩm không còn tồn tại",
      brand: "",
      shortDescription: "",
      description: "",
      image: PRODUCT_IMAGE_PLACEHOLDER,
      category: "",
      age: "",
      tags: [],
      variants: [variant],
    };
    rowDemands.push([]);
    return [
      {
        product,
        variant,
        ...line,
        unavailable: true,
        insufficientStock: false,
        maxAvailableQuantity: null as number | null,
        lineTotal: variant.priceVnd * line.quantity,
      },
    ];
  });

  return rows.map((row, index) => {
    const exceedsAggregateStock = rowDemands[index]?.some((demand) => {
      const total = totalDemandByVariant.get(demand.variantId) ?? 0;
      const available = availableByVariant.get(demand.variantId) ?? demand.availableQuantity;
      return total > available;
    });
    return exceedsAggregateStock && !row.unavailable
      ? { ...row, insufficientStock: true }
      : row;
  });
}
