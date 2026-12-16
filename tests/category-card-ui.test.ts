import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const appStyles = readFileSync("app/app.css", "utf8");
const publicPagesSource = readFileSync("app/components/public-pages.tsx", "utf8");

describe("category card CTA & icon alignment contract", () => {
  it("không dùng selector .category-overview span làm lệch icon mũi tên", () => {
    expect(appStyles).not.toMatch(/\.category-overview\s+span\s*\{/);
  });

  it("CategoriesPage render card body, CTA và class arrow riêng", () => {
    expect(publicPagesSource).toContain('className="category-card-body"');
    expect(publicPagesSource).toContain('className="category-card-cta"');
    expect(publicPagesSource).toContain('className="category-card-arrow"');
  });

  it("CSS căn thẳng hàng CTA và reset padding cho icon mũi tên", () => {
    expect(appStyles).toMatch(
      /\.category-card-cta\{[^}]*margin-top:auto;[^}]*display:inline-flex;align-items:center;/,
    );
    expect(appStyles).toMatch(
      /\.category-card-cta>\.material-symbols-outlined,\.category-card-arrow\{padding:0;/,
    );
  });
});
