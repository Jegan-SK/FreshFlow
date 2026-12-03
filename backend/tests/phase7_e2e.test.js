const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");

const app = require("../server");
const pool = require("../db");
const { getTodayInTimezone, addDaysToDateOnly } = require("../lib/dates");

async function startHttpServer() {
    return new Promise((resolve) => {
        const srv = http.createServer(app);
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            resolve({
                server: srv,
                baseUrl: `http://127.0.0.1:${addr.port}`
            });
        });
    });
}

async function stopHttpServer(srv) {
    if (!srv) return;
    srv.closeAllConnections?.();
    await new Promise((resolve) => srv.close(resolve));
}

async function request(baseUrl, method, urlPath, body = null) {
    const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined
    });
    const json = await res.json();
    return { status: res.status, body: json };
}

test.after(async () => {
    await pool.end();
});

test("Review 1 end-to-end acceptance workflow persists across server restart and reconciles to zero", async () => {
    const today = getTodayInTimezone("Asia/Kolkata");
    const expiryA = addDaysToDateOnly(today, 3);
    const expiryB = addDaysToDateOnly(today, 7);
    const suffix = Date.now();

    let instance1 = await startHttpServer();
    let productId;
    let receiptId;
    let batchAId;
    let batchBId;

    try {
        // 0. Verify existing Tomatoes record is present
        const existingTomatoes = await request(
            instance1.baseUrl,
            "GET",
            "/api/products/68da2e0a-38c6-4882-a044-e244a9f4bdc6"
        );
        assert.equal(existingTomatoes.status, 200);
        assert.equal(existingTomatoes.body.product.name, "Tomatoes");

        // 1. Create product with kg unit and expiry tracking
        const prodRes = await request(instance1.baseUrl, "POST", "/api/products", {
            name: `E2E Tomatoes ${suffix}`,
            category: "Vegetables",
            base_unit_code: "kg",
            tracks_expiry: true,
            default_shelf_life_days: 5,
            expiry_warning_days: 3
        });
        assert.equal(prodRes.status, 201);
        productId = prodRes.body.product.id;

        // 2 & 3. Receive Batch A (20 kg, earlier expiry) and Batch B (15 kg, later expiry) in one receipt
        const recRes = await request(instance1.baseUrl, "POST", "/api/receipts", {
            supplier_name: "Kisan Fresh Market",
            invoice_number: `INV-E2E-${suffix}`,
            received_date: today,
            idempotency_key: crypto.randomUUID(),
            items: [
                {
                    product_id: productId,
                    input_quantity: "20",
                    input_unit_code: "kg",
                    batch_code: "E2E-A",
                    expiry_date: expiryA,
                    input_unit_cost: "30.00"
                },
                {
                    product_id: productId,
                    input_quantity: "15",
                    input_unit_code: "kg",
                    batch_code: "E2E-B",
                    expiry_date: expiryB,
                    input_unit_cost: "34.00"
                }
            ]
        });
        assert.equal(recRes.status, 201);
        assert.equal(recRes.body.receipt.status, "confirmed");
        receiptId = recRes.body.receipt.id;
        batchAId = recRes.body.items[0].created_batch_id;
        batchBId = recRes.body.items[1].created_batch_id;

        // 4. Preview & confirm 25 kg usage (20 kg from Batch A + 5 kg from Batch B)
        const previewRes = await request(instance1.baseUrl, "POST", "/api/usage/preview", {
            product_id: productId,
            input_quantity: "25",
            input_unit_code: "kg"
        });
        assert.equal(previewRes.status, 200);
        assert.equal(previewRes.body.can_fulfill, true);
        assert.equal(previewRes.body.allocations[0].batch_id, batchAId);
        assert.equal(previewRes.body.allocations[0].allocated_quantity, "20.000");
        assert.equal(previewRes.body.allocations[1].batch_id, batchBId);
        assert.equal(previewRes.body.allocations[1].allocated_quantity, "5.000");

        const usageRes = await request(instance1.baseUrl, "POST", "/api/usage", {
            product_id: productId,
            input_quantity: "25",
            input_unit_code: "kg",
            reason_code: "sale",
            idempotency_key: crypto.randomUUID()
        });
        assert.equal(usageRes.status, 201);

        // 5. Record 2 kg waste against Batch B (remaining 10 -> 8 kg) with cost snapshot (2 * 34 = 68.00)
        const wasteRes = await request(instance1.baseUrl, "POST", "/api/waste", {
            product_id: productId,
            batch_id: batchBId,
            input_quantity: "2",
            input_unit_code: "kg",
            reason_code: "damaged",
            notes: "Crushed in crate",
            idempotency_key: crypto.randomUUID()
        });
        assert.equal(wasteRes.status, 201);
        assert.equal(wasteRes.body.cost_summary.known_cost_total, "68.00");
        assert.equal(wasteRes.body.cost_summary.priced_allocation_count, 1);

        // Product cannot be archived while 8 kg remains
        const archiveBlocked = await request(instance1.baseUrl, "PATCH", `/api/products/${productId}`, {
            status: "archived"
        });
        assert.equal(archiveBlocked.status, 400);
    } finally {
        await stopHttpServer(instance1.server);
    }

    // 6. Restart HTTP server and verify full persistence in PostgreSQL
    const instance2 = await startHttpServer();
    try {
        const batchesRes = await request(
            instance2.baseUrl,
            "GET",
            `/api/inventory/batches?product_id=${productId}&include_depleted=true`
        );
        assert.equal(batchesRes.status, 200);
        assert.equal(batchesRes.body.length, 2);

        const batchA = batchesRes.body.find((b) => b.batch_id === batchAId);
        const batchB = batchesRes.body.find((b) => b.batch_id === batchBId);
        assert.equal(batchA.on_hand_quantity, "0.000");
        assert.equal(batchA.expiry_status, "depleted");
        assert.equal(batchB.on_hand_quantity, "8.000");
        assert.equal(batchB.available_quantity, "8.000");
        assert.equal(batchB.expiry_status, "normal");

        const receiptCheck = await request(instance2.baseUrl, "GET", `/api/receipts/${receiptId}`);
        assert.equal(receiptCheck.status, 200);
        assert.equal(receiptCheck.body.receipt.status, "confirmed");

        const invCheck = await request(instance2.baseUrl, "GET", `/api/inventory?search=E2E+Tomatoes+${suffix}`);
        assert.equal(invCheck.status, 200);
        assert.equal(invCheck.body[0].on_hand_quantity, "8.000");
        assert.equal(invCheck.body[0].known_inventory_value, "272.00");

        const recCheck = await request(instance2.baseUrl, "GET", "/api/inventory/reconciliation");
        assert.equal(recCheck.status, 200);
        assert.equal(recCheck.body.is_reconciled, true);
        assert.equal(recCheck.body.discrepancy_count, 0);

        // 7. Direct SQL check on v_batch_inventory and v_batch_ledger_reconciliation
        const viewCheck = await pool.query(
            `SELECT batch_id, on_hand_quantity, available_quantity, expired_quantity, expiry_status
             FROM v_batch_inventory
             WHERE product_id = $1`,
            [productId]
        );
        assert.equal(viewCheck.rows.length, 2);

        const reconCheck = await pool.query(
            `SELECT batch_id, cached_on_hand_quantity, ledger_quantity, difference
             FROM v_batch_ledger_reconciliation
             WHERE batch_id = ANY($1::uuid[])`,
            [[batchAId, batchBId]]
        );
        for (const r of reconCheck.rows) {
            assert.equal(r.difference, "0.000");
        }
    } finally {
        await stopHttpServer(instance2.server);
    }
});
