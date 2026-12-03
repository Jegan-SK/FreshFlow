const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env") });

const pool = require("../db");
const {
    Decimal,
    toDecimal,
    parsePositiveDecimal,
    assertDecimalPlaces,
    computeBaseQuantity,
    computeCostPerBaseUnit,
    computeAllocationCostAmount,
    formatDecimal
} = require("../lib/decimal");
const {
    isValidDateOnly,
    addDaysToDateOnly,
    resolveEventTime,
    getTodayInTimezone
} = require("../lib/dates");
const { withTransaction } = require("../lib/dbTransaction");
const { getDemoBusinessId, getBusiness, getDemoOwnerActor } = require("../lib/context");
const { seedDemoOwner } = require("../scripts/seedDemoOwner");

test("decimal arithmetic avoids binary float drift", () => {
    const a = toDecimal("0.1");
    const b = toDecimal("0.2");
    assert.equal(a.plus(b).toString(), "0.3");

    const baseQty = computeBaseQuantity(parsePositiveDecimal("2"), toDecimal("0.5000"), 3);
    assert.equal(formatDecimal(baseQty, 3), "1.000");

    const unitCost = computeCostPerBaseUnit(toDecimal("100"), toDecimal("2"));
    assert.equal(formatDecimal(unitCost, 4), "50.0000");

    const amount = computeAllocationCostAmount(toDecimal("3.333"), toDecimal("12.3456"));
    assert.equal(formatDecimal(amount, 2), "41.15");

    assert.throws(() => assertDecimalPlaces(new Decimal("1.5"), 0, "pieces"), /whole number/);
    assert.throws(() => assertDecimalPlaces(new Decimal("1.2345"), 3, "kg"), /at most 3 decimal/);
});

test("date-only validation and timezone event-time resolution", () => {
    assert.equal(isValidDateOnly("2026-12-02"), true);
    assert.equal(isValidDateOnly("2026-02-30"), false);
    assert.equal(addDaysToDateOnly("2026-12-02", 5), "2026-12-07");

    const today = getTodayInTimezone("Asia/Kolkata");
    const dateOnly = resolveEventTime({
        eventDate: today,
        timezone: "Asia/Kolkata"
    });
    assert.equal(dateOnly.precision, "date_only");
    assert.equal(dateOnly.eventDate, today);
    assert.equal(dateOnly.eventTimestamp, null);

    const futureDate = addDaysToDateOnly(today, 2);
    assert.throws(
        () => resolveEventTime({ eventDate: futureDate, timezone: "Asia/Kolkata" }),
        /future/
    );
});

test("demo-owner seed is idempotent and actor lookup succeeds", async () => {
    const first = await seedDemoOwner();
    const second = await seedDemoOwner();
    assert.equal(second.created, false);
    assert.equal(first.owner.user_id, second.owner.user_id);

    const businessId = getDemoBusinessId();
    const actor = await withTransaction(async (client) => {
        const business = await getBusiness(client, businessId);
        assert.equal(business.timezone, "Asia/Kolkata");
        return getDemoOwnerActor(client, businessId);
    });

    assert.equal(actor.role, "owner");
    assert.equal(actor.status, "active");
    assert.ok(actor.user_id);
});

test.after(async () => {
    await pool.end();
});
