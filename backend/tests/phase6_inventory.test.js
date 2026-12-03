const test = require("node:test");
const assert = require("node:assert/strict");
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

test("inventory summary, batches, expiring, movements, waste-summary, and reconciliation work", async () => {
    const today = getTodayInTimezone("Asia/Kolkata");
    const suffix = Date.now();

    const prodRes = await request("POST", "/api/products", {
        name: `Phase6 Paneer ${suffix}`,
        category: "Dairy",
        base_unit_code: "kg",
        tracks_expiry: true,
        expiry_warning_days: 3
    });
    assert.equal(prodRes.status, 201);
    const productId = prodRes.body.product.id;

    const recRes = await request("POST", "/api/receipts", {
        supplier_name: "Dairy Direct",
        received_date: today,
        items: [
            {
                product_id: productId,
                input_quantity: "5",
                input_unit_code: "kg",
                batch_code: "PAN-TODAY",
                expiry_date: today, // expires_today
                input_unit_cost: "400.00"
            },
            {
                product_id: productId,
                input_quantity: "10",
                input_unit_code: "kg",
                batch_code: "PAN-SOON",
                expiry_date: addDaysToDateOnly(today, 2), // expiring_soon (within 3 days)
                input_unit_cost: "400.00"
            },
            {
                product_id: productId,
                input_quantity: "2",
                input_unit_code: "kg",
                batch_code: "PAN-UNK",
                expiry_precision: "unknown"
            }
        ]
    });
    assert.equal(recRes.status, 201);

    // 1. Product-level summary
    const invRes = await request("GET", `/api/inventory?search=Phase6+Paneer+${suffix}`);
    assert.equal(invRes.status, 200);
    assert.equal(invRes.body.length, 1);
    const item = invRes.body[0];
    assert.equal(item.on_hand_quantity, "17.000");
    assert.equal(item.available_quantity, "15.000");
    assert.equal(item.unknown_expiry_quantity, "2.000");
    assert.equal(item.expiring_soon_quantity, "15.000");
    assert.equal(item.known_inventory_value, "6000.00");
    assert.equal(item.priced_batch_count, 2);
    assert.equal(item.unpriced_batch_count, 1);

    // 2. Batch-level inventory
    const batchRes = await request("GET", `/api/inventory/batches?product_id=${productId}`);
    assert.equal(batchRes.status, 200);
    assert.equal(batchRes.body.length, 3);
    assert.equal(batchRes.body[0].expiry_status, "expires_today");
    assert.equal(batchRes.body[1].expiry_status, "expiring_soon");
    assert.equal(batchRes.body[2].expiry_status, "unknown_expiry");

    // 3. Expiring alerts
    const expRes = await request("GET", "/api/inventory/expiring");
    assert.equal(expRes.status, 200);
    assert.ok(expRes.body.batches.some((b) => b.product_id === productId && b.expiry_status === "expires_today"));
    assert.ok(expRes.body.batches.some((b) => b.product_id === productId && b.expiry_status === "expiring_soon"));

    // 4. Movements history
    const movRes = await request("GET", `/api/inventory/movements?product_id=${productId}`);
    assert.equal(movRes.status, 200);
    assert.equal(movRes.body.length, 3);
    assert.equal(movRes.body[0].event_time_precision, "date_only");
    assert.equal(movRes.body[0].exact_transaction_at, null);
    assert.ok(movRes.body[0].allocations.length === 1);

    // 5. Waste summary
    const wasteSumRes = await request("GET", "/api/inventory/waste-summary");
    assert.equal(wasteSumRes.status, 200);
    assert.ok(typeof wasteSumRes.body.known_cost_total === "string");
    assert.ok(typeof wasteSumRes.body.priced_allocation_count === "number");
    assert.ok(typeof wasteSumRes.body.unpriced_allocation_count === "number");

    // 6. Reconciliation
    const recCheckRes = await request("GET", "/api/inventory/reconciliation");
    assert.equal(recCheckRes.status, 200);
    assert.equal(recCheckRes.body.is_reconciled, true);
    assert.equal(recCheckRes.body.discrepancy_count, 0);
});
