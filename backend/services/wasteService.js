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
const { fetchMovementWithAllocations } = require("./usageService");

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

function buildCostSummary(allocations) {
    let knownCostTotal = new Decimal(0);
    let pricedCount = 0;
    let unpricedCount = 0;

    for (const alloc of allocations) {
        if (alloc.cost_status !== "unknown" && alloc.cost_amount_snapshot !== null) {
            knownCostTotal = knownCostTotal.plus(toDecimal(alloc.cost_amount_snapshot, "cost_amount_snapshot"));
            pricedCount += 1;
        } else {
            unpricedCount += 1;
        }
    }

    return {
        known_cost_total: formatDecimal(knownCostTotal, 2),
        priced_allocation_count: pricedCount,
        unpriced_allocation_count: unpricedCount,
        has_unpriced_allocations: unpricedCount > 0
    };
}

function formatBatchAllocationEntry(batch, takeDec, allocationMethod) {
    const onHandDec = toDecimal(batch.on_hand_quantity, "on_hand_quantity");
    const hasCost = batch.cost_status !== "unknown" && batch.purchase_cost_per_base_unit !== null;
    const unitCostSnapshot = hasCost ? batch.purchase_cost_per_base_unit : null;
    const costAmountSnapshot = hasCost
        ? formatDecimal(
            computeAllocationCostAmount(
                takeDec,
                toDecimal(batch.purchase_cost_per_base_unit, "purchase_cost_per_base_unit")
            ),
            2
        )
        : null;

    return {
        batch_id: batch.batch_id,
        batch_code: batch.batch_code,
        expiry_precision: batch.expiry_precision,
        expiry_date: batch.expiry_date,
        expires_at: batch.expires_at,
        is_expired: batch.is_expired,
        supplier_name: batch.supplier_name,
        on_hand_before: formatDecimal(onHandDec, 3),
        waste_quantity: formatDecimal(takeDec, 3),
        remaining_after: formatDecimal(onHandDec.minus(takeDec), 3),
        allocation_method: allocationMethod,
        cost_status: hasCost ? batch.cost_status : "unknown",
        unit_cost_snapshot: unitCostSnapshot,
        cost_amount_snapshot: costAmountSnapshot,
        _takeDec: takeDec
    };
}

async function validateAndPrepareWaste(client, businessId, payload, { lockProduct = false } = {}) {
    const {
        product_id,
        input_quantity = null,
        input_unit_code = null,
        reason_code,
        batch_id = null,
        allocations = null,
        transaction_date = null,
        transaction_at = null,
        event_time_precision = null,
        notes = null
    } = payload || {};

    if (!isValidUuid(product_id)) {
        throw new AppError(400, "product_id must be a valid UUID.");
    }

    const normalizedReason = normalizeOptionalText(reason_code, "reason_code", 64);
    if (!normalizedReason) {
        throw new AppError(400, "reason_code is required when recording waste.");
    }

    if (batch_id !== null && batch_id !== undefined && !isValidUuid(batch_id)) {
        throw new AppError(400, "batch_id must be a valid UUID.");
    }
    if (batch_id && Array.isArray(allocations) && allocations.length > 0) {
        throw new AppError(400, "Provide either batch_id or allocations[], not both.");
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

    const resolvedTime = resolveEventTime({
        eventTimePrecision: event_time_precision,
        eventDate: transaction_date,
        eventTimestamp: transaction_at,
        timezone: business.timezone,
        dateFieldLabel: "transaction_date",
        timestampFieldLabel: "transaction_at"
    });

    const normalizedNotes = normalizeOptionalText(notes, "notes", 2000);
    const defaultUnitCode = input_unit_code || product.base_unit_code;
    const { inputUnit, baseUnit, conversionFactor } = await resolveUnitConversion(
        client,
        businessId,
        product,
        defaultUnitCode
    );

    // Explicit multi-batch allocations
    let explicitTargets = null;
    let totalInputQtyDec;
    let totalBaseQtyDec;

    if (Array.isArray(allocations) && allocations.length > 0) {
        const seenBatchIds = new Set();
        explicitTargets = [];
        let sumBaseQty = new Decimal(0);

        for (let i = 0; i < allocations.length; i += 1) {
            const entry = allocations[i];
            if (!entry || !isValidUuid(entry.batch_id)) {
                throw new AppError(400, `allocations[${i}].batch_id must be a valid UUID.`);
            }
            const bid = entry.batch_id.trim();
            if (seenBatchIds.has(bid)) {
                throw new AppError(400, `Duplicate batch_id '${bid}' in allocations[].`);
            }
            seenBatchIds.add(bid);

            const rawQty = entry.input_quantity !== undefined ? entry.input_quantity : entry.quantity;
            const entryUnitCode = entry.input_unit_code || defaultUnitCode;
            const entryConv = entryUnitCode === inputUnit.code
                ? { inputUnit, baseUnit, conversionFactor }
                : await resolveUnitConversion(client, businessId, product, entryUnitCode);

            const qtyDec = parsePositiveDecimal(rawQty, `allocations[${i}].quantity`);
            assertDecimalPlaces(qtyDec, entryConv.inputUnit.decimal_places, `allocations[${i}].quantity`);
            const entryBaseDec = computeBaseQuantity(qtyDec, entryConv.conversionFactor, baseUnit.decimal_places);

            sumBaseQty = sumBaseQty.plus(entryBaseDec);
            explicitTargets.push({
                batchId: bid,
                baseQtyDec: entryBaseDec
            });
        }

        if (input_quantity !== null && input_quantity !== undefined && input_quantity !== "") {
            const topInputDec = parsePositiveDecimal(input_quantity, "input_quantity");
            assertDecimalPlaces(topInputDec, inputUnit.decimal_places, "input_quantity");
            const topBaseDec = computeBaseQuantity(topInputDec, conversionFactor, baseUnit.decimal_places);
            if (!topBaseDec.eq(sumBaseQty)) {
                throw new AppError(
                    400,
                    `Sum of batch waste quantities (${formatDecimal(sumBaseQty, 3)} ${product.base_unit_code}) does not match requested quantity (${formatDecimal(topBaseDec, 3)} ${product.base_unit_code}).`
                );
            }
            totalInputQtyDec = topInputDec;
            totalBaseQtyDec = topBaseDec;
        } else {
            totalInputQtyDec = sumBaseQty;
            totalBaseQtyDec = sumBaseQty;
        }
    } else {
        const topInputDec = parsePositiveDecimal(input_quantity, "input_quantity");
        assertDecimalPlaces(topInputDec, inputUnit.decimal_places, "input_quantity");
        const topBaseDec = computeBaseQuantity(topInputDec, conversionFactor, baseUnit.decimal_places);
        totalInputQtyDec = topInputDec;
        totalBaseQtyDec = topBaseDec;

        if (batch_id) {
            explicitTargets = [
                {
                    batchId: batch_id.trim(),
                    baseQtyDec: topBaseDec
                }
            ];
        }
    }

    return {
        business,
        product,
        reasonCode: normalizedReason,
        notes: normalizedNotes,
        resolvedTime,
        inputUnit: explicitTargets && (!input_quantity || (Array.isArray(allocations) && allocations.length > 0 && !input_unit_code))
            ? baseUnit
            : inputUnit,
        baseUnit,
        conversionFactor: explicitTargets && (!input_quantity || (Array.isArray(allocations) && allocations.length > 0 && !input_unit_code))
            ? toDecimal("1", "conversion_factor")
            : conversionFactor,
        totalInputQtyDec,
        totalBaseQtyDec,
        explicitTargets
    };
}

async function computeWastePlan(client, businessId, prep, { lockRows = false } = {}) {
    const lockClause = lockRows ? "FOR UPDATE OF bb" : "";

    if (prep.explicitTargets) {
        const targetIds = prep.explicitTargets.map((t) => t.batchId).sort();
        const batchRes = await client.query(
            `SELECT b.id AS batch_id,
                    b.product_id,
                    b.batch_code,
                    b.expiry_precision,
                    b.expiry_date,
                    b.expires_at,
                    b.purchase_cost_per_base_unit,
                    b.cost_status,
                    b.supplier_name,
                    b.created_at AS batch_created_at,
                    sm.transaction_at AS origin_transaction_at,
                    bb.on_hand_quantity,
                    (b.expires_at IS NOT NULL AND b.expires_at <= NOW()) AS is_expired
             FROM batches b
             JOIN batch_balances bb ON bb.batch_id = b.id AND bb.business_id = b.business_id
             JOIN stock_movements sm ON sm.id = b.origin_movement_id
             WHERE b.business_id = $1
               AND b.id = ANY($2::uuid[])
             ORDER BY b.id ASC
             ${lockClause}`,
            [businessId, targetIds]
        );

        const batchMap = new Map(batchRes.rows.map((r) => [r.batch_id, r]));
        const planned = [];
        const insufficient = [];

        for (const target of prep.explicitTargets) {
            const batch = batchMap.get(target.batchId);
            if (!batch) {
                throw new AppError(404, `Batch ${target.batchId} was not found for this business.`);
            }
            if (batch.product_id !== prep.product.id) {
                throw new AppError(
                    400,
                    `Batch ${target.batchId} does not belong to product '${prep.product.name}'.`
                );
            }
            const onHandDec = toDecimal(batch.on_hand_quantity, "on_hand_quantity");
            if (onHandDec.lt(target.baseQtyDec)) {
                insufficient.push({
                    batch_id: batch.batch_id,
                    batch_code: batch.batch_code,
                    requested_quantity: formatDecimal(target.baseQtyDec, 3),
                    on_hand_quantity: formatDecimal(onHandDec, 3)
                });
            } else {
                planned.push(formatBatchAllocationEntry(batch, target.baseQtyDec, "manual_override"));
            }
        }

        if (insufficient.length > 0) {
            return {
                canFulfill: false,
                mode: "explicit",
                allocations: planned,
                insufficient,
                unknownExpiryOnHand: "0.000",
                message: `Selected batch(es) do not have sufficient on-hand quantity for waste.`
            };
        }

        return {
            canFulfill: true,
            mode: "explicit",
            allocations: planned,
            insufficient: [],
            unknownExpiryOnHand: "0.000",
            message: "Selected batch waste allocation is valid."
        };
    }

    // Auto-suggestion / product-level waste allocation (never silently allocates unknown-expiry batches)
    const batchRes = await client.query(
        `SELECT b.id AS batch_id,
                b.batch_code,
                b.expiry_precision,
                b.expiry_date,
                b.expires_at,
                b.purchase_cost_per_base_unit,
                b.cost_status,
                b.supplier_name,
                b.created_at AS batch_created_at,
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
        [businessId, prep.product.id]
    );

    const isExpiredReason = prep.reasonCode.toLowerCase() === "expired";
    let unknownExpiryOnHand = new Decimal(0);
    const candidates = [];

    for (const row of batchRes.rows) {
        const qty = toDecimal(row.on_hand_quantity, "on_hand_quantity");
        if (prep.product.tracks_expiry) {
            if (row.expiry_precision === "unknown") {
                unknownExpiryOnHand = unknownExpiryOnHand.plus(qty);
                continue;
            }
            if (row.expiry_precision === "not_tracked") {
                continue;
            }
            if (isExpiredReason && !row.is_expired) {
                continue;
            }
            candidates.push({ ...row, onHandDec: qty });
        } else {
            if (row.expiry_precision === "not_tracked") {
                candidates.push({ ...row, onHandDec: qty });
            }
        }
    }

    const allocationMethod = prep.product.tracks_expiry ? "fefo" : "fifo";
    candidates.sort((a, b) => {
        if (prep.product.tracks_expiry) {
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

    let remaining = prep.totalBaseQtyDec;
    const planned = [];
    for (const batch of candidates) {
        if (remaining.lte(0)) {
            break;
        }
        const take = Decimal.min(remaining, batch.onHandDec);
        remaining = remaining.minus(take);
        planned.push(formatBatchAllocationEntry(batch, take, allocationMethod));
    }

    const eligibleTotal = candidates.reduce((acc, b) => acc.plus(b.onHandDec), new Decimal(0));
    if (remaining.gt(0)) {
        const unit = prep.product.base_unit_code;
        const parts = [
            isExpiredReason
                ? `Insufficient expired stock for '${prep.product.name}': requested ${formatDecimal(prep.totalBaseQtyDec, 3)} ${unit}, expired on-hand ${formatDecimal(eligibleTotal, 3)} ${unit}.`
                : `Insufficient eligible stock for waste on '${prep.product.name}': requested ${formatDecimal(prep.totalBaseQtyDec, 3)} ${unit}, eligible on-hand ${formatDecimal(eligibleTotal, 3)} ${unit}.`
        ];
        if (unknownExpiryOnHand.gt(0)) {
            parts.push(
                `${formatDecimal(unknownExpiryOnHand, 3)} ${unit} has unknown expiry and requires explicit batch_id selection.`
            );
        }

        return {
            canFulfill: false,
            mode: "auto",
            allocations: planned,
            insufficient: [],
            eligibleQuantity: formatDecimal(eligibleTotal, 3),
            shortfallQuantity: formatDecimal(remaining, 3),
            unknownExpiryOnHand: formatDecimal(unknownExpiryOnHand, 3),
            message: parts.join(" ")
        };
    }

    return {
        canFulfill: true,
        mode: "auto",
        allocations: planned,
        insufficient: [],
        eligibleQuantity: formatDecimal(eligibleTotal, 3),
        shortfallQuantity: "0.000",
        unknownExpiryOnHand: formatDecimal(unknownExpiryOnHand, 3),
        message: "Suggested waste batch allocation is valid."
    };
}

async function previewWaste(businessId, payload) {
    return withTransaction(async (client) => {
        const prep = await validateAndPrepareWaste(client, businessId, payload, { lockProduct: false });
        const plan = await computeWastePlan(client, businessId, prep, { lockRows: false });

        const cleanAllocations = plan.allocations.map(({ _takeDec, ...rest }) => rest);

        return {
            product_id: prep.product.id,
            product_name: prep.product.name,
            base_unit_code: prep.product.base_unit_code,
            reason_code: prep.reasonCode,
            requested_base_quantity: formatDecimal(prep.totalBaseQtyDec, 3),
            can_fulfill: plan.canFulfill,
            mode: plan.mode,
            unknown_expiry_on_hand: plan.unknownExpiryOnHand,
            message: plan.message,
            insufficient: plan.insufficient,
            cost_summary: buildCostSummary(cleanAllocations),
            allocations: cleanAllocations
        };
    });
}

async function recordWaste(businessId, payload) {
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
            if (existingMov.rows[0].movement_type !== "waste") {
                throw new AppError(409, "idempotency_key was already used by a different movement type.");
            }
            const existing = await fetchMovementWithAllocations(client, businessId, existingMov.rows[0].id);
            return {
                idempotent_replay: true,
                ...existing,
                cost_summary: buildCostSummary(existing.allocations)
            };
        }

        const actor = await getDemoOwnerActor(client, businessId);
        const prep = await validateAndPrepareWaste(client, businessId, payload, { lockProduct: true });
        const plan = await computeWastePlan(client, businessId, prep, { lockRows: true });

        if (!plan.canFulfill) {
            throw new AppError(409, plan.message, {
                product_id: prep.product.id,
                requested_base_quantity: formatDecimal(prep.totalBaseQtyDec, 3),
                insufficient: plan.insufficient,
                eligible_quantity: plan.eligibleQuantity || null,
                shortfall_quantity: plan.shortfallQuantity || null,
                unknown_expiry_on_hand: plan.unknownExpiryOnHand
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
            VALUES ($1, $2, NULL, 'waste', $3, $4, $5, $6, $7, $8, $9, $10, 'manual', 'confirmed', $11, $12, $13)
            RETURNING id`,
            [
                businessId,
                prep.product.id,
                prep.reasonCode,
                formatDecimal(prep.totalBaseQtyDec, 3),
                formatDecimal(prep.totalInputQtyDec, prep.inputUnit.decimal_places),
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
                    `-${alloc.waste_quantity}`,
                    alloc.allocation_method,
                    alloc.unit_cost_snapshot,
                    alloc.cost_amount_snapshot,
                    alloc.cost_status
                ]
            );

            await client.query(
                `UPDATE batch_balances
                 SET on_hand_quantity = on_hand_quantity - $1,
                     updated_at = NOW()
                 WHERE batch_id = $2 AND business_id = $3`,
                [alloc.waste_quantity, alloc.batch_id, businessId]
            );
        }

        const costSummary = buildCostSummary(plan.allocations);

        await recordAuditLog(client, {
            businessId,
            actorUserId: actor.user_id,
            action: "waste_recorded",
            entityType: "stock_movement",
            entityId: movementId,
            oldValues: null,
            newValues: {
                product_id: prep.product.id,
                reason_code: prep.reasonCode,
                base_quantity: formatDecimal(prep.totalBaseQtyDec, 3),
                batch_count: plan.allocations.length,
                cost_summary: costSummary
            }
        });

        const result = await fetchMovementWithAllocations(client, businessId, movementId);
        return {
            idempotent_replay: false,
            ...result,
            cost_summary: costSummary
        };
    });
}

module.exports = {
    previewWaste,
    recordWaste
};
