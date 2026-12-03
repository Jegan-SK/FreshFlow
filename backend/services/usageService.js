const crypto = require("node:crypto");
const { AppError } = require("../lib/errors");
const { withTransaction } = require("../lib/dbTransaction");
const { getBusiness, getDemoOwnerActor, isValidUuid } = require("../lib/context");
const {
    Decimal,
    toDecimal,
    parsePositiveDecimal,
    assertDecimalPlaces,
    computeBaseQuantity,
    computeAllocationCostAmount,
    formatDecimal
} = require("../lib/decimal");
const { resolveEventTime } = require("../lib/dates");
const { resolveUnitConversion } = require("../lib/units");
const { recordAuditLog } = require("../lib/audit");

function normalizeOptionalText(value, fieldName, maxLen = 2000) {
    if (value === undefined || value === null) {
        return null;
    }
    if (typeof value !== "string") {
        throw new AppError(400, `${fieldName} must be a string or null.`);
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return null;
    }
    if (trimmed.length > maxLen) {
        throw new AppError(400, `${fieldName} must be ${maxLen} characters or fewer.`);
    }
    return trimmed;
}

async function computeUsageAllocationPlan(client, businessId, product, requestedBaseQtyDec, { lockRows = false } = {}) {
    const lockClause = lockRows ? "FOR UPDATE OF bb" : "";
    const batchesRes = await client.query(
        `SELECT b.id AS batch_id,
                b.batch_code,
                b.expiry_precision,
                b.expiry_date,
                b.expires_at,
                b.expiry_is_estimated,
                b.purchase_cost_per_base_unit,
                b.cost_status,
                b.supplier_name,
                b.created_at AS batch_created_at,
                sm.transaction_date AS origin_transaction_date,
                sm.transaction_at AS origin_transaction_at,
                bb.on_hand_quantity,
                (b.expires_at IS NOT NULL AND b.expires_at <= NOW()) AS is_expired
         FROM batch_balances bb
         JOIN batches b ON b.id = bb.batch_id AND b.business_id = bb.business_id
         JOIN stock_movements sm ON sm.id = b.origin_movement_id
         WHERE bb.business_id = $1
           AND b.product_id = $2
           AND bb.on_hand_quantity > 0
         ORDER BY b.id ASC
         ${lockClause}`,
        [businessId, product.id]
    );

    let totalOnHand = new Decimal(0);
    let expiredQuantity = new Decimal(0);
    let unknownExpiryQuantity = new Decimal(0);
    const eligible = [];

    for (const row of batchesRes.rows) {
        const qty = toDecimal(row.on_hand_quantity, "on_hand_quantity");
        totalOnHand = totalOnHand.plus(qty);

        if (product.tracks_expiry) {
            if (row.expiry_precision === "unknown") {
                unknownExpiryQuantity = unknownExpiryQuantity.plus(qty);
                continue;
            }
            if (row.expiry_precision === "not_tracked") {
                continue;
            }
            if (row.is_expired) {
                expiredQuantity = expiredQuantity.plus(qty);
                continue;
            }
            eligible.push({ ...row, onHandDec: qty });
        } else {
            if (row.expiry_precision === "not_tracked") {
                eligible.push({ ...row, onHandDec: qty });
            }
        }
    }

    const allocationMethod = product.tracks_expiry ? "fefo" : "fifo";

    eligible.sort((a, b) => {
        if (product.tracks_expiry) {
            const expDiff = new Date(a.expires_at).getTime() - new Date(b.expires_at).getTime();
            if (expDiff !== 0) {
                return expDiff;
            }
        }
        const originDiff = new Date(a.origin_transaction_at).getTime() - new Date(b.origin_transaction_at).getTime();
        if (originDiff !== 0) {
            return originDiff;
        }
        const createdDiff = new Date(a.batch_created_at).getTime() - new Date(b.batch_created_at).getTime();
        if (createdDiff !== 0) {
            return createdDiff;
        }
        return a.batch_id.localeCompare(b.batch_id);
    });

    const availableQuantity = eligible.reduce((acc, row) => acc.plus(row.onHandDec), new Decimal(0));

    let remaining = requestedBaseQtyDec;
    const allocations = [];
    for (const batch of eligible) {
        if (remaining.lte(0)) {
            break;
        }
        const take = Decimal.min(remaining, batch.onHandDec);
        const remainingAfter = batch.onHandDec.minus(take);
        remaining = remaining.minus(take);

        allocations.push({
            batch_id: batch.batch_id,
            batch_code: batch.batch_code,
            expiry_precision: batch.expiry_precision,
            expiry_date: batch.expiry_date,
            expires_at: batch.expires_at,
            supplier_name: batch.supplier_name,
            cost_status: batch.cost_status,
            purchase_cost_per_base_unit: batch.purchase_cost_per_base_unit,
            available_before: formatDecimal(batch.onHandDec, 3),
            allocated_quantity: formatDecimal(take, 3),
            remaining_after: formatDecimal(remainingAfter, 3),
            allocation_method: allocationMethod,
            _takeDec: take
        });
    }

    return {
        allocationMethod,
        canFulfill: remaining.eq(0),
        requestedBaseQuantity: requestedBaseQtyDec,
        availableQuantity,
        totalOnHand,
        expiredQuantity,
        unknownExpiryQuantity,
        shortfallQuantity: remaining,
        allocations
    };
}

function formatInsufficientStockMessage(product, plan) {
    const unit = product.base_unit_code;
    const parts = [
        `Insufficient eligible stock for '${product.name}': requested ${formatDecimal(plan.requestedBaseQuantity, 3)} ${unit}, available ${formatDecimal(plan.availableQuantity, 3)} ${unit} (shortfall ${formatDecimal(plan.shortfallQuantity, 3)} ${unit}).`
    ];
    if (plan.expiredQuantity.gt(0)) {
        parts.push(`${formatDecimal(plan.expiredQuantity, 3)} ${unit} is expired and excluded from usage.`);
    }
    if (plan.unknownExpiryQuantity.gt(0)) {
        parts.push(`${formatDecimal(plan.unknownExpiryQuantity, 3)} ${unit} has unknown expiry and cannot be silently allocated.`);
    }
    return parts.join(" ");
}

async function fetchMovementWithAllocations(client, businessId, movementId) {
    const movRes = await client.query(
        `SELECT sm.*, p.name AS product_name, p.base_unit_code, u.full_name AS created_by_name
         FROM stock_movements sm
         JOIN products p ON p.id = sm.product_id AND p.business_id = sm.business_id
         LEFT JOIN users u ON u.id = sm.created_by_user_id
         WHERE sm.id = $1 AND sm.business_id = $2`,
        [movementId, businessId]
    );
    if (movRes.rows.length === 0) {
        throw new AppError(404, "Stock movement not found.");
    }

    const allocRes = await client.query(
        `SELECT ma.*,
                b.batch_code,
                b.expiry_precision,
                b.expiry_date,
                b.expires_at,
                bb.on_hand_quantity AS current_batch_on_hand
         FROM movement_allocations ma
         JOIN batches b ON b.id = ma.batch_id AND b.business_id = ma.business_id
         LEFT JOIN batch_balances bb ON bb.batch_id = b.id
         WHERE ma.movement_id = $1 AND ma.business_id = $2
         ORDER BY b.expires_at ASC NULLS LAST, b.created_at ASC, ma.created_at ASC, ma.id ASC`,
        [movementId, businessId]
    );

    return {
        movement: movRes.rows[0],
        allocations: allocRes.rows
    };
}

async function validateAndPrepareUsage(client, businessId, payload, { lockProduct = false } = {}) {
    const {
        product_id,
        input_quantity,
        input_unit_code = null,
        reason_code = "sale",
        transaction_date = null,
        transaction_at = null,
        event_time_precision = null,
        notes = null
    } = payload || {};

    if (!isValidUuid(product_id)) {
        throw new AppError(400, "product_id must be a valid UUID.");
    }

    const business = await getBusiness(client, businessId);
    const lockSql = lockProduct ? "FOR UPDATE" : "";
    const prodRes = await client.query(
        `SELECT id, name, base_unit_code, tracks_expiry, status
         FROM products
         WHERE id = $1 AND business_id = $2
         ${lockSql}`,
        [product_id.trim(), businessId]
    );
    if (prodRes.rows.length === 0) {
        throw new AppError(404, "Product not found.");
    }
    const product = prodRes.rows[0];
    if (product.status === "archived") {
        throw new AppError(409, `Archived product '${product.name}' cannot record stock movements.`);
    }

    const resolvedUnitCode = input_unit_code || product.base_unit_code;
    const { inputUnit, baseUnit, conversionFactor } = await resolveUnitConversion(
        client,
        businessId,
        product,
        resolvedUnitCode
    );

    const inputQtyDec = parsePositiveDecimal(input_quantity, "input_quantity");
    assertDecimalPlaces(inputQtyDec, inputUnit.decimal_places, "input_quantity");
    const baseQtyDec = computeBaseQuantity(inputQtyDec, conversionFactor, baseUnit.decimal_places);

    const resolvedTime = resolveEventTime({
        eventTimePrecision: event_time_precision,
        eventDate: transaction_date,
        eventTimestamp: transaction_at,
        timezone: business.timezone,
        dateFieldLabel: "transaction_date",
        timestampFieldLabel: "transaction_at"
    });

    const normalizedReason = normalizeOptionalText(reason_code, "reason_code", 64) || "sale";
    const normalizedNotes = normalizeOptionalText(notes, "notes", 2000);

    return {
        business,
        product,
        inputUnit,
        baseUnit,
        conversionFactor,
        inputQtyDec,
        baseQtyDec,
        resolvedTime,
        reasonCode: normalizedReason,
        notes: normalizedNotes
    };
}

async function previewUsage(businessId, payload) {
    return withTransaction(async (client) => {
        const prep = await validateAndPrepareUsage(client, businessId, payload, { lockProduct: false });
        const plan = await computeUsageAllocationPlan(client, businessId, prep.product, prep.baseQtyDec, {
            lockRows: false
        });

        const cleanAllocations = plan.allocations.map(({ _takeDec, ...rest }) => rest);

        return {
            product_id: prep.product.id,
            product_name: prep.product.name,
            base_unit_code: prep.product.base_unit_code,
            tracks_expiry: prep.product.tracks_expiry,
            allocation_method: plan.allocationMethod,
            input_quantity: formatDecimal(prep.inputQtyDec, prep.inputUnit.decimal_places),
            input_unit_code: prep.inputUnit.code,
            conversion_factor_snapshot: formatDecimal(prep.conversionFactor, 4),
            requested_base_quantity: formatDecimal(prep.baseQtyDec, 3),
            can_fulfill: plan.canFulfill,
            available_quantity: formatDecimal(plan.availableQuantity, 3),
            total_on_hand_quantity: formatDecimal(plan.totalOnHand, 3),
            expired_quantity: formatDecimal(plan.expiredQuantity, 3),
            unknown_expiry_quantity: formatDecimal(plan.unknownExpiryQuantity, 3),
            shortfall_quantity: formatDecimal(plan.shortfallQuantity, 3),
            message: plan.canFulfill
                ? "Eligible stock is sufficient for FEFO/FIFO allocation."
                : formatInsufficientStockMessage(prep.product, plan),
            allocations: cleanAllocations
        };
    });
}

async function recordUsage(businessId, payload) {
    const rawIdempotencyKey = payload?.idempotency_key;
    let idempotencyKey;
    if (rawIdempotencyKey !== undefined && rawIdempotencyKey !== null) {
        if (!isValidUuid(rawIdempotencyKey)) {
            throw new AppError(400, "idempotency_key must be a valid UUID.");
        }
        idempotencyKey = rawIdempotencyKey.trim();
    } else {
        idempotencyKey = crypto.randomUUID();
    }

    return withTransaction(async (client) => {
        const existingMov = await client.query(
            `SELECT id, movement_type
             FROM stock_movements
             WHERE business_id = $1 AND idempotency_key = $2`,
            [businessId, idempotencyKey]
        );
        if (existingMov.rows.length > 0) {
            if (existingMov.rows[0].movement_type !== "usage") {
                throw new AppError(409, "idempotency_key was already used by a different movement type.");
            }
            const existing = await fetchMovementWithAllocations(client, businessId, existingMov.rows[0].id);
            return { idempotent_replay: true, ...existing };
        }

        const actor = await getDemoOwnerActor(client, businessId);
        const prep = await validateAndPrepareUsage(client, businessId, payload, { lockProduct: true });
        const plan = await computeUsageAllocationPlan(client, businessId, prep.product, prep.baseQtyDec, {
            lockRows: true
        });

        if (!plan.canFulfill) {
            throw new AppError(409, formatInsufficientStockMessage(prep.product, plan), {
                product_id: prep.product.id,
                product_name: prep.product.name,
                base_unit_code: prep.product.base_unit_code,
                requested_base_quantity: formatDecimal(plan.requestedBaseQuantity, 3),
                available_quantity: formatDecimal(plan.availableQuantity, 3),
                total_on_hand_quantity: formatDecimal(plan.totalOnHand, 3),
                expired_quantity: formatDecimal(plan.expiredQuantity, 3),
                unknown_expiry_quantity: formatDecimal(plan.unknownExpiryQuantity, 3),
                shortfall_quantity: formatDecimal(plan.shortfallQuantity, 3)
            });
        }

        const movRes = await client.query(
            `INSERT INTO stock_movements (
                business_id,
                product_id,
                goods_receipt_id,
                movement_type,
                reason_code,
                base_quantity,
                input_quantity,
                input_unit_code,
                conversion_factor_snapshot,
                transaction_date,
                transaction_at,
                event_time_precision,
                source,
                review_status,
                idempotency_key,
                created_by_user_id,
                notes
            )
            VALUES ($1, $2, NULL, 'usage', $3, $4, $5, $6, $7, $8, $9, $10, 'manual', 'confirmed', $11, $12, $13)
            RETURNING id`,
            [
                businessId,
                prep.product.id,
                prep.reasonCode,
                formatDecimal(prep.baseQtyDec, 3),
                formatDecimal(prep.inputQtyDec, prep.inputUnit.decimal_places),
                prep.inputUnit.code,
                formatDecimal(prep.conversionFactor, 4),
                prep.resolvedTime.eventDate,
                prep.resolvedTime.eventTimestamp,
                prep.resolvedTime.precision,
                idempotencyKey,
                actor.user_id,
                prep.notes
            ]
        );
        const movementId = movRes.rows[0].id;

        for (const alloc of plan.allocations) {
            const hasCost = alloc.cost_status !== "unknown" && alloc.purchase_cost_per_base_unit !== null;
            const unitCostSnapshot = hasCost ? alloc.purchase_cost_per_base_unit : null;
            const costAmountSnapshot = hasCost
                ? formatDecimal(
                    computeAllocationCostAmount(
                        alloc._takeDec,
                        toDecimal(alloc.purchase_cost_per_base_unit, "purchase_cost_per_base_unit")
                    ),
                    2
                )
                : null;
            const costStatus = hasCost ? alloc.cost_status : "unknown";

            await client.query(
                `INSERT INTO movement_allocations (
                    business_id,
                    movement_id,
                    product_id,
                    batch_id,
                    quantity_delta,
                    allocation_method,
                    unit_cost_snapshot,
                    cost_amount_snapshot,
                    cost_status
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
                [
                    businessId,
                    movementId,
                    prep.product.id,
                    alloc.batch_id,
                    `-${alloc.allocated_quantity}`,
                    alloc.allocation_method,
                    unitCostSnapshot,
                    costAmountSnapshot,
                    costStatus
                ]
            );

            await client.query(
                `UPDATE batch_balances
                 SET on_hand_quantity = on_hand_quantity - $1,
                     updated_at = NOW()
                 WHERE batch_id = $2 AND business_id = $3`,
                [alloc.allocated_quantity, alloc.batch_id, businessId]
            );
        }

        await recordAuditLog(client, {
            businessId,
            actorUserId: actor.user_id,
            action: "usage_recorded",
            entityType: "stock_movement",
            entityId: movementId,
            oldValues: null,
            newValues: {
                product_id: prep.product.id,
                base_quantity: formatDecimal(prep.baseQtyDec, 3),
                allocation_method: plan.allocationMethod,
                batch_count: plan.allocations.length
            }
        });

        const result = await fetchMovementWithAllocations(client, businessId, movementId);
        return { idempotent_replay: false, ...result };
    });
}

module.exports = {
    previewUsage,
    recordUsage,
    fetchMovementWithAllocations
};
