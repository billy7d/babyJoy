import { createContext } from "react-router";
import type { ApiProduct, CatalogBootstrapPayload } from "./catalog-context";
import type { Category } from "./catalog";
import type { PaginationMeta } from "../../shared/pagination";

export type SsrStoreSettings = {
  displayName: string;
  contactEmail: string;
  contactPhone: string;
};

export type SsrCartShareMeta = {
  displayName: string;
  sellerAvatarUrl: string | null;
};

export type SsrCuratedResult = {
  supported: boolean;
  bestSellers: ApiProduct[];
  mustTry: ApiProduct[];
};

export type SsrProductListing = {
  data: ApiProduct[];
  pagination: PaginationMeta;
};

export type SsrCatalogContext = {
  gateVerified: boolean;
  loadStoreSettings: () => Promise<SsrStoreSettings | null>;
  loadSellerAvatarUrl: () => Promise<string | null>;
  loadCartShareMeta: () => Promise<SsrCartShareMeta>;
  loadHome: () => Promise<{
    bootstrap: CatalogBootstrapPayload;
    curated: SsrCuratedResult;
    fallbackFeaturedProducts: ApiProduct[];
  }>;
  loadCatalogOnly: () => Promise<{
    bootstrap: CatalogBootstrapPayload;
  }>;
  loadProductList: (
    targetUrl: URL,
    forcedCategory?: string,
  ) => Promise<{
    bootstrap: CatalogBootstrapPayload;
    listing: SsrProductListing | null;
  }>;
  loadProductDetail: (slug: string) => Promise<{
    bootstrap: CatalogBootstrapPayload;
    product: ApiProduct | null;
    notFound: boolean;
  }>;
  loadAdminProducts: (targetUrl: URL) => Promise<{
    categories: Array<Category & { isActive?: number | boolean }>;
    listing: SsrProductListing | null;
  } | null>;
};

export const ssrCatalogContext = createContext<SsrCatalogContext | null>(null);
