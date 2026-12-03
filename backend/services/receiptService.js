const crypto = require("node:crypto");
const { AppError } = require("../lib/errors");
const { withTransaction } = require("../lib/dbTransaction");
const { getBusiness, getDemoOwnerActor, isValidUuid } = require("../lib/context");
const {
    toDecimal,
    parsePositiveDecimal,
    parseNonNegativeDecimal,
    assertDecimalPlaces,
    computeBaseQuantity,
    computeCostPerBaseUnit,
    computeAllocationCostAmount,
    formatDecimal
} = require("../lib/decimal");
const { isValidDateOnly, addDaysToDateOnly, resolveEventTime } = require("../lib/dates");
const { resolveUnitConversion } = require("../lib/units");
const { recordAuditLog } = require("../lib/audit");

const ALLOWED_EXPIRY_PRECISIONS = ["date", "datetime", "unknown", "not_tracked"];
const ALLOWED_COST_STATUSES = ["provisional", "confirmed"];

function normalizeOptionalText(value, fieldName, maxLen = Infinity) {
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

function resolveLineExpiry(item, product, receivedDate) {
    const rawPrecision = item.expiry_precision;
    if (rawPrecision !== undefined && rawPrecision !== null && !ALLOWED_EXPIRY_PRECISIONS.includes(rawPrecision)) {
        throw new AppError(
            400,
            "expiry_precision must be one of: date, datetime, unknown, not_tracked."
        );
    }

    if (!product.tracks_expiry) {
        if (rawPrecision && rawPrecision !== "not_tracked") {
            throw new AppError(
                400,
                `Product '${product.name}' does not track expiry; expiry_precision must be 'not_tracked'.`
            );
        }
        if (item.expiry_date || item.expires_at) {
            throw new AppError(
                400,
                `Product '${product.name}' does not track expiry; do not supply expiry_date or expires_at.`
            );
        }
        return {
            expiryPrecision: "not_tracked",
            expiryDate: null,
            expiresAt: null,
            expiryIsEstimated: false
        };
    }

    if (rawPrecision === "not_tracked") {
        throw new AppError(
            400,
            `Product '${product.name}' tracks expiry; 'not_tracked' is invalid.`
        );
    }

    const isEstimated = Boolean(item.expiry_is_estimated);

    if (rawPrecision === "unknown") {
        if (item.expiry_date || item.expires_at) {
            throw new AppError(400, "Do not pass expiry_date or expires_at when expiry_precision is 'unknown'.");
        }
        return {
            expiryPrecision: "unknown",
            expiryDate: null,
            expiresAt: null,
            expiryIsEstimated: false
        };
    }

    if (item.expiry_date !== undefined && item.expiry_date !== null && item.expiry_date !== "") {
        if (rawPrecision && rawPrecision !== "date") {
            throw new AppError(400, "expiry_date is only allowed when expiry_precision is 'date'.");
        }
        if (!isValidDateOnly(item.expiry_date)) {
            throw new AppError(400, "expiry_date must be a valid YYYY-MM-DD date.");
        }
        if (item.expiry_date < receivedDate) {
            throw new AppError(
                400,
                `Expiry date (${item.expiry_date}) cannot precede receipt date (${receivedDate}).`
            );
        }
        return {
            expiryPrecision: "date",
            expiryDate: item.expiry_date,
            expiresAt: null,
            expiryIsEstimated: isEstimated
        };
    }

    if (item.expires_at !== undefined && item.expires_at !== null && item.expires_at !== "") {
        if (rawPrecision && rawPrecision !== "datetime") {
            throw new AppError(400, "expires_at is only allowed when expiry_precision is 'datetime'.");
        }
        const parsed = new Date(item.expires_at);
        if (Number.isNaN(parsed.getTime())) {
            throw new AppError(400, "expires_at must be a valid ISO-8601 timestamp.");
        }
        return {
            expiryPrecision: "datetime",
            expiryDate: null,
            expiresAt: parsed.toISOString(),
            expiryIsEstimated: isEstimated
        };
    }

    if (item.estimate_from_shelf_life === true && product.default_shelf_life_days !== null) {
        const estimatedDate = addDaysToDateOnly(receivedDate, product.default_shelf_life_days);
        return {
            expiryPrecision: "date",
            expiryDate: estimatedDate,
            expiresAt: null,
            expiryIsEstimated: true
        };
    }

    throw new AppError(
        400,
        `Expiry information is required for expiry-tracked product '${product.name}' (provide expiry_date, expires_at, expiry_precision: 'unknown', or estimate_from_shelf_life: true).`
    );
}

function resolveLineCost(item, conversionFactorDec) {
    const hasInputCost = item.input_unit_cost !== undefined && item.input_unit_cost !== null && item.input_unit_cost !== "";
    const hasBaseCost = item.cost_per_base_unit !== undefined && item.cost_per_base_unit !== null && item.cost_per_base_unit !== "";

    if (!hasInputCost && !hasBaseCost) {
        if (item.cost_status && item.cost_status !== "unknown") {
            throw new AppError(400, "cost_status cannot be provisional or confirmed without a unit cost.");
        }
        return {
            costStatus: "unknown",
            inputUnitCost: null,
            costPerBaseUnit: null
        };
    }

    const costStatus = item.cost_status || "confirmed";
    if (!ALLOWED_COST_STATUSES.includes(costStatus)) {
        throw new AppError(400, "cost_status must be 'unknown', 'provisional', or 'confirmed'.");
    }

    if (hasInputCost) {
        const inputCostDec = parseNonNegativeDecimal(item.input_unit_cost, "input_unit_cost");
        assertDecimalPlaces(inputCostDec, 4, "input_unit_cost");
        const baseCostDec = computeCostPerBaseUnit(inputCostDec, conversionFactorDec);
        return {
            costStatus,
            inputUnitCost: formatDecimal(inputCostDec, 4),
            costPerBaseUnit: formatDecimal(baseCostDec, 4)
        };
    }

    const baseCostDec = parseNonNegativeDecimal(item.cost_per_base_unit, "cost_per_base_unit");
    assertDecimalPlaces(baseCostDec, 4, "cost_per_base_unit");
    const derivedInputCost = baseCostDec.times(conversionFactorDec).toDecimalPlaces(4);
    return {
        costStatus,
        inputUnitCost: formatDecimal(derivedInputCost, 4),
        costPerBaseUnit: formatDecimal(baseCostDec, 4)
    };
}

async function fetchReceiptWithDetails(client, businessId, receiptId) {
    const headerRes = await client.query(
        `SELECT gr.*,
                cu.full_name AS created_by_name,
                cfu.full_name AS confirmed_by_name
         FROM goods_receipts gr
         LEFT JOIN users cu ON cu.id = gr.created_by_user_id
         LEFT JOIN users cfu ON cfu.id = gr.confirmed_by_user_id
         WHERE gr.id = $1 AND gr.business_id = $2`,
        [receiptId, businessId]
    );
    if (headerRes.rows.length === 0) {
        throw new AppError(404, "Goods receipt not found.");
    }

    const itemsRes = await client.query(
        `SELECT gri.*,
                p.name AS product_name,
                p.base_unit_code,
                p.tracks_expiry,
                b.expires_at AS batch_expires_at,
                bb.on_hand_quantity AS current_batch_on_hand,
                sl.name AS storage_location_name
         FROM goods_receipt_items gri
         JOIN products p ON p.id = gri.product_id AND p.business_id = gri.business_id
         LEFT JOIN batches b ON b.id = gri.created_batch_id
         LEFT JOIN batch_balances bb ON bb.batch_id = b.id
         LEFT JOIN storage_locations sl ON sl.id = gri.storage_location_id AND sl.business_id = gri.business_id
         WHERE gri.goods_receipt_id = $1 AND gri.business_id = $2
         ORDER BY gri.line_number ASC`,
        [receiptId, businessId]
    );

    return {
        receipt: headerRes.rows[0],
        items: itemsRes.rows
    };
}

async function confirmReceiptInTransaction(client, businessId, receiptId, actor) {
    const receiptRes = await client.query(
        `SELECT *
         FROM goods_receipts
         WHERE id = $1 AND business_id = $2
         FOR UPDATE`,
        [receiptId, businessId]
    );

    if (receiptRes.rows.length === 0) {
        throw new AppError(404, "Goods receipt not found.");
    }
    const receipt = receiptRes.rows[0];

    if (receipt.status === "confirmed") {
        throw new AppError(409, "Goods receipt is already confirmed.");
    }
    if (receipt.status === "cancelled") {
        throw new AppError(409, "Cancelled goods receipts cannot be confirmed.");
    }

    const itemsRes = await client.query(
        `SELECT *
         FROM goods_receipt_items
         WHERE goods_receipt_id = $1 AND business_id = $2
         ORDER BY line_number ASC
         FOR UPDATE`,
        [receiptId, businessId]
    );
    if (itemsRes.rows.length === 0) {
        throw new AppError(400, "Cannot confirm an empty goods receipt.");
    }
    const items = itemsRes.rows;

    const distinctProductIds = [...new Set(items.map((i) => i.product_id))].sort();
    const productsRes = await client.query(
        `SELECT id, name, status, base_unit_code, tracks_expiry
         FROM products
         WHERE id = ANY($1::uuid[]) AND business_id = $2
         ORDER BY id ASC
         FOR UPDATE`,
        [distinctProductIds, businessId]
    );

    const productMap = new Map(productsRes.rows.map((p) => [p.id, p]));
    for (const pid of distinctProductIds) {
        const product = productMap.get(pid);
        if (!product) {
            throw new AppError(400, `Product ${pid} was not found for this business.`);
        }
        if (product.status !== "active") {
            throw new AppError(
                409,
                `Product '${product.name}' has status '${product.status}' and cannot receive new stock.`
            );
        }
    }

    // Steps 2–6: Create movements, batches, positive allocations, batch balances, and link back to draft items
    for (const item of items) {
        const movementRes = await client.query(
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
            VALUES ($1, $2, $3, 'receipt', 'purchase', $4, $5, $6, $7, $8, $9, $10, 'manual', 'confirmed', NULL, $11, $12)
            RETURNING id, transaction_date, transaction_at`,
            [
                businessId,
                item.product_id,
                receipt.id,
                item.base_quantity,
                item.input_quantity,
                item.input_unit_code,
                item.conversion_factor_snapshot,
                receipt.received_date,
                receipt.event_time_precision === "date_only" ? null : receipt.received_at,
                receipt.event_time_precision,
                actor.user_id,
                receipt.notes
            ]
        );
        const movement = movementRes.rows[0];

        const batchRes = await client.query(
            `INSERT INTO batches (
                business_id,
                product_id,
                origin_movement_id,
                origin_type,
                batch_code,
                expiry_precision,
                expiry_date,
                expires_at,
                expiry_is_estimated,
                purchase_cost_per_base_unit,
                cost_status,
                supplier_name,
                storage_location_id
            )
            VALUES ($1, $2, $3, 'purchase', $4, $5, $6, $7, $8, $9, $10, $11, $12)
            RETURNING id`,
            [
                businessId,
                item.product_id,
                movement.id,
                item.batch_code,
                item.expiry_precision,
                item.expiry_date,
                item.expiry_precision === "datetime" ? item.expires_at : null,
                item.expiry_is_estimated,
                item.cost_per_base_unit,
                item.cost_status,
                receipt.supplier_name,
                item.storage_location_id
            ]
        );
        const batch = batchRes.rows[0];

        const unitCostDec = item.cost_per_base_unit !== null ? toDecimal(item.cost_per_base_unit, "cost_per_base_unit") : null;
        const baseQtyDec = toDecimal(item.base_quantity, "base_quantity");
        const costAmountSnapshot = unitCostDec !== null
            ? formatDecimal(computeAllocationCostAmount(baseQtyDec, unitCostDec), 2)
            : null;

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
            VALUES ($1, $2, $3, $4, $5, 'receipt', $6, $7, $8)`,
            [
                businessId,
                movement.id,
                item.product_id,
                batch.id,
                item.base_quantity,
                item.cost_per_base_unit,
                costAmountSnapshot,
                item.cost_status
            ]
        );

        await client.query(
            `INSERT INTO batch_balances (batch_id, business_id, on_hand_quantity)
             VALUES ($1, $2, $3)`,
            [batch.id, businessId, item.base_quantity]
        );

        await client.query(
            `UPDATE goods_receipt_items
             SET created_movement_id = $1,
                 created_batch_id = $2
             WHERE id = $3 AND business_id = $4`,
            [movement.id, batch.id, item.id, businessId]
        );
    }

    // Step 7: Confirm the receipt last so ft_validate_goods_receipt_confirmation verifies all links
    await client.query(
        `UPDATE goods_receipts
         SET status = 'confirmed',
             confirmed_at = NOW(),
             confirmed_by_user_id = $2
         WHERE id = $1 AND business_id = $3`,
        [receipt.id, actor.user_id, businessId]
    );

    await recordAuditLog(client, {
        businessId,
        actorUserId: actor.user_id,
        action: "goods_receipt_confirmed",
        entityType: "goods_receipt",
        entityId: receipt.id,
        oldValues: { status: "draft" },
        newValues: { status: "confirmed", item_count: items.length }
    });

    return fetchReceiptWithDetails(client, businessId, receipt.id);
}

async function createGoodsReceipt(businessId, payload) {
    const {
        supplier_name = null,
        invoice_number = null,
        received_date = null,
        received_at = null,
        event_time_precision = null,
        notes = null,
        idempotency_key = null,
        confirm = true,
        items
    } = payload || {};

    if (!Array.isArray(items) || items.length === 0) {
        throw new AppError(400, "At least one receipt line item is required.");
    }

    if (typeof confirm !== "boolean") {
        throw new AppError(400, "confirm must be a boolean.");
    }

    let resolvedIdempotencyKey;
    if (idempotency_key !== null && idempotency_key !== undefined) {
        if (!isValidUuid(idempotency_key)) {
            throw new AppError(400, "idempotency_key must be a valid UUID.");
        }
        resolvedIdempotencyKey = idempotency_key.trim();
    } else {
        resolvedIdempotencyKey = crypto.randomUUID();
    }

    return withTransaction(async (client) => {
        const existingReceipt = await client.query(
            `SELECT id
             FROM goods_receipts
             WHERE business_id = $1 AND idempotency_key = $2`,
            [businessId, resolvedIdempotencyKey]
        );
        if (existingReceipt.rows.length > 0) {
            const existing = await fetchReceiptWithDetails(client, businessId, existingReceipt.rows[0].id);
            return { idempotent_replay: true, ...existing };
        }

        const business = await getBusiness(client, businessId);
        const actor = await getDemoOwnerActor(client, businessId);

        const resolvedTime = resolveEventTime({
            eventTimePrecision: event_time_precision,
            eventDate: received_date,
            eventTimestamp: received_at,
            timezone: business.timezone,
            dateFieldLabel: "received_date",
            timestampFieldLabel: "received_at"
        });

        const normalizedSupplier = normalizeOptionalText(supplier_name, "supplier_name", 180);
        const normalizedInvoice = normalizeOptionalText(invoice_number, "invoice_number", 100);
        const normalizedNotes = normalizeOptionalText(notes, "notes", 2000);

        const requestedProductIds = items.map((item, idx) => {
            if (!item || !isValidUuid(item.product_id)) {
                throw new AppError(400, `Line ${idx + 1}: product_id must be a valid UUID.`);
            }
            return item.product_id.trim();
        });
        const distinctProductIds = [...new Set(requestedProductIds)].sort();

        const productsRes = await client.query(
            `SELECT id, name, base_unit_code, tracks_expiry, default_shelf_life_days, status
             FROM products
             WHERE id = ANY($1::uuid[]) AND business_id = $2
             ORDER BY id ASC
             FOR UPDATE`,
            [distinctProductIds, businessId]
        );
        const productMap = new Map(productsRes.rows.map((p) => [p.id, p]));

        // Step 1a: Create draft receipt header
        const receiptInsert = await client.query(
            `INSERT INTO goods_receipts (
                business_id,
                supplier_name,
                invoice_number,
                received_date,
                received_at,
                event_time_precision,
                status,
                idempotency_key,
                created_by_user_id,
                notes
            )
            VALUES ($1, $2, $3, $4, $5, $6, 'draft', $7, $8, $9)
            RETURNING id`,
            [
                businessId,
                normalizedSupplier,
                normalizedInvoice,
                resolvedTime.eventDate,
                resolvedTime.eventTimestamp,
                resolvedTime.precision,
                resolvedIdempotencyKey,
                actor.user_id,
                normalizedNotes
            ]
        );
        const receiptId = receiptInsert.rows[0].id;

        // Step 1b: Validate and insert draft line items
        for (let idx = 0; idx < items.length; idx += 1) {
            const item = items[idx];
            const lineNumber = idx + 1;
            const product = productMap.get(item.product_id.trim());
            if (!product) {
                throw new AppError(404, `Line ${lineNumber}: product was not found.`);
            }
            if (product.status !== "active") {
                throw new AppError(
                    409,
                    `Line ${lineNumber}: product '${product.name}' has status '${product.status}' and cannot receive new stock.`
                );
            }

            const inputUnitCode = item.input_unit_code || product.base_unit_code;
            const { inputUnit, baseUnit, conversionFactor } = await resolveUnitConversion(
                client,
                businessId,
                product,
                inputUnitCode
            );

            const inputQtyDec = parsePositiveDecimal(item.input_quantity, `Line ${lineNumber} input_quantity`);
            assertDecimalPlaces(inputQtyDec, inputUnit.decimal_places, `Line ${lineNumber} input_quantity`);
            const baseQtyDec = computeBaseQuantity(inputQtyDec, conversionFactor, baseUnit.decimal_places);

            const expiry = resolveLineExpiry(item, product, resolvedTime.eventDate);
            const cost = resolveLineCost(item, conversionFactor);
            const batchCode = normalizeOptionalText(item.batch_code, `Line ${lineNumber} batch_code`, 100);

            let storageLocationId = null;
            if (item.storage_location_id !== undefined && item.storage_location_id !== null) {
                if (!isValidUuid(item.storage_location_id)) {
                    throw new AppError(400, `Line ${lineNumber}: storage_location_id must be a valid UUID.`);
                }
                const locRes = await client.query(
                    `SELECT id, is_active
                     FROM storage_locations
                     WHERE id = $1 AND business_id = $2`,
                    [item.storage_location_id.trim(), businessId]
                );
                if (locRes.rows.length === 0) {
                    throw new AppError(400, `Line ${lineNumber}: storage_location_id does not exist for this business.`);
                }
                if (!locRes.rows[0].is_active) {
                    throw new AppError(400, `Line ${lineNumber}: storage_location_id is inactive.`);
                }
                storageLocationId = locRes.rows[0].id;
            }

            await client.query(
                `INSERT INTO goods_receipt_items (
                    business_id,
                    goods_receipt_id,
                    line_number,
                    product_id,
                    input_quantity,
                    input_unit_code,
                    conversion_factor_snapshot,
                    base_quantity,
                    batch_code,
                    expiry_precision,
                    expiry_date,
                    expires_at,
                    expiry_is_estimated,
                    input_unit_cost,
                    cost_per_base_unit,
                    cost_status,
                    storage_location_id
                )
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
                [
                    businessId,
                    receiptId,
                    lineNumber,
                    product.id,
                    formatDecimal(inputQtyDec, inputUnit.decimal_places),
                    inputUnit.code,
                    formatDecimal(conversionFactor, 4),
                    formatDecimal(baseQtyDec, 3),
                    batchCode,
                    expiry.expiryPrecision,
                    expiry.expiryDate,
                    expiry.expiresAt,
                    expiry.expiryIsEstimated,
                    cost.inputUnitCost,
                    cost.costPerBaseUnit,
                    cost.costStatus,
                    storageLocationId
                ]
            );
        }

        if (confirm) {
            const confirmed = await confirmReceiptInTransaction(client, businessId, receiptId, actor);
            return { idempotent_replay: false, ...confirmed };
        }

        const draft = await fetchReceiptWithDetails(client, businessId, receiptId);
        return { idempotent_replay: false, ...draft };
    });
}

async function confirmDraftReceipt(businessId, receiptId) {
    if (!isValidUuid(receiptId)) {
        throw new AppError(400, "Receipt id must be a valid UUID.");
    }

    return withTransaction(async (client) => {
        const actor = await getDemoOwnerActor(client, businessId);
        return confirmReceiptInTransaction(client, businessId, receiptId, actor);
    });
}

async function cancelDraftReceipt(businessId, receiptId) {
    if (!isValidUuid(receiptId)) {
        throw new AppError(400, "Receipt id must be a valid UUID.");
    }

    return withTransaction(async (client) => {
        const actor = await getDemoOwnerActor(client, businessId);
        const receiptRes = await client.query(
            `SELECT *
             FROM goods_receipts
             WHERE id = $1 AND business_id = $2
             FOR UPDATE`,
            [receiptId, businessId]
        );
        if (receiptRes.rows.length === 0) {
            throw new AppError(404, "Goods receipt not found.");
        }
        const receipt = receiptRes.rows[0];
        if (receipt.status !== "draft") {
            throw new AppError(409, `Only draft goods receipts can be cancelled (current status: '${receipt.status}').`);
        }

        await client.query(
            `UPDATE goods_receipts
             SET status = 'cancelled'
             WHERE id = $1 AND business_id = $2`,
            [receiptId, businessId]
        );

        await recordAuditLog(client, {
            businessId,
            actorUserId: actor.user_id,
            action: "goods_receipt_cancelled",
            entityType: "goods_receipt",
            entityId: receiptId,
            oldValues: { status: "draft" },
            newValues: { status: "cancelled" }
        });

        return fetchReceiptWithDetails(client, businessId, receiptId);
    });
}

module.exports = {
    createGoodsReceipt,
    confirmDraftReceipt,
    cancelDraftReceipt,
    fetchReceiptWithDetails
};
