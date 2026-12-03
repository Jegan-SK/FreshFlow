# FreshFlow — Review 1 implementation brief

## 1. Product goal

Build a demonstrable perishable-inventory web application for a small grocery shop/café/canteen. The first release must reliably manage products, received batches, expiry, usage with FEFO/FIFO, waste, and current inventory. The database ledger is the record of stock history; the backend applies inventory rules; the frontend presents workflows.

## 2. Review 1 scope

**Build now:**
- Product catalogue (basic create/list/detail/edit as safe).
- Goods receiving into distinct physical batches; supplier and invoice details optional.
- Expiry status and inventory display.
- Usage with backend FEFO/FIFO allocation and a preview/confirmation flow.
- Manual waste recording against batches, including known cost snapshots.
- Inventory summary, expiry list/alerts and basic movement history.
- Persistent records in PostgreSQL; refresh must not lose data.

**Defer to Milestone 2:** advanced backdating, shortfall creation/resolution, adjustment workflows, partial reversals, manual expiry overrides, full audit/permission UI, advanced reconciliation UI. Do not remove existing DB protections. Do not build complex new PL/pgSQL race-condition triggers for these deferred cases during Review 1.

**Out of scope:** CV/OCR, deep learning, AI/RAG, POS, RFID, scales, IoT/hardware, multi-branch procurement.

## 3. Current local project state (confirmed by user)

- Windows project path: `C:\Users\acer\PBL\freshflow` (Windows path casing is not significant).
- Backend folder: `backend/`.
- Node.js `v24.15.0`; npm `11.12.1`.
- Installed packages: `express`, `pg`, `dotenv`, `cors`.
- Existing backend files: `backend/server.js`, `backend/db.js`, `backend/.env`, `backend/.gitignore`, `backend/routes/products.js`.
- Express server starts on port `5000`.
- PostgreSQL server is PostgreSQL 19 on localhost port `5432`.
- Database name: `freshflow_db`.
- Express-to-PostgreSQL connection test succeeded.
- Product GET and POST endpoints were exercised; a Tomatoes product was created successfully.
- Existing product row: `68da2e0a-38c6-4882-a044-e244a9f4bdc6`.
- Demo business: `FreshFlow Demo Store`; business ID `f05c5653-873d-4a3d-bd3d-7b931c7a97ca`.
- Product: Tomatoes, category Vegetables, base unit `kg`, expiry tracking enabled, default shelf life 5 days, warning 2 days.
- `.env` contains credentials and must never be read into logs, copied into source control, or displayed. The `.gitignore` excludes `.env` and `node_modules/`.
- React frontend has not been confirmed as created yet. Inspect project files before assuming it exists.
- A valid demo `users` + `business_members` owner record has **not yet been confirmed**. Stock transaction creator fields reference business membership; inspect and arrange a demo actor without storing a plaintext password before implementing receipt/usage/waste writes.

## 4. Live PostgreSQL schema facts

The user confirmed a successful initial migration and provided pgAdmin metadata. The live database has **16 base tables**:

`businesses`, `users`, `business_members`, `storage_locations`, `measurement_units`, `products`, `product_unit_conversions`, `goods_receipts`, `goods_receipt_items`, `batches`, `stock_movements`, `movement_allocations`, `shortfalls`, `shortfall_resolutions`, `batch_balances`, `audit_logs`.

It also has two views:
- `v_batch_inventory`
- `v_batch_ledger_reconciliation`

Important actual field names and behaviour:
- `stock_movements.base_quantity` is the requested quantity in product base units (not `requested_base_quantity`). It also has `input_quantity`, `input_unit_code`, `conversion_factor_snapshot`, `transaction_date`, `transaction_at`, `event_time_precision`, `source`, `review_status`, `idempotency_key`, `created_by_user_id`.
- `goods_receipt_items` stores draft receipt lines: `goods_receipt_id`, `line_number`, `product_id`, `input_quantity`, `input_unit_code`, `conversion_factor_snapshot`, `base_quantity`, expiry/cost fields, `created_movement_id`, `created_batch_id`.
- `goods_receipts.status` is `draft`, `confirmed` or `cancelled`. Receipt idempotency key and creator are required.
- `batches` link to their origin movement; `origin_type` values include `purchase`, `opening`, `found`. Date expiry stores `expiry_date`; the batch trigger derives end-of-local-day `expires_at` for date precision.
- `movement_allocations.quantity_delta` is signed: positive adds physical stock; negative deducts it. `allocation_method` supports receipt/opening/found/fefo/fifo/manual_override/adjustment/reversal/reconciliation.
- `batch_balances.on_hand_quantity` is a cache. Reconcile it against the signed allocation ledger; do not treat it as the ultimate source of truth.
- `v_batch_inventory` derives available/expired/status values. Unknown-expiry stock is not automatically available. Date expiry remains eligible through end of local expiry date in business timezone.
- `v_batch_ledger_reconciliation` compares cached quantity with sum of allocation deltas.
- Product base units in current schema are constrained to `kg`, `litre`, `piece`; input units are in `measurement_units`.
- `measurement_units` is already seeded with `kg`, `litre`, `piece`, `g`, `ml`, `bag`, `bottle`, `box`, `carton`, `crate`, `packet`, `sack`.
- Business timezone defaults to `Asia/Kolkata`, currency `INR`.

## 5. Post-Draft 1.2 SQL fixes already applied and verified

Do not rerun these changes:
1. Removed the old case-sensitive `users_email_unique` constraint and verified unique expression index `users_email_lower_idx` on `LOWER(email)`.
2. Removed the full unique constraint `product_unit_conversions_business_id_product_id_input_unit__key` and verified partial unique index `product_unit_conversions_active_unique_idx` on `(business_id, product_id, input_unit_code) WHERE is_active = TRUE`.

Before these changes, duplicate checks for lower-cased emails and duplicate active conversions returned zero rows. The second attempt of the SQL script failed because the indexes already existed; the user ran `ROLLBACK`, then verified both indexes. Database is not to be reset.

## 6. Quantity, conversion and time rules

- Use `NUMERIC(12,3)`-compatible quantities and `NUMERIC(10,4)`-compatible conversion factors.
- PostgreSQL `NUMERIC` values arrive from node-postgres as strings by default. Use `decimal.js` (or an equivalent decimal library) for calculations. Do not add numeric strings together or use binary floating-point for authoritative inventory/cost calculations.
- Validate input unit precision using `measurement_units.decimal_places`; validate base unit precision against the product's base unit.
- Conversion factors are product-specific. Save the conversion factor snapshot on each receipt/movement so later conversion edits never change historical quantities.
- Current DB supports `event_time_precision` values `exact` and `date_only` (not `approximate` in the current constraints).
- Existing triggers normalize date-only receipt/opening/found events to local start of day, and date-only usage/waste events to local end of day. Treat these as DB-internal ordering conventions only. If precision is `date_only`, React must display `transaction_date` or `received_date` only; never show the derived timestamp as the actual event time.
- Date expiry: UI captures `expiry_date`; batch trigger derives end-of-day `expires_at`. `datetime` uses exact `expires_at`. `unknown` excludes stock from automatic FEFO; `not_tracked` uses FIFO.
- Zero-day default shelf life and expiry warning are accepted as valid values in the provided DB checks/review direction.

## 7. Receipt confirmation transaction contract — critical

The live `goods_receipts` confirmation trigger validates that every receipt item already has a movement and batch; that the movement is a `receipt` linked to the same receipt; that the batch originates from that movement; and that a matching positive allocation and `batch_balances` row exist with the receipt-line quantity. Therefore, in one transaction:

1. Begin transaction; validate/idempotently identify the draft receipt and product lines.
2. Acquire basic row locks for the affected products in deterministic product-ID order if needed for the write transaction.
3. Create/retain the receipt header and draft `goods_receipt_items` while parent status is `draft`.
4. For each line, insert `stock_movements` first (`movement_type='receipt'`, `goods_receipt_id` set, `base_quantity` equal to line `base_quantity`, correct input/conversion snapshots, transaction date/time precision, source/manual, review_status/confirmed, actor and required fields).
5. Insert its `batches` row referencing that movement (`origin_type='purchase'`, product/business match, expiry/cost/location values). The batch trigger checks the origin movement and normalizes expiry.
6. Insert a positive `movement_allocations` row for the exact same base quantity, linked to the movement and batch (`allocation_method='receipt'`).
7. Insert the corresponding `batch_balances` row with the exact initial quantity.
8. Update the matching `goods_receipt_items.created_movement_id` and `.created_batch_id` while the receipt is still draft.
9. Update `goods_receipts` last: `status='confirmed'`, `confirmed_by_user_id`, `confirmed_at`.
10. Commit. On any failure, rollback the entire receipt confirmation.

Do not set the header to confirmed before the item links, movement, batch, allocation and balance exist. The receipt-line mutation trigger blocks item writes after the header is closed.

## 8. Usage / FEFO and waste requirements

- FEFO for expiry-tracked products: allocate eligible batches with earliest expiry first; tie-break with earlier receipt/creation order. Exclude expired and unknown-expiry batches from automatic allocation.
- FIFO for `tracks_expiry=false`: oldest batch/receipt first.
- Provide a preview if the UI supports it, but recompute allocation on the backend at confirmation. The backend is authoritative.
- Usage and waste movements store a positive requested `base_quantity`; each affected `movement_allocations.quantity_delta` is negative.
- In a PostgreSQL transaction: validate product/unit/quantity, select eligible batches, ensure sufficient eligible quantity, insert movement, insert per-batch allocations, update each `batch_balances` row, commit.
- For Review 1, reject insufficient stock with a clear message. Do not silently deduct a partial amount, allow negative stock or introduce a virtual deficit batch. Advanced shortfall UI/resolution can wait for Milestone 2.
- Waste must include a reason and one or more batch allocations. Store unit-cost and cost-amount snapshots when known. Clearly distinguish priced from unpriced waste; do not claim priced cost represents all waste if some costs are unknown.
- No updates/deletes to confirmed stock movements or allocation quantity fields; existing triggers enforce ledger immutability. Correct through new supported movements only.

## 9. Proposed endpoint families

Use clear REST routes; exact route names may be selected by the agent and documented:
- Products: list, create, read/update as necessary for demo.
- Receipts: create draft/header + line items, confirm receipt, list/detail receipts.
- Inventory/batches: current inventory using `v_batch_inventory`; batch detail/history.
- Usage: preview FEFO/FIFO allocation; confirm usage.
- Waste: preview/record waste.
- Dashboard/reports: inventory totals, expiry status, movement history and waste totals/known-vs-unknown cost.

Keep SQL parameterized. Use a modular Express structure (routes/controllers/services/repositories where appropriate), but do not overbuild layers or replace the existing working Product API without cause. Centralize DB transaction handling and error responses.

## 10. Review 1 acceptance scenario

Use realistic data and prove through API responses and PostgreSQL queries:
1. Create Tomatoes product (already exists; do not create a duplicate unless using a new test product).
2. Receive Batch A and Batch B for Tomatoes with different expiry dates, such as 20 kg expiring earlier and 15 kg expiring later.
3. Confirm the receipt; verify one receipt header, line items, receipt movements, batches, positive allocations and matching batch balances.
4. Record 12 kg usage; verify FEFO deducts from the earlier-expiring eligible batch first.
5. Record waste against a selected batch with a reason; verify negative allocation and cost snapshot if cost is known.
6. Refresh/restart the server and verify records persist.
7. Query `v_batch_inventory` to verify on-hand, available, expired and expiry status.
8. Query `v_batch_ledger_reconciliation`; every batch difference should be zero.

Definition of done: a user can create a product, receive separate batches, view expiry, record FEFO/FIFO usage, record waste, see updated inventory and refresh without losing data. Every displayed quantity is traceable to a batch allocation or explicitly labelled exception.

## 11. Agent safety and reporting rules

- Inspect existing files and actual database columns/constraints/triggers before coding. Do not assume names from a document where live schema differs.
- Never reset, truncate, drop or recreate `freshflow_db` or its tables.
- Never display, log, commit or copy `.env` contents. Never put secrets in Markdown, screenshots or source files.
- Do not rerun the two already-applied index corrections.
- Do not invent successful test results. Report each API and SQL workflow actually executed, with request and result.
- If a required field/membership/user is missing, explain it and propose a minimal seed/migration; do not bypass database foreign keys.
- Before changing schema, show the exact proposed migration and reason. Keep migrations versioned.
- Keep Review 1 focused. Report files changed, endpoints built, DB operations performed, tests run, results, and remaining gaps.
