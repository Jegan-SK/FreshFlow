<!-- Source: FreshTrack_Database_Design_Draft_1.1.docx | Converted to GitHub-flavoured Markdown. -->

> **Status:** This is the complete logical database design Draft 1.1. Where the live PostgreSQL implementation differs, consult Amendment Draft 1.2 and the current database, not this document in isolation.

**FreshTrack v1**

Database Design — Draft 1.1

Revised relational model for the PERN-based perishable inventory management application.

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>REVIEW STATUS — NOT YET APPROVED</strong></p>
<p>This document incorporates the two technical reviews. It is a proposed logical and physical database design for review. It is not an approved schema and does not yet include executable PostgreSQL migration scripts.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

| **Document item** | **Value**                                                                                          |
|-------------------|----------------------------------------------------------------------------------------------------|
| Project           | FreshTrack — perishable inventory management                                                       |
| Version           | Database Design Draft 1.1                                                                          |
| Technology        | PostgreSQL within the PERN stack                                                                   |
| Scope             | Core inventory, grouped receiving, unit conversion, expiry, movements, shortfalls and auditability |
| Schema size       | 15 proposed tables                                                                                 |
| Next gate         | Review and approve the data model before SQL migrations                                            |

Prepared for design review • 2 December 2026

# 1. Purpose and design status

This document revises the FreshTrack v1 database model after reviewing Draft 1.0 and the subsequent technical counter-review. It defines the proposed tables, relationships, data types, constraints and transaction rules that will guide PostgreSQL implementation.

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>CORE DESIGN PRINCIPLE</strong></p>
<p>The stock movement ledger is the source of truth. Batch balances are a transactional cache. Physical batches and unresolved shortfalls remain separate concepts.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

The design is intended to support a small-business inventory workflow first, while leaving structured extension points for future barcode, POS, computer-vision, scale and IoT inputs. A future-ready schema does not mean every advanced workflow must appear in the Review 1 interface.

## 1.1 What this document is — and is not

- It is a proposed database design with 15 tables and their relationships.

- It defines how quantities, package conversions, expiry, cost valuation and historical transaction time are represented.

- It identifies implementation rules that must be enforced by PostgreSQL constraints, transactions, triggers or the Express backend.

- It is not the functional specification, final UI specification, API specification or executable SQL migration.

## 1.2 Revision summary from Draft 1.0

| **Change**                 | **Draft 1.1 decision**                                                                                                           |
|----------------------------|----------------------------------------------------------------------------------------------------------------------------------|
| Grouped supplier receiving | Add goods_receipts as a parent document; receipt movements are linked through goods_receipt_id.                                  |
| Packaging units            | Add product_unit_conversions and snapshot input quantity, input unit and conversion factor on each movement.                     |
| Intraday expiry            | Support both local-date expiry and exact date-time expiry using explicit expiry precision.                                       |
| Date-only events           | Do not fabricate a start-of-day or end-of-day timestamp. Store the local event date and mark ordering as unresolved when needed. |
| Late invoice / cost lag    | Allow controlled, audited valuation reconciliation from unknown/provisional to confirmed. Quantity deltas remain immutable.      |
| Concurrency                | Require deterministic lock ordering, server-side FEFO recalculation and atomic commits.                                          |
| Shortfalls                 | Keep shortfalls and their resolutions in separate tables; never create a virtual physical batch.                                 |
| Receiving drafts           | A goods receipt may remain a draft; only confirmation creates effective inventory movements.                                     |

# 2. Entity relationship diagram

The diagram shows the 15 proposed tables and their principal relationships. It is a logical ERD: implementation details such as every audit foreign key and every composite business-scope constraint are described in the table definitions and constraint section.

<img src="assets/database_draft_1_1/media/image1.png" style="width:10.5in;height:4.45505in" />

Cardinality notation: 1:N = one-to-many; 1:1 = one-to-one; 0:1 = optional one-to-one. Dashed links indicate a reference or business rule rather than the main quantity-ledger path.

# 3. Relationship overview

| **Parent table** | **Child table**                                                                  | **Relationship / meaning**                                                  |
|------------------|----------------------------------------------------------------------------------|-----------------------------------------------------------------------------|
| businesses       | products, users via business_members, locations, receipts, movements, audit_logs | Business ownership and tenant boundary.                                     |
| products         | batches, product_unit_conversions, stock_movements                               | A product has batches, supported input units and transaction history.       |
| goods_receipts   | stock_movements                                                                  | One supplier receipt groups multiple product-level receipt movements.       |
| stock_movements  | movement_allocations                                                             | One movement may allocate across several batches.                           |
| batches          | movement_allocations, batch_balances                                             | A batch receives many signed allocation entries and has one cached balance. |
| stock_movements  | shortfalls                                                                       | A usage movement may create at most one shortfall record.                   |
| shortfalls       | shortfall_resolutions                                                            | A shortfall can be resolved in multiple partial steps.                      |
| users            | business_members, stock_movements, audit_logs                                    | Users hold business roles and are attributed to actions.                    |

# 4. Table definitions

The 15-table model is grouped below. UUID primary keys are used for business entities. Numeric precision is intentionally higher than the display precision; the backend validates quantities against the product base unit and conversion rules.

## Group A — Business and access

## 1. \`businesses\`

Business-level settings and timezone.

| **Field**                   | **PostgreSQL type** | **Key / rule**                  | **Description**                                |
|-----------------------------|---------------------|---------------------------------|------------------------------------------------|
| id                          | UUID                | PK                              | Business identifier.                           |
| name                        | VARCHAR(180)        | NOT NULL                        | Business name.                                 |
| timezone                    | VARCHAR(64)         | NOT NULL, default Asia/Kolkata  | IANA timezone used for local dates and expiry. |
| currency_code               | CHAR(3)             | NOT NULL, default INR           | Currency for cost display.                     |
| default_expiry_warning_days | SMALLINT            | NOT NULL, default 7; CHECK \> 0 | Default expiry warning window.                 |
| created_at                  | TIMESTAMPTZ         | NOT NULL                        | Record creation time.                          |
| updated_at                  | TIMESTAMPTZ         | NOT NULL                        | Last update time.                              |

Design note: Timezone is business configuration. Date-only events and date-based expiry are interpreted using this timezone.

## 2. \`users\`

User login identity. Passwords are stored only as a secure password hash.

| **Field**     | **PostgreSQL type** | **Key / rule**         | **Description**                         |
|---------------|---------------------|------------------------|-----------------------------------------|
| id            | UUID                | PK                     | User identifier.                        |
| full_name     | VARCHAR(160)        | NOT NULL               | Display name.                           |
| email         | VARCHAR(254)        | NOT NULL               | Login email; unique case-insensitively. |
| password_hash | TEXT                | NOT NULL               | Password hash; never plaintext.         |
| is_active     | BOOLEAN             | NOT NULL, default true | Whether login is allowed.               |
| created_at    | TIMESTAMPTZ         | NOT NULL               | Account creation time.                  |

Design note: Use a unique index on lower(email) rather than relying on case-sensitive email uniqueness.

## 3. \`business_members\`

Maps users to businesses and assigns the owner or staff role.

| **Field**   | **PostgreSQL type** | **Key / rule**          | **Description**      |
|-------------|---------------------|-------------------------|----------------------|
| business_id | UUID                | PK part, FK businesses  | Business membership. |
| user_id     | UUID                | PK part, FK users       | User membership.     |
| role        | VARCHAR(16)         | CHECK owner / staff     | Permission role.     |
| status      | VARCHAR(16)         | CHECK active / inactive | Membership state.    |
| joined_at   | TIMESTAMPTZ         | NOT NULL                | Membership start.    |

Design note: Composite primary key: (business_id, user_id). Enforce one owner or an explicitly designated primary owner at the application/database level.

## 4. \`storage_locations\`

Named storage areas such as refrigerator, freezer, shelf or back room.

| **Field**   | **PostgreSQL type** | **Key / rule**          | **Description**                   |
|-------------|---------------------|-------------------------|-----------------------------------|
| id          | UUID                | PK                      | Location identifier.              |
| business_id | UUID                | FK businesses, NOT NULL | Owning business.                  |
| name        | VARCHAR(120)        | NOT NULL                | Location name.                    |
| description | TEXT                | NULL                    | Optional detail.                  |
| is_active   | BOOLEAN             | NOT NULL, default true  | Whether location can be selected. |
| created_at  | TIMESTAMPTZ         | NOT NULL                | Creation time.                    |

Design note: Unique active location name per business, case-insensitively. Product location is the default; batch location overrides it.

## 5. \`measurement_units\`

Reference data defining measurement and packaging units.

| **Field**            | **PostgreSQL type** | **Key / rule**                        | **Description**                                           |
|----------------------|---------------------|---------------------------------------|-----------------------------------------------------------|
| unit_code            | VARCHAR(16)         | PK                                    | Stable code, e.g. kg, g, litre, ml, piece, packet, crate. |
| display_name         | VARCHAR(50)         | NOT NULL                              | Human-readable unit name.                                 |
| unit_family          | VARCHAR(16)         | CHECK mass / volume / count / package | Compatibility family.                                     |
| decimal_places       | SMALLINT            | CHECK 0..6                            | Allowed input precision for the unit.                     |
| is_base_unit_allowed | BOOLEAN             | NOT NULL                              | Whether products may use this as their ledger base unit.  |
| is_active            | BOOLEAN             | NOT NULL, default true                | Whether selectable for new records.                       |

Design note: A package such as crate is not globally equivalent to a fixed quantity. Its conversion factor is product-specific.

## Group B — Products, conversions and receipts

## 6. \`products\`

Product catalog. Each product has one internal base unit.

| **Field**                   | **PostgreSQL type** | **Key / rule**                         | **Description**                                                |
|-----------------------------|---------------------|----------------------------------------|----------------------------------------------------------------|
| id                          | UUID                | PK                                     | Product identifier.                                            |
| business_id                 | UUID                | FK businesses, NOT NULL                | Owning business.                                               |
| name                        | VARCHAR(160)        | NOT NULL                               | Product name.                                                  |
| category                    | VARCHAR(80)         | NULL                                   | Category label; can begin as free text.                        |
| description                 | TEXT                | NULL                                   | Optional description.                                          |
| sku                         | VARCHAR(64)         | NULL                                   | Optional business SKU.                                         |
| barcode                     | VARCHAR(64)         | NULL                                   | Optional barcode.                                              |
| base_unit_code              | VARCHAR(16)         | FK measurement_units, NOT NULL         | Canonical inventory unit. All ledger quantities use this unit. |
| tracks_expiry               | BOOLEAN             | NOT NULL, default true                 | Selects expiry-aware FEFO or non-expiry FIFO.                  |
| default_shelf_life_days     | INTEGER             | NULL, CHECK \> 0                       | Used to suggest an expiry at receiving.                        |
| expiry_warning_days         | SMALLINT            | NULL, CHECK \> 0                       | Product override; NULL uses the business default.              |
| default_storage_location_id | UUID                | FK storage_locations, NULL             | Default storage location.                                      |
| status                      | VARCHAR(16)         | CHECK active / discontinued / archived | Product lifecycle.                                             |
| created_at / updated_at     | TIMESTAMPTZ         | NOT NULL                               | Timestamps.                                                    |

Design note: Use unique partial indexes for non-null SKU and barcode within a business. Lock base_unit_code after a batch exists; later changes require controlled migration.

## 7. \`product_unit_conversions\`

Product-specific conversion from an input/purchase unit to the internal base unit.

| **Field**                 | **PostgreSQL type** | **Key / rule**                 | **Description**                           |
|---------------------------|---------------------|--------------------------------|-------------------------------------------|
| id                        | UUID                | PK                             | Conversion version identifier.            |
| business_id               | UUID                | FK businesses, NOT NULL        | Owning business.                          |
| product_id                | UUID                | FK products, NOT NULL          | Product this conversion applies to.       |
| input_unit_code           | VARCHAR(16)         | FK measurement_units, NOT NULL | Supplier or user-facing input unit.       |
| conversion_factor_to_base | NUMERIC(18,8)       | NOT NULL, CHECK \> 0           | Base units represented by one input unit. |
| is_active                 | BOOLEAN             | NOT NULL, default true         | Whether offered for new transactions.     |
| created_at                | TIMESTAMPTZ         | NOT NULL                       | When conversion was defined.              |
| created_by_user_id        | UUID                | FK users, NOT NULL             | Who defined the conversion.               |

Design note: Changing a factor means deactivating the old row and creating a new version. Historical movements retain their own conversion-factor snapshot.

## 8. \`goods_receipts\`

Supplier delivery/invoice header grouping multiple receipt movements.

| **Field**            | **PostgreSQL type** | **Key / rule**                        | **Description**                        |
|----------------------|---------------------|---------------------------------------|----------------------------------------|
| id                   | UUID                | PK                                    | Goods receipt identifier.              |
| business_id          | UUID                | FK businesses, NOT NULL               | Owning business.                       |
| supplier_name        | VARCHAR(180)        | NULL                                  | Supplier name.                         |
| invoice_number       | VARCHAR(100)        | NULL                                  | Supplier invoice/reference.            |
| received_date        | DATE                | NOT NULL                              | Business-local receipt date.           |
| received_at          | TIMESTAMPTZ         | NULL                                  | Exact/approximate instant, if known.   |
| event_time_precision | VARCHAR(16)         | CHECK exact / approximate / date_only | How precise the receipt event time is. |
| status               | VARCHAR(16)         | CHECK draft / confirmed / cancelled   | Receipt workflow state.                |
| created_by_user_id   | UUID                | FK users, NOT NULL                    | Who created the receipt.               |
| confirmed_by_user_id | UUID                | FK users, NULL                        | Who confirmed it.                      |
| confirmed_at         | TIMESTAMPTZ         | NULL                                  | Confirmation time.                     |
| created_at           | TIMESTAMPTZ         | NOT NULL                              | Record creation time.                  |

Design note: A receipt groups product-level stock_movements through stock_movements.goods_receipt_id. Draft receipt movements do not affect inventory. Confirmation commits all receipt lines atomically.

## Group C — Batches and stock transaction ledger

## 9. \`batches\`

Physical stock batches with expiry, cost and origin metadata.

| **Field**                   | **PostgreSQL type** | **Key / rule**                                | **Description**                                                                |
|-----------------------------|---------------------|-----------------------------------------------|--------------------------------------------------------------------------------|
| id                          | UUID                | PK                                            | Batch identifier.                                                              |
| business_id                 | UUID                | FK businesses, NOT NULL                       | Owning business.                                                               |
| product_id                  | UUID                | FK products, NOT NULL                         | Product represented by this batch.                                             |
| origin_movement_id          | UUID                | FK stock_movements, NOT NULL                  | Movement that created the batch.                                               |
| origin_type                 | VARCHAR(16)         | CHECK purchase / opening / found              | How the batch entered FreshTrack.                                              |
| record_status               | VARCHAR(16)         | CHECK draft / active                          | Draft batches from unconfirmed goods receipts are not eligible for allocation. |
| batch_code                  | VARCHAR(100)        | NULL                                          | Supplier/manufacturer batch number.                                            |
| expiry_precision            | VARCHAR(16)         | CHECK date / datetime / unknown / not_tracked | Meaning of expiry fields.                                                      |
| expiry_date                 | DATE                | NULL                                          | Used when precision = date; interpreted through business timezone.             |
| expires_at                  | TIMESTAMPTZ         | NULL                                          | Used when precision = datetime.                                                |
| expiry_is_estimated         | BOOLEAN             | NOT NULL, default false                       | Whether the expiry is estimated.                                               |
| purchase_cost_per_base_unit | NUMERIC(18,6)       | NULL, CHECK \>= 0                             | Latest known batch cost per base unit.                                         |
| purchase_cost_status        | VARCHAR(16)         | CHECK unknown / provisional / confirmed       | Invoice/cost certainty.                                                        |
| supplier_name               | VARCHAR(180)        | NULL                                          | Supplier for this batch, if known.                                             |
| storage_location_id         | UUID                | FK storage_locations, NULL                    | Batch-specific location override.                                              |
| created_at                  | TIMESTAMPTZ         | NOT NULL                                      | Batch creation time.                                                           |

Design note: Date precision requires expiry_date and no expires_at; datetime precision requires expires_at and no expiry_date. Unknown/not_tracked requires both NULL. A date-based expiry remains usable through the end of that local date. If tracks_expiry=false, use not_tracked.

## 10. \`stock_movements\`

Transaction line/header for one product and one inventory event.

| **Field**                  | **PostgreSQL type** | **Key / rule**                                                                      | **Description**                                                                                             |
|----------------------------|---------------------|-------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------|
| id                         | UUID                | PK                                                                                  | Movement identifier.                                                                                        |
| business_id                | UUID                | FK businesses, NOT NULL                                                             | Owning business.                                                                                            |
| product_id                 | UUID                | FK products, NOT NULL                                                               | Product affected.                                                                                           |
| goods_receipt_id           | UUID                | FK goods_receipts, NULL                                                             | Parent supplier receipt; normally set for receipt lines.                                                    |
| movement_type              | VARCHAR(20)         | CHECK receipt / opening_stock / found_stock / usage / waste / adjustment / reversal | What happened.                                                                                              |
| reason_code                | VARCHAR(40)         | NULL or type-specific required                                                      | Why it happened.                                                                                            |
| input_quantity             | NUMERIC(18,6)       | NOT NULL, CHECK \> 0                                                                | Quantity entered by the user.                                                                               |
| input_unit_code            | VARCHAR(16)         | FK measurement_units, NOT NULL                                                      | Unit selected on the form.                                                                                  |
| conversion_factor_snapshot | NUMERIC(18,8)       | NOT NULL, CHECK \> 0                                                                | Conversion used for this transaction.                                                                       |
| requested_base_quantity    | NUMERIC(18,6)       | NOT NULL, CHECK \> 0                                                                | Converted quantity in the product base unit.                                                                |
| transaction_date           | DATE                | NOT NULL                                                                            | Business-local date of the event.                                                                           |
| transaction_at             | TIMESTAMPTZ         | NULL for date_only                                                                  | Exact or approximate instant where known.                                                                   |
| event_time_precision       | VARCHAR(16)         | CHECK exact / approximate / date_only                                               | Precision of event time.                                                                                    |
| same_day_order             | INTEGER             | NULL                                                                                | User-confirmed sequence across affected same-product, same-day movements when date-only order is ambiguous. |
| created_at                 | TIMESTAMPTZ         | NOT NULL                                                                            | When entered into FreshTrack.                                                                               |
| created_by_user_id         | UUID                | FK users, NOT NULL                                                                  | User who entered it.                                                                                        |
| source                     | VARCHAR(16)         | CHECK manual / import / pos / cv / scale / rfid / system                            | Input source; v1 uses manual/system.                                                                        |
| review_status              | VARCHAR(16)         | CHECK draft / pending_review / confirmed / rejected                                 | Only confirmed movements affect stock.                                                                      |
| idempotency_key            | UUID                | NOT NULL                                                                            | Unique submission key within a business.                                                                    |
| confidence_score           | NUMERIC(5,4)        | NULL, 0..1                                                                          | Reserved for future automated proposals.                                                                    |
| reverses_movement_id       | UUID                | Self-FK, NULL                                                                       | Original movement when this is a reversal.                                                                  |
| override_reason            | TEXT                | NULL                                                                                | Required for a manual FEFO/FIFO override.                                                                   |
| notes                      | TEXT                | NULL                                                                                | Additional context.                                                                                         |

Design note: transaction_date is always recorded. transaction_at must be NULL for date_only and present for exact/approximate. Do not assign arbitrary midnight/end-of-day timestamps to date-only events. When a date-only event affects historical balance validation, same_day_order is a user-confirmed ordinal across all affected movements for that product and business-local date; enforce uniqueness for non-null ordinals.

## 11. \`movement_allocations\`

Signed quantity ledger showing which batches a movement affects.

| **Field**                    | **PostgreSQL type** | **Key / rule**                                                               | **Description**                                                       |
|------------------------------|---------------------|------------------------------------------------------------------------------|-----------------------------------------------------------------------|
| id                           | UUID                | PK                                                                           | Allocation identifier.                                                |
| business_id                  | UUID                | NOT NULL                                                                     | Business scope, matching movement and batch.                          |
| movement_id                  | UUID                | FK stock_movements, NOT NULL                                                 | Movement being allocated.                                             |
| batch_id                     | UUID                | FK batches, NOT NULL                                                         | Physical batch affected.                                              |
| quantity_delta               | NUMERIC(18,6)       | NOT NULL, CHECK \<\> 0                                                       | Signed base-unit change; positive adds stock, negative removes stock. |
| allocation_method            | VARCHAR(20)         | CHECK fefo / fifo / manual_override / adjustment / reversal / reconciliation | How batch was selected.                                               |
| reverses_allocation_id       | UUID                | Self-FK, NULL                                                                | Original allocation for partial reversal.                             |
| unit_cost_snapshot           | NUMERIC(18,6)       | NULL, CHECK \>= 0                                                            | Cost per base unit captured for valuation.                            |
| cost_amount_snapshot         | NUMERIC(18,6)       | NULL, CHECK \>= 0                                                            | Extended cost for the allocation, where relevant.                     |
| cost_status                  | VARCHAR(16)         | CHECK unknown / provisional / confirmed                                      | Whether valuation is final.                                           |
| cost_reconciled_at           | TIMESTAMPTZ         | NULL                                                                         | When invoice-backed cost was reconciled.                              |
| cost_reconciled_by_user_id   | UUID                | FK users, NULL                                                               | Who performed cost reconciliation.                                    |
| cost_source_goods_receipt_id | UUID                | FK goods_receipts, NULL                                                      | Receipt/invoice supporting the later confirmed cost.                  |
| created_at                   | TIMESTAMPTZ         | NOT NULL                                                                     | Allocation creation time.                                             |
| created_by_user_id           | UUID                | FK users, NOT NULL                                                           | Who created it.                                                       |

Design note: Quantity fields are append-only. Unknown/provisional valuation may be reconciled to confirmed through a controlled routine that updates only cost fields and writes an audit log. Confirmed cost is not silently overwritten.

## Group D — Shortfalls, cached balances and audit

## 12. \`shortfalls\`

Unallocated portion of a usage movement when the user chooses to record anyway.

| **Field**          | **PostgreSQL type** | **Key / rule**                                                       | **Description**                                                  |
|--------------------|---------------------|----------------------------------------------------------------------|------------------------------------------------------------------|
| id                 | UUID                | PK                                                                   | Shortfall identifier.                                            |
| business_id        | UUID                | NOT NULL                                                             | Business scope.                                                  |
| movement_id        | UUID                | FK stock_movements, UNIQUE                                           | Usage movement that created the shortfall; max one per movement. |
| original_quantity  | NUMERIC(18,6)       | NOT NULL, CHECK \> 0                                                 | Initial unallocated quantity in base units.                      |
| status             | VARCHAR(20)         | CHECK open / partially_resolved / resolved / written_off / cancelled | Lifecycle state.                                                 |
| created_at         | TIMESTAMPTZ         | NOT NULL                                                             | Creation time.                                                   |
| created_by_user_id | UUID                | FK users, NOT NULL                                                   | Who accepted the shortfall.                                      |
| closed_at          | TIMESTAMPTZ         | NULL                                                                 | When fully closed.                                               |
| closed_by_user_id  | UUID                | FK users, NULL                                                       | Who closed it.                                                   |

Design note: Outstanding quantity is derived from original_quantity less the sum of resolution quantities. Shortfalls are never represented as physical batches.

## 13. \`shortfall_resolutions\`

Append-only records resolving some or all of a shortfall.

| **Field**              | **PostgreSQL type** | **Key / rule**                                                                      | **Description**                                                                             |
|------------------------|---------------------|-------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------|
| id                     | UUID                | PK                                                                                  | Resolution identifier.                                                                      |
| business_id            | UUID                | NOT NULL                                                                            | Business scope.                                                                             |
| shortfall_id           | UUID                | FK shortfalls, NOT NULL                                                             | Shortfall being resolved.                                                                   |
| resolution_type        | VARCHAR(24)         | CHECK receipt_reconciliation / adjustment_reconciliation / write_off / cancellation | How the deficit was addressed.                                                              |
| quantity               | NUMERIC(18,6)       | NOT NULL, CHECK \> 0                                                                | Quantity resolved or closed.                                                                |
| movement_allocation_id | UUID                | FK movement_allocations, NULL                                                       | Allocation linked when a later-entered real receipt/adjustment supports the original usage. |
| related_movement_id    | UUID                | FK stock_movements, NULL                                                            | Receipt/adjustment/correction record related to resolution.                                 |
| notes                  | TEXT                | NULL                                                                                | Explanation and evidence.                                                                   |
| created_at             | TIMESTAMPTZ         | NOT NULL                                                                            | Resolution time.                                                                            |
| created_by_user_id     | UUID                | FK users, NOT NULL                                                                  | Who resolved it.                                                                            |

Design note: A resolution cannot exceed the remaining outstanding quantity. A later receipt can reconcile a past shortfall only when its actual event date/time and sequence support stock availability at the usage time.

## 14. \`batch_balances\`

Cached current quantity for each physical batch.

| **Field**          | **PostgreSQL type** | **Key / rule**        | **Description**                                 |
|--------------------|---------------------|-----------------------|-------------------------------------------------|
| batch_id           | UUID                | PK, FK batches        | One cache row per batch.                        |
| business_id        | UUID                | NOT NULL              | Business scope.                                 |
| on_hand_quantity   | NUMERIC(18,6)       | NOT NULL, CHECK \>= 0 | Cached physical quantity in base units.         |
| version            | BIGINT              | NOT NULL, default 1   | Optional optimistic concurrency/version marker. |
| updated_at         | TIMESTAMPTZ         | NOT NULL              | Last cache update.                              |
| last_reconciled_at | TIMESTAMPTZ         | NULL                  | Last ledger/cache comparison.                   |

Design note: The confirmed allocation ledger is authoritative. Available and expired quantities are derived from on-hand stock and batch expiry; they are not separately stored as authoritative balances.

## 15. \`audit_logs\`

Append-only history for sensitive record changes and valuation reconciliation.

| **Field**     | **PostgreSQL type** | **Key / rule**     | **Description**                                             |
|---------------|---------------------|--------------------|-------------------------------------------------------------|
| id            | UUID                | PK                 | Audit record identifier.                                    |
| business_id   | UUID                | NOT NULL           | Business scope.                                             |
| actor_user_id | UUID                | FK users, NOT NULL | User responsible.                                           |
| action        | VARCHAR(48)         | NOT NULL           | Created, updated, reversed, archived, cost_reconciled, etc. |
| entity_type   | VARCHAR(40)         | NOT NULL           | Product, batch, movement, allocation, receipt, etc.         |
| entity_id     | UUID                | NOT NULL           | Identifier of affected entity.                              |
| old_values    | JSONB               | NULL               | Previous values.                                            |
| new_values    | JSONB               | NULL               | New values.                                                 |
| created_at    | TIMESTAMPTZ         | NOT NULL           | Audit event time.                                           |

Design note: Audit entries are append-only. Restrict database permissions so application users cannot update or delete audit rows.

# 5. Movement taxonomy and quantity accounting

## 5.1 Movement type, reason and batch origin are separate

| **Concept**       | **Examples**                                                                                | **Meaning**                                                          |
|-------------------|---------------------------------------------------------------------------------------------|----------------------------------------------------------------------|
| movement_type     | receipt, opening_stock, found_stock, usage, waste, adjustment, reversal                     | What inventory event occurred.                                       |
| reason_code       | spoiled, expired, sale, internal_use, count_correction, found_stock, supplier_return, other | Why the event occurred. Reason requirements depend on movement type. |
| batch origin_type | purchase, opening, found                                                                    | How the physical batch entered FreshTrack.                           |

## 5.2 Signed allocation rules

Every confirmed movement that affects stock creates one or more movement_allocations. quantity_delta is expressed in the product base unit. Positive values add stock; negative values remove stock.

| **Event**                 | **Ledger effect**                      | **Notes**                                                                             |
|---------------------------|----------------------------------------|---------------------------------------------------------------------------------------|
| Receipt / opening / found | Positive allocation                    | Creates or increases physical batch stock.                                            |
| Usage / waste             | Negative allocation                    | Deducts from eligible batches; waste records cost valuation.                          |
| Adjustment                | Positive or negative allocation        | Corrects a known batch; reason mandatory.                                             |
| Reversal                  | Opposite-sign allocation               | References original allocation; partial reversal is allowed within unreversed amount. |
| Unreconciled shortfall    | No physical allocation for the deficit | Stored separately in shortfalls; never create negative batch stock.                   |

## 5.3 Base-unit conversion

Each product has one internal base unit, such as kg, litre or piece. A conversion row maps an input unit such as crate or sack to that base unit. Example: one crate = 12 packets. The movement stores input_quantity, input_unit_code and conversion_factor_snapshot; requested_base_quantity and allocation quantity_delta use the base unit.

If the supplier changes a crate from 12 packets to 10 packets, deactivate the old conversion and create a new one. Historical movement snapshots remain unchanged and historical quantities are never recalculated from the current conversion table.

# 6. Time, date-only events and expiry rules

## 6.1 Transaction event time versus recording time

| **Field**            | **Meaning**                     | **Required behaviour**                                                           |
|----------------------|---------------------------------|----------------------------------------------------------------------------------|
| transaction_date     | Business-local event date       | Always required. Used for date-only events and local reporting.                  |
| transaction_at       | Absolute instant                | Required for exact/approximate event time; NULL for date_only.                   |
| event_time_precision | exact / approximate / date_only | Explains the reliability of event ordering.                                      |
| created_at           | System recording instant        | Always set by the server; never backdated by the user.                           |
| same_day_order       | Explicit sequence number        | Used only where a date-only event must be ordered against other same-day events. |

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>IMPORTANT: NO FABRICATED TIME</strong></p>
<p>A date-only receipt is not automatically treated as midnight, and date-only waste is not automatically treated as end-of-day. If the order of same-day events changes whether stock was available, the user must provide a time or explicitly resolve the event sequence. Until resolved, the affected historical allocation remains pending reconciliation.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

## 6.2 Expiry representation

| **expiry_precision** | **Stored value**        | **Eligibility rule**                                                                            |
|----------------------|-------------------------|-------------------------------------------------------------------------------------------------|
| date                 | expiry_date DATE        | Usable through the end of that calendar date in the business timezone.                          |
| datetime             | expires_at TIMESTAMPTZ  | Usable up to the exact expiry instant.                                                          |
| unknown              | Both expiry fields NULL | Excluded from automatic expiry-based FEFO; verification or owner override with reason required. |
| not_tracked          | Both expiry fields NULL | For products that do not track expiry; allocate FIFO.                                           |

The product tracks_expiry flag governs whether batches should use date/datetime/unknown or not_tracked. Expiry classification is derived; it is not a food-safety guarantee. A depleted batch is shown as depleted even if its expiry has passed, while reports may still show its historical expiry status.

# 7. Cost reconciliation, shortfalls and transaction safety

## 7.1 Cost lifecycle

| **Cost status** | **Meaning**                      | **Allowed transition**                                                                     |
|-----------------|----------------------------------|--------------------------------------------------------------------------------------------|
| unknown         | No usable cost is known.         | May move to provisional or confirmed.                                                      |
| provisional     | Estimated/invoice-pending cost.  | May move to confirmed through audited reconciliation.                                      |
| confirmed       | Invoice-backed or verified cost. | Not silently overwritten; a later correction needs an explicit audited correction process. |

If waste is recorded while batch cost is unknown, its allocation initially has cost_status=unknown and no cost snapshot. When an invoice arrives, a controlled service may populate the missing valuation fields for eligible allocations and set them to confirmed. It must record old/new values and actor/time in audit_logs. Quantity_delta is never updated by this process. Reports must disclose priced versus unpriced waste records.

## 7.2 Shortfall lifecycle

A shortfall represents the unallocated portion of a usage movement after the user explicitly chooses Record Anyway. It has a lifecycle: open → partially_resolved → resolved, or written_off/cancelled. Resolutions are append-only and may reference a real receipt/adjustment movement and the resulting allocation. A later-entered receipt can reconcile only if its actual event time/sequence proves the physical stock existed when used.

## 7.3 Concurrency and idempotency

> **1.** Begin a PostgreSQL transaction for confirmation.
>
> **2.** Acquire the product-level inventory operation lock, then lock relevant batch-balance rows in a deterministic order (ascending batch_id).
>
> **3.** Recalculate current eligibility and FEFO/FIFO allocation on the server after locks are acquired.
>
> **4.** Validate requested quantity, expiry, historical balance and shortfall rules.
>
> **5.** Insert movement and allocation rows; update batch_balances in the same transaction.
>
> **6.** Commit all changes together. On any error, roll back all changes.

A unique constraint on (business_id, idempotency_key) prevents duplicate submission from double-clicks or retries. Deadlock or serialization failures may be retried safely using the same idempotency key. The UI preview is advisory; the server allocation at confirmation is authoritative.

# 8. Constraints and indexes

## 8.1 Required constraints

| **Area**             | **Required rule**                                                                                                                                                                                                                         |
|----------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Tenant integrity     | Related rows must belong to the same business. Use composite foreign keys where appropriate, not only independent single-column FKs.                                                                                                      |
| Product/batch match  | Each allocation batch must belong to the same business and product as its stock movement.                                                                                                                                                 |
| Product units        | Product base unit is valid; conversion factor \> 0; active conversion unique per product/input unit.                                                                                                                                      |
| Receipt state        | Only confirmed receipt movements create effective stock. Draft/cancelled goods receipts do not affect balances.                                                                                                                           |
| Quantity             | Input/requested quantities \> 0; allocation delta \<\> 0; cached on-hand \>= 0. Unit precision enforced in API and validated before write.                                                                                                |
| Expiry fields        | Expiry precision and expiry_date/expires_at nullability must agree.                                                                                                                                                                       |
| Event-time precision | date_only requires transaction_at NULL; exact/approximate requires transaction_at NOT NULL. transaction_date must match the business-local date where an instant is present. Non-null same_day_order is unique per business/product/date. |
| Receipt linkage      | A stock movement linked to goods_receipts must be a receipt line for the same business; only confirmed receipt headers can affect stock.                                                                                                  |
| Reversals            | Cumulative reversed allocation cannot exceed original allocation quantity.                                                                                                                                                                |
| Shortfalls           | Resolution sum cannot exceed original shortfall; one shortfall per movement.                                                                                                                                                              |
| Cost transitions     | Cost state moves only unknown/provisional → confirmed through controlled audited procedure.                                                                                                                                               |
| Idempotency          | Unique (business_id, idempotency_key).                                                                                                                                                                                                    |
| Audit                | Audit rows append-only; sensitive changes capture old/new values.                                                                                                                                                                         |

## 8.2 Recommended indexes

| **Table**            | **Index / uniqueness**                                                                                 | **Why**                                         |
|----------------------|--------------------------------------------------------------------------------------------------------|-------------------------------------------------|
| products             | (business_id, status, name); partial unique (business_id, lower(sku)); partial unique barcode          | Product list, search and duplicate prevention.  |
| batches              | (business_id, product_id); (business_id, expiry_date); partial (business_id, expires_at)               | Product batch view and expiry monitoring.       |
| stock_movements      | (business_id, product_id, transaction_date); UNIQUE (business_id, idempotency_key); (goods_receipt_id) | History, retries and grouped receipt lookup.    |
| movement_allocations | (business_id, batch_id, created_at); (movement_id); (reverses_allocation_id)                           | Batch ledger and reversal validation.           |
| shortfalls           | (business_id, status, created_at); UNIQUE (movement_id)                                                | Dashboard open-shortfall queue.                 |
| goods_receipts       | (business_id, received_date, status); partial unique invoice key where supplier/invoice present        | Receiving history and duplicate invoice checks. |
| audit_logs           | (business_id, entity_type, entity_id, created_at); (actor_user_id, created_at)                         | Audit history lookup.                           |

Exact index expressions and partial uniqueness conditions will be finalized in the SQL migration after the review is approved. Query plans should be checked with realistic sample data rather than adding every possible index in advance.

# 9. How the schema supports the main workflows

## 9.1 Grouped goods receipt

> **1.** Create a goods_receipts header with status=draft, supplier/invoice details and business-local received date/time precision.
>
> **2.** Create one or more draft stock_movements for product receipt lines, linked through goods_receipt_id. Each line preserves input unit and conversion snapshot.
>
> **3.** For each expiry/batch split, create the corresponding batch detail and planned allocation. Draft data is not included in stock balances.
>
> **4.** On confirmation, validate all lines, create confirmed allocation entries and batch balance rows, and change the receipt status to confirmed within one transaction.
>
> **5.** If any line fails validation, the entire confirmation is rolled back; the draft remains available for correction.

## 9.2 Usage and FEFO

> **1.** User proposes product, input quantity/unit and transaction date/time precision.
>
> **2.** Backend converts input quantity to base quantity using the conversion selected for that transaction.
>
> **3.** Backend finds eligible batches and sorts expiring batches by earliest expiry; same expiry breaks ties by receipt event date/time. Non-expiry products use FIFO.
>
> **4.** Show allocation preview. At confirmation, lock, recalculate and validate again.
>
> **5.** Write one stock_movements row and one movement_allocations row per affected batch. Create a shortfall only if the owner explicitly chooses Record Anyway.

## 9.3 Waste and later invoice

> **1.** Waste movement is allocated to one or more selected batches; the user confirms the proposed batch split.
>
> **2.** Allocation cost status reflects the batch cost status at the time of entry.
>
> **3.** If cost is unknown/provisional, later invoice entry triggers controlled valuation reconciliation. Audit history preserves who reconciled and which values changed.

## 9.4 Backdated event

> **1.** Store the event date/time separately from created_at. If exact time is unknown, preserve date_only rather than inventing a timestamp.
>
> **2.** Reconstruct the affected batch timeline and validate balances at all subsequent event points.
>
> **3.** If a date-only event's sequence is material and cannot be established, block automatic confirmation and request explicit sequence resolution.

# 10. Schema readiness versus build scope

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>SCHEMA FIRST, UI IN STAGES</strong></p>
<p>The database may include fields and tables for later exception handling and automation. Milestone 1 should expose only the reliable core workflow. Do not build every advanced screen just because the schema supports it.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

| **Capability**            | **Milestone 1 demo**                                     | **Milestone 2 / later**                                        |
|---------------------------|----------------------------------------------------------|----------------------------------------------------------------|
| Products and storage      | Build                                                    | Enhancements as needed                                         |
| Grouped receipt           | Basic create and confirm; supplier/invoice optional      | Draft editing and richer receipt reconciliation                |
| Unit conversion           | Base unit and common conversion; snapshot every movement | Advanced supplier-specific packaging management                |
| Expiry                    | Date-based expiry and warning defaults                   | Exact date-time expiry workflows for short-life prepared foods |
| FEFO/FIFO                 | Build and test                                           | Manual override and advanced reconciliation                    |
| Usage and waste           | Manual entry; multi-batch allocation                     | Backdated exception workflows and advanced corrections         |
| Cost                      | Capture known cost; show missing-cost count              | Invoice-driven cost reconciliation workflow                    |
| Shortfalls                | May be schema-present; UI only if needed for demo        | Full lifecycle and dashboard reconciliation queue              |
| Reversals and adjustments | Basic safe corrections only if time permits              | Full partial reversal and audit workflows                      |
| Source/review/confidence  | manual/confirmed defaults; confidence NULL               | CV/POS/scale proposal review                                   |
| IoT/CV/AI                 | Not implemented                                          | Future integrations                                            |

# 11. Decisions to confirm during review

The following choices are proposed in Draft 1.1 and should be explicitly reviewed before SQL generation:

| **Decision**              | **Proposed default**                                                                                               | **Review question**                                                                                               |
|---------------------------|--------------------------------------------------------------------------------------------------------------------|-------------------------------------------------------------------------------------------------------------------|
| Internal base unit        | Use a stable base unit per product (e.g. kg, litre, piece); package inputs convert to it.                          | Is this sufficient for the planned demo products, or should mass/volume use smaller canonical units such as g/ml? |
| Date-only event ordering  | Do not assume start/end of day. Require explicit same-day sequence when it affects balances.                       | Is a manual sequence-resolution step acceptable for late-entry cases?                                             |
| Expiry scope              | Support date and exact date-time in schema; Milestone 1 uses date-based expiry.                                    | Are prepared-food/hour-based expiry records needed for Review 1, or only future support?                          |
| Goods receipt granularity | One receipt header groups product movements; multiple batch allocations can sit under a product movement.          | Does this match how the demo will receive stock?                                                                  |
| Cost reconciliation       | Allow unknown/provisional values to become confirmed with audit trail; confirmed cost is not silently overwritten. | Should the demo include invoice reconciliation or only schema support?                                            |
| Role scope                | Owner and staff; sensitive actions restricted to owner.                                                            | Will Review 1 demonstrate one owner account only, or owner + staff?                                               |

# 12. Approval gate and next steps

| **Step** | **Deliverable**                                                                  | **Status**              |
|----------|----------------------------------------------------------------------------------|-------------------------|
| 1        | Review Draft 1.1 table structure and relationships                               | Pending user review     |
| 2        | Resolve the six review decisions in Section 11                                   | Pending                 |
| 3        | Prepare PostgreSQL CREATE TABLE statements, foreign keys, checks and indexes     | Not started             |
| 4        | Run migrations and inspect actual schema                                         | Not started             |
| 5        | Seed test business, products, batches and movements                              | Not started             |
| 6        | Test receipt, conversion, FEFO, waste, cost, shortfall and concurrency scenarios | Not started             |
| 7        | Proceed to API endpoint specification                                            | After database approval |

Recommendation: approve the logical model only after reviewing the six decisions above. Then generate the SQL migration as a separate, testable artifact. The database design is not finalized until the migration runs successfully and sample inventory scenarios pass.

End of Database Design Draft 1.1
