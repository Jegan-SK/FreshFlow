const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");

const app = require("../server");
const pool = require("../db");
const { getTodayInTimezone, addDaysToDateOnly } = require("../lib/dates");

let server;
let baseUrl;

async function request(method, urlPath, body = null) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined
    });
    const json = await res.json();
    return { status: res.status, body: json };
}

test.before(async () => {
    await new Promise((resolve) => {
        server = http.createServer(app);
        server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            baseUrl = `http://127.0.0.1:${addr.port}`;
            resolve();
        });
    });
});

test.after(async () => {
    if (server) {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
    await pool.end();
});

test("waste requires reason, snapshots priced vs unpriced cost, and allows explicit expired/unknown disposal", async () => {
    const today = getTodayInTimezone("Asia/Kolkata");
    const yesterday = addDaysToDateOnly(today, -1);
    const suffix = Date.now();

    const prodRes = await request("POST", "/api/products", {
        name: `Phase5 Berries ${suffix}`,
        category: "Fruits",
        base_unit_code: "kg",
        tracks_expiry: true
    });
    assert.equal(prodRes.status, 201);
    const productId = prodRes.body.product.id;

    // Receive an expired priced batch yesterday and an unknown-expiry unpriced batch today
    const recExp = await request("POST", "/api/receipts", {
        received_date: yesterday,
        items: [
            {
                product_id: productId,
                input_quantity: "6",
                input_unit_code: "kg",
                batch_code: "BER-EXP",
                expiry_date: yesterday,
                input_unit_cost: "120.00"
            }
        ]
    });
    assert.equal(recExp.status, 201);
    const expBatchId = recExp.body.items[0].created_batch_id;

    const recUnk = await request("POST", "/api/receipts", {
        received_date: today,
        items: [
            {
                product_id: productId,
                input_quantity: "4",
                input_unit_code: "kg",
                batch_code: "BER-UNK",
                expiry_precision: "unknown"
            }
        ]
    });
    assert.equal(recUnk.status, 201);
    const unkBatchId = recUnk.body.items[0].created_batch_id;

    // 1. Missing reason_code rejected
    const missingReason = await request("POST", "/api/waste", {
        product_id: productId,
        batch_id: expBatchId,
        input_quantity: "1",
        input_unit_code: "kg"
    });
    assert.equal(missingReason.status, 400);

    // 2. Preview auto-waste with reason_code='expired' targets expired batch only
    const previewExp = await request("POST", "/api/waste/preview", {
        product_id: productId,
        input_quantity: "2.5",
        input_unit_code: "kg",
        reason_code: "expired"
    });
    assert.equal(previewExp.status, 200);
    assert.equal(previewExp.body.can_fulfill, true);
    assert.equal(previewExp.body.allocations.length, 1);
    assert.equal(previewExp.body.allocations[0].batch_id, expBatchId);
    assert.equal(previewExp.body.cost_summary.known_cost_total, "300.00");
    assert.equal(previewExp.body.cost_summary.priced_allocation_count, 1);
    assert.equal(previewExp.body.cost_summary.unpriced_allocation_count, 0);

    // 3. Auto-waste cannot silently allocate unknown-expiry batch
    const autoTooMuch = await request("POST", "/api/waste", {
        product_id: productId,
        input_quantity: "8",
        input_unit_code: "kg",
        reason_code: "spoiled"
    });
    assert.equal(autoTooMuch.status, 409);
    assert.match(autoTooMuch.body.message, /unknown expiry/i);

    // 4. Multi-batch explicit waste across priced expired batch (2.5 kg) + unpriced unknown-expiry batch (1.5 kg)
    const idemKey = crypto.randomUUID();
    const wasteRes = await request("POST", "/api/waste", {
        product_id: productId,
        reason_code: "spoiled",
        notes: "Mold found in box",
        idempotency_key: idemKey,
        allocations: [
            { batch_id: expBatchId, input_quantity: "2.5" },
            { batch_id: unkBatchId, input_quantity: "1.5" }
        ]
    });
    assert.equal(wasteRes.status, 201);
    assert.equal(wasteRes.body.idempotent_replay, false);
    assert.equal(wasteRes.body.movement.base_quantity, "4.000");
    assert.equal(wasteRes.body.cost_summary.known_cost_total, "300.00");
    assert.equal(wasteRes.body.cost_summary.priced_allocation_count, 1);
    assert.equal(wasteRes.body.cost_summary.unpriced_allocation_count, 1);
    assert.equal(wasteRes.body.cost_summary.has_unpriced_allocations, true);

    // 5. Idempotency replay returns original record without double deduction
    const replay = await request("POST", "/api/waste", {
        product_id: productId,
        reason_code: "spoiled",
        idempotency_key: idemKey,
        allocations: [
            { batch_id: expBatchId, input_quantity: "2.5" },
            { batch_id: unkBatchId, input_quantity: "1.5" }
        ]
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotent_replay, true);
    assert.equal(replay.body.movement.id, wasteRes.body.movement.id);

    // 6. Reject waste exceeding remaining batch balance (expBatchId now has 3.500 left)
    const overWaste = await request("POST", "/api/waste", {
        product_id: productId,
        batch_id: expBatchId,
        input_quantity: "4",
        input_unit_code: "kg",
        reason_code: "expired"
    });
    assert.equal(overWaste.status, 409);

    // 7. Ledger reconciliation check
    const drift = await pool.query(
        `SELECT * FROM v_batch_ledger_reconciliation WHERE difference <> 0`
    );
    assert.equal(drift.rows.length, 0);
});
