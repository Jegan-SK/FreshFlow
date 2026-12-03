const { AppError } = require("./errors");
const { toDecimal } = require("./decimal");

const STANDARD_UNIT_CONVERSIONS = {
    "kg:g": "0.001",
    "litre:ml": "0.001"
};

async function getMeasurementUnit(client, unitCode) {
    if (typeof unitCode !== "string" || !unitCode.trim()) {
        throw new AppError(400, "input_unit_code is required.");
    }

    const normalized = unitCode.trim();
    const res = await client.query(
        `SELECT code, display_name, dimension, decimal_places, is_active
         FROM measurement_units
         WHERE code = $1 AND is_active = TRUE`,
        [normalized]
    );
    if (res.rows.length === 0) {
        throw new AppError(400, `Unknown or inactive measurement unit: '${normalized}'.`);
    }
    return res.rows[0];
}

async function resolveUnitConversion(client, businessId, product, inputUnitCode) {
    const inputUnit = await getMeasurementUnit(client, inputUnitCode);
    const baseUnit = await getMeasurementUnit(client, product.base_unit_code);

    if (inputUnit.code === baseUnit.code) {
        return {
            inputUnit,
            baseUnit,
            conversionFactor: toDecimal("1", "conversion_factor")
        };
    }

    const customRes = await client.query(
        `SELECT conversion_factor
         FROM product_unit_conversions
         WHERE business_id = $1
           AND product_id = $2
           AND input_unit_code = $3
           AND is_active = TRUE
         LIMIT 1`,
        [businessId, product.id, inputUnit.code]
    );

    if (customRes.rows.length > 0) {
        return {
            inputUnit,
            baseUnit,
            conversionFactor: toDecimal(customRes.rows[0].conversion_factor, "conversion_factor")
        };
    }

    const stdKey = `${baseUnit.code}:${inputUnit.code}`;
    if (STANDARD_UNIT_CONVERSIONS[stdKey]) {
        return {
            inputUnit,
            baseUnit,
            conversionFactor: toDecimal(STANDARD_UNIT_CONVERSIONS[stdKey], "conversion_factor")
        };
    }

    throw new AppError(
        400,
        `No active unit conversion defined from '${inputUnit.code}' to base unit '${baseUnit.code}' for product '${product.name}'.`
    );
}

module.exports = {
    getMeasurementUnit,
    resolveUnitConversion
};
