const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");

const app = require("../server");
const pool = require("../db");
const { getTodayInTimezone, addDaysToDateOnly } = require("../lib/dates");

let server;
let baseUrl;
let testProductId;
let discontinuedProductId;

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

    const suffix = Date.now();
    const p1 = await request("POST", "/api/products", {
        name: `Phase3 Test Carrots ${suffix}`,
        category: "Vegetables",
        base_unit_code: "kg",
        tracks_expiry: true,
        default_shelf_life_days: 7,
        expiry_warning_days: 2
    });
    assert.equal(p1.status, 201);
    testProductId = p1.body.product.id;

    const conv = await request("POST", `/api/products/${testProductId}/conversions`, {
        input_unit_code: "crate",
        conversion_factor: "10.0000"
    });
    assert.equal(conv.status, 201);

    const p2 = await request("POST", "/api/products", {
        name: `Phase3 Discontinued ${suffix}`,
        base_unit_code: "piece",
        tracks_expiry: false
    });
    assert.equal(p2.status, 201);
    discontinuedProductId = p2.body.product.id;

    const disc = await request("PATCH", `/api/products/${discontinuedProductId}`, {
        status: "discontinued"
    });
    assert.equal(disc.status, 200);
});

test.after(async () => {
    if (server) {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
    await pool.end();
});

test("failed grouped receipt rolls back atomically", async () => {
    const today = getTodayInTimezone("Asia/Kolkata");
    const futureExpiry = addDaysToDateOnly(today, 5);
    const idempotencyKey = crypto.randomUUID();

    const failRes = await request("POST", "/api/receipts", {
        supplier_name: "Rollback Supplier",
        received_date: today,
        idempotency_key: idempotencyKey,
        items: [
            {
                product_id: testProductId,
                input_quantity: "5",
                input_unit_code: "kg",
                expiry_date: futureExpiry,
                input_unit_cost: "40.00"
            },
            {
                product_id: testProductId,
                input_quantity: "2",
                input_unit_code: "kg",
                expiry_date: addDaysToDateOnly(today, -1) // invalid: before receipt date
            }
        ]
    });

    assert.equal(failRes.status, 400);

    const check = await pool.query(
        `SELECT id FROM goods_receipts WHERE idempotency_key = $1`,
        [idempotencyKey]
    );
    assert.equal(check.rows.length, 0, "Failed receipt transaction must roll back completely");
});

test("receiving discontinued product is rejected", async () => {
    const today = getTodayInTimezone("Asia/Kolkata");
    const res = await request("POST", "/api/receipts", {
        received_date: today,
        items: [
            {
                product_id: discontinuedProductId,
                input_quantity: "10",
                input_unit_code: "piece"
            }
        ]
    });
    assert.equal(res.status, 409);
});

test("draft receipt -> confirm follows 8-step contract and updates reconciliation", async () => {
    const today = getTodayInTimezone("Asia/Kolkata");
    const exp1 = addDaysToDateOnly(today, 3);
    const idempotencyKey = crypto.randomUUID();

    const draftRes = await request("POST", "/api/receipts", {
        supplier_name: "Fresh Farm Co",
        invoice_number: `INV-${Date.now()}`,
        received_date: today,
        idempotency_key: idempotencyKey,
        confirm: false,
        items: [
            {
                product_id: testProductId,
                input_quantity: "2",
                input_unit_code: "crate", // 2 * 10 = 20 kg
                batch_code: "CAR-A",
                expiry_date: exp1,
                input_unit_cost: "350.00" // 350 / 10 = 35.0000 per kg
            }
        ]
    });
    assert.equal(draftRes.status, 201);
    assert.equal(draftRes.body.receipt.status, "draft");
    assert.equal(draftRes.body.items[0].base_quantity, "20.000");
    assert.equal(draftRes.body.items[0].created_batch_id, null);

    const receiptId = draftRes.body.receipt.id;
    const confirmRes = await request("POST", `/api/receipts/${receiptId}/confirm`);
    assert.equal(confirmRes.status, 200);
    assert.equal(confirmRes.body.receipt.status, "confirmed");
    const item = confirmRes.body.items[0];
    assert.ok(item.created_movement_id);
    assert.ok(item.created_batch_id);
    assert.equal(item.current_batch_on_hand, "20.000");
    assert.equal(item.cost_per_base_unit, "35.0000");

    // Verify reconciliation view for this batch is exactly 0
    const rec = await pool.query(
        `SELECT cached_on_hand_quantity, ledger_quantity, difference
         FROM v_batch_ledger_reconciliation
         WHERE batch_id = $1`,
        [item.created_batch_id]
    );
    assert.equal(rec.rows[0].cached_on_hand_quantity, "20.000");
    assert.equal(rec.rows[0].ledger_quantity, "20.000");
    assert.equal(rec.rows[0].difference, "0.000");

    // Cancelling an already-confirmed receipt must fail with 409
    const cancelConfirmed = await request("POST", `/api/receipts/${receiptId}/cancel`);
    assert.equal(cancelConfirmed.status, 409);
});

test("single-step receipt confirmation + idempotency replay + draft cancel", async () => {
    const today = getTodayInTimezone("Asia/Kolkata");
    const exp2 = addDaysToDateOnly(today, 6);
    const idempotencyKey = crypto.randomUUID();

    const payload = {
        supplier_name: "Direct Farm",
        received_date: today,
        idempotency_key: idempotencyKey,
        items: [
            {
                product_id: testProductId,
                input_quantity: "5.5",
                input_unit_code: "kg",
                batch_code: "CAR-B",
                expiry_date: exp2,
                input_unit_cost: "38.00"
            },
            {
                product_id: testProductId,
                input_quantity: "3",
                input_unit_code: "kg",
                batch_code: "CAR-UNK",
                expiry_precision: "unknown"
            }
        ]
    };

    const first = await request("POST", "/api/receipts", payload);
    assert.equal(first.status, 201);
    assert.equal(first.body.idempotent_replay, false);
    assert.equal(first.body.items.length, 2);
    assert.equal(first.body.items[1].expiry_precision, "unknown");
    assert.equal(first.body.items[1].cost_status, "unknown");

    const replay = await request("POST", "/api/receipts", payload);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotent_replay, true);
    assert.equal(replay.body.receipt.id, first.body.receipt.id);

    // Also test draft -> cancel
    const draftToCancel = await request("POST", "/api/receipts", {
        received_date: today,
        confirm: false,
        items: [
            {
                product_id: testProductId,
                input_quantity: "1",
                input_unit_code: "kg",
                expiry_date: exp2
            }
        ]
    });
    assert.equal(draftToCancel.status, 201);
    const cancelled = await request("POST", `/api/receipts/${draftToCancel.body.receipt.id}/cancel`);
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.receipt.status, "cancelled");
});
