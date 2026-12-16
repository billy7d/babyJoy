import { index, type RouteConfig, route } from "@react-router/dev/routes";

export default [
  index("routes/home.tsx"),
  route("shop", "routes/shop.tsx"),
  route("search", "routes/search.tsx"),
  route("categories", "routes/categories.tsx"),
  route("category/:slug", "routes/category.tsx"),
  route("product/:slug", "routes/product.tsx"),
  route("admin/products", "routes/admin-products.tsx"),
  route("c/:token", "routes/cart-share.tsx"),
  route("*", "routes/site.tsx"),
] satisfies RouteConfig;
