import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const rootSource = readFileSync("app/root.tsx", "utf8");
const publicPagesSource = readFileSync("app/components/public-pages.tsx", "utf8");
const polishCss = readFileSync("app/storefront-nurture-polish.css", "utf8");

describe("storefront nurture pure-design polish & 3-step bar contract", () => {
  it("root.tsx imports storefront-nurture-polish.css after combo.css", () => {
    const comboIndex = rootSource.indexOf('import "./combo.css"');
    const polishIndex = rootSource.indexOf('import "./storefront-nurture-polish.css"');
    expect(comboIndex).toBeGreaterThan(-1);
    expect(polishIndex).toBeGreaterThan(comboIndex);
  });

  it("CartProgressBar là UI-only, không có link/button và hiển thị đúng step ở CartPage & CartShareGuidePage", () => {
    const fnStart = publicPagesSource.indexOf("function CartProgressBar(");
    const fnEnd = publicPagesSource.indexOf("export function CartPage(");
    const fnBody = publicPagesSource.slice(fnStart, fnEnd);

    expect(fnStart).toBeGreaterThan(-1);
    expect(fnBody).toContain('aria-label="Tiến trình đặt hàng"');
    expect(fnBody).not.toContain("<a");
    expect(fnBody).not.toContain("<Link");
    expect(fnBody).not.toContain("<button");
    expect(fnBody).not.toContain("onClick");

    const cartStart = publicPagesSource.indexOf("export function CartPage(");
    const cartEnd = publicPagesSource.indexOf("function CartSummary(");
    const cartBody = publicPagesSource.slice(cartStart, cartEnd);
    expect(cartBody).toContain("{lines.length > 0 && <CartProgressBar currentStep={2} />}");

    const guideStart = publicPagesSource.indexOf("export function CartShareGuidePage(");
    const guideEnd = publicPagesSource.indexOf("function GuideActions(");
    const guideBody = publicPagesSource.slice(guideStart, guideEnd);
    expect(guideBody).toContain("<CartProgressBar currentStep={3} />");
  });

  it("storefront-nurture-polish.css không đụng admin hay phá contract media/hero", () => {
    expect(polishCss).not.toContain(".admin-shell");
    expect(polishCss).not.toContain(".storefront-product-media");
    expect(polishCss).not.toMatch(/\.hero\s*\{/);
  });

  it("inline-cart-quantity dùng CSS Grid căn đều hai đầu và giữa trên toàn chiều rộng card", () => {
    const qtyBlock = polishCss.slice(
      polishCss.indexOf(".inline-cart-quantity {"),
      polishCss.indexOf(".inline-cart-quantity strong"),
    );
    expect(qtyBlock).toContain("display: grid;");
    expect(qtyBlock).toMatch(/grid-template-columns:\s*\d+px\s+1fr\s+\d+px;/);
    expect(qtyBlock).not.toContain("inline-flex");
  });
});
