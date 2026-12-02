-- Bổ sung composite index tối ưu lọc, sắp xếp và hydrate danh sách sản phẩm Storefront & Admin.
CREATE INDEX IF NOT EXISTS idx_products_status_sort_name
  ON products(status, sort_order, name, id);

CREATE INDEX IF NOT EXISTS idx_products_created_at
  ON products(created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_product_variants_lookup
  ON product_variants(product_id, availability, archived_at, sort_order, price_vnd);

CREATE INDEX IF NOT EXISTS idx_product_images_product_sort
  ON product_images(product_id, sort_order, created_at);

CREATE INDEX IF NOT EXISTS idx_product_tags_tag_product
  ON product_tags(tag_id, product_id);
