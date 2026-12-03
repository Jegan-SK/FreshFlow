<!-- Source: FreshTrack_Functional_and_Database_Design_Drafts.docx | Part A extracted. -->

> **Source status:** Functional Design Draft 0.3. This file preserves Part A only. The source DOCX also contained Database Design Draft 1.0; that obsolete database section is intentionally excluded because Draft 1.1 and Amendment 1.2 supersede it.

# PART A — Functional Design

Draft 0.3 \| Revised after workflow critique and database-critical rule review

## 1. Product definition

FreshTrack is a web-based perishable inventory management application. It helps a business maintain a product catalogue, record incoming stock by batch, monitor expiry, record usage and waste, and understand current inventory conditions.

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>CORE PRODUCT PRINCIPLE</strong></p>
<p>Track every quantity of stock from the time it enters the business until it is used, sold, adjusted or discarded. A product is a catalogue item; a batch is a particular quantity of that product with its own receipt and expiry details.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

### 1.1 Immediate objective

The immediate objective is a working Review 1 demo. The first release focuses on reliable inventory workflows and a sound data foundation. Customer interviews, competitor validation and business-model validation are postponed until after the demo.

### 1.2 v1 scope at a glance

| **Included in v1**                             | **Not implemented in v1**                  |
|------------------------------------------------|--------------------------------------------|
| Product catalogue and product quick-add        | Computer vision and OCR                    |
| Batch-level stock receiving and opening stock  | Deep-learning image analysis               |
| Expiry monitoring and FEFO/FIFO allocation     | AI/RAG storage guidance                    |
| Manual usage, waste and basic adjustments      | POS integration and automatic sales import |
| Dashboard and basic inventory reports          | RFID, weighing scales and IoT sensors      |
| Ledger, cached balances and transaction safety | Automated consumption detection            |

## 2. Modules and user workflows

### 2.1 Product management

Purpose: maintain the product catalogue independently of stock batches.

| **Field**                   | **Requirement / rule**                                         |
|-----------------------------|----------------------------------------------------------------|
| Product name                | Required.                                                      |
| Unit of measurement         | Required; selected from supported units.                       |
| Category                    | Optional; defaults to Uncategorized.                           |
| Tracks expiry               | Required Yes/No setting.                                       |
| Default shelf life          | Optional number of days; used to suggest an expiry date.       |
| SKU / barcode / description | Optional; can be completed later.                              |
| Default storage location    | Optional product-level default.                                |
| Expiry warning days         | Optional product override; otherwise business default applies. |
| Status                      | Active, Discontinued or Archived.                              |

- A product can be quick-added from the receiving workflow using only the minimum required fields: name, unit and expiry-tracking setting.

- Creating a product does not create stock.

- A product unit is locked after its first batch is created; changing it later requires a controlled migration.

- Product deactivation uses Active → Discontinued → Archived. Discontinued products can still have existing stock used or wasted, but cannot receive new stock. Archived products must have zero on-hand quantity and retain read-only history.

### 2.2 Batch and stock receiving

Every receipt creates a separate batch. Batches of the same product must not be merged because they may have different expiry dates, costs, suppliers or locations.

| **Batch field**             | **Requirement / rule**                                                                                  |
|-----------------------------|---------------------------------------------------------------------------------------------------------|
| Product                     | Required; selected from catalogue or quick-added.                                                       |
| Quantity received           | Required and greater than zero.                                                                         |
| Received / transaction date | Required; defaults to current local date/time and may be backdated under role rules.                    |
| Expiry date                 | Required for a known expiry; may be unknown for expiry-tracked stock; not used for non-expiry products. |
| Estimated expiry            | Flag indicating that the date was estimated.                                                            |
| Purchase cost per unit      | Optional; recommended for waste-cost reporting.                                                         |
| Supplier / batch code       | Optional.                                                                                               |
| Storage location            | Optional; batch location overrides product default.                                                     |

### 2.3 Opening stock and found stock

- Opening Stock is a distinct workflow for inventory already present when the business starts using FreshTrack. It must not be recorded as a new purchase.

- Opening stock can have an estimated expiry, unknown expiry or missing purchase cost.

- Found Stock is a separate workflow for physical stock discovered without an existing batch record. It creates a new batch with origin type Found.

- A normal adjustment changes the quantity of an existing batch; it does not create a batch.

### 2.4 Expiry monitoring

Expiry status is calculated from the batch expiry date and the business local date. The default warning period is seven days; a product can override it.

| **Condition**                            | **Displayed status**                 | **Normal usage eligibility**                                          |
|------------------------------------------|--------------------------------------|-----------------------------------------------------------------------|
| Remaining quantity is zero               | Depleted                             | No stock available.                                                   |
| Expiry date is before local today        | Expired                              | Not eligible for normal usage/sale.                                   |
| Expiry date is today                     | Expires today                        | Eligible through the end of the local day.                            |
| Expiry is within warning window          | Expiring soon                        | Eligible.                                                             |
| Expiry is beyond warning window          | Normal                               | Eligible.                                                             |
| Expiry-tracked batch with no expiry date | Expiry unknown / verification needed | Excluded from automatic FEFO until verified or explicitly overridden. |
| Product does not track expiry            | Not tracked                          | FIFO applies; expiry classification is not applicable.                |

Status precedence for expiry-tracked batches: Depleted → Expired → Expiry unknown → Expires today → Expiring soon → Normal. Non-expiry-tracked products use a separate Not tracked status.

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>DATE AND SAFETY NOTE</strong></p>
<p>All date-based inventory status uses the business timezone, initially Asia/Kolkata. “Expires today” is an inventory rule, not a food-safety guarantee. The application does not certify that food is safe to consume.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

### 2.5 Stock usage and FEFO / FIFO

In v1, staff manually enter how much stock was used or sold. They enter the product, quantity, purpose/reason and transaction date. FreshTrack proposes batch allocation automatically.

### FEFO means First Expired, First Out

For expiry-tracked products, eligible batches are sorted by earliest expiry date first. If expiry dates are equal, the earlier-received batch gets priority. For products that do not track expiry, allocation uses FIFO: earliest received first.

> 1\. User enters product, requested quantity and transaction date.
>
> 2\. Backend calculates an allocation preview using the historical batch balances and FEFO/FIFO rules.
>
> 3\. User reviews the batch allocation. A manual override is possible only with a reason and permission.
>
> 4\. At confirmation, the backend recalculates and validates the allocation inside a database transaction; the preview is not authoritative.
>
> 5\. Confirmed batch-level deductions are written to the movement ledger and cached balances are updated atomically.

- Expired stock is excluded from normal automatic usage. Expiry-today stock is eligible until the end of that local day.

- Unknown-expiry tracked stock is excluded from automatic FEFO. The user must set/verify the expiry or use an explicit permitted override with a reason.

- Non-expiry-tracked stock is allocated FIFO.

### 2.6 Insufficient stock and unreconciled shortfalls

If requested usage exceeds eligible stock, FreshTrack shows the available quantity and shortfall. It must never silently create negative batch stock or silently save a partial deduction.

| **User option**                     | **System behaviour**                                                                                                                        |
|-------------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------|
| Reduce quantity                     | User edits the requested amount; system recalculates preview.                                                                               |
| Add missing receipt / correct stock | User records the missing stock with its truthful transaction date, then retries usage.                                                      |
| Record anyway                       | Requires owner permission. System allocates only available eligible batch stock and creates an open shortfall for the unallocated quantity. |

Shortfall lifecycle: Open → Partially resolved → Resolved. A shortfall may also be Written off or Cancelled with an audited reason. Open and partially resolved shortfalls appear on the dashboard and in a reconciliation report.

A later receipt may reconcile an earlier shortfall only if it truly occurred before the usage date and historical balance validation succeeds. A receipt that happened later cannot explain earlier consumption. Reconciliation must create linked records; it must not silently rewrite the original transaction.

### 2.7 Waste management

Waste is recorded against one or more specific batches. The user selects product, quantity, reason and transaction date. FreshTrack suggests a batch allocation, typically prioritizing earlier-expiring eligible stock, but the user reviews and confirms it because the physically spoiled batch may differ.

- Waste reasons include spoiled, expired, damaged, contaminated and other.

- Waste quantity cannot exceed the batch quantity available at the transaction time.

- A waste allocation stores a unit-cost and total-cost snapshot. Later cost edits do not rewrite historical waste amounts.

- If cost is missing, the record remains unpriced. Reports show known cost and the count of records with missing cost rather than presenting an understated total as complete.

- Discard expired stock supports selecting one or multiple expired batches and creates batch-specific waste records with reason Expired.

### 2.8 Stock adjustments

Adjustments correct the quantity of an existing batch. The user selects a batch, enters a quantity increase/decrease or chooses Set actual quantity, supplies a mandatory reason and enters the transaction date.

Set actual quantity example: cached/ledger quantity is 12 kg; physical count is 10 kg; FreshTrack calculates a −2 kg adjustment.

Reason codes: Count correction, Found stock is not used here (use Found Stock workflow), Data-entry mistake, Lost or stolen, Supplier return, Other. Adjustments are owner-only in the proposed permission model.

### 2.9 Reversals and record corrections

- Movements and allocations are not silently edited or deleted. A reversal creates a new linked record that references the original movement/allocation.

- Partial reversals are supported at allocation level. A multi-batch usage can be reversed for one affected batch/quantity without reversing the entire movement.

- A reversal has its own transaction date, defaulting to the date the correction is entered. Reports show the original movement and the later reversal as net activity in their respective periods.

- A reversal cannot itself be reversed. A further correction requires a new audited adjustment or corrective movement.

- Only the portion actually allocated to batches can be restored by reversing usage. An unallocated shortfall is separately cancelled or corrected; it does not restore batch stock.

- Batch metadata corrections (expiry, supplier, cost, location) create audit records with old and new values. Cost snapshots on historical waste allocations remain fixed.

### 2.10 Dashboard and reports

Dashboard cards and alerts must lead to relevant actions, not dead-end counts.

- Expired batches opens the expired-batch list and discard action.

- Expiring soon opens the relevant batch list and usage/waste actions.

- Open shortfalls opens the reconciliation queue.

- Waste cost opens the waste report.

Activity metrics support Today, Last 7 days, Last 30 days, This month and Custom date range. Current on-hand and expiry status are live inventory snapshots, not totals for a selected historical period.

Four basic reports: Expiry Report, Waste Report, Stock-on-Hand Report and Batch Movement History. Stock is shown by product and unit, with on-hand, available, expired and unverified-expiry quantities separated.

## 3. Cross-cutting business rules

### 3.1 Quantity definitions

| **Measure**       | **Definition**                                                                                                                                                            |
|-------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| On-hand           | All remaining physical quantity, including expired and unknown-expiry stock.                                                                                              |
| Available         | Quantity eligible for normal automatic allocation: non-expired expiry-tracked stock with a known expiry, plus non-expiry-tracked stock. Expiry-unknown stock is excluded. |
| Expired           | Remaining quantity in batches whose expiry date is before the business local date.                                                                                        |
| Unverified expiry | Remaining quantity in expiry-tracked batches with no known expiry date.                                                                                                   |

Cached on-hand quantity is maintained per batch. Available, expired and unverified quantities are derived from batch balances and the current business-local date; they are not independently editable quantities.

### 3.2 Transaction dates and historical validation

- Each movement stores transaction_at (when the event happened) and created_at (when it was entered).

- Transaction date defaults to now and can be backdated according to role permissions. Future dates are blocked.

- Backdating more than seven days raises a warning; owner approval is required under the proposed role rules.

- A backdated movement must be valid at its transaction time and must not make the batch balance negative at any later point in its recorded history.

- Backdated FEFO allocation is a reconstruction from recorded history and is an approximation of the physical batch actually picked.

- Expiry eligibility is evaluated as of the transaction date in the business timezone, and the batch must have existed by that time.

- Normal receipt expiry cannot be before its receipt date. Opening stock may already be expired or have an estimated/unknown expiry.

### 3.3 Movement taxonomy

| **Concept**   | **Values / meaning**                                                                                                                          |
|---------------|-----------------------------------------------------------------------------------------------------------------------------------------------|
| Movement type | receipt, opening_stock, found_stock, usage, waste, adjustment, reversal                                                                       |
| Reason code   | Why the movement happened; values depend on movement type (sale, internal use, spoiled, expired, count correction, data-entry mistake, etc.). |
| Batch origin  | purchase, opening, found — where the batch entered inventory.                                                                                 |
| Source        | manual, import, POS, CV, scale, RFID, system — how the record arrived.                                                                        |
| Review status | confirmed, pending_review, rejected — whether it may affect inventory.                                                                        |

### 3.4 Unit rules

- Each product has one base measurement unit.

- Pieces, packets and boxes use whole numbers. kg and litres allow up to three decimal places.

- Product location is the default; a batch location overrides it.

- Unit changes after the first batch require a controlled migration.

### 3.5 Users and permissions

| **Action**                                      | **Owner** | **Staff (proposed)**              |
|-------------------------------------------------|-----------|-----------------------------------|
| Normal receipt, usage and waste                 | Allowed   | Allowed                           |
| Product details and quick-add                   | Allowed   | Allowed                           |
| Backdate up to 7 days                           | Allowed   | Allowed                           |
| Backdate beyond 7 days                          | Allowed   | Blocked / owner approval required |
| FEFO override / record anyway                   | Allowed   | Blocked                           |
| Adjustments, reversals, cost/expiry corrections | Allowed   | Blocked                           |
| Manage members / archive product                | Allowed   | Blocked                           |

All movements must record an actor. Automated sources in future versions should use a service account or explicitly identified system actor. Authorization is enforced in Express, not only in the UI.

## 4. Future automation compatibility

The v1 inventory engine is independent of the method used to propose a transaction. Manual usage is the first input method. Future CV, hardware, POS or import services should submit proposals through the same validation and allocation pipeline.

| **Input source**      | **Possible future role**                                                          | **Not part of v1** |
|-----------------------|-----------------------------------------------------------------------------------|--------------------|
| Computer vision / OCR | Suggest product identity, count or expiry text. Human verifies before confirming. | Yes                |
| Deep learning         | Classify images or estimate visible condition. Not a food-safety guarantee.       | Yes                |
| AI / RAG              | Retrieve storage guidance and explain it; must not calculate stock balances.      | Yes                |
| Scale / IoT           | Send weight or storage sensor readings for review/processing.                     | Yes                |
| POS integration       | Import sales quantities as usage proposals.                                       | Yes                |

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><p><strong>COMMON PIPELINE</strong></p>
<p>Input proposal → validation → allocation preview → authorized confirmation/review → confirmed stock movement ledger → cached balance update. Pending automation suggestions do not affect inventory.</p></th>
</tr>
</thead>
<tbody>
</tbody>
</table>

## 5. Development milestones and functional acceptance

### Milestone 1 — Core working application

- Product creation and quick-add during receiving.

- Normal receiving and opening stock; create and view batches.

- Expiry classification and expiry dashboard.

- FEFO for expiry-tracked items and FIFO for non-expiry items.

- Manual usage with preview and confirmation; basic waste recording.

- Ledger-based movement history, cached batch balances and persistent PostgreSQL data.

- Dashboard with product, batch, expiry and waste summaries.

### Milestone 2 — Exception handling

- Backdated transaction workflow and historical balance validation.

- Adjustments, Set actual quantity, Found Stock and product lifecycle controls.

- Shortfall lifecycle, reconciliation and write-off.

- Partial reversals and batch metadata audit history.

- Manual FEFO override, unknown-expiry verification and owner/staff permissions.

- Bulk expired-stock disposal, actionable alerts, date filters and basic reports.

### Schema provision now; richer UI/logic later

Source, review_status, confidence_score, idempotency_key, actor attribution and audit fields are considered during schema design. Idempotency and basic actor attribution should be implemented from the start. CV/POS/hardware source types and confidence scoring are reserved for future integrations.

### Acceptance tests for the demo

| **Test**                                        | **Expected result**                                                                       |
|-------------------------------------------------|-------------------------------------------------------------------------------------------|
| Create product; quick-add from receiving        | Product is created once and receiving can continue without losing entered form data.      |
| Receive two batches with different expiry dates | Two separate batch records are visible under one product.                                 |
| Record usage across batches                     | FEFO allocates earliest expiry first; allocations are visible before confirmation.        |
| Record waste                                    | Correct batch quantity decreases; cost snapshot is preserved when known.                  |
| Unknown expiry / non-expiry item                | Unknown tracked stock requires verification/override; non-expiry stock uses FIFO.         |
| Insufficient stock                              | System shows shortfall and offers reduce, add missing stock, or authorized record-anyway. |
| Refresh application                             | Saved products, batches and movements persist from PostgreSQL.                            |
| Concurrent usage attempt                        | Server revalidates under lock; no negative stock or duplicate movement is created.        |
