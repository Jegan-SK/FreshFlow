const express = require("express");
const router = express.Router();
const pool = require("../db");
const { AppError } = require("../lib/errors");
const { getDemoBusinessId, isValidUuid } = require("../lib/context");
const { isValidDateOnly } = require("../lib/dates");
const { Decimal, toDecimal, formatDecimal } = require("../lib/decimal");

const ALLOWED_EXPIRY_STATUSES = [
    "depleted",
    "not_tracked",
    "unknown_expiry",
    "expired",
    "expires_today",
    "expiring_soon",
    "normal"
];

const ALLOWED_MOVEMENT_TYPES = [
    "receipt",
    "opening_stock",
    "found_stock",
    "usage",
    "waste",
    "adjustment",
    "reversal"
];

// GET /api/inventory — Product-level inventory summary
router.get("/", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { status, search, only_in_stock } = req.query;

        const conditions = ["p.business_id = $1"];
        const params = [businessId];

        if (status !== undefined) {
            if (!["active", "discontinued", "archived"].includes(status)) {
                throw new AppError(400, "status must be active, discontinued, or archived.");
            }
            params.push(status);
            conditions.push(`p.status = $${params.length}`);
        }

        if (typeof search === "string" && search.trim()) {
            params.push(`%${search.trim()}%`);
            conditions.push(
                `(p.name ILIKE $${params.length} OR p.category ILIKE $${params.length} OR COALESCE(p.sku, '') ILIKE $${params.length})`
            );
        }

        const rowsRes = await pool.query(
            `SELECT p.id AS product_id,
                    p.name,
                    p.category,
                    p.sku,
                    p.barcode,
                    p.base_unit_code,
                    p.tracks_expiry,
                    p.status,
                    v.batch_id,
                    v.on_hand_quantity,
                    v.available_quantity,
                    v.expired_quantity,
                    v.expiry_status,
                    v.expiry_date,
                    v.expires_at,
                    b.purchase_cost_per_base_unit,
                    b.cost_status
             FROM products p
             LEFT JOIN v_batch_inventory v
               ON v.product_id = p.id
              AND v.business_id = p.business_id
             LEFT JOIN batches b
               ON b.id = v.batch_id
              AND b.business_id = v.business_id
             WHERE ${conditions.join(" AND ")}
             ORDER BY p.name ASC, v.expires_at ASC NULLS LAST`,
            params
        );

        const byProduct = new Map();
        for (const row of rowsRes.rows) {
            if (!byProduct.has(row.product_id)) {
                byProduct.set(row.product_id, {
                    product_id: row.product_id,
                    name: row.name,
                    category: row.category,
                    sku: row.sku,
                    barcode: row.barcode,
                    base_unit_code: row.base_unit_code,
                    tracks_expiry: row.tracks_expiry,
                    status: row.status,
                    onHand: new Decimal(0),
                    available: new Decimal(0),
                    expired: new Decimal(0),
                    unknownExpiry: new Decimal(0),
                    expiringSoon: new Decimal(0),
                    normal: new Decimal(0),
                    active_batch_count: 0,
                    earliest_expiry_date: null,
                    earliest_expires_at: null,
                    knownValue: new Decimal(0),
                    priced_batch_count: 0,
                    unpriced_batch_count: 0
                });
            }

            if (!row.batch_id) {
                continue;
            }

            const entry = byProduct.get(row.product_id);
            const onHand = toDecimal(row.on_hand_quantity || "0", "on_hand_quantity");
            const available = toDecimal(row.available_quantity || "0", "available_quantity");
            const expired = toDecimal(row.expired_quantity || "0", "expired_quantity");

            entry.onHand = entry.onHand.plus(onHand);
            entry.available = entry.available.plus(available);
            entry.expired = entry.expired.plus(expired);

            if (onHand.gt(0)) {
                entry.active_batch_count += 1;

                if (row.expiry_status === "unknown_expiry") {
                    entry.unknownExpiry = entry.unknownExpiry.plus(onHand);
                } else if (row.expiry_status === "expires_today" || row.expiry_status === "expiring_soon") {
                    entry.expiringSoon = entry.expiringSoon.plus(onHand);
                } else if (row.expiry_status === "normal") {
                    entry.normal = entry.normal.plus(onHand);
                }

                if (
                    row.expires_at &&
                    row.expiry_status !== "expired" &&
                    (!entry.earliest_expires_at || new Date(row.expires_at) < new Date(entry.earliest_expires_at))
                ) {
                    entry.earliest_expires_at = row.expires_at;
                    entry.earliest_expiry_date = row.expiry_date;
                }

                if (row.cost_status !== "unknown" && row.purchase_cost_per_base_unit !== null) {
                    entry.knownValue = entry.knownValue.plus(
                        onHand.times(toDecimal(row.purchase_cost_per_base_unit, "purchase_cost_per_base_unit"))
                    );
                    entry.priced_batch_count += 1;
                } else {
                    entry.unpriced_batch_count += 1;
                }
            }
        }

        let summary = Array.from(byProduct.values()).map((e) => ({
            product_id: e.product_id,
            name: e.name,
            category: e.category,
            sku: e.sku,
            barcode: e.barcode,
            base_unit_code: e.base_unit_code,
            tracks_expiry: e.tracks_expiry,
            status: e.status,
            on_hand_quantity: formatDecimal(e.onHand, 3),
            available_quantity: formatDecimal(e.available, 3),
            expired_quantity: formatDecimal(e.expired, 3),
            unknown_expiry_quantity: formatDecimal(e.unknownExpiry, 3),
            expiring_soon_quantity: formatDecimal(e.expiringSoon, 3),
            normal_quantity: formatDecimal(e.normal, 3),
            active_batch_count: e.active_batch_count,
            earliest_expiry_date: e.earliest_expiry_date,
            earliest_expires_at: e.earliest_expires_at,
            known_inventory_value: formatDecimal(e.knownValue.toDecimalPlaces(2, Decimal.ROUND_HALF_UP), 2),
            priced_batch_count: e.priced_batch_count,
            unpriced_batch_count: e.unpriced_batch_count
        }));

        if (only_in_stock === "true") {
            summary = summary.filter((s) => toDecimal(s.on_hand_quantity, "on_hand_quantity").gt(0));
        }

        res.json(summary);
    } catch (error) {
        next(error);
    }
});

// GET /api/inventory/batches — Batch-level inventory using v_batch_inventory
router.get("/batches", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { product_id, expiry_status, include_depleted } = req.query;

        const conditions = ["v.business_id = $1"];
        const params = [businessId];

        if (product_id !== undefined) {
            if (!isValidUuid(product_id)) {
                throw new AppError(400, "product_id must be a valid UUID.");
            }
            params.push(product_id.trim());
            conditions.push(`v.product_id = $${params.length}`);
        }

        if (expiry_status !== undefined) {
            if (!ALLOWED_EXPIRY_STATUSES.includes(expiry_status)) {
                throw new AppError(400, `expiry_status must be one of: ${ALLOWED_EXPIRY_STATUSES.join(", ")}.`);
            }
            params.push(expiry_status);
            conditions.push(`v.expiry_status = $${params.length}`);
        }

        if (include_depleted !== "true" && expiry_status !== "depleted") {
            conditions.push("v.on_hand_quantity > 0");
        }

        const result = await pool.query(
            `SELECT v.*,
                    b.origin_type,
                    b.expiry_is_estimated,
                    b.purchase_cost_per_base_unit,
                    b.cost_status,
                    b.supplier_name,
                    b.created_at AS batch_created_at,
                    sm.transaction_date AS received_date,
                    sm.event_time_precision AS received_time_precision,
                    sl.name AS effective_storage_location_name
             FROM v_batch_inventory v
             JOIN batches b ON b.id = v.batch_id AND b.business_id = v.business_id
             JOIN stock_movements sm ON sm.id = b.origin_movement_id
             LEFT JOIN storage_locations sl
               ON sl.id = v.effective_storage_location_id
              AND sl.business_id = v.business_id
             WHERE ${conditions.join(" AND ")}
             ORDER BY
                CASE WHEN v.on_hand_quantity <= 0 THEN 1 ELSE 0 END ASC,
                v.expires_at ASC NULLS LAST,
                sm.transaction_at ASC,
                b.created_at ASC,
                v.batch_id ASC`,
            params
        );

        res.json(result.rows);
    } catch (error) {
        next(error);
    }
});

// GET /api/inventory/expiring — Expiry alert batches
router.get("/expiring", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { days, include_unknown = "true", include_expired = "true" } = req.query;

        const conditions = [
            "v.business_id = $1",
            "v.on_hand_quantity > 0",
            "v.tracks_expiry = TRUE"
        ];
        const params = [businessId];

        if (days !== undefined) {
            const parsedDays = Number(days);
            if (!Number.isInteger(parsedDays) || parsedDays < 0 || parsedDays > 365) {
                throw new AppError(400, "days must be an integer between 0 and 365.");
            }
            params.push(parsedDays);
            const windowExpr = `(v.expires_at AT TIME ZONE bus.timezone)::date <= ((NOW() AT TIME ZONE bus.timezone)::date + $${params.length}::integer)`;
            const statusOrParts = [];
            if (include_expired === "true") {
                statusOrParts.push(`v.expiry_status = 'expired'`);
            }
            statusOrParts.push(`(v.expires_at IS NOT NULL AND v.expires_at > NOW() AND ${windowExpr})`);
            if (include_unknown === "true") {
                statusOrParts.push(`v.expiry_status = 'unknown_expiry'`);
            }
            conditions.push(`(${statusOrParts.join(" OR ")})`);
        } else {
            const statuses = ["expires_today", "expiring_soon"];
            if (include_expired === "true") {
                statuses.unshift("expired");
            }
            if (include_unknown === "true") {
                statuses.push("unknown_expiry");
            }
            params.push(statuses);
            conditions.push(`v.expiry_status = ANY($${params.length}::text[])`);
        }

        const result = await pool.query(
            `SELECT v.*,
                    b.supplier_name,
                    b.purchase_cost_per_base_unit,
                    b.cost_status,
                    b.expiry_is_estimated,
                    sm.transaction_date AS received_date,
                    sl.name AS effective_storage_location_name
             FROM v_batch_inventory v
             JOIN batches b ON b.id = v.batch_id AND b.business_id = v.business_id
             JOIN businesses bus ON bus.id = v.business_id
             JOIN stock_movements sm ON sm.id = b.origin_movement_id
             LEFT JOIN storage_locations sl
               ON sl.id = v.effective_storage_location_id
              AND sl.business_id = v.business_id
             WHERE ${conditions.join(" AND ")}
             ORDER BY
                CASE v.expiry_status
                    WHEN 'expired' THEN 0
                    WHEN 'expires_today' THEN 1
                    WHEN 'expiring_soon' THEN 2
                    WHEN 'unknown_expiry' THEN 3
                    ELSE 4
                END ASC,
                v.expires_at ASC NULLS LAST,
                b.created_at ASC`,
            params
        );

        const counts = {
            expired: 0,
            expires_today: 0,
            expiring_soon: 0,
            unknown_expiry: 0
        };
        for (const row of result.rows) {
            if (Object.prototype.hasOwnProperty.call(counts, row.expiry_status)) {
                counts[row.expiry_status] += 1;
            }
        }

        res.json({
            summary: counts,
            batches: result.rows
        });
    } catch (error) {
        next(error);
    }
});

// GET /api/inventory/movements — Stock movement ledger history with batch allocations
router.get("/movements", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { product_id, movement_type, date_from, date_to, limit = "50" } = req.query;

        const parsedLimit = Number(limit);
        if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 200) {
            throw new AppError(400, "limit must be an integer between 1 and 200.");
        }

        const conditions = ["sm.business_id = $1"];
        const params = [businessId];

        if (product_id !== undefined) {
            if (!isValidUuid(product_id)) {
                throw new AppError(400, "product_id must be a valid UUID.");
            }
            params.push(product_id.trim());
            conditions.push(`sm.product_id = $${params.length}`);
        }

        if (movement_type !== undefined) {
            if (!ALLOWED_MOVEMENT_TYPES.includes(movement_type)) {
                throw new AppError(400, `movement_type must be one of: ${ALLOWED_MOVEMENT_TYPES.join(", ")}.`);
            }
            params.push(movement_type);
            conditions.push(`sm.movement_type = $${params.length}`);
        }

        if (date_from !== undefined) {
            if (!isValidDateOnly(date_from)) {
                throw new AppError(400, "date_from must be YYYY-MM-DD.");
            }
            params.push(date_from);
            conditions.push(`sm.transaction_date >= $${params.length}`);
        }

        if (date_to !== undefined) {
            if (!isValidDateOnly(date_to)) {
                throw new AppError(400, "date_to must be YYYY-MM-DD.");
            }
            params.push(date_to);
            conditions.push(`sm.transaction_date <= $${params.length}`);
        }

        params.push(parsedLimit);
        const movRes = await pool.query(
            `SELECT sm.id,
                    sm.business_id,
                    sm.product_id,
                    p.name AS product_name,
                    p.base_unit_code,
                    sm.goods_receipt_id,
                    sm.movement_type,
                    sm.reason_code,
                    sm.base_quantity,
                    sm.input_quantity,
                    sm.input_unit_code,
                    sm.conversion_factor_snapshot,
                    sm.transaction_date,
                    CASE WHEN sm.event_time_precision = 'exact' THEN sm.transaction_at ELSE NULL END AS exact_transaction_at,
                    sm.event_time_precision,
                    sm.source,
                    sm.review_status,
                    sm.idempotency_key,
                    sm.created_by_user_id,
                    u.full_name AS created_by_name,
                    sm.created_at,
                    sm.notes
             FROM stock_movements sm
             JOIN products p ON p.id = sm.product_id AND p.business_id = sm.business_id
             LEFT JOIN users u ON u.id = sm.created_by_user_id
             WHERE ${conditions.join(" AND ")}
             ORDER BY sm.transaction_date DESC, sm.transaction_at DESC, sm.created_at DESC
             LIMIT $${params.length}`,
            params
        );

        if (movRes.rows.length === 0) {
            return res.json([]);
        }

        const movementIds = movRes.rows.map((m) => m.id);
        const allocRes = await pool.query(
            `SELECT ma.id,
                    ma.movement_id,
                    ma.batch_id,
                    b.batch_code,
                    b.expiry_precision,
                    b.expiry_date,
                    ma.quantity_delta,
                    ma.allocation_method,
                    ma.unit_cost_snapshot,
                    ma.cost_amount_snapshot,
                    ma.cost_status
             FROM movement_allocations ma
             JOIN batches b ON b.id = ma.batch_id AND b.business_id = ma.business_id
             WHERE ma.business_id = $1
               AND ma.movement_id = ANY($2::uuid[])
             ORDER BY b.expires_at ASC NULLS LAST, b.created_at ASC, ma.id ASC`,
            [businessId, movementIds]
        );

        const allocByMov = new Map();
        for (const a of allocRes.rows) {
            if (!allocByMov.has(a.movement_id)) {
                allocByMov.set(a.movement_id, []);
            }
            allocByMov.get(a.movement_id).push(a);
        }

        const response = movRes.rows.map((m) => ({
            ...m,
            allocations: allocByMov.get(m.id) || []
        }));

        res.json(response);
    } catch (error) {
        next(error);
    }
});

// GET /api/inventory/waste-summary — Waste totals with known cost vs priced/unpriced counts
router.get("/waste-summary", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { date_from, date_to, product_id } = req.query;

        const conditions = ["sm.business_id = $1", "sm.movement_type = 'waste'"];
        const params = [businessId];

        if (product_id !== undefined) {
            if (!isValidUuid(product_id)) {
                throw new AppError(400, "product_id must be a valid UUID.");
            }
            params.push(product_id.trim());
            conditions.push(`sm.product_id = $${params.length}`);
        }
        if (date_from !== undefined) {
            if (!isValidDateOnly(date_from)) {
                throw new AppError(400, "date_from must be YYYY-MM-DD.");
            }
            params.push(date_from);
            conditions.push(`sm.transaction_date >= $${params.length}`);
        }
        if (date_to !== undefined) {
            if (!isValidDateOnly(date_to)) {
                throw new AppError(400, "date_to must be YYYY-MM-DD.");
            }
            params.push(date_to);
            conditions.push(`sm.transaction_date <= $${params.length}`);
        }

        const result = await pool.query(
            `SELECT sm.id AS movement_id,
                    sm.product_id,
                    p.name AS product_name,
                    p.base_unit_code,
                    sm.reason_code,
                    sm.transaction_date,
                    ma.id AS allocation_id,
                    ABS(ma.quantity_delta)::numeric(12,3) AS waste_quantity,
                    ma.cost_status,
                    ma.unit_cost_snapshot,
                    ma.cost_amount_snapshot
             FROM stock_movements sm
             JOIN products p ON p.id = sm.product_id AND p.business_id = sm.business_id
             JOIN movement_allocations ma ON ma.movement_id = sm.id AND ma.business_id = sm.business_id
             WHERE ${conditions.join(" AND ")}
             ORDER BY sm.transaction_date DESC, sm.created_at DESC`,
            params
        );

        const movementIds = new Set();
        let knownCostTotal = new Decimal(0);
        let pricedAllocationCount = 0;
        let unpricedAllocationCount = 0;
        const byProduct = new Map();
        const byReason = new Map();

        for (const row of result.rows) {
            movementIds.add(row.movement_id);
            const qty = toDecimal(row.waste_quantity, "waste_quantity");
            const isPriced = row.cost_status !== "unknown" && row.cost_amount_snapshot !== null;
            const costAmt = isPriced ? toDecimal(row.cost_amount_snapshot, "cost_amount_snapshot") : new Decimal(0);

            if (isPriced) {
                knownCostTotal = knownCostTotal.plus(costAmt);
                pricedAllocationCount += 1;
            } else {
                unpricedAllocationCount += 1;
            }

            if (!byProduct.has(row.product_id)) {
                byProduct.set(row.product_id, {
                    product_id: row.product_id,
                    product_name: row.product_name,
                    base_unit_code: row.base_unit_code,
                    qty: new Decimal(0),
                    knownCost: new Decimal(0),
                    priced_allocation_count: 0,
                    unpriced_allocation_count: 0
                });
            }
            const prodEntry = byProduct.get(row.product_id);
            prodEntry.qty = prodEntry.qty.plus(qty);
            prodEntry.knownCost = prodEntry.knownCost.plus(costAmt);
            if (isPriced) {
                prodEntry.priced_allocation_count += 1;
            } else {
                prodEntry.unpriced_allocation_count += 1;
            }

            const reasonKey = row.reason_code || "unspecified";
            if (!byReason.has(reasonKey)) {
                byReason.set(reasonKey, {
                    reason_code: reasonKey,
                    allocation_count: 0,
                    knownCost: new Decimal(0),
                    priced_allocation_count: 0,
                    unpriced_allocation_count: 0
                });
            }
            const reasonEntry = byReason.get(reasonKey);
            reasonEntry.allocation_count += 1;
            reasonEntry.knownCost = reasonEntry.knownCost.plus(costAmt);
            if (isPriced) {
                reasonEntry.priced_allocation_count += 1;
            } else {
                reasonEntry.unpriced_allocation_count += 1;
            }
        }

        res.json({
            movement_count: movementIds.size,
            allocation_count: result.rows.length,
            known_cost_total: formatDecimal(knownCostTotal, 2),
            priced_allocation_count: pricedAllocationCount,
            unpriced_allocation_count: unpricedAllocationCount,
            has_unpriced_allocations: unpricedAllocationCount > 0,
            by_product: Array.from(byProduct.values()).map((p) => ({
                product_id: p.product_id,
                product_name: p.product_name,
                base_unit_code: p.base_unit_code,
                waste_quantity: formatDecimal(p.qty, 3),
                known_cost_total: formatDecimal(p.knownCost, 2),
                priced_allocation_count: p.priced_allocation_count,
                unpriced_allocation_count: p.unpriced_allocation_count
            })),
            by_reason: Array.from(byReason.values()).map((r) => ({
                reason_code: r.reason_code,
                allocation_count: r.allocation_count,
                known_cost_total: formatDecimal(r.knownCost, 2),
                priced_allocation_count: r.priced_allocation_count,
                unpriced_allocation_count: r.unpriced_allocation_count
            }))
        });
    } catch (error) {
        next(error);
    }
});

// GET /api/inventory/reconciliation — Compare batch_balances cache against allocation ledger
router.get("/reconciliation", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();

        const result = await pool.query(
            `SELECT r.business_id,
                    r.batch_id,
                    b.product_id,
                    p.name AS product_name,
                    p.base_unit_code,
                    b.batch_code,
                    r.cached_on_hand_quantity,
                    r.ledger_quantity,
                    r.difference
             FROM v_batch_ledger_reconciliation r
             JOIN batches b ON b.id = r.batch_id AND b.business_id = r.business_id
             JOIN products p ON p.id = b.product_id AND p.business_id = b.business_id
             WHERE r.business_id = $1
             ORDER BY ABS(r.difference) DESC, p.name ASC, b.created_at ASC`,
            [businessId]
        );

        const discrepancies = result.rows.filter(
            (row) => !toDecimal(row.difference, "difference").eq(0)
        );

        res.json({
            is_reconciled: discrepancies.length === 0,
            total_batches: result.rows.length,
            discrepancy_count: discrepancies.length,
            discrepancies,
            batches: result.rows
        });
    } catch (error) {
        next(error);
    }
});

module.exports = router;
