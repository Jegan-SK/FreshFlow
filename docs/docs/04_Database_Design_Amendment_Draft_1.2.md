**FRESHTRACK / v1**

Database Design  
Amendment

**Draft 1.2**

A reconciliation of the Draft 1.1 logical design with the PostgreSQL implementation inspected in pgAdmin.

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>REVIEW STATUS — NOT APPROVED</strong></p>
<p>This is an amendment proposal, not a replacement for the complete Draft 1.1 design. It records observed implementation differences, recommended decisions and corrective work. No corrective SQL is included or applied in this document.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

| **Document item**       | **Value**                                                                                 |
|-------------------------|-------------------------------------------------------------------------------------------|
| Project                 | FreshTrack v1 — perishable inventory management                                           |
| Database name inspected | freshflow_db                                                                              |
| Database platform       | PostgreSQL 19; inspected through pgAdmin 4                                                |
| Baseline design         | FreshTrack Database Design — Draft 1.1                                                    |
| Amendment               | Database Design Amendment — Draft 1.2                                                     |
| Inspection basis        | Table/column, constraint, index, function, trigger and view outputs supplied from pgAdmin |
| Prepared                | 2 December 2026                                                                           |

## Purpose

Draft 1.1 described a 15-table logical model and was explicitly marked as not yet approved. The PostgreSQL migration has now executed successfully, and the inspected database contains 16 base tables, two views, FreshTrack-specific functions and triggers. This amendment explains where the implementation follows the design, where it intentionally extends it, and what must be corrected or formally accepted before the database is treated as the project baseline.

Important limitation: this review is based on the SQL metadata and function/view definitions pasted from the user's pgAdmin session. The assistant did not connect directly to the local database, execute tests, or independently inspect the original migration file.

# 1. Implementation snapshot

The inspected schema is a substantial working foundation. Its existence and successful migration are confirmed by the user. Successful execution does not, by itself, demonstrate that business workflows, concurrency behaviour or data integrity have passed runtime tests.

| **Object type**     | **Observed count** | **Notes**                                                                                      |
|---------------------|--------------------|------------------------------------------------------------------------------------------------|
| Base tables         | 16                 | The 15 Draft 1.1 entities are represented, plus goods_receipt_items.                           |
| Views               | 2                  | v_batch_inventory and v_batch_ledger_reconciliation.                                           |
| FreshTrack routines | 17                 | 16 trigger functions plus ft_reconcile_batch_cost.                                             |
| FreshTrack triggers | Multiple           | Attached to products, batches, receipts, receipt items, movements, allocations and audit_logs. |

## 1.1 Base tables found

audit_logs; batch_balances; batches; business_members; businesses; goods_receipt_items; goods_receipts; measurement_units; movement_allocations; product_unit_conversions; products; shortfall_resolutions; shortfalls; stock_movements; storage_locations; users.

## 1.2 Additional receipt-line table

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>RECOMMENDATION — RETAIN goods_receipt_items</strong></p>
<p>This is a useful intentional addition. goods_receipts represents the supplier delivery header; goods_receipt_items represents each product line within that delivery. The line table stores input quantity/unit, conversion snapshot, base quantity, expiry/cost details and links to the movement and batch created when the receipt is confirmed.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

The table should be documented as an amendment to the Draft 1.1 ERD and table count. The new documented model therefore has 16 base tables, not 15.

## 1.3 Core principles retained

- The movement-allocation ledger remains the quantity source of truth; batch_balances is a cached balance that must be updated transactionally and reconciled against the ledger.

- A shortfall remains separate from a physical batch; no virtual negative-stock batch is introduced.

- Draft goods receipts and their lines are separated from the confirmed stock ledger. Confirmation must commit all associated inventory records atomically.

- Movement rows and quantity-bearing allocation fields are protected against ordinary edits; corrections should use new movements or reversals.

# 2. Structural and column amendments

The following differences are visible from the supplied information_schema.columns output compared with the Draft 1.1 table definitions. “Accept and document” means the implementation can be retained if the decision is approved; “correct or decide” means a design choice or schema change remains open.

| **Entity**               | **Observed difference**                                                                                                                                                                                                                                   | **Proposed treatment**                                                                                                                                                                                   |
|--------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| measurement_units        | Actual: code, dimension, decimal_places (0–3), is_active. Draft: unit_code, unit_family, decimal_places (0–6), is_base_unit_allowed, is_active.                                                                                                           | Accept renamed fields and 0–3 precision for v1 if only kg/litre/piece are base units. Document the reduced unit catalogue and base-unit rule. Decide whether is_base_unit_allowed is still needed.       |
| storage_locations        | Actual schema has no description field. Unique (business_id, name) is case-sensitive and also covers inactive rows. Draft includes description and case-insensitive uniqueness for active names.                                                          | Decide whether description is needed for the demo. Prefer case-insensitive uniqueness for active names if inactive locations may be retained and renamed/reused.                                         |
| products                 | Actual category is NOT NULL with default Uncategorized; Draft allowed NULL. Base-unit CHECK permits kg, litre, piece. Shelf-life and warning checks permit 0.                                                                                             | Accept category default if desired. Decide whether 0-day shelf life and 0 warning days are meaningful. If not, enforce \> 0 for values that are present.                                                 |
| product_unit_conversions | Actual column is conversion_factor NUMERIC(10,4), plus updated_at; Draft uses conversion_factor_to_base NUMERIC(18,8) and created_by_user_id.                                                                                                             | Accept NUMERIC(10,4) as the post-review precision decision. Decide whether to add creator attribution. Correct uniqueness to allow inactive historical versions; see Section 4.                          |
| goods_receipts           | Actual received_at is NOT NULL; event_time_precision permits exact/date_only. Draft allows received_at NULL for date_only and includes approximate.                                                                                                       | Document the normalized boundary timestamp approach, or change to preserve NULL for date_only. V1 currently supports exact/date_only, not approximate.                                                   |
| goods_receipt_items      | Additional table with line_number, input/base quantity snapshots, expiry/cost fields, created_movement_id and created_batch_id.                                                                                                                           | Retain and add to ERD/table catalogue. Confirm fields are populated only inside the atomic confirmation transaction.                                                                                     |
| batches                  | Actual has no record_status. Date-based expiry stores expiry_date and trigger-derived expires_at. Cost uses NUMERIC(14,4).                                                                                                                                | No record_status is needed if draft state exists only on receipt header/items and batches are created within the confirmation transaction. Document the derived end-of-local-day expires_at convention.  |
| stock_movements          | Actual uses base_quantity NUMERIC(12,3); transaction_at NOT NULL; precision exact/date_only; no same_day_order, confidence_score or override_reason. Idempotency is nullable for receipt-linked movements and required for standalone movements by CHECK. | Document names/precision/idempotency. Decide whether to add same_day_order for ambiguous date-only events. Keep approximate unsupported in v1 unless implemented end-to-end.                             |
| movement_allocations     | Actual lacks cost_source_goods_receipt_id and created_by_user_id. Cost precisions differ from Draft 1.1.                                                                                                                                                  | Decide whether to add source receipt traceability. Actor may be inferred through stock_movements.created_by_user_id, but explicit creator attribution should be documented if retained as a requirement. |
| shortfalls               | Actual lacks created_by_user_id, closed_at and closed_by_user_id.                                                                                                                                                                                         | Decide whether to add explicit creator/closure attribution or use the linked movement and append-only resolution records as the audit source.                                                            |
| shortfall_resolutions    | Actual lacks related_movement_id.                                                                                                                                                                                                                         | Consider adding it to link the resolution to the actual receipt/adjustment movement, rather than relying only on its allocation reference.                                                               |
| batch_balances           | Actual has NUMERIC(12,3) quantity and timestamps but no version column.                                                                                                                                                                                   | Accept no version column if row locks and product-level transaction locks are the agreed concurrency strategy. Otherwise add an explicit version mechanism.                                              |
| audit_logs               | Actual actor_user_id is nullable; Draft specifies NOT NULL.                                                                                                                                                                                               | Decide whether system-generated events may have no human actor. If yes, document nullable actor and ensure system/service identity is recorded in another way.                                           |
| users                    | Actual unique index is on email as stored; Draft requires case-insensitive uniqueness.                                                                                                                                                                    | Change to a unique lower(email) index after checking existing duplicates, as described in Section 4.                                                                                                     |

# 3. Quantity, cost and event-time policy

## 3.1 Numeric precision

| **Data category**      | **Observed implementation**                                                        | **Proposed Draft 1.2 policy**                                                                                                                                           |
|------------------------|------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Base quantities        | NUMERIC(12,3) for movement, receipt-item, allocation and batch balance quantities. | Accept. All stock arithmetic must use PostgreSQL NUMERIC or decimal arithmetic in Node.js; do not use binary JavaScript floating-point arithmetic for inventory totals. |
| Conversion factors     | NUMERIC(10,4).                                                                     | Accept for v1, provided the supported packaging factors are representable to four decimal places and input is validated before storage.                                 |
| Batch unit cost        | NUMERIC(14,4).                                                                     | Accept for v1; document as a change from Draft 1.1.                                                                                                                     |
| Allocation unit cost   | NUMERIC(14,4); amount snapshot NUMERIC(14,2).                                      | Accept if currency is INR and amount is rounded to paise at the allocation valuation boundary. Keep quantity deltas immutable during cost reconciliation.               |
| Unit display precision | measurement_units.decimal_places constrained to 0–3.                               | Accept for v1. Frontend formatting should follow the selected unit’s decimal_places field.                                                                              |

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>IMPLEMENTATION REQUIREMENT</strong></p>
<p>The PostgreSQL node driver commonly returns NUMERIC values as strings. The backend must preserve decimal values using a decimal library or another exact representation. Parse/format only at the API boundary; do not convert inventory values to JavaScript Number for calculations.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

## 3.2 Date-only receipt and movement events

The actual trigger functions implement deterministic timestamps for date-only records. These timestamps are ordering conventions, not user-observed event times.

| **Record type**                    | **Actual normalization**                                                 | **Important limitation**                                                   |
|------------------------------------|--------------------------------------------------------------------------|----------------------------------------------------------------------------|
| Goods receipt                      | received_at is set to local midnight on received_date.                   | This is an ordering boundary, not the actual receipt time.                 |
| Receipt / opening / found movement | transaction_at is set to start of the business-local day.                | Stock is treated as entering at the start of that date.                    |
| Usage / waste movement             | transaction_at is set to the last microsecond of the business-local day. | Stock is treated as being consumed at the end of that date.                |
| Adjustment / reversal              | Date-only precision is rejected; an exact timestamp is required.         | This restriction should be exposed clearly in the API/UI.                  |
| Approximate time                   | Not accepted by the current CHECK constraints/functions.                 | Do not advertise support in v1 unless schema, backend and tests are added. |

Recommended policy: retain this deterministic convention for the first demo only if it is explicitly approved and clearly labelled as an inferred ordering convention. Do not display the normalized transaction_at as though the user supplied an exact time. For multiple date-only usage events on the same product and date, define a stable sequence or block confirmation when allocation/availability depends on the ambiguous order. Draft 1.1 proposed same_day_order for this purpose; Draft 1.2 should either add that mechanism or explicitly constrain the v1 workflow.

## 3.3 Expiry representation

The batch expiry trigger converts a date-only expiry into an expires_at timestamp corresponding to the final microsecond of that calendar date in the business timezone. The batches CHECK constraint requires expiry_date and derived expires_at for precision=date. This is consistent with the trigger and should be documented as the implementation policy; it is not a demonstrated constraint defect.

- goods_receipt_items retain expiry_date for date precision and leave expires_at NULL; batch creation derives the timestamp through the batch trigger.

- Exact datetime expiry uses expires_at and clears expiry_date.

- unknown and not_tracked clear both expiry values. Unknown-expiry tracked products have zero automatic available quantity in v_batch_inventory until verified/overridden through a controlled path.

- A date-based batch remains usable through the end of that local expiry date. Expiry classification is an inventory rule, not a food-safety guarantee.

# 4. Constraints and index amendments

## 4.1 Recommended corrections

| **Priority** | **Finding**                                                                                                         | **Proposed correction / decision**                                                                                                                                |
|--------------|---------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| High         | users_email_unique is UNIQUE(email), which is case-sensitive.                                                       | After checking for existing case-insensitive duplicates, replace with UNIQUE(lower(email)). Ensure login lookup normalizes consistently.                          |
| High         | product_unit_conversions has full UNIQUE(business_id, product_id, input_unit_code).                                 | Replace with a partial unique index restricted to is_active = true, after checking for duplicate active rows. This preserves inactive conversion history.         |
| High         | Reversal validation sums prior reversal quantities without locking the original allocation.                         | Lock the original allocation row before reading cumulative reversals and inserting a new reversal allocation, within one transaction.                             |
| High         | No shown safeguard prevents cumulative shortfall resolutions exceeding the outstanding quantity.                    | Add a controlled transaction routine/trigger that locks the shortfall row, recalculates remaining quantity and rejects excess resolution.                         |
| High         | Receipt-item guard reads parent receipt status without explicit parent-row serialization.                           | Make receipt confirmation and receipt-item mutation acquire the same parent receipt row lock; test concurrent insert/update versus confirmation.                  |
| Medium       | storage_locations uses case-sensitive UNIQUE(business_id, name) for active and inactive rows.                       | Decide whether to use a case-insensitive partial unique index for active locations; retain inactive location history.                                             |
| Medium       | SKU uniqueness uses raw sku, not lower(sku), whereas Draft 1.1 proposes lower(sku).                                 | Decide whether SKU should be case-insensitive. If yes, replace with a partial unique lower(sku) index after duplicate check.                                      |
| Medium       | goods_receipt_items_receipt_idx duplicates the leading columns of the unique (goods_receipt_id, line_number) index. | Remove the standalone index after confirming no query-plan reason requires it; the unique index already supports the same prefix lookup.                          |
| Review       | goods_receipts_invoice_idx is non-unique.                                                                           | Decide whether duplicate invoice references should be allowed. If not, define the business/supplier/invoice uniqueness rule before adding a partial unique index. |
| Review       | business_members permits owner/staff role values but does not enforce exactly one owner per business.               | Confirm whether exactly one owner is required. If so, enforce it with a reliable database/application rule and test owner transfer.                               |
| Review       | Products and business expiry warning/shelf-life checks allow zero.                                                  | Decide whether zero is meaningful (for example, warning only on expiry day). Keep or tighten CHECK rules accordingly.                                             |

## 4.2 Indexes that are already useful

- The business-scoped partial unique SKU and barcode indexes are present. Confirm SKU case policy separately.

- The batches index on (business_id, product_id, expires_at, created_at) can support expiry ordering because date-only batch expiry is normalized into expires_at. The actual FEFO query must still be tested and should use the correct receipt-event tie-breaker, not assume created_at is the event time.

- The movement allocation, stock movement, open shortfall, goods receipt status/date and audit lookup indexes provide useful starting coverage.

- v_batch_ledger_reconciliation provides a way to find cache/ledger differences, but does not automatically repair or alert on them.

## 4.3 Constraints confirmed by inspection

Composite foreign keys enforce important business/product relationships for products, receipts, stock movements, batches and allocations. Checks also enforce positive input quantities/conversion factors, non-negative cached balances, receipt state transitions, movement taxonomy, allocation sign for receipt/usage/waste, and allowed product/member statuses.

These constraints are a strong foundation, but they do not by themselves enforce the FEFO algorithm, full transaction atomicity, cumulative reversal limits under concurrency, or cumulative shortfall-resolution limits.

# 5. Function and trigger review

## 5.1 Protections already present

| **Area**                | **Observed mechanism**                                                                                               | **Assessment**                                                                                                            |
|-------------------------|----------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------------|
| Receipt lifecycle       | Closed receipts are guarded; receipt lines are editable only while parent is draft.                                  | Good state protection; add parent-row locking to close a concurrency race.                                                |
| Receipt confirmation    | Confirmation checks non-empty receipt, links to movement/batch, matching quantities, allocation and balance cache.   | Validation exists; the trigger does not create the records. Backend must do all writes in one transaction.                |
| Movement ledger         | Stock movement UPDATE/DELETE is rejected.                                                                            | Good append-only rule.                                                                                                    |
| Allocation ledger       | Quantity and batch/movement links are protected; delete rejected.                                                    | Good, but consider protecting id/created_at too. Cost fields must remain editable only through controlled reconciliation. |
| Audit log               | UPDATE/DELETE rejected.                                                                                              | Good append-only protection; actor_user_id nullability needs a policy decision.                                           |
| Product lifecycle       | Archiving is blocked while batch on-hand total is non-zero; discontinued product cannot receive new stock.           | Good starting rule.                                                                                                       |
| Base unit / expiry flag | Changing base unit or tracks_expiry is blocked after first batch.                                                    | Protects historical consistency.                                                                                          |
| Cost reconciliation     | Owner-only routine locks batch, updates batch cost and eligible waste allocation snapshots, and writes an audit row. | Useful controlled operation; add/confirm source receipt traceability if required.                                         |

## 5.2 Required concurrency and workflow safeguards

| **Risk**                         | **Why current code is insufficient**                                                                                                             | **Required behaviour**                                                                                                                                       |
|----------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Concurrent partial reversals     | Two transactions can read the same prior reversed total before either inserts its allocation.                                                    | SELECT ... FOR UPDATE the original allocation, recompute the remaining reversible quantity after the lock, then insert the reversal in the same transaction. |
| Shortfall over-resolution        | No supplied trigger/function checks the sum of resolutions against remaining quantity.                                                           | Lock shortfall row; calculate original_quantity minus prior resolutions; reject quantity above remaining; update status consistently.                        |
| Receipt/item race                | Child trigger reads parent status but does not visibly lock the goods_receipts row.                                                              | Both receipt confirmation and line mutation must serialize on the same parent row. Confirm with a two-session test.                                          |
| Batch cache consistency          | No shown trigger updates batch_balances when allocation rows are inserted.                                                                       | Backend movement service must update allocations and balances in one transaction; restrict direct ad hoc writes and run reconciliation.                      |
| Product conversion compatibility | Input precision is checked globally, but no function shown verifies that the selected product conversion is active and dimensionally compatible. | Backend validates product-specific conversion, active status and measurement dimension; snapshot factor/unit on the movement.                                |
| FEFO/FIFO allocation             | No supplied function implements FEFO allocation itself.                                                                                          | Backend computes a preview, then locks product inventory, recalculates on submit and persists signed allocations. Test ordering and expiry eligibility.      |

## 5.3 Receipt confirmation transaction contract

The receipt confirmation trigger expects every receipt item to have created_movement_id and created_batch_id and checks that the corresponding movement, batch, allocation and cached balance agree. It is a final validation gate, not an inventory-creation routine.

1.  Begin a database transaction and acquire the agreed product-level inventory locks in deterministic product-id order.

2.  For each receipt line, create the receipt movement, batch, positive allocation and initial batch balance; link the created movement and batch back to the receipt item.

3.  Update the parent receipt to confirmed with confirmer and timestamp; let the confirmation trigger validate the complete set.

4.  Commit only if every line and the parent confirmation succeed. Any error must roll back all changes.

# 6. View review

## 6.1 v_batch_inventory

The view joins batches, products, businesses and cached balances. It exposes on-hand, available and expired quantities; an expiry status; warning days; and effective storage location.

| **Behaviour**                                                                                 | **Assessment**                                                                   |
|-----------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------|
| Depleted batches take precedence when on-hand quantity is zero or below.                      | Good: depleted is distinct from expired.                                         |
| Non-expiry-tracked products treat positive on-hand as available and are labelled not_tracked. | Good, subject to batch trigger enforcing not_tracked.                            |
| Unknown-expiry tracked batches have zero automatic available quantity.                        | Conservative and sensible; a verified/owner override workflow remains necessary. |
| Date-based expiry uses derived expires_at; exact expiry uses the supplied instant.            | Consistent with the batch normalization trigger.                                 |
| Expiry status uses business timezone for today and warning-window classification.             | Good timezone handling.                                                          |
| Effective location prefers batch location, falling back to product default.                   | Correct fallback behaviour.                                                      |

## 6.2 v_batch_ledger_reconciliation

The view compares cached on_hand_quantity with the sum of signed movement_allocations.quantity_delta per batch. A zero difference indicates the cache matches the ledger for that batch; a non-zero difference identifies a discrepancy.

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>LIMITATION</strong></p>
<p>The view detects differences only when queried. It does not repair balances, schedule checks or notify the user. The backend/admin workflow must surface non-zero differences and reconcile them through a controlled process.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

## 6.3 Runtime tests still required

The SQL definitions look logically consistent at inspection level. The views have not yet been tested against seeded records across normal, unknown-expiry, expired, expires-today, depleted and non-expiry-tracked cases. Do not treat this static review as runtime verification.

# 7. Draft 1.2 proposed decisions for approval

The following recommendations should become the revised baseline only after review. The defaults below are proposed to keep the Review 1 build focused while protecting core inventory correctness.

| **Decision**             | **Recommended Draft 1.2 position**                                                                                                                                                                                                      | **Approval status**            |
|--------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|--------------------------------|
| Table count              | Retain goods_receipt_items. Update ERD and catalogue to 16 tables.                                                                                                                                                                      | Proposed                       |
| Quantity precision       | Use NUMERIC(12,3) quantities, NUMERIC(10,4) conversion factors and unit decimal_places 0–3.                                                                                                                                             | Proposed                       |
| Cost precision           | Document observed NUMERIC(14,4) unit cost and NUMERIC(14,2) amount snapshots.                                                                                                                                                           | Proposed                       |
| Receipt drafts           | Keep explicit draft status on goods_receipts; goods_receipt_items are editable only while their parent is draft. Create inventory records within the confirmation transaction; no draft stock movements/batches are visible outside it. | Proposed                       |
| Date-only time           | Keep current start/end-of-day ordering convention only as a labelled inferred convention, not actual event time. Add same-day sequencing or block materially ambiguous historical transactions.                                         | Needs explicit approval        |
| Precision scope          | V1 supports exact and date_only only. Approximate is deferred unless implemented end-to-end.                                                                                                                                            | Proposed                       |
| Date expiry              | For batch precision=date, store expiry_date and derive expires_at as end of that date in business timezone.                                                                                                                             | Proposed                       |
| Unknown expiry           | Tracked item with unknown expiry is excluded from automatic available quantity until verified/overridden through a controlled, reasoned action.                                                                                         | Proposed                       |
| Product conversions      | Allow one active conversion per business/product/input unit; retain inactive historical versions.                                                                                                                                       | Proposed                       |
| Email uniqueness         | Enforce case-insensitive uniqueness on lower(email).                                                                                                                                                                                    | Proposed                       |
| Shortfall/reversal rules | Enforce cumulative limits with locking in controlled database/backend transactions.                                                                                                                                                     | Required before workflow tests |
| Balance cache            | Backend maintains cache in same transaction as allocation ledger; reconciliation view detects drift.                                                                                                                                    | Required                       |
| Actor attribution        | Decide whether system-generated audit events may have NULL actor_user_id; otherwise require an identified system/user actor.                                                                                                            | Needs explicit approval        |
| Zero-day rules           | Decide whether expiry warning 0 and default shelf life 0 are valid values or should be rejected.                                                                                                                                        | Needs explicit approval        |
| Location/SKU case policy | Decide case-insensitive uniqueness and whether inactive names/SKUs may be reused.                                                                                                                                                       | Needs explicit approval        |

## 7.1 Review scope versus future scope

The Draft 1.1 milestone plan says the first demo should focus on products, basic receipt/confirmation, common unit conversion, date-based expiry, FEFO/FIFO, manual usage and waste, and known-cost capture. Advanced invoice reconciliation UI, full reversal workflows, backdated exception handling and CV/POS/scale integrations may remain later-stage features. The schema should not force those later screens into the first demo.

# 8. Corrective migration and validation plan

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>NO SQL CHANGES HAVE BEEN APPLIED</strong></p>
<p>The initial migration remains as executed. This section is a proposed order of work, not a migration script. Back up freshflow_db before applying any corrective migration.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

## 8.1 Proposed migration sequence

**1.** Create a dated backup of freshflow_db and preserve the original 001_initial_schema.sql migration as the migration baseline.

**2.** Approve this Draft 1.2 amendment and resolve the open decisions in Section 7.

**3.** Run pre-migration data checks: case-insensitive duplicate emails/SKUs, duplicate active conversions, duplicate active locations and any rows that violate the intended revised rules.

**4.** Apply schema amendments: add agreed audit/source/sequence fields; update constraints; replace uniqueness indexes; remove only confirmed redundant indexes.

**5.** Replace/adjust functions and triggers: reversal locking, shortfall resolution limits, parent receipt locking, date/time policy and controlled balance/cost operations.

**6.** Keep receipt confirmation, movement/allocation writes and balance cache updates inside one backend-managed database transaction.

**7.** Refresh views if definitions change and verify index/constraint definitions after migration.

**8.** Run the acceptance tests in Section 8.2 before beginning API endpoint implementation.

## 8.2 Required acceptance tests

| **Test**                        | **Expected result**                                                                                                                                                                                                                                         |
|---------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Date-based batch expiry         | Batch stores expiry_date and correctly derived end-of-local-day expires_at; remains available through that local expiry date.                                                                                                                               |
| Exact datetime expiry           | Batch becomes unavailable at the exact expiry instant; expiry status is evaluated in business timezone.                                                                                                                                                     |
| Unknown expiry                  | On-hand remains visible; automatic available quantity is zero until approved verification/override.                                                                                                                                                         |
| Non-expiry product              | Positive stock is allocated FIFO and expiry status is not_tracked.                                                                                                                                                                                          |
| FEFO across batches             | Usage consumes the earliest eligible expiry first; tie-break is deterministic and based on agreed receipt/event ordering.                                                                                                                                   |
| Insufficient stock              | System does not silently create negative batch stock. User must reduce, receive missing stock, or explicitly record a shortfall.                                                                                                                            |
| Shortfall resolution            | Cumulative resolutions cannot exceed remaining shortfall; concurrent over-resolution is rejected.                                                                                                                                                           |
| Partial reversal                | Cumulative reversal cannot exceed original allocation, including concurrent requests.                                                                                                                                                                       |
| Receipt confirmation            | All line movements, batches, allocations and balances are created atomically. Each receipt line is fully represented by its intended allocation(s); no unexpected extra allocation is left on its movement. Any failure rolls the entire confirmation back. |
| Concurrent receipt edit/confirm | A line cannot be added/changed after confirmation begins or after the receipt is closed.                                                                                                                                                                    |
| Cache reconciliation            | After each successful inventory transaction, batch cache equals sum of allocation deltas; reconciliation view difference is zero.                                                                                                                           |
| Conversion history              | Old inactive conversion remains readable; only one active factor per product/input unit is accepted.                                                                                                                                                        |
| Invalid unit conversion         | Inactive/incompatible/unconfigured input unit is rejected before movement creation.                                                                                                                                                                         |
| Idempotent submission           | Retry/double submit with same idempotency key does not create duplicate movement or receipt.                                                                                                                                                                |
| Cross-business references       | Composite foreign keys reject cross-business product, receipt, batch and allocation references.                                                                                                                                                             |
| Email case uniqueness           | Two user records differing only by email letter case cannot both be inserted.                                                                                                                                                                               |
| Cost reconciliation             | Only active owner can reconcile unknown/provisional cost; confirmed cost is not silently overwritten; audit record is created.                                                                                                                              |

## 8.3 Exit criteria before API development

- Draft 1.2 amendment reviewed and approved; all “needs explicit approval” decisions resolved.

- Corrective migration applied to a backed-up database and re-inspected for tables, columns, constraints, indexes, functions and triggers.

- Core receipt, FEFO/FIFO, usage, waste, shortfall, reversal and reconciliation tests pass with representative sample data.

- Backend transaction contract and decimal-handling policy are written down and implemented consistently.

# 9. Review and approval record

This page records the review outcome before a corrective migration is produced. Blank status fields are intentional; no approval is assumed.

| **Review item**                                             | **Decision / notes** | **Status** |
|-------------------------------------------------------------|----------------------|------------|
| Retain goods_receipt_items as table 16                      |                      | Pending    |
| Accept numeric precision changes                            |                      | Pending    |
| Approve date-only boundary convention and sequencing policy |                      | Pending    |
| Approve active-only conversion uniqueness                   |                      | Pending    |
| Approve case-insensitive email uniqueness                   |                      | Pending    |
| Approve shortfall and reversal locking safeguards           |                      | Pending    |
| Approve audit actor / system-actor policy                   |                      | Pending    |
| Approve zero-day shelf-life / warning policy                |                      | Pending    |
| Approve location and SKU case-sensitivity policy            |                      | Pending    |
| Confirm one-owner-per-business enforcement policy           |                      | Pending    |
| Approve corrective migration plan                           |                      | Pending    |

Status: Draft 1.2 remains for review. No approval is assumed and no corrective SQL has been applied.

---

# Post-Draft 1.2 change log — 2 December 2026

This section records changes made after the original Word amendment was prepared. It does not silently rewrite the original review findings.

## Verified SQL corrections applied

The user checked for case-insensitive duplicate emails and duplicate active conversion rows; both checks returned zero rows. The following corrections were then applied in `freshflow_db` and verified through `pg_indexes`:

1. **Case-insensitive email uniqueness:** the existing `users_email_unique` constraint was removed and replaced with the unique expression index `users_email_lower_idx` on `LOWER(email)`.
2. **Historical product conversion support:** the full unique constraint `product_unit_conversions_business_id_product_id_input_unit__key` was removed and replaced with the partial unique index `product_unit_conversions_active_unique_idx` on `(business_id, product_id, input_unit_code) WHERE is_active = TRUE`.

Do not rerun the original corrective SQL. Both indexes were confirmed present after the second attempt was rolled back.

## Review 1 scope recommendations from the subsequent technical review

- Keep the existing 16-table implementation, including `goods_receipt_items`.
- Accept the current v1 numeric precision: `NUMERIC(12,3)` for quantities and `NUMERIC(10,4)` for conversion factors. Use decimal arithmetic in Node.js; node-postgres returns PostgreSQL `NUMERIC` values as strings by default.
- Keep the existing date-only timestamp normalization as an internal ordering convention for Review 1 only. The frontend must display `transaction_date` / `received_date` when precision is `date_only`, and must not present the normalized timestamp as an actual event time.
- Do not add complex new database trigger/locking routines for Milestone 2 reversal and shortfall concurrency edge cases during Review 1. Keep the core inventory-changing requests atomic and transactional.
- The receipt confirmation trigger requires the receipt's movement, batch, allocation, balance and item-link records to exist before setting the receipt status to `confirmed`. The backend must follow the ordered confirmation contract described in Section 5.3 above.
- Zero-day expiry warnings and zero-day shelf-life values are accepted as valid configuration values for v1.
- A single-demo-owner approach may be used for the Review 1 presentation; enforce owner-only actions in the application service layer where needed. The actual transaction actor must satisfy existing database membership foreign keys.

These are recommendations from the subsequent Gemini review shared by the user. The two index corrections above were actually applied and verified. The other scope recommendations should guide the agent's Review 1 plan but must not be represented as formally approved unless the user confirms them. They do not mean every remaining Draft 1.2 recommendation has been implemented or that the database has passed workflow tests.
