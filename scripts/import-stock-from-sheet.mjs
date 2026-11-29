// Chuyển kho app quét mã từ Google Sheet "TonKho" sang D1 (bảng stock_lots / stock_links của migration 0027).
//
// Chạy một lần lúc chuyển:
//   node scripts/import-stock-from-sheet.mjs --snapshot <snapshot.json> --matches <ket_qua_cuoi.json> --out <import.sql>
//   wrangler d1 execute babyjoy-db --env production --remote --file <import.sql>
//
// snapshot.json  = kết quả `GET ?action=snapshot` của Apps Script cũ: {rows: [[id, barcode, name, hsd, qty, price, le]]}
// ket_qua_cuoi.json = kết quả ghép đã duyệt: app[] {bc, name, le, fate: match|newWeb|dbOnly, v?, d?}, web[] {v, fate}
// Dữ liệu shop nằm ngoài repo; script chỉ đọc file và ghi ra file SQL, không gọi mạng.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Giống workers/stock.ts (tests/stock-import.test.ts kiểm tra hai bên cho cùng kết quả).
export function normStockText(s) {
  return String(s ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}
export function normBarcode(s) {
  const b = String(s ?? "").replace(/\s+/g, "");
  return /^\d{12}$/.test(b) ? `0${b}` : b;
}
export function stockUnitKey(barcode, name, le) {
  const b = normBarcode(barcode);
  return (b ? `b:${b}` : `n:${normStockText(name)}`) + (le ? "|le" : "");
}

const sql = (v) => (v == null ? "NULL" : typeof v === "number" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Trả {statements, summary}. Báo lỗi (không tạo SQL) khi dữ liệu không an toàn để nhập:
 * ID trùng / thiếu, date sai, số lượng / giá sai, một phân loại web được ghép hai lần, hoặc có lựa chọn "số lượng theo web".
 */
export function buildImportStatements({ snapshotRows, matches, today, now }) {
  const problems = [];
  const ids = new Set();
  const lots = snapshotRows.map((r, i) => {
    const [id, barcode, name, hsd, qty, price, le] = r;
    const row = {
      id: String(id ?? "").trim(),
      barcode: String(barcode ?? "").trim(),
      name: String(name ?? "").trim(),
      hsd: String(hsd ?? ""),
      qty: Number(qty),
      price: Number(price) || 0,
      le: Number(le) === 1 ? 1 : 0,
      sort: i + 1,
    };
    row.unitKey = stockUnitKey(row.barcode, row.name, row.le === 1);
    if (!row.id) problems.push(`Dòng ${i + 1} không có ID`);
    else if (ids.has(row.id)) problems.push(`ID trùng: ${row.id}`);
    ids.add(row.id);
    if (!row.barcode && !row.name) problems.push(`Dòng ${i + 1} không có mã lẫn tên`);
    if (row.hsd && !ISO_DATE.test(row.hsd)) problems.push(`Date sai ở ${row.id}: ${row.hsd}`);
    if (!Number.isInteger(row.qty) || row.qty < 0) problems.push(`Số lượng sai ở ${row.id}: ${qty}`);
    if (!Number.isInteger(row.price) || row.price < 0 || row.price > 10_000_000) problems.push(`Giá sai ở ${row.id}: ${price}`);
    return row;
  });

  const unitsInSheet = new Set(lots.map((l) => l.unitKey));
  const links = [];
  const claimed = new Map();
  const skipped = [];
  for (const a of matches.app ?? []) {
    if (a.fate !== "match") continue;
    const unitKey = stockUnitKey(a.bc, a.name, Number(a.le) === 1);
    if (!a.v) problems.push(`Thiếu phân loại web cho ${a.name}`);
    if (claimed.has(a.v)) problems.push(`Phân loại web ${a.v} được ghép hai lần (${claimed.get(a.v)} / ${a.name})`);
    claimed.set(a.v, a.name);
    if (a.d?.qty === "web") problems.push(`${a.name}: chọn số lượng theo web — cần nhập tay date cho sản phẩm này`);
    if (!unitsInSheet.has(unitKey)) {
      skipped.push(a.name); // đã xoá hết date khỏi sheet sau lúc duyệt: không còn gì để ghép
      continue;
    }
    const appPrice = lots.find((l) => l.unitKey === unitKey && l.price > 0)?.price ?? 0;
    const priceFrom = a.d?.price ?? (appPrice > 0 ? "app" : "web");
    links.push({ unitKey, variantId: a.v, name: a.name, priceFrom, appPrice });
  }
  const linkedKeys = new Set(links.map((l) => l.unitKey));
  if (linkedKeys.size !== links.length) problems.push("Một sản phẩm app được ghép với hai phân loại web");
  if (problems.length) return { problems };

  const statements = [
    "-- Chỉ chạy được trên kho trống (chạy lại sẽ bị huỷ ngay ở câu đầu).",
    "INSERT INTO stock_write_guard (x) SELECT 0 WHERE EXISTS (SELECT 1 FROM stock_lots) OR EXISTS (SELECT 1 FROM stock_links)",
  ];
  for (const l of lots)
    statements.push(
      `INSERT INTO stock_lots (id, barcode, name, hsd, qty, price_vnd, le, unit_key, sort_order, created_at, updated_at) VALUES (${[
        l.id, l.barcode, l.name, l.hsd, l.qty, l.price, l.le, l.unitKey, l.sort, now, now,
      ].map(sql).join(", ")})`,
    );
  for (const link of links) {
    statements.push(
      `INSERT INTO stock_links (unit_key, variant_id, created_at) VALUES (${sql(link.unitKey)}, ${sql(link.variantId)}, ${sql(now)})`,
    );
    if (link.priceFrom === "app" && link.appPrice > 0)
      statements.push(
        `UPDATE product_variants SET price_vnd = ${link.appPrice}, updated_at = ${sql(now)} WHERE id = ${sql(link.variantId)} AND price_vnd != ${link.appPrice}`,
      );
    else
      statements.push(
        `UPDATE stock_lots SET price_vnd = (SELECT price_vnd FROM product_variants WHERE id = ${sql(link.variantId)}) WHERE unit_key = ${sql(link.unitKey)}`,
      );
  }
  const sellableOf = (variant) => `(SELECT COALESCE(SUM(l.qty), 0) FROM stock_lots l JOIN stock_links k ON k.unit_key = l.unit_key
     WHERE k.variant_id = ${variant} AND (l.hsd = '' OR l.hsd >= ${sql(today)}))`;
  const sellable = sellableOf("v.id");
  statements.push(
    `INSERT INTO inventory_movements (id, variant_id, variant_name_snapshot, sku_snapshot, movement_type, quantity_delta, stock_before, stock_after, note, created_at)
     SELECT lower(hex(randomblob(16))), v.id, v.name, v.sku,
       CASE WHEN ${sellable} > v.stock_on_hand THEN 'RESTOCK' ELSE 'MANUAL_ADJUSTMENT' END,
       ${sellable} - v.stock_on_hand, v.stock_on_hand, ${sellable},
       'Chuyển kho từ Google Sheet sang app kho.', ${sql(now)}
     FROM product_variants v
     WHERE v.id IN (SELECT variant_id FROM stock_links) AND v.stock_on_hand != ${sellable}`,
    `UPDATE product_variants SET stock_on_hand = ${sellableOf("product_variants.id")}, track_inventory = 1, updated_at = ${sql(now)}
     WHERE id IN (SELECT variant_id FROM stock_links)`,
  );
  const stopped = (matches.web ?? []).filter((w) => w.fate === "stop");
  for (const w of stopped)
    statements.push(
      `UPDATE product_variants SET availability = 'HIDDEN', updated_at = ${sql(now)} WHERE id = ${sql(w.v)}`,
    );
  statements.push(`UPDATE stock_meta SET version = version + 1 WHERE id = 1`);

  const unlinked = new Set([...unitsInSheet].filter((k) => !linkedKeys.has(k)));
  return {
    statements,
    summary: {
      lots: lots.length,
      units: unitsInSheet.size,
      linked: links.length,
      unlinked: unlinked.size,
      pricesFromWeb: links.filter((l) => l.priceFrom !== "app" || !l.appPrice).map((l) => l.name),
      stopped: stopped.map((w) => `${w.p} — ${w.vn}`),
      skipped,
    },
  };
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const snapshotPath = arg("snapshot");
  const matchesPath = arg("matches");
  const out = arg("out");
  if (!snapshotPath || !matchesPath || !out) {
    console.error("Dùng: node scripts/import-stock-from-sheet.mjs --snapshot <json> --matches <json> --out <sql>");
    process.exit(2);
  }
  const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8"));
  if (snapshot.ok !== true || !Array.isArray(snapshot.rows)) throw new Error("snapshot.json không phải kết quả snapshot của Apps Script");
  const now = new Date();
  const today = arg("today") ?? new Date(now.getTime() + 7 * 3600_000).toISOString().slice(0, 10);
  const result = buildImportStatements({
    snapshotRows: snapshot.rows,
    matches: JSON.parse(readFileSync(matchesPath, "utf8")),
    today,
    now: now.toISOString(),
  });
  if (result.problems) {
    console.error("Không tạo SQL vì dữ liệu chưa an toàn:\n- " + result.problems.join("\n- "));
    process.exit(1);
  }
  writeFileSync(out, result.statements.map((s) => (s.startsWith("--") ? s : `${s};`)).join("\n") + "\n");
  console.log(JSON.stringify({ ...result.summary, today, out }, null, 1));
}
