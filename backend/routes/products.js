const express = require("express");
const router = express.Router();
const pool = require("../db");
const { AppError } = require("../lib/errors");
const { withTransaction } = require("../lib/dbTransaction");
const { getDemoBusinessId, getDemoOwnerActor, isValidUuid } = require("../lib/context");
const { parsePositiveDecimal, assertDecimalPlaces, formatDecimal } = require("../lib/decimal");
const { getMeasurementUnit } = require("../lib/units");
const { recordAuditLog } = require("../lib/audit");

const ALLOWED_BASE_UNITS = ["kg", "litre", "piece"];
const ALLOWED_PRODUCT_STATUSES = ["active", "discontinued", "archived"];

function normalizeOptionalString(value, fieldName) {
    if (value === undefined || value === null) {
        return null;
    }
    if (typeof value !== "string") {
        throw new AppError(400, `${fieldName} must be a string or null.`);
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function normalizeCategory(category) {
    if (category === undefined || category === null) {
        return "Uncategorized";
    }
    if (typeof category !== "string") {
        throw new AppError(400, "category must be a string.");
    }
    const trimmed = category.trim();
    return trimmed.length > 0 ? trimmed : "Uncategorized";
}

function validOptionalInteger(value, max = Infinity) {
    return (
        value === null ||
        value === undefined ||
        (Number.isInteger(value) && value >= 0 && value <= max)
    );
}

async function assertLocationBelongsToBusiness(client, businessId, locationId) {
    if (locationId === null || locationId === undefined) {
        return null;
    }
    if (!isValidUuid(locationId)) {
        throw new AppError(400, "default_storage_location_id must be a valid UUID.");
    }
    const loc = await client.query(
        `SELECT id, is_active
         FROM storage_locations
         WHERE id = $1 AND business_id = $2`,
        [locationId, businessId]
    );
    if (loc.rows.length === 0) {
        throw new AppError(400, "default_storage_location_id does not exist for this business.");
    }
    if (!loc.rows[0].is_active) {
        throw new AppError(400, "default_storage_location_id must be an active storage location.");
    }
    return loc.rows[0].id;
}

// GET: Retrieve all products for our demo business
router.get("/", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { status, search } = req.query;

        const conditions = ["business_id = $1"];
        const params = [businessId];

        if (status !== undefined) {
            if (!ALLOWED_PRODUCT_STATUSES.includes(status)) {
                throw new AppError(400, "status filter must be active, discontinued, or archived.");
            }
            params.push(status);
            conditions.push(`status = $${params.length}`);
        }

        if (typeof search === "string" && search.trim()) {
            params.push(`%${search.trim()}%`);
            conditions.push(
                `(name ILIKE $${params.length} OR COALESCE(category, '') ILIKE $${params.length} OR COALESCE(sku, '') ILIKE $${params.length} OR COALESCE(barcode, '') ILIKE $${params.length})`
            );
        }

        const result = await pool.query(
            `SELECT *
             FROM products
             WHERE ${conditions.join(" AND ")}
             ORDER BY name`,
            params
        );

        res.json(result.rows);
    } catch (error) {
        next(error);
    }
});

// POST: Create a new product
router.post("/", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const {
            name,
            category,
            description = null,
            sku = null,
            barcode = null,
            base_unit_code,
            tracks_expiry = true,
            default_shelf_life_days = null,
            expiry_warning_days = null,
            default_storage_location_id = null
        } = req.body || {};

        if (typeof name !== "string" || !name.trim()) {
            return res.status(400).json({
                message: "Product name is required."
            });
        }

        if (!ALLOWED_BASE_UNITS.includes(base_unit_code)) {
            return res.status(400).json({
                message: "Base unit must be kg, litre or piece."
            });
        }

        if (typeof tracks_expiry !== "boolean") {
            return res.status(400).json({
                message: "tracks_expiry must be true or false."
            });
        }

        if (!validOptionalInteger(default_shelf_life_days)) {
            return res.status(400).json({
                message: "Shelf life must be a non-negative integer."
            });
        }

        if (!validOptionalInteger(expiry_warning_days, 365)) {
            return res.status(400).json({
                message: "Expiry warning must be between 0 and 365 days."
            });
        }

        const normalizedCategory = normalizeCategory(category);
        const normalizedDescription = normalizeOptionalString(description, "description");
        const normalizedSku = normalizeOptionalString(sku, "sku");
        const normalizedBarcode = normalizeOptionalString(barcode, "barcode");
        const resolvedLocationId = await assertLocationBelongsToBusiness(
            pool,
            businessId,
            default_storage_location_id
        );

        const result = await pool.query(
            `INSERT INTO products (
                business_id,
                name,
                category,
                description,
                sku,
                barcode,
                base_unit_code,
                tracks_expiry,
                default_shelf_life_days,
                expiry_warning_days,
                default_storage_location_id
            )
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            RETURNING *`,
            [
                businessId,
                name.trim(),
                normalizedCategory,
                normalizedDescription,
                normalizedSku,
                normalizedBarcode,
                base_unit_code,
                tracks_expiry,
                default_shelf_life_days ?? null,
                expiry_warning_days ?? null,
                resolvedLocationId
            ]
        );

        res.status(201).json({
            message: "Product created successfully!",
            product: result.rows[0]
        });
    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({
                message: "This product SKU or barcode already exists."
            });
        }
        next(error);
    }
});

// GET: Retrieve a single product with conversions and current inventory summary
router.get("/:id", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { id } = req.params;

        if (!isValidUuid(id)) {
            throw new AppError(400, "Product id must be a valid UUID.");
        }

        const productRes = await pool.query(
            `SELECT p.*, sl.name AS default_storage_location_name
             FROM products p
             LEFT JOIN storage_locations sl
               ON sl.id = p.default_storage_location_id
              AND sl.business_id = p.business_id
             WHERE p.id = $1 AND p.business_id = $2`,
            [id, businessId]
        );

        if (productRes.rows.length === 0) {
            throw new AppError(404, "Product not found.");
        }

        const [conversionsRes, summaryRes] = await Promise.all([
            pool.query(
                `SELECT id, input_unit_code, conversion_factor, is_active, created_at, updated_at
                 FROM product_unit_conversions
                 WHERE business_id = $1 AND product_id = $2 AND is_active = TRUE
                 ORDER BY input_unit_code`,
                [businessId, id]
            ),
            pool.query(
                `SELECT
                    COALESCE(SUM(on_hand_quantity), 0)::numeric(12,3) AS on_hand_quantity,
                    COALESCE(SUM(available_quantity), 0)::numeric(12,3) AS available_quantity,
                    COALESCE(SUM(expired_quantity), 0)::numeric(12,3) AS expired_quantity,
                    COALESCE(SUM(CASE WHEN expiry_status = 'unknown_expiry' THEN on_hand_quantity ELSE 0 END), 0)::numeric(12,3) AS unknown_expiry_quantity,
                    COUNT(*) FILTER (WHERE on_hand_quantity > 0)::integer AS active_batch_count
                 FROM v_batch_inventory
                 WHERE business_id = $1 AND product_id = $2`,
                [businessId, id]
            )
        ]);

        res.json({
            product: productRes.rows[0],
            conversions: conversionsRes.rows,
            inventory_summary: summaryRes.rows[0]
        });
    } catch (error) {
        next(error);
    }
});

// PATCH: Update permitted product fields and status
router.patch("/:id", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { id } = req.params;

        if (!isValidUuid(id)) {
            throw new AppError(400, "Product id must be a valid UUID.");
        }

        const body = req.body || {};
        const allowedKeys = [
            "name",
            "category",
            "description",
            "sku",
            "barcode",
            "base_unit_code",
            "tracks_expiry",
            "default_shelf_life_days",
            "expiry_warning_days",
            "default_storage_location_id",
            "status"
        ];
        const hasAny = allowedKeys.some((k) => Object.prototype.hasOwnProperty.call(body, k));
        if (!hasAny) {
            throw new AppError(400, "At least one updatable product field is required.");
        }

        const updated = await withTransaction(async (client) => {
            const actor = await getDemoOwnerActor(client, businessId);
            const existingRes = await client.query(
                `SELECT *
                 FROM products
                 WHERE id = $1 AND business_id = $2
                 FOR UPDATE`,
                [id, businessId]
            );

            if (existingRes.rows.length === 0) {
                throw new AppError(404, "Product not found.");
            }
            const existing = existingRes.rows[0];

            const nextName = Object.prototype.hasOwnProperty.call(body, "name")
                ? (() => {
                    if (typeof body.name !== "string" || !body.name.trim()) {
                        throw new AppError(400, "Product name must be a non-empty string.");
                    }
                    return body.name.trim();
                })()
                : existing.name;

            const nextCategory = Object.prototype.hasOwnProperty.call(body, "category")
                ? normalizeCategory(body.category)
                : existing.category;

            const nextDescription = Object.prototype.hasOwnProperty.call(body, "description")
                ? normalizeOptionalString(body.description, "description")
                : existing.description;

            const nextSku = Object.prototype.hasOwnProperty.call(body, "sku")
                ? normalizeOptionalString(body.sku, "sku")
                : existing.sku;

            const nextBarcode = Object.prototype.hasOwnProperty.call(body, "barcode")
                ? normalizeOptionalString(body.barcode, "barcode")
                : existing.barcode;

            const nextBaseUnit = Object.prototype.hasOwnProperty.call(body, "base_unit_code")
                ? (() => {
                    if (!ALLOWED_BASE_UNITS.includes(body.base_unit_code)) {
                        throw new AppError(400, "Base unit must be kg, litre or piece.");
                    }
                    return body.base_unit_code;
                })()
                : existing.base_unit_code;

            const nextTracksExpiry = Object.prototype.hasOwnProperty.call(body, "tracks_expiry")
                ? (() => {
                    if (typeof body.tracks_expiry !== "boolean") {
                        throw new AppError(400, "tracks_expiry must be true or false.");
                    }
                    return body.tracks_expiry;
                })()
                : existing.tracks_expiry;

            const nextShelfLife = Object.prototype.hasOwnProperty.call(body, "default_shelf_life_days")
                ? (() => {
                    if (!validOptionalInteger(body.default_shelf_life_days)) {
                        throw new AppError(400, "Shelf life must be a non-negative integer or null.");
                    }
                    return body.default_shelf_life_days;
                })()
                : existing.default_shelf_life_days;

            const nextWarningDays = Object.prototype.hasOwnProperty.call(body, "expiry_warning_days")
                ? (() => {
                    if (!validOptionalInteger(body.expiry_warning_days, 365)) {
                        throw new AppError(400, "Expiry warning must be between 0 and 365 days or null.");
                    }
                    return body.expiry_warning_days;
                })()
                : existing.expiry_warning_days;

            const nextLocationId = Object.prototype.hasOwnProperty.call(body, "default_storage_location_id")
                ? await assertLocationBelongsToBusiness(client, businessId, body.default_storage_location_id)
                : existing.default_storage_location_id;

            const nextStatus = Object.prototype.hasOwnProperty.call(body, "status")
                ? (() => {
                    if (!ALLOWED_PRODUCT_STATUSES.includes(body.status)) {
                        throw new AppError(400, "status must be active, discontinued, or archived.");
                    }
                    return body.status;
                })()
                : existing.status;

            const updateRes = await client.query(
                `UPDATE products
                 SET name = $3,
                     category = $4,
                     description = $5,
                     sku = $6,
                     barcode = $7,
                     base_unit_code = $8,
                     tracks_expiry = $9,
                     default_shelf_life_days = $10,
                     expiry_warning_days = $11,
                     default_storage_location_id = $12,
                     status = $13,
                     updated_at = NOW()
                 WHERE id = $1 AND business_id = $2
                 RETURNING *`,
                [
                    id,
                    businessId,
                    nextName,
                    nextCategory,
                    nextDescription,
                    nextSku,
                    nextBarcode,
                    nextBaseUnit,
                    nextTracksExpiry,
                    nextShelfLife,
                    nextWarningDays,
                    nextLocationId,
                    nextStatus
                ]
            );

            await recordAuditLog(client, {
                businessId,
                actorUserId: actor.user_id,
                action: "product_updated",
                entityType: "product",
                entityId: id,
                oldValues: existing,
                newValues: updateRes.rows[0]
            });

            return updateRes.rows[0];
        });

        res.json({
            message: "Product updated successfully.",
            product: updated
        });
    } catch (error) {
        if (error.code === "23505") {
            return next(new AppError(409, "This product SKU or barcode already exists."));
        }
        next(error);
    }
});

// GET: List product unit conversions
router.get("/:id/conversions", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { id } = req.params;
        const includeInactive = req.query.include_inactive === "true";

        if (!isValidUuid(id)) {
            throw new AppError(400, "Product id must be a valid UUID.");
        }

        const prod = await pool.query(
            `SELECT id FROM products WHERE id = $1 AND business_id = $2`,
            [id, businessId]
        );
        if (prod.rows.length === 0) {
            throw new AppError(404, "Product not found.");
        }

        const result = await pool.query(
            `SELECT puc.id, puc.business_id, puc.product_id, puc.input_unit_code,
                    mu.display_name AS input_unit_display_name, mu.decimal_places,
                    puc.conversion_factor, puc.is_active, puc.created_at, puc.updated_at
             FROM product_unit_conversions puc
             JOIN measurement_units mu ON mu.code = puc.input_unit_code
             WHERE puc.business_id = $1
               AND puc.product_id = $2
               AND ($3::boolean = TRUE OR puc.is_active = TRUE)
             ORDER BY puc.input_unit_code, puc.created_at DESC`,
            [businessId, id, includeInactive]
        );

        res.json(result.rows);
    } catch (error) {
        next(error);
    }
});

// POST: Create or version a product unit conversion
router.post("/:id/conversions", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { id } = req.params;
        const { input_unit_code, conversion_factor } = req.body || {};

        if (!isValidUuid(id)) {
            throw new AppError(400, "Product id must be a valid UUID.");
        }

        const factorDec = parsePositiveDecimal(conversion_factor, "conversion_factor");
        assertDecimalPlaces(factorDec, 4, "conversion_factor");

        const conversion = await withTransaction(async (client) => {
            const actor = await getDemoOwnerActor(client, businessId);
            const prodRes = await client.query(
                `SELECT id, name, base_unit_code
                 FROM products
                 WHERE id = $1 AND business_id = $2
                 FOR UPDATE`,
                [id, businessId]
            );
            if (prodRes.rows.length === 0) {
                throw new AppError(404, "Product not found.");
            }
            const product = prodRes.rows[0];

            const unit = await getMeasurementUnit(client, input_unit_code);
            if (unit.code === product.base_unit_code) {
                throw new AppError(400, "Cannot create a conversion for the product's own base unit.");
            }

            const prevRes = await client.query(
                `UPDATE product_unit_conversions
                 SET is_active = FALSE, updated_at = NOW()
                 WHERE business_id = $1
                   AND product_id = $2
                   AND input_unit_code = $3
                   AND is_active = TRUE
                 RETURNING id, conversion_factor`,
                [businessId, id, unit.code]
            );

            const inserted = await client.query(
                `INSERT INTO product_unit_conversions (
                    business_id,
                    product_id,
                    input_unit_code,
                    conversion_factor,
                    is_active
                )
                VALUES ($1, $2, $3, $4, TRUE)
                RETURNING *`,
                [businessId, id, unit.code, formatDecimal(factorDec, 4)]
            );

            await recordAuditLog(client, {
                businessId,
                actorUserId: actor.user_id,
                action: "product_conversion_set",
                entityType: "product_unit_conversion",
                entityId: inserted.rows[0].id,
                oldValues: prevRes.rows[0] || null,
                newValues: inserted.rows[0]
            });

            return inserted.rows[0];
        });

        res.status(201).json({
            message: "Product unit conversion saved successfully.",
            conversion
        });
    } catch (error) {
        next(error);
    }
});

module.exports = router;
