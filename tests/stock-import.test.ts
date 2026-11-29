import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import * as importer from "../scripts/import-stock-from-sheet.mjs";
import { normBarcode, normStockText, stockUnitKey } from "../workers/stock";

const databases: DatabaseSync[] = [];
afterEach(() => {
  while (databases.length) databases.pop()?.close();
});

function database() {
  const db = new DatabaseSync(":memory:");
  readdirSync("migrations")
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort()
    .forEach((name) => db.exec(readFileSync(`migrations/${name}`, "utf8")));
  databases.push(db);
  const now = new Date().toISOString();
  db.prepare(
    "INSERT INTO products (id, name, slug, status, featured, sort_order, created_at, updated_at) VALUES ('p1', 'Bánh Ella', 'banh-ella', 'AVAILABLE', 0, 1, ?, ?)",
  ).run(now, now);
  const variant = db.prepare(
    `INSERT INTO product_variants (id, product_id, name, sku, price_vnd, availability, track_inventory, stock_on_hand, reserved_quantity, sort_order, created_at, updated_at)
     VALUES (?, 'p1', ?, ?, ?, ?, 0, ?, 0, 0, ?, ?)`,
  );
  variant.run("v-a", "Dâu chuối", "SKU-A", 150000, "AVAILABLE", 9, now, now);
  variant.run("v-b", "Cà rốt", "SKU-B", 135000, "AVAILABLE", 2, now, now);
  variant.run("v-stop", "Chuối 6M", "SKU-S", 90000, "OUT_OF_STOCK", 0, now, now);
  return db;
}

const TODAY = "2026-11-29";
const snapshotRows = [
  ["aaaaaaa1", "5060107330214", "Ella dâu chuối", "2027-03-15", 3, 140000, 0],
  ["aaaaaaa2", "5060107330214", "Ella dâu chuối", "2026-11-28", 4, 140000, 0],
  ["aaaaaaa3", "5060107330214", "Ella dâu chuối", "2027-03-15", 6, 40000, 1],
  ["aaaaaaa4", "012345678905", "Ella cà rốt", "2027-01-31", 2, 0, 0],
  ["aaaaaaa5", "", "Combo 3 sữa chua", "", 1, 99000, 0],
  ["aaaaaaa6", "5055555555555", "Chỉ có trên app", "2027-05-01", 0, 50000, 0],
];
const matches = {
  app: [
    { bc: "5060107330214", name: "Ella dâu chuối", le: 0, fate: "match", v: "v-a", d: { action: "match", v: "v-a", qty: "app" } },
    { bc: "012345678905", name: "Ella cà rốt", le: 0, fate: "match", v: "v-b", d: { action: "match", v: "v-b" } },
    { bc: "5060107330214", name: "Ella dâu chuối", le: 1, fate: "dbOnly" },
    { bc: "", name: "Combo 3 sữa chua", le: 0, fate: "newWeb" },
    { bc: "5055555555555", name: "Chỉ có trên app", le: 0, fate: "dbOnly" },
  ],
  web: [
    { v: "v-stop", p: "Organix", vn: "6M Chuối", fate: "stop" },
    { v: "v-x", p: "Web", vn: "Chỉ trên web", fate: "keepWeb" },
  ],
};

function run(db: DatabaseSync, statements: string[]) {
  db.exec("BEGIN");
  try {
    for (const s of statements) if (!s.startsWith("--")) db.exec(s);
    db.exec("COMMIT");
  } catch (caught) {
    db.exec("ROLLBACK");
    throw caught;
  }
}

describe("script chuyển kho từ sheet sang D1", () => {
  it("khoá sản phẩm giống hệt workers/stock.ts", () => {
    for (const input of ["012345678905", " 5060 1073 30214 ", "", "abc"])
      expect(importer.normBarcode(input)).toBe(normBarcode(input));
    for (const input of ["  Bánh  gạo CHUỐI ", "Ella's"]) expect(importer.normStockText(input)).toBe(normStockText(input));
    for (const [b, n, le] of [["012345678905", "x", false], ["", " Bánh  Gạo ", true]] as const)
      expect(importer.stockUnitKey(b, n, le)).toBe(stockUnitKey(b, n, le));
  });

  it("nhập date, ghép phân loại, tồn kho web = date còn hạn, giá theo lựa chọn, ngừng bán → ẩn", () => {
    const db = database();
    const result = importer.buildImportStatements({ snapshotRows, matches, today: TODAY, now: "2026-11-29T10:00:00.000Z" });
    expect(result.problems).toBeUndefined();
    expect(result.summary).toMatchObject({ lots: 6, units: 5, linked: 2, unlinked: 3, pricesFromWeb: ["Ella cà rốt"], skipped: [] });
    run(db, result.statements!);

    expect(db.prepare("SELECT id, unit_key AS k, qty, price_vnd AS price, le FROM stock_lots ORDER BY sort_order").all()).toEqual([
      { id: "aaaaaaa1", k: "b:5060107330214", qty: 3, price: 140000, le: 0 },
      { id: "aaaaaaa2", k: "b:5060107330214", qty: 4, price: 140000, le: 0 },
      { id: "aaaaaaa3", k: "b:5060107330214|le", qty: 6, price: 40000, le: 1 },
      { id: "aaaaaaa4", k: "b:0012345678905", qty: 2, price: 135000, le: 0 },
      { id: "aaaaaaa5", k: "n:combo 3 sữa chua", qty: 1, price: 99000, le: 0 },
      { id: "aaaaaaa6", k: "b:5055555555555", qty: 0, price: 50000, le: 0 },
    ]);
    expect(db.prepare("SELECT unit_key AS k, variant_id AS v FROM stock_links ORDER BY v").all()).toEqual([
      { k: "b:5060107330214", v: "v-a" },
      { k: "b:0012345678905", v: "v-b" },
    ]);
    const variants = db
      .prepare("SELECT id, stock_on_hand AS stock, track_inventory AS track, price_vnd AS price, availability AS av FROM product_variants ORDER BY id")
      .all();
    expect(variants).toEqual([
      { id: "v-a", stock: 3, track: 1, price: 140000, av: "AVAILABLE" },
      { id: "v-b", stock: 2, track: 1, price: 135000, av: "AVAILABLE" },
      { id: "v-stop", stock: 0, track: 0, price: 90000, av: "HIDDEN" },
    ]);
    expect(
      db.prepare("SELECT variant_id AS v, quantity_delta AS d, stock_before AS b, stock_after AS a FROM inventory_movements ORDER BY v").all(),
    ).toEqual([{ v: "v-a", d: -6, b: 9, a: 3 }]);
    expect(db.prepare("SELECT version FROM stock_meta").get()).toEqual({ version: 1 });

    expect(() => run(db, result.statements!)).toThrow(/stock_version_conflict/);
    expect(db.prepare("SELECT COUNT(*) AS n FROM stock_lots").get()).toEqual({ n: 6 });
  });

  it("dữ liệu chưa an toàn → không tạo SQL", () => {
    const dupId = importer.buildImportStatements({
      snapshotRows: [snapshotRows[0], snapshotRows[0]],
      matches: { app: [], web: [] },
      today: TODAY,
      now: "x",
    });
    expect(dupId.problems).toEqual(["ID trùng: aaaaaaa1"]);
    const webQty = importer.buildImportStatements({
      snapshotRows,
      matches: { app: [{ ...matches.app[0], d: { qty: "web" } }], web: [] },
      today: TODAY,
      now: "x",
    });
    expect(webQty.problems?.[0]).toContain("số lượng theo web");
    const twice = importer.buildImportStatements({
      snapshotRows,
      matches: { app: [matches.app[0], { ...matches.app[1], v: "v-a" }], web: [] },
      today: TODAY,
      now: "x",
    });
    expect(twice.problems?.[0]).toContain("ghép hai lần");
    const bad = importer.buildImportStatements({
      snapshotRows: [["b1", "1", "A", "31/01/2027", 1.5, "x", 0]],
      matches: { app: [], web: [] },
      today: TODAY,
      now: "x",
    });
    expect(bad.problems).toHaveLength(2);
  });
});
