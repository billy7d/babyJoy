import { lazy, Suspense, useEffect, useState } from "react";
import { redirect, useLocation, useParams } from "react-router";
import type { Route } from "./+types/site";
import { CartProvider } from "../lib/cart";
import { CatalogProvider } from "../lib/catalog-context";
import { AccessRequiredPage } from "../components/access-required";
import { CartPage, CartShareGuidePage, CategoriesPage, HomePage, ProductDetailPage, ProductListPage, PublicCartSharePage, SuccessPage } from "../components/public-pages";
import {
  contentPageLabel,
  isContentPageSlug,
} from "../../shared/content-pages";
import { DEFAULT_STORE_SETTINGS } from "../../shared/store-settings";
import { STORE_BRAND } from "../../shared/branding";

const AdminCartRequestDetailPage = lazy(() =>
  import("../components/admin-pages").then((m) => ({ default: m.AdminCartRequestDetailPage })),
);
const AdminCartRequestsPage = lazy(() =>
  import("../components/admin-pages").then((m) => ({ default: m.AdminCartRequestsPage })),
);
const AdminProductsPage = lazy(() =>
  import("../components/admin-pages").then((m) => ({ default: m.AdminProductsPage })),
);
const AdminSettingsPage = lazy(() =>
  import("../components/admin-pages").then((m) => ({ default: m.AdminSettingsPage })),
);
const AdminTaxonomyPage = lazy(() =>
  import("../components/admin-pages").then((m) => ({ default: m.AdminTaxonomyPage })),
);
const ProductEditorPage = lazy(() =>
  import("../components/admin-pages").then((m) => ({ default: m.ProductEditorPage })),
);
const ComboEditorPage = lazy(() =>
  import("../components/combo-admin-pages").then((m) => ({ default: m.ComboEditorPage })),
);
const AdminAccessLinksPage = lazy(() =>
  import("../components/admin-access-links").then((m) => ({ default: m.AdminAccessLinksPage })),
);
const AdminPromotionsPage = lazy(() =>
  import("../components/promotion-pages").then((m) => ({ default: m.AdminPromotionsPage })),
);
const PromotionEditorPage = lazy(() =>
  import("../components/promotion-pages").then((m) => ({ default: m.PromotionEditorPage })),
);
const AdminContentPageEditorPage = lazy(() =>
  import("../components/content-pages").then((m) => ({ default: m.AdminContentPageEditorPage })),
);
const AdminContentPagesPage = lazy(() =>
  import("../components/content-pages").then((m) => ({ default: m.AdminContentPagesPage })),
);
const PublicContentPage = lazy(() =>
  import("../components/content-pages").then((m) => ({ default: m.PublicContentPage })),
);

const DEFAULT_DISPLAY_NAME = DEFAULT_STORE_SETTINGS.displayName;

export function loader({ request }: Route.LoaderArgs) {
  return new URL(request.url).pathname === "/admin"
    ? redirect("/admin/products")
    : null;
}

export function meta({ location }: Route.MetaArgs) {
  const path = location.pathname;
  if (path.startsWith("/product/")) return [{ title: `Sản phẩm ăn dặm hữu cơ | ${DEFAULT_DISPLAY_NAME}` }, { name: "description", content: "Khám phá sản phẩm ăn dặm hữu cơ an toàn cho bé." }];
  if (path.startsWith("/admin")) return [{ title: `Quản trị ${DEFAULT_DISPLAY_NAME}` }, { name: "robots", content: "noindex,nofollow" }];
  if (path.startsWith("/c/")) return [{ title: `Giỏ hàng ${DEFAULT_DISPLAY_NAME}` }, { name: "robots", content: "noindex,nofollow,noarchive" }, { name: "referrer", content: "no-referrer" }];
  const contentPageSlug = path.slice(1);
  if (isContentPageSlug(contentPageSlug))
    return [
      { title: `${contentPageLabel(contentPageSlug)} | ${DEFAULT_DISPLAY_NAME}` },
      { name: "description", content: contentPageLabel(contentPageSlug) },
    ];
  return [
    { title: STORE_BRAND },
    { property: "og:title", content: STORE_BRAND },
    { name: "twitter:title", content: STORE_BRAND },
    { name: "description", content: "Đồ ăn dặm hữu cơ, an toàn và đa dạng cho bé." },
  ];
}

function RoutedContent() {
  const { pathname } = useLocation();
  const params = useParams();
  if (pathname === "/") return <HomePage />;
  if (pathname === "/access-required") return <AccessRequiredPage />;
  const contentPageSlug = pathname.slice(1);
  if (pathname === "/shop") return <ProductListPage />;
  if (pathname === "/search") return <ProductListPage searchMode />;
  if (pathname === "/categories") return <CategoriesPage />;
  if (pathname.startsWith("/category/")) return <ProductListPage categorySlug={params["*"]?.split("/")[1]} />;
  if (pathname.startsWith("/product/")) return <ProductDetailPage />;
  if (pathname === "/cart") return <CartPage />;
  if (/^\/c\/[^/]+$/.test(pathname)) return <PublicCartSharePage />;
  if (pathname.startsWith("/cart/guide/")) return <CartShareGuidePage />;
  if (pathname.startsWith("/cart/success/")) return <SuccessPage />;

  let lazyContent: React.ReactNode = <PublicNotFound />;
  if (isContentPageSlug(contentPageSlug))
    lazyContent = <PublicContentPage slug={contentPageSlug} />;
  else if (pathname === "/admin/content-pages")
    lazyContent = <AdminContentPagesPage />;
  else if (/^\/admin\/content-pages\/[^/]+\/edit$/.test(pathname))
    lazyContent = <AdminContentPageEditorPage />;
  else if (pathname === "/admin/products")
    lazyContent = <AdminProductsPage />;
  else if (pathname === "/admin/products/new" || /^\/admin\/products\/[^/]+\/edit$/.test(pathname))
    lazyContent = <ProductEditorPage />;
  else if (pathname === "/admin/combos/new" || /^\/admin\/combos\/[^/]+\/edit$/.test(pathname))
    lazyContent = <ComboEditorPage />;
  else if (pathname === "/admin/promotions")
    lazyContent = <AdminPromotionsPage />;
  else if (pathname === "/admin/promotions/new" || /^\/admin\/promotions\/[^/]+\/edit$/.test(pathname))
    lazyContent = <PromotionEditorPage />;
  else if (pathname === "/admin/categories")
    lazyContent = <AdminTaxonomyPage type="categories" />;
  else if (pathname === "/admin/tags")
    lazyContent = <AdminTaxonomyPage type="tags" />;
  else if (pathname === "/admin/cart-requests")
    lazyContent = <AdminCartRequestsPage />;
  else if (/^\/admin\/cart-requests\/[^/]+$/.test(pathname))
    lazyContent = <AdminCartRequestDetailPage />;
  else if (pathname === "/admin/access-links")
    lazyContent = <AdminAccessLinksPage />;
  else if (pathname === "/admin/settings")
    lazyContent = <AdminSettingsPage />;
  else
    return <PublicNotFound />;

  return (
    <Suspense fallback={<div style={{ padding: "2rem", textAlign: "center" }}>Đang tải trang…</div>}>
      {lazyContent}
    </Suspense>
  );
}

function PublicNotFound() {
  return <main className="not-found"><h1>Không tìm thấy trang</h1><a href="/">Về trang chủ</a></main>;
}

function ProtectedStorefrontApp() {
  const { pathname } = useLocation();
  const [allowed, setAllowed] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const response = await fetch("/api/storefront/session", {
          headers: { accept: "application/json" },
        });
        if (!cancelled && !response.ok)
          setAllowed(false);
      } catch {
        // The server-side route gate remains authoritative during a transient
        // client check failure.
      }
    };
    void check();
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [pathname]);

  if (!allowed) return <AccessRequiredPage />;
  return <CatalogProvider><CartProvider><RoutedContent /></CartProvider></CatalogProvider>;
}

export default function SiteRoute() {
  const pathname = useLocation().pathname;
  const noCatalogProvider =
    pathname.startsWith("/admin") ||
    pathname === "/access-required" ||
    /^\/c\/[^/]+$/.test(pathname);
  if (noCatalogProvider) return <RoutedContent />;
  return <ProtectedStorefrontApp />;
}
