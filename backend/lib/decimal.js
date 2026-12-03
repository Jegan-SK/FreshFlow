const Decimal = require("decimal.js");
const { AppError } = require("./errors");

Decimal.set({
    precision: 28,
    rounding: Decimal.ROUND_HALF_UP
});

function toDecimal(value, fieldName = "value") {
    if (value === null || value === undefined || typeof value === "boolean") {
        throw new AppError(400, `${fieldName} must be a valid decimal number.`);
    }
    if (typeof value === "number" && !Number.isFinite(value)) {
        throw new AppError(400, `${fieldName} must be a finite number.`);
    }
    if (typeof value === "string" && !value.trim()) {
        throw new AppError(400, `${fieldName} must not be empty.`);
    }

    try {
        const dec = new Decimal(typeof value === "string" ? value.trim() : value);
        if (!dec.isFinite()) {
            throw new Error("Non-finite decimal");
        }
        return dec;
    } catch {
        throw new AppError(400, `${fieldName} must be a valid decimal number.`);
    }
}

function parsePositiveDecimal(value, fieldName = "quantity") {
    const dec = toDecimal(value, fieldName);
    if (dec.lte(0)) {
        throw new AppError(400, `${fieldName} must be greater than zero.`);
    }
    return dec;
}

function parseNonNegativeDecimal(value, fieldName = "value") {
    const dec = toDecimal(value, fieldName);
    if (dec.lt(0)) {
        throw new AppError(400, `${fieldName} must be zero or greater.`);
    }
    return dec;
}

function assertDecimalPlaces(dec, maxPlaces, fieldName = "quantity") {
    if (dec.decimalPlaces() > maxPlaces) {
        const rule = maxPlaces === 0
            ? "must be a whole number"
            : `supports at most ${maxPlaces} decimal place(s)`;
        throw new AppError(400, `${fieldName} ${rule}.`);
    }
}

function computeBaseQuantity(inputQtyDec, factorDec, baseDecimalPlaces) {
    const baseQty = inputQtyDec.times(factorDec).toDecimalPlaces(3, Decimal.ROUND_HALF_UP);
    if (baseQty.lte(0)) {
        throw new AppError(400, "Converted base quantity must be greater than zero.");
    }
    assertDecimalPlaces(baseQty, baseDecimalPlaces, "Converted base quantity");
    return baseQty;
}

function computeCostPerBaseUnit(inputUnitCostDec, factorDec) {
    return inputUnitCostDec.div(factorDec).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
}

function computeAllocationCostAmount(absBaseQtyDec, unitCostDec) {
    return absBaseQtyDec.times(unitCostDec).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

function formatDecimal(dec, places = 3) {
    return dec.toFixed(places);
}

module.exports = {
    Decimal,
    toDecimal,
    parsePositiveDecimal,
    parseNonNegativeDecimal,
    assertDecimalPlaces,
    computeBaseQuantity,
    computeCostPerBaseUnit,
    computeAllocationCostAmount,
    formatDecimal
};
