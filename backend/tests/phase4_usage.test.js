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

test("FEFO allocates earliest expiry first, skips unknown expiry, and rejects insufficient stock", async () => {
    const today = getTodayInTimezone("Asia/Kolkata");
    const suffix = Date.now();

    const prodRes = await request("POST", "/api/products", {
        name: `Phase4 FEFO Spinach ${suffix}`,
        category: "Vegetables",
        base_unit_code: "kg",
        tracks_expiry: true,
        default_shelf_life_days: 4
    });
    assert.equal(prodRes.status, 201);
    const productId = prodRes.body.product.id;

    const receiptRes = await request("POST", "/api/receipts", {
        supplier_name: "Greens Co",
        received_date: today,
        items: [
            {
                product_id: productId,
                input_quantity: "8",
                input_unit_code: "kg",
                batch_code: "SP-LATE",
                expiry_date: addDaysToDateOnly(today, 5),
                input_unit_cost: "50.00"
            },
            {
                product_id: productId,
                input_quantity: "10",
                input_unit_code: "kg",
                batch_code: "SP-EARLY",
                expiry_date: addDaysToDateOnly(today, 2),
                input_unit_cost: "45.00"
            },
            {
                product_id: productId,
                input_quantity: "5",
                input_unit_code: "kg",
                batch_code: "SP-UNK",
                expiry_precision: "unknown"
            }
        ]
    });
    assert.equal(receiptRes.status, 201);
    const batchLateId = receiptRes.body.items[0].created_batch_id;
    const batchEarlyId = receiptRes.body.items[1].created_batch_id;
    const batchUnkId = receiptRes.body.items[2].created_batch_id;

    // Preview 14 kg
    const preview = await request("POST", "/api/usage/preview", {
        product_id: productId,
        input_quantity: "14",
        input_unit_code: "kg"
    });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.can_fulfill, true);
    assert.equal(preview.body.allocation_method, "fefo");
    assert.equal(preview.body.available_quantity, "18.000");
    assert.equal(preview.body.total_on_hand_quantity, "23.000");
    assert.equal(preview.body.unknown_expiry_quantity, "5.000");
    assert.equal(preview.body.allocations.length, 2);
    assert.equal(preview.body.allocations[0].batch_id, batchEarlyId);
    assert.equal(preview.body.allocations[0].allocated_quantity, "10.000");
    assert.equal(preview.body.allocations[1].batch_id, batchLateId);
    assert.equal(preview.body.allocations[1].allocated_quantity, "4.000");

    // Confirm 14 kg with idempotency key
    const idemKey = crypto.randomUUID();
    const usageRes = await request("POST", "/api/usage", {
        product_id: productId,
        input_quantity: "14",
        input_unit_code: "kg",
        reason_code: "sale",
        idempotency_key: idemKey
    });
    assert.equal(usageRes.status, 201);
    assert.equal(usageRes.body.idempotent_replay, false);
    assert.equal(usageRes.body.allocations.length, 2);
    assert.equal(usageRes.body.allocations[0].batch_id, batchEarlyId);
    assert.equal(usageRes.body.allocations[0].quantity_delta, "-10.000");
    assert.equal(usageRes.body.allocations[1].batch_id, batchLateId);
    assert.equal(usageRes.body.allocations[1].quantity_delta, "-4.000");

    // Idempotent replay does not deduct again
    const replay = await request("POST", "/api/usage", {
        product_id: productId,
        input_quantity: "14",
        input_unit_code: "kg",
        idempotency_key: idemKey
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotent_replay, true);
    assert.equal(replay.body.movement.id, usageRes.body.movement.id);

    // Unknown-expiry batch must remain completely untouched
    const unkBal = await pool.query(`SELECT on_hand_quantity FROM batch_balances WHERE batch_id = $1`, [batchUnkId]);
    assert.equal(unkBal.rows[0].on_hand_quantity, "5.000");

    // Attempt to use 6 kg (only 4 kg eligible + 5 kg unknown expiry)
    const failUsage = await request("POST", "/api/usage", {
        product_id: productId,
        input_quantity: "6",
        input_unit_code: "kg"
    });
    assert.equal(failUsage.status, 409);
    assert.match(failUsage.body.message, /unknown expiry/i);
    assert.equal(failUsage.body.details.available_quantity, "4.000");
    assert.equal(failUsage.body.details.unknown_expiry_quantity, "5.000");
});

test("expired batches are excluded from usage and non-expiry products use FIFO", async () => {
    const today = getTodayInTimezone("Asia/Kolkata");
    const yesterday = addDaysToDateOnly(today, -1);
    const twoDaysAgo = addDaysToDateOnly(today, -2);
    const suffix = Date.now();

    // 1. Expired batch exclusion test
    const dairyRes = await request("POST", "/api/products", {
        name: `Phase4 Yogurt ${suffix}`,
        base_unit_code: "piece",
        tracks_expiry: true
    });
    assert.equal(dairyRes.status, 201);
    const dairyId = dairyRes.body.product.id;

    const expReceipt = await request("POST", "/api/receipts", {
        received_date: yesterday,
        items: [
            {
                product_id: dairyId,
                input_quantity: "5",
                input_unit_code: "piece",
                expiry_date: yesterday
            }
        ]
    });
    assert.equal(expReceipt.status, 201);

    const expiredUsage = await request("POST", "/api/usage", {
        product_id: dairyId,
        input_quantity: "1",
        input_unit_code: "piece"
    });
    assert.equal(expiredUsage.status, 409);
    assert.match(expiredUsage.body.message, /expired/i);

    // 2. Non-expiry FIFO test
    const sugarRes = await request("POST", "/api/products", {
        name: `Phase4 Sugar Sachets ${suffix}`,
        base_unit_code: "piece",
        tracks_expiry: false
    });
    assert.equal(sugarRes.status, 201);
    const sugarId = sugarRes.body.product.id;

    const rOld = await request("POST", "/api/receipts", {
        received_date: twoDaysAgo,
        items: [{ product_id: sugarId, input_quantity: "5", input_unit_code: "piece", batch_code: "FIFO-1" }]
    });
    assert.equal(rOld.status, 201);
    const fifo1Id = rOld.body.items[0].created_batch_id;

    const rNew = await request("POST", "/api/receipts", {
        received_date: today,
        items: [{ product_id: sugarId, input_quantity: "5", input_unit_code: "piece", batch_code: "FIFO-2" }]
    });
    assert.equal(rNew.status, 201);
    const fifo2Id = rNew.body.items[0].created_batch_id;

    const fifoUsage = await request("POST", "/api/usage", {
        product_id: sugarId,
        input_quantity: "7",
        input_unit_code: "piece"
    });
    assert.equal(fifoUsage.status, 201);
    assert.equal(fifoUsage.body.allocations.length, 2);
    assert.equal(fifoUsage.body.allocations[0].batch_id, fifo1Id);
    assert.equal(fifoUsage.body.allocations[0].allocation_method, "fifo");
    assert.equal(fifoUsage.body.allocations[0].quantity_delta, "-5.000");
    assert.equal(fifoUsage.body.allocations[1].batch_id, fifo2Id);
    assert.equal(fifoUsage.body.allocations[1].quantity_delta, "-2.000");

    // Verify reconciliation across all batches has 0 drift
    const drift = await pool.query(
        `SELECT * FROM v_batch_ledger_reconciliation WHERE difference <> 0`
    );
    assert.equal(drift.rows.length, 0);
});
