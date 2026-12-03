<!-- Source: FreshTrack_v1_Final_Implementation_Plan.docx | Converted to GitHub-flavoured Markdown. -->

> **Agent note:** This is the overall implementation plan and milestone source. Its database-design chapters (Sections 6–8) describe an earlier 13-table baseline. For the current database structure, use `03_Database_Design_Draft_1.1.md` together with `04_Database_Design_Amendment_Draft_1.2.md`. Do not treat the older 13-table ERD or table inventory in this plan as the live schema.

**FRESH TRACK**

**Version 1  
Implementation Plan**

Perishable inventory management and food-waste tracking

| **PRODUCTS** | **BATCHES + FEFO** | **WASTE + REPORTS** |
|--------------|--------------------|---------------------|

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>PROJECT DIRECTION</strong></p>
<p>Build a dependable inventory-management engine first. The first version will manage products, batches, stock movements, expiry, FEFO/FIFO allocation and waste. AI, computer vision, deep learning and hardware are future integrations that will use the same validated stock-movement pipeline.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

| **DOCUMENT DETAIL**     | **VALUE**                                                      |
|-------------------------|----------------------------------------------------------------|
| **Document status**     | Finalized v1 implementation plan                               |
| **Technology stack**    | PERN: React · Node.js · Express · PostgreSQL                   |
| **Document date**       | 2 December 2026                                                |
| **Primary deliverable** | Functional Review 1 demonstration and extensible v1 foundation |

**Development principle**

**Keep inventory calculations deterministic and auditable. Use AI or sensors to propose information later; do not let them replace the stock ledger.**

# 1. Executive summary

FreshTrack is a web application for small grocery stores, cafés and canteens to manage perishable inventory. It records products, incoming batches, expiry dates, stock usage, waste and stock adjustments. Its core purpose is to maintain a reliable history of each quantity of stock from receipt to final use or disposal.

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>V1 PRODUCT PROMISE</strong></p>
<p>A user can add a product, receive stock into a batch, see expiry status, record usage with FEFO/FIFO allocation, record waste and understand the remaining stock and known waste cost.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

## 1.1 Goals

- Maintain product-level and batch-level inventory separately.

- Track the quantity and expiry information of every stock batch.

- Apply FEFO to expiry-tracked products and FIFO to products without expiry tracking.

- Record all stock changes in a traceable movement ledger.

- Show on-hand, available, expired and unknown-expiry stock distinctly.

- Record waste and calculate cost only where a valid purchase-cost snapshot exists.

- Keep the backend extensible for future CV, AI, POS and hardware inputs.

## 1.2 Out of scope for v1

- Computer vision, OCR, deep-learning models or automated spoilage classification.

- AI/RAG food-storage recommendations or predictive purchasing.

- RFID, weighing scales, IoT sensors or automatic shelf counting.

- POS integration, multi-branch operations and advanced supplier procurement.

- Claims that the application guarantees food safety or prevents all waste.

## 1.3 Scope and implementation milestones

| **Milestone**               | **Focus**                                                                                         | **Outcome**                                            |
|-----------------------------|---------------------------------------------------------------------------------------------------|--------------------------------------------------------|
| **M1 — Core workflow**      | Products, receipts, batches, expiry, FEFO/FIFO usage, waste, dashboard and persistence.           | A complete happy-path demo with realistic sample data. |
| **M2 — Exception handling** | Backdating, shortfalls, adjustments, reversals, audit, permissions, overrides and reconciliation. | A robust workflow that handles operational exceptions. |

*The database is designed for both milestones now. The interface and business logic will be implemented in the order above to control scope.*

# 2. Technology stack and application architecture

The selected stack is PERN: PostgreSQL, Express, React and Node.js. PostgreSQL is chosen because FreshTrack has strongly related data: products, batches, movements, allocations and waste. React supports an interactive dashboard. Node.js and Express keep the frontend and backend in JavaScript, reinforcing the existing MERN learning path. The first demo will use one business account, while business_id relationships prepare the schema for multiple businesses later.

| **Layer**           | **Selected technology** | **Responsibility**                                                          |
|---------------------|-------------------------|-----------------------------------------------------------------------------|
| **Frontend**        | React + JavaScript      | Pages, forms, tables, dashboard, alerts and user interactions.              |
| **Styling**         | CSS Modules             | Component-level styling without adding a mandatory UI framework.            |
| **Routing**         | React Router            | Navigation between dashboard, products, batches, movements and reports.     |
| **Backend**         | Node.js + Express       | REST APIs, authentication, validation, permissions and inventory rules.     |
| **Database access** | node-postgres (\`pg\`)  | Parameterized SQL queries and explicit PostgreSQL transactions.             |
| **Database**        | PostgreSQL              | Relational records, constraints, movement ledger, transactions and reports. |
| **API format**      | REST + JSON             | Consistent communication between React and Express.                         |

## 2.1 Why this combination

- PostgreSQL: product-to-batch-to-movement relationships are relational and benefit from foreign keys, constraints and transactions.

- React: reusable components suit data-heavy pages, forms and an interactive dashboard.

- Node.js + Express: one primary language across frontend and backend; sufficient for CRUD, stock calculations and REST APIs.

- Python is not required for v1. A separate Python service can be introduced later for CV, OCR or ML without replacing the inventory backend.

## 2.2 Architecture

<img src="assets/implementation/media/image1.png" title="FreshTrack v1 application architecture" style="width:6.3in;height:4.22428in" alt="Architecture diagram showing the React frontend communicating with a Node.js and Express REST API, application modules and PostgreSQL; future CV, AI, POS and hardware inputs use the same validated movement API." />

*Figure 1. FreshTrack v1 architecture. Future input services are shown for extension planning only.*

## 2.3 Implementation conventions

| **Concern**               | **Decision**                                                                                                                                            |
|---------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------|
| **Application structure** | Modular monolith: one Express backend with separate product, batch, movement, expiry, waste and report modules.                                         |
| **Database access**       | Use \`pg\` and parameterized SQL. Keep SQL in repository/data-access modules; use numbered SQL migration files.                                         |
| **Frontend data flow**    | Use Fetch API for REST calls. Use React state for page state and Context for authenticated-user/business context; no Redux in v1.                       |
| **Input validation**      | Validate inputs in Express before database writes; enforce critical constraints again in PostgreSQL.                                                    |
| **Authentication**        | Hash passwords with bcrypt. Use a short-lived JWT in an HTTP-only cookie (Secure in production, SameSite configured); never store plain-text passwords. |
| **Deployment**            | Develop and test locally first. Choose hosting after the core workflow is stable.                                                                       |

# 3. End-to-end user workflow

The product catalog and stock batches are separate. A product describes what an item is; a batch describes a specific quantity received or identified at a particular time with its own expiry and cost details.

| **Step**          | **User action**                                                       | **FreshTrack result**                                                                                  |
|-------------------|-----------------------------------------------------------------------|--------------------------------------------------------------------------------------------------------|
| **1. Product**    | Create or quick-add a product.                                        | Product record is created. No stock is added.                                                          |
| **2. Receive**    | Enter quantity, transaction date, expiry, cost and supplier if known. | A receipt movement, a batch and a positive allocation are saved.                                       |
| **3. Monitor**    | Open inventory or expiry alerts.                                      | FreshTrack calculates batch status and distinguishes available, expired and unknown-expiry quantities. |
| **4. Use / sell** | Enter a product and quantity; review allocation preview.              | Backend applies FEFO/FIFO, validates the batches and records negative allocations.                     |
| **5. Waste**      | Choose a product, reason and quantity; review suggested batches.      | Waste movement and batch-level deductions are saved with cost snapshots where available.               |
| **6. Review**     | Open dashboard and reports.                                           | Show current stock, expiry actions, usage, waste and movement history.                                 |

## 3.1 Product management

Required fields: product name, measurement unit and tracks-expiry flag. Category is optional and defaults to “Uncategorized”. SKU, barcode, description, default storage location, default shelf life and per-product warning period are optional.

- Allow “Add new product” from the receiving screen so the user does not lose the receiving workflow.

- A product can be Active, Discontinued or Archived. Discontinued products cannot receive new stock but existing stock can still be used, wasted or adjusted. Archive only when on-hand stock is zero.

- A product’s unit is locked after its first batch exists. A controlled migration is required to change it.

## 3.2 Receiving and batch creation

| **Entry type**    | **Purpose**                                                      | **Batch origin** |
|-------------------|------------------------------------------------------------------|------------------|
| **Receipt**       | Normal incoming stock, usually from a supplier.                  | Purchase         |
| **Opening stock** | Stock already present when the business starts using FreshTrack. | Opening          |
| **Found stock**   | Previously unrecorded physical stock discovered later.           | Found            |

Every receipt creates a separate batch. Opening stock may have an estimated expiry or unknown expiry and may have no purchase cost. Found stock must be recorded as a separate batch; an adjustment cannot create a batch.

Batch fields include product, origin movement, origin type, optional supplier batch code, expiry date, estimated-expiry flag, purchase cost per unit, supplier name and optional batch-specific storage location.

## 3.3 Expiry and stock status

| **Status / quantity** | **Definition**                                                                                           |
|-----------------------|----------------------------------------------------------------------------------------------------------|
| **Depleted**          | Batch on-hand quantity is zero. This status takes precedence over expiry.                                |
| **Expired**           | Expiry date is before the shop’s local date.                                                             |
| **Expires today**     | Expiry date equals the shop’s local date; it remains eligible for normal use until the end of that date. |
| **Expiring soon**     | Expiry date is within the configured warning window after today.                                         |
| **Normal**            | Expiry date is beyond the warning window.                                                                |
| **Expiry unknown**    | Expiry is tracked for the product, but this batch has no verified expiry date.                           |
| **Not tracked**       | The product does not use expiry tracking; FIFO applies.                                                  |

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>QUANTITY DEFINITIONS</strong></p>
<p>On-hand = all remaining physical quantity, including expired and unknown-expiry stock. Available = stock eligible for normal automatic allocation. Expired and unknown-expiry quantities are displayed separately; unknown-expiry stock requires verification or an authorized override before allocation.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

# 4. Stock usage, FEFO/FIFO and waste

## 4.1 FEFO and FIFO allocation

FEFO means First Expired, First Out. For expiry-tracked products, FreshTrack allocates from the batch with the earliest expiry date first. If two batches have the same expiry date, the earlier-received batch is first. Products that do not track expiry use FIFO: earliest-received batch first.

| **Product configuration**                | **Automatic allocation rule**                 | **Exception**                                                               |
|------------------------------------------|-----------------------------------------------|-----------------------------------------------------------------------------|
| **tracks_expiry = true; expiry known**   | FEFO: earliest expiry, then earliest receipt. | Expired stock is excluded. Unknown-expiry stock is excluded until verified. |
| **tracks_expiry = true; expiry unknown** | No automatic allocation from that batch.      | Verify expiry or use an authorized manual override with a reason.           |
| **tracks_expiry = false**                | FIFO: earliest receipt first.                 | Expiry date is not required.                                                |

## 4.2 Usage workflow

> **1.** User selects a product, enters a positive quantity, transaction date and purpose/reason.
>
> **2.** Frontend requests an allocation preview from the backend.
>
> **3.** Backend returns proposed batch deductions (batch, expiry, available quantity and allocated quantity).
>
> **4.** User reviews and confirms. Manual batch override requires an authorized role and a recorded reason.
>
> **5.** At confirmation, backend locks the relevant balances, recalculates allocation and validates the request again.
>
> **6.** Movement header, batch allocations and cached balance updates are committed in one PostgreSQL transaction.

## 4.3 Insufficient stock and shortfalls

If requested usage exceeds eligible batch stock, FreshTrack must not silently create negative batch quantities or save a hidden partial deduction. It displays the shortfall and offers three options: reduce quantity; add/correct the missing receipt and retry; or record anyway, which requires owner authorization and creates an unreconciled shortfall.

| **Shortfall state**    | **Meaning**                                                                             |
|------------------------|-----------------------------------------------------------------------------------------|
| **Open**               | Unallocated reported usage still needs investigation.                                   |
| **Partially resolved** | Some of the original shortfall has been reconciled.                                     |
| **Resolved**           | The complete shortfall has been reconciled against a valid historical batch allocation. |
| **Written off**        | The discrepancy is acknowledged but remains unassigned to a specific batch.             |
| **Cancelled**          | The relevant reported usage/shortfall was corrected or reversed.                        |

A later-entered receipt can reconcile a shortfall only when its truthful transaction date is on or before the original usage date and the batch passes historical balance validation. The new receipt creates a batch; a negative allocation is then linked to the original usage movement and the shortfall resolution references that allocation. Open shortfalls appear on the dashboard and reconciliation report. Batch on-hand remains the sum of batch-linked allocations; an unallocated shortfall is shown separately as reported usage that cannot yet be assigned to a batch. When open or written-off shortfalls exist, the dashboard must label the batch total as batch-tracked on-hand and display the discrepancy beside it rather than presenting the number as a complete stock picture. A write-off closes the investigation status but does not invent a batch allocation.

## 4.4 Waste workflow

> **1.** User selects a product, enters a positive waste quantity, reason and transaction date.
>
> **2.** FreshTrack suggests batch allocation by expiry priority and displays the remaining quantity of each batch.
>
> **3.** User reviews or selects the actual affected batches; multi-batch waste is supported.
>
> **4.** Backend revalidates quantities and commits the waste movement and negative allocations.
>
> **5.** Each waste allocation stores the batch purchase-cost snapshot and calculated cost amount when known.

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>COST REPORTING RULE</strong></p>
<p>Never present priced waste as the complete waste cost when some records have no purchase cost. Show the known cost, the number of priced records and the number of unpriced records. A later batch-cost edit does not rewrite an existing waste-cost snapshot.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

# 5. Exceptions, corrections and controls

## 5.1 Transaction dates and backdating

| **Field**              | **Meaning**                                                                   |
|------------------------|-------------------------------------------------------------------------------|
| **transaction_at**     | When the stock event actually happened; stored as a timestamp with time zone. |
| **created_at**         | When the event was entered into FreshTrack.                                   |
| **created_by_user_id** | The authenticated user who entered the record.                                |

- Transaction date defaults to the current date in the business timezone, Asia/Kolkata, and cannot be in the future.

- Backdating beyond seven calendar days requires owner authorization. A warning is shown for older entries.

- Expiry eligibility is evaluated using the transaction’s local date. “Expires today” stock is eligible through that date.

- A backdated allocation is an approximation of what was physically picked. FreshTrack validates the complete chronological balance history for each affected batch, not just today’s balance.

- If any later balance would become negative, the backdated transaction is blocked until the conflicting history is corrected.

## 5.2 Stock adjustments and found stock

| **Adjustment mode**     | **Workflow**                                                                                                                                       |
|-------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------|
| **Change by quantity**  | Choose an existing batch, enter a positive or negative change, select a mandatory reason and add notes if needed.                                  |
| **Set actual quantity** | Enter the physically counted quantity; FreshTrack calculates the difference from the current cached quantity.                                      |
| **Found stock**         | Create a separate Found Stock batch with a truthful discovery date and available expiry/cost information. Do not use adjustment to create a batch. |

Adjustment reason codes: count correction, found stock (not used for batch creation), data-entry mistake, lost or stolen, supplier return and other. The adjustment reason is mandatory.

## 5.3 Reversals and record corrections

- Movements are not silently edited or deleted. A correction is represented by a linked reversal or a new adjustment.

- A multi-batch movement can be partially reversed at allocation level. Total reversed quantity cannot exceed the original allocation quantity.

- A reversal carries its own transaction date, defaults to today and appears in the period when the correction was recorded.

- A reversal cannot itself be reversed. A further correction requires a new audited movement.

- Reversing usage restores quantity to the original batch. If that batch is now expired, the restored quantity remains expired and is not automatically available for use.

- A usage shortfall has no batch quantity to restore. It must be cancelled or corrected through its linked shortfall record.

## 5.4 Product and batch edits

- Product unit is locked after the first batch is created; controlled migration is required to change it.

- Batch expiry, supplier and purchase-cost fields may be corrected by an owner, with old value, new value, user, timestamp and reason recorded in the audit log.

- Batch quantity is never overwritten directly after movements exist; use an adjustment.

- Waste cost snapshots remain fixed even if the batch purchase cost is corrected later.

## 5.5 Roles and sensitive actions

| **Action**                                               | **Owner** | **Staff**   |
|----------------------------------------------------------|-----------|-------------|
| **Normal receipt, usage, waste and product maintenance** | Allowed   | Allowed     |
| **Backdate up to 7 days**                                | Allowed   | Allowed     |
| **Backdate beyond 7 days**                               | Allowed   | Not allowed |
| **FEFO override / record usage despite shortfall**       | Allowed   | Not allowed |
| **Adjustments, reversals, cost/expiry corrections**      | Allowed   | Not allowed |
| **Manage members / archive products**                    | Allowed   | Not allowed |

# 6. PostgreSQL database design

> **Superseded schema material:** Sections 6–8 in this implementation plan reflect the earlier 13-table database baseline. Do not use their table count, ERD or field definitions to modify the current database. Use `03_Database_Design_Draft_1.1.md` and `04_Database_Design_Amendment_Draft_1.2.md` for the later schema design and observed implementation amendments. The rest of this implementation plan remains relevant as the v1 product/build plan.


The database uses UUID primary keys, explicit foreign keys, numeric quantities, date/time fields and append-only movement history. The conceptual design contains 13 core tables. Detailed constraints, indexes and SQL migration scripts are created during the database implementation step.

<img src="assets/implementation/media/image2.png" title="FreshTrack v1 conceptual entity relationship diagram" style="width:6.35in;height:4.03258in" alt="Entity relationship diagram showing the 13 FreshTrack tables and their relationships: businesses, users, membership, units, locations, products, batches, movements, allocations, shortfalls, resolutions, cached balances and audit logs." />

*Figure 2. Conceptual ERD. Dashed/dotted relationships indicate user attribution or reversal links.*

## 6.1 Table inventory

| **\#** | **Table**             | **Purpose**                                                                   |
|--------|-----------------------|-------------------------------------------------------------------------------|
| **1**  | businesses            | Business configuration: timezone, currency and default expiry warning period. |
| **2**  | users                 | User identity and password hash.                                              |
| **3**  | business_members      | User-to-business membership and owner/staff role.                             |
| **4**  | storage_locations     | Business storage areas.                                                       |
| **5**  | measurement_units     | Allowed units and decimal precision.                                          |
| **6**  | products              | Product catalog and expiry/unit configuration.                                |
| **7**  | batches               | Separate stock lots with expiry, cost and origin.                             |
| **8**  | stock_movements       | Transaction headers and event metadata.                                       |
| **9**  | movement_allocations  | Batch-level signed quantity changes.                                          |
| **10** | shortfalls            | Unallocated quantity from a confirmed usage entry.                            |
| **11** | shortfall_resolutions | Reconciliation, write-off or cancellation history.                            |
| **12** | batch_balances        | Cached current on-hand quantity per batch.                                    |
| **13** | audit_logs            | Append-only record of important field changes and actions.                    |

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>CORE DATA MODEL</strong></p>
<p>stock_movements is the transaction header. movement_allocations records which batches changed and by how much. shortfalls records the part of a confirmed usage that could not be assigned to a batch. These are separate tables because one movement can affect multiple batches and can have an unresolved portion.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

# 7. Core table fields and relationships

## 7.1 Business, user and reference tables

| **Table**             | **Important fields**                                                               | **Rules**                                                                                               |
|-----------------------|------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------|
| **businesses**        | id UUID PK; name; timezone; currency_code; default_expiry_warning_days; created_at | Timezone defaults to Asia/Kolkata; currency defaults to INR; default warning period defaults to 7 days. |
| **users**             | id UUID PK; full_name; email; password_hash; is_active; created_at                 | Email is unique; password is hashed, never plain text.                                                  |
| **business_members**  | business_id UUID FK; user_id UUID FK; role; status; joined_at                      | Composite PK (business_id, user_id); role limited to owner or staff.                                    |
| **storage_locations** | id UUID PK; business_id FK; name; is_active; created_at                            | Name unique within a business where appropriate.                                                        |
| **measurement_units** | unit_code PK; display_name; decimal_places; fractional_allowed                     | Seed fixed units such as kg, litre, piece, packet and box.                                              |

## 7.2 Product and batch tables

| **Table**    | **Important fields**                                                                                                                                                                                             | **Rules**                                                                                                                                                  |
|--------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **products** | id UUID PK; business_id FK; name; category; description; sku; barcode; unit_code FK; tracks_expiry; default_shelf_life_days; expiry_warning_days; default_storage_location_id FK; status; created_at; updated_at | Name, unit and tracks_expiry required. Category defaults to Uncategorized. Expiry warning may override the business default. Unit locks after first batch. |
| **batches**  | id UUID PK; business_id FK; product_id FK; origin_movement_id FK; origin_type; batch_code; expiry_date; expiry_is_estimated; purchase_cost_per_unit; supplier_name; storage_location_id FK; created_at           | Origin type: purchase, opening or found. Expiry may be null for unknown or not-tracked stock. Each receipt creates a new batch.                            |

## 7.3 Movement and allocation tables

| **Table**                | **Important fields**                                                                                                                                                                                                                                    | **Rules**                                                                                                                                                 |
|--------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------------------------------------------------------------------------------------------------------------------|
| **stock_movements**      | id UUID PK; business_id FK; product_id FK; movement_type; reason_code; requested_quantity; transaction_at; created_at; created_by_user_id FK; source; review_status; idempotency_key; override_reason; confidence_score; reverses_movement_id FK; notes | One product per movement. Movement types: receipt, opening_stock, found_stock, usage, waste, adjustment, reversal. Unique (business_id, idempotency_key). |
| **movement_allocations** | id UUID PK; business_id FK; movement_id FK; batch_id FK; quantity_delta; allocation_method; reverses_allocation_id FK; unit_cost_snapshot; cost_amount_snapshot; created_at; created_by_user_id FK                                                      | Signed quantity: positive adds stock, negative deducts. Waste allocations preserve cost snapshots. Partial reversals reference original allocation.       |

# 8. Supporting tables, constraints and accounting rules

| **Table**                 | **Important fields**                                                                                                                                 | **Rules**                                                                                                                                                      |
|---------------------------|------------------------------------------------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------|
| **shortfalls**            | id UUID PK; business_id FK; movement_id FK; original_quantity; status; created_at                                                                    | At most one shortfall per usage movement. Outstanding quantity is derived from original quantity minus resolutions.                                            |
| **shortfall_resolutions** | id UUID PK; business_id FK; shortfall_id FK; resolution_type; quantity; movement_allocation_id FK nullable; created_at; created_by_user_id FK; notes | Resolution type: allocation_reconciliation, written_off or cancellation. Allocation link is required for reconciliation and absent for write-off/cancellation. |
| **batch_balances**        | batch_id UUID PK/FK; business_id FK; on_hand_quantity; updated_at; last_reconciled_at                                                                | Cached balance only. Ledger allocations are authoritative. Cache updated in same DB transaction and periodically reconciled.                                   |
| **audit_logs**            | id UUID PK; business_id FK; actor_user_id FK; action; entity_type; entity_id; old_values JSONB; new_values JSONB; created_at                         | Append-only. Used for product/batch corrections and sensitive actions.                                                                                         |

## 8.1 Movement taxonomy

| **Concept**       | **Examples**                                                                                   | **Meaning**                                              |
|-------------------|------------------------------------------------------------------------------------------------|----------------------------------------------------------|
| **Movement type** | receipt, opening_stock, found_stock, usage, waste, adjustment, reversal                        | What happened to inventory.                              |
| **Reason code**   | spoiled, expired, sale, internal_use, count_correction, lost_or_stolen, supplier_return, other | Why it happened. Allowed values depend on movement type. |
| **Batch origin**  | purchase, opening, found                                                                       | How the batch entered the inventory.                     |

For v1, source is manual and review_status is confirmed. The schema reserves future source values such as import, POS, CV, scale, RFID and system, plus pending/rejected review states and a nullable confidence_score. The idempotency_key is required for every stock mutation and unique within a business.

## 8.2 Quantity and accounting rules

- Quantity columns use NUMERIC(14,3); application validation enforces the unit-specific precision. Piece/packet/box quantities must be whole numbers.

- Remaining batch quantity = sum of all confirmed allocation quantity_delta values for that batch, including receipts, usage, waste, adjustments and reversals.

- batch_balances.on_hand_quantity is a cached copy of that ledger-derived balance. It is never the source of truth.

- Available quantity is calculated from on-hand stock and expiry eligibility. Expired stock and unknown-expiry stock are shown separately.

- The product’s effective location is the batch location when set; otherwise use the product default location.

- The product warning period is its expiry_warning_days when set; otherwise use businesses.default_expiry_warning_days.

## 8.3 Essential database constraints and indexes

| **Area**                | **Constraint / index**                                                                                                                      |
|-------------------------|---------------------------------------------------------------------------------------------------------------------------------------------|
| **Identity**            | UUID primary keys; foreign keys; unique user email; composite membership primary key.                                                       |
| **Business isolation**  | Use business_id on business-owned records. Validate that linked product, batch, movement and user membership belong to the same business.   |
| **Idempotency**         | UNIQUE (business_id, idempotency_key) on stock_movements.                                                                                   |
| **Movement integrity**  | Positive requested quantities; allowed movement types; signed allocation direction consistent with movement type.                           |
| **Stock safety**        | No confirmed batch balance below zero. Validate chronological balances for every affected batch when backdating.                            |
| **Reversal integrity**  | Sum of reversals cannot exceed original allocation quantity. Reversal records cannot themselves be reversed.                                |
| **Shortfall integrity** | Sum of resolutions cannot exceed the original shortfall quantity.                                                                           |
| **Query performance**   | Indexes on (business_id, product_id), (product_id, expiry_date), (business_id, transaction_at), movement_id, batch_id and shortfall status. |

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>DATABASE TRANSACTION RULE</strong></p>
<p>A confirmed stock operation must save its movement header, allocations, shortfall/resolution records (when relevant) and cached balance changes atomically. If any validation or write fails, the whole database transaction is rolled back.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

# 9. Backend API plan

React communicates with Express using REST endpoints and JSON. Inventory writes are processed by the backend; React must never calculate or directly update authoritative batch balances.

| **Method + endpoint**                      | **Purpose**                                             | **Milestone** |
|--------------------------------------------|---------------------------------------------------------|---------------|
| **POST /api/auth/login**                   | Authenticate user.                                      | M1            |
| **POST /api/auth/logout**                  | End authenticated session.                              | M1            |
| **GET /api/auth/me**                       | Return current user and business role.                  | M1            |
| **GET /api/products**                      | List/search/filter products.                            | M1            |
| **POST /api/products**                     | Create product, including quick-add from receiving.     | M1            |
| **GET /api/products/:id**                  | Get product details.                                    | M1            |
| **PATCH /api/products/:id**                | Update permitted product fields.                        | M1 / M2 rules |
| **GET /api/batches**                       | List batches with product, quantity and expiry filters. | M1            |
| **POST /api/stock/receipts**               | Create normal receipt and batch.                        | M1            |
| **POST /api/stock/opening-stock**          | Create opening-stock batch.                             | M1            |
| **POST /api/stock/usages/preview**         | Return proposed FEFO/FIFO allocation.                   | M1            |
| **POST /api/stock/usages**                 | Confirm usage; reallocate and validate server-side.     | M1            |
| **POST /api/stock/waste/preview**          | Suggest batch allocation for waste.                     | M1            |
| **POST /api/stock/waste**                  | Confirm waste and save cost snapshots.                  | M1            |
| **GET /api/dashboard/summary**             | Current inventory, expiry and waste summary.            | M1            |
| **GET /api/reports/expiry**                | Expiry report.                                          | M1            |
| **GET /api/reports/waste**                 | Waste report with priced/unpriced counts.               | M1            |
| **GET /api/reports/stock**                 | Stock-on-hand report.                                   | M1            |
| **GET /api/reports/movements**             | Batch movement history.                                 | M1            |
| **POST /api/stock/adjustments**            | Record quantity adjustment or set actual quantity.      | M2            |
| **POST /api/stock/found-stock**            | Create found-stock batch.                               | M2            |
| **POST /api/stock/reversals**              | Create full or partial linked reversal.                 | M2            |
| **POST /api/stock/shortfalls/:id/resolve** | Reconcile, write off or cancel shortfall.               | M2            |
| **GET /api/stock/shortfalls**              | List open and partially resolved shortfalls.            | M2            |
| **GET /api/audit-logs**                    | View permitted audit history.                           | M2            |

*All mutation endpoints require authentication, server-side role checks, input validation and an idempotency key. The backend returns a consistent response containing the movement ID, allocations, current balances and any warning or shortfall details.*

## 9.1 Example usage request/response concept

| **Request from React**                                         | **Response from Express**                                                                                                                                                                               |
|----------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| product_id, quantity, transaction_at, purpose, idempotency_key | movement_id; confirmed status; requested quantity; allocation list containing batch ID, expiry date and deducted quantity; resulting batch balances; shortfall details if record-anyway was authorized. |

# 10. Frontend page and navigation plan

| **Page**                | **Main content and actions**                                                                          | **Primary data**                                         |
|-------------------------|-------------------------------------------------------------------------------------------------------|----------------------------------------------------------|
| **Login**               | Email/password; account authentication.                                                               | users, business_members                                  |
| **Dashboard**           | Summary cards, expiry alerts, recent receipts/usage/waste, quick actions.                             | products, batches, batch_balances, movements, shortfalls |
| **Products**            | Search/filter product list; create, view, edit and discontinue.                                       | products, measurement_units, storage_locations           |
| **Product details**     | Product information, batch list, current quantities and movement history.                             | products, batches, balances, movements                   |
| **Receive stock**       | Select or quick-add product; receipt type; quantity; received date; expiry; cost; supplier; location. | products, stock_movements, batches, allocations          |
| **Inventory / batches** | Filter by product, expiry status, location; inspect batch details.                                    | batches, batch_balances                                  |
| **Record usage**        | Select product, quantity, date and reason; allocation preview; confirm.                               | movements, allocations                                   |
| **Record waste**        | Select product, quantity, reason; batch suggestions/selection; confirm.                               | movements, allocations                                   |
| **Adjustments**         | Change quantity or set actual quantity; mandatory reason.                                             | movements, allocations, audit_logs                       |
| **Expiry alerts**       | Expired, expires today and expiring-soon lists with action links.                                     | batches, balances, products                              |
| **Reports**             | Expiry, waste, stock-on-hand and batch movement reports; date filters.                                | movements, allocations, batches                          |
| **Reconciliation**      | Shortfalls, open discrepancies and resolution actions.                                                | shortfalls, shortfall_resolutions                        |
| **Settings**            | Business defaults, warning period, storage locations and user roles.                                  | businesses, locations, members                           |

## 10.1 Dashboard behavior

- Expiry alerts are clickable: expired batches open the discard workflow; expiring-soon batches open their batch list and usage/waste actions.

- Activity totals (usage and waste) use a selectable date range: today, last 7 days, last 30 days, this month and custom range.

- Current on-hand and expiry status are live snapshots and are not recalculated as historical totals for the selected activity period.

- Display quantities by product and unit. Do not add kilograms, litres and pieces into one meaningless combined quantity.

- Waste cost shows known cost plus priced and unpriced record counts.

## 10.2 Suggested navigation

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>PRIMARY NAVIGATION</strong></p>
<p>Dashboard | Inventory | Products | Stock movements | Waste | Reports | Settings</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

# 11. Development plan and work breakdown

## 11.1 Setup before feature coding

> **1.** Create a Git repository and separate frontend, backend and database/migrations folders.
>
> **2.** Set up the React application and Express server; configure environment variables and local development scripts.
>
> **3.** Create PostgreSQL database and apply the first versioned SQL migration.
>
> **4.** Seed measurement units, one demo business, one owner account and a small set of storage locations.
>
> **5.** Add health-check endpoint and verify React can call Express and Express can query PostgreSQL.

## 11.2 Milestone 1 — Core working application

| **Build order**              | **Tasks**                                                                            | **Completion evidence**                                              |
|------------------------------|--------------------------------------------------------------------------------------|----------------------------------------------------------------------|
| **1. Foundation**            | Repo, React routes, Express modules, PostgreSQL connection, migrations, owner login. | Application starts; login works; database connection verified.       |
| **2. Products**              | Product list, create/edit, quick-add from receiving, unit and expiry settings.       | Create product and see it in the catalog.                            |
| **3. Receiving and batches** | Normal receipt, batch creation, batch list and balance cache.                        | Receive two batches of the same product with different expiry dates. |
| **4. Expiry**                | Dynamic status calculation, expiry filters and alert cards.                          | Statuses respond correctly to dates and warning windows.             |
| **5. Usage / FEFO**          | Allocation preview, server-side FEFO/FIFO allocation, transaction safety.            | Record usage across multiple batches and verify deductions.          |
| **6. Waste**                 | Waste entry, multi-batch allocations, cost snapshot and reports.                     | Record waste and verify batch balance and known cost.                |
| **7. Dashboard**             | Inventory summary, recent activity, expiry actions and basic reports.                | Dashboard matches the underlying ledger and batches.                 |
| **8. QA and demo**           | Persistence, validation, edge-case tests and demo data.                              | End-to-end demo scenario passes after refresh.                       |

## 11.3 Milestone 2 — Exception handling

- Backdated transactions with full chronological balance validation.

- Found Stock workflow; retain Opening Stock as part of the M1 receiving module.

- Adjustments, set-actual-quantity and mandatory reason codes.

- Unreconciled shortfalls, receipt reconciliation, write-off and cancellation.

- Partial reversals, reversal validation and audit history.

- Owner/staff permission enforcement and sensitive-action review.

- Unknown-expiry verification/override, bulk expired-stock disposal and advanced filters.

# 12. Acceptance criteria and test scenarios

A feature is complete only when the interface, API and database agree. The following scenarios are the minimum test set for the v1 demonstration and subsequent exception milestone.

| **ID**    | **Scenario**                                                         | **Expected result**                                                              |
|-----------|----------------------------------------------------------------------|----------------------------------------------------------------------------------|
| **AT-01** | Create a product with expiry tracking and kg unit.                   | Product saved; no stock appears until a batch is received.                       |
| **AT-02** | Quick-add a product during receiving.                                | Product is created and remains selected in the receiving form.                   |
| **AT-03** | Receive two batches of the same product with different expiry dates. | Two separate batches exist with independent quantities and dates.                |
| **AT-04** | Record usage where the earliest-expiring batch is insufficient.      | Allocation consumes that batch first, then the next eligible batch.              |
| **AT-05** | Record usage for a non-expiry-tracked product.                       | FIFO allocation uses earliest received batch first.                              |
| **AT-06** | Record waste across two batches.                                     | Correct batch quantities decrease; costs are snapshotted per priced allocation.  |
| **AT-07** | Refresh the page after movements.                                    | Inventory and movement history persist and match the ledger.                     |
| **AT-08** | Submit the same mutation twice with the same idempotency key.        | Only one movement is created; repeated request returns the original result.      |
| **AT-09** | Two users attempt to use the same remaining stock concurrently.      | Only valid stock is deducted; no batch becomes negative.                         |
| **AT-10** | Enter a backdated transaction that causes a later negative balance.  | Transaction is blocked until the conflicting history is corrected.               |
| **AT-11** | Record usage above available stock using record-anyway.              | Allocated quantity is batch-linked; the remaining quantity is an open shortfall. |
| **AT-12** | Reconcile a shortfall with a truthful earlier receipt.               | Historical allocation is added only if chronological validation succeeds.        |
| **AT-13** | Reverse part of a multi-batch usage.                                 | Only the referenced allocation quantity is restored; original record remains.    |
| **AT-14** | Archive a product with remaining stock.                              | Archiving is blocked until on-hand quantity is zero.                             |
| **AT-15** | Record waste with missing purchase cost.                             | Waste quantity is recorded; dashboard shows cost as unpriced, not zero.          |

## 12.1 Review 1 demonstration script

> **1.** Log in as the demo owner and open the dashboard.
>
> **2.** Create Tomatoes with unit kg and expiry tracking enabled.
>
> **3.** Receive Batch A: 20 kg, expiry 5 December; receive Batch B: 15 kg, expiry 9 December.
>
> **4.** Open the batch list and show separate batch records and expiry statuses.
>
> **5.** Record 25 kg usage; show preview allocating 20 kg from A and 5 kg from B; confirm.
>
> **6.** Verify 10 kg remains in Batch B.
>
> **7.** Record 2 kg waste from the appropriate batch and show the waste cost when known.
>
> **8.** Return to the dashboard and show updated stock, expiry and waste metrics.
>
> **9.** Refresh the browser and demonstrate that the records persist.

# 13. Future extension strategy

Future versions can introduce automation without replacing the v1 inventory engine. Each integration should propose or report an event through the same validated movement API. The backend remains responsible for permissions, validation, batch allocation, movement history and balance updates.

| **Future capability**     | **Possible role**                                                              | **Guardrail**                                                                              |
|---------------------------|--------------------------------------------------------------------------------|--------------------------------------------------------------------------------------------|
| **Computer vision / OCR** | Recognize products, read expiry labels, count visible packaged items.          | Treat results as suggestions; require verification when accuracy or identity is uncertain. |
| **Deep learning**         | Image classification or visual-condition screening.                            | A visual prediction is not a food-safety determination.                                    |
| **AI / RAG**              | Explain storage guidance using retrieved reference material; summarize trends. | Do not let an LLM calculate authoritative quantities or alter stock directly.              |
| **POS integration**       | Import sales/usage events.                                                     | Use idempotency keys and validate product mapping before confirming movements.             |
| **Scales / IoT**          | Send weight changes or storage temperature/humidity readings.                  | Sensor readings may require calibration and human review before inventory deduction.       |
| **RFID / barcode**        | Identify products or batches and speed up receiving/usage entry.               | An identifier alone does not prove expiry or remaining quantity.                           |

## 13.1 Common automation pipeline

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>PROPOSAL → VALIDATION → ALLOCATION → CONFIRMATION → LEDGER</strong></p>
<p>Manual entry is the first input source. Future CV, POS and hardware inputs should use the same path. Pending automated proposals do not change stock balances. Only confirmed movements affect the ledger.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

# 14. Risks and implementation safeguards

| **Risk**                                   | **Safeguard**                                                                                    |
|--------------------------------------------|--------------------------------------------------------------------------------------------------|
| **Wrong or duplicate stock entry**         | Input validation, mandatory idempotency key, confirmation preview and audit trail.               |
| **Negative stock from concurrent actions** | PostgreSQL transactions, row-level locking and server-side recalculation.                        |
| **Backdated event corrupts history**       | Chronological balance validation across all later movements for affected batches.                |
| **Unknown or incorrect expiry**            | Separate unknown-expiry status, verification and controlled override with reason.                |
| **Waste cost is incomplete**               | Preserve per-allocation cost snapshots and show priced/unpriced record counts.                   |
| **Scope expands before demo**              | Complete M1 core workflow before M2 exception handling or future AI/hardware work.               |
| **AI produces unsupported advice**         | Keep AI out of the v1 inventory calculation path; use curated references and human review later. |

## 14.1 Final implementation decisions

| **Decision**                  | **Final v1 choice**                                                        |
|-------------------------------|----------------------------------------------------------------------------|
| **Technology**                | React + JavaScript; Node.js + Express; PostgreSQL; PERN.                   |
| **Database access**           | node-postgres (\`pg\`) with parameterized SQL and versioned migrations.    |
| **Product and batch model**   | Product catalog separated from one-to-many stock batches.                  |
| **Inventory source of truth** | Append-only confirmed movement ledger and batch-level allocations.         |
| **Balance speed**             | Cached batch_balances, recalculated from the ledger when required.         |
| **Allocation**                | FEFO for expiry-tracked stock; FIFO for non-expiry-tracked stock.          |
| **Manual usage**              | Quantity entered at product level; user reviews proposed batch allocation. |
| **Expiry boundary**           | Expires-today stock remains eligible through its local calendar date.      |
| **Timezone**                  | Business timezone defaults to Asia/Kolkata.                                |
| **Build order**               | Milestone 1 core happy path, then Milestone 2 exceptions.                  |

# 15. Execution checklist

The next work is implementation, not further idea generation. The checklist below converts this plan into immediate development tasks.

| **No.** | **Action**                                                               |
|---------|--------------------------------------------------------------------------|
| **01**  | Create Git repository; set up React, Express and PostgreSQL locally.     |
| **02**  | Create the database and versioned SQL migrations for the 13 core tables. |
| **03**  | Seed units, demo business, owner account and storage locations.          |
| **04**  | Verify API health, authentication and PostgreSQL connectivity.           |
| **05**  | Build product catalog, product quick-add and product detail pages.       |
| **06**  | Build receiving and separate batch records; verify persistence.          |
| **07**  | Build expiry status, filters and actionable alert lists.                 |
| **08**  | Build FEFO/FIFO preview, confirmation and batch-level ledger updates.    |
| **09**  | Build waste recording, cost snapshots, dashboard and core reports.       |
| **10**  | Run acceptance tests, correct defects and prepare the Review 1 demo.     |
| **11**  | Implement Milestone 2 exception handling after the core demo is stable.  |

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>DEFINITION OF DONE FOR REVIEW 1</strong></p>
<p>A user can create a product, receive separate batches, view expiry, record FEFO/FIFO usage, record waste, see updated inventory and refresh without losing data. Every displayed quantity is traceable to a batch allocation, movement or explicitly labelled shortfall.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

# Appendix A. Key terms

| **Term**            | **Meaning**                                                                                                 |
|---------------------|-------------------------------------------------------------------------------------------------------------|
| **Product**         | Catalog definition of an item, such as Tomatoes.                                                            |
| **Batch**           | A specific lot/receipt of a product with its own quantity, expiry and cost details.                         |
| **Stock movement**  | A transaction header describing a stock event.                                                              |
| **Allocation**      | A signed quantity change applied to a specific batch.                                                       |
| **FEFO**            | First Expired, First Out: earliest expiry is allocated first.                                               |
| **FIFO**            | First In, First Out: earliest received batch is allocated first.                                            |
| **Shortfall**       | The part of a confirmed usage request that could not be assigned to a batch.                                |
| **Ledger**          | The authoritative chronological record of confirmed stock movements and allocations.                        |
| **Idempotency key** | A unique request identifier that prevents the same mutation from being saved twice.                         |
| **Cost snapshot**   | The unit and total cost captured when a waste allocation is recorded; historical snapshot is not rewritten. |
