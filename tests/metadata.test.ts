import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { RouterContextProvider } from "react-router";
import { loader as rootLoader } from "../app/root";
import { meta as homeMeta } from "../app/routes/home";
import { meta as siteMeta } from "../app/routes/site";
import {
  loader as cartShareLoader,
  meta as cartShareMeta,
} from "../app/routes/cart-share";
import { ssrCatalogContext, type SsrCatalogContext } from "../app/lib/ssr-context";
import { STORE_BRAND } from "../shared/branding";

describe("public social share metadata", () => {
  it("giữ title, Open Graph và Twitter title đồng nhất với branding chung", () => {
    expect(homeMeta()).toEqual([
      { title: STORE_BRAND },
      { property: "og:title", content: STORE_BRAND },
      { name: "twitter:title", content: STORE_BRAND },
      { name: "description", content: "Đồ ăn dặm hữu cơ, an toàn và đa dạng cho bé." },
    ]);
    expect(
      siteMeta({ location: { pathname: "/" } } as Parameters<typeof siteMeta>[0]),
    ).toEqual([
      { title: STORE_BRAND },
      { property: "og:title", content: STORE_BRAND },
      { name: "twitter:title", content: STORE_BRAND },
      { name: "description", content: "Đồ ăn dặm hữu cơ, an toàn và đa dạng cho bé." },
    ]);
  });

  it("không đổi metadata đặc thù của product và CMS", () => {
    expect(siteMeta({ location: { pathname: "/product/demo" } } as Parameters<typeof siteMeta>[0])).toEqual([
      { title: "Sản phẩm ăn dặm hữu cơ | Đồ ăn dặm UK 🍼Trà Phương🍼" },
      { name: "description", content: "Khám phá sản phẩm ăn dặm hữu cơ an toàn cho bé." },
    ]);
    expect(siteMeta({ location: { pathname: "/shipping-policy" } } as Parameters<typeof siteMeta>[0])).toEqual([
      { title: "Chính sách vận chuyển | Đồ ăn dặm UK 🍼Trà Phương🍼" },
      { name: "description", content: "Chính sách vận chuyển" },
    ]);
  });

  it("xuất og:image và twitter:image theo ảnh đại diện người bán trên /c/:token", () => {
    const avatarUrl = "https://images.metraphuong.com/products/2026-08-28/avatar.jpg";
    expect(
      cartShareMeta({
        location: { pathname: "/c/test-share-token" },
        loaderData: {
          sharePreview: {
            displayName: "Shop Trà Phương",
            sellerAvatarUrl: avatarUrl,
          },
        },
      } as Parameters<typeof cartShareMeta>[0]),
    ).toEqual([
      { title: "Giỏ hàng Shop Trà Phương" },
      { property: "og:title", content: "Giỏ hàng Shop Trà Phương" },
      { name: "twitter:title", content: "Giỏ hàng Shop Trà Phương" },
      { property: "og:type", content: "website" },
      { property: "og:image", content: avatarUrl },
      { property: "og:image:secure_url", content: avatarUrl },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:image", content: avatarUrl },
      { name: "robots", content: "noindex,nofollow,noarchive" },
      { name: "referrer", content: "no-referrer" },
    ]);

    expect(
      cartShareMeta({
        location: { pathname: "/c/test-share-token" },
        loaderData: {
          sharePreview: {
            displayName: "",
            sellerAvatarUrl: null,
          },
        },
      } as Parameters<typeof cartShareMeta>[0]),
    ).toEqual([
      { title: `Giỏ hàng ${STORE_BRAND}` },
      { property: "og:title", content: `Giỏ hàng ${STORE_BRAND}` },
      { name: "twitter:title", content: `Giỏ hàng ${STORE_BRAND}` },
      { property: "og:type", content: "website" },
      { name: "robots", content: "noindex,nofollow,noarchive" },
      { name: "referrer", content: "no-referrer" },
    ]);
  });

  it("cartShareLoader nạp sharePreview từ ssrCatalogContext", async () => {
    const loadCartShareMeta = vi.fn(async () => ({
      displayName: "Shop Trà Phương",
      sellerAvatarUrl: "https://images.metraphuong.com/products/2026-08-28/avatar.jpg",
    }));
    const context = new RouterContextProvider();
    context.set(ssrCatalogContext, {
      gateVerified: true,
      loadCartShareMeta,
    } as unknown as SsrCatalogContext);

    const shareResult = await cartShareLoader({
      request: new Request("https://metraphuong.com/c/abc123"),
      context,
      params: { token: "abc123" },
    } as Parameters<typeof cartShareLoader>[0]);
    expect(loadCartShareMeta).toHaveBeenCalledTimes(1);
    expect(shareResult).toEqual({
      sharePreview: {
        displayName: "Shop Trà Phương",
        sellerAvatarUrl: "https://images.metraphuong.com/products/2026-08-28/avatar.jpg",
      },
    });
  });

  it("rootLoader trả brandLogoUrl từ ảnh đại diện người bán và fallback về favicon/logo mặc định", async () => {
    const loadStoreSettings = vi.fn(async () => ({
      displayName: "Shop Trà Phương",
      contactEmail: "hello@example.com",
      contactPhone: "0900000000",
    }));
    const loadSellerAvatarUrl = vi.fn(
      async () => "https://images.metraphuong.com/products/2026-08-28/avatar.jpg",
    );
    const context = new RouterContextProvider();
    context.set(ssrCatalogContext, {
      gateVerified: true,
      loadStoreSettings,
      loadSellerAvatarUrl,
    } as unknown as SsrCatalogContext);

    const result = await rootLoader({
      request: new Request("https://metraphuong.com/"),
      context,
      params: {},
    } as Parameters<typeof rootLoader>[0]);
    expect(loadStoreSettings).toHaveBeenCalledTimes(1);
    expect(loadSellerAvatarUrl).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      storeSettings: {
        displayName: "Shop Trà Phương",
        contactEmail: "hello@example.com",
        contactPhone: "0900000000",
      },
      brandLogoUrl: "https://images.metraphuong.com/products/2026-08-28/avatar.jpg",
    });

    const rootSource = readFileSync("app/root.tsx", "utf8");
    const uiSource = readFileSync("app/components/ui.tsx", "utf8");
    const publicPagesSource = readFileSync("app/components/public-pages.tsx", "utf8");
    expect(rootSource).toContain("href={brandLogoUrl}");
    expect(rootSource).toContain('href="/favicon.ico"');
    expect(uiSource).toContain('brandLogoUrl || "/images/logo.png"');
    expect(publicPagesSource).toContain('brandLogoUrl || "/images/logo.png"');
  });
});
