-- Kho của app quét mã (thay Google Sheet "TonKho"): mỗi dòng = một date của một sản phẩm, như một dòng sheet cũ.
-- Sản phẩm app nhận diện theo mã vạch (không có thì theo tên) và loại lốc / lẻ → unit_key.
CREATE TABLE stock_lots (
  id TEXT PRIMARY KEY,
  barcode TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  hsd TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL CHECK (qty >= 0),
  price_vnd INTEGER NOT NULL DEFAULT 0 CHECK (price_vnd BETWEEN 0 AND 10000000),
  le INTEGER NOT NULL DEFAULT 0 CHECK (le IN (0, 1)),
  unit_key TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_stock_lots_unit_hsd ON stock_lots(unit_key, hsd);

-- Sản phẩm app (theo loại) đã ghép với một phân loại trên web: tồn kho của phân loại = tổng các date còn hạn.
CREATE TABLE stock_links (
  unit_key TEXT PRIMARY KEY,
  variant_id TEXT NOT NULL UNIQUE REFERENCES product_variants(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

-- Khoá lạc quan cho mọi lệnh ghi kho (thay LockService của Apps Script).
CREATE TABLE stock_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL DEFAULT 0
);

INSERT INTO stock_meta (id, version) VALUES (1, 0);

-- Không bao giờ có dòng: lệnh ghi chèn 0 vào đây khi version đã đổi để huỷ cả batch.
CREATE TABLE stock_write_guard (
  x INTEGER CONSTRAINT stock_version_conflict CHECK (x = 1)
);
