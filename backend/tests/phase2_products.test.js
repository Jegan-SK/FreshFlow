const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const app = require("../server");
const pool = require("../db");

let server;
let baseUrl;
const createdProductIds = [];
const createdLocationIds = [];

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
    if (createdProductIds.length > 0) {
        await pool.query("DELETE FROM product_unit_conversions WHERE product_id = ANY($1::uuid[])", [createdProductIds]);
        await pool.query("DELETE FROM products WHERE id = ANY($1::uuid[])", [createdProductIds]);
    }
    if (createdLocationIds.length > 0) {
        await pool.query("DELETE FROM storage_locations WHERE id = ANY($1::uuid[])", [createdLocationIds]);
    }
    if (server) {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
    }
    await pool.end();
});

test("health, db-test, and existing Tomatoes product are preserved", async () => {
    const home = await request("GET", "/");
    assert.equal(home.status, 200);
    assert.equal(home.body.message, "FreshFlow API is running!");

    const dbRes = await request("GET", "/db-test");
    assert.equal(dbRes.status, 200);
    assert.equal(dbRes.body.database, "freshflow_db");

    const productsRes = await request("GET", "/api/products");
    assert.equal(productsRes.status, 200);
    assert.ok(Array.isArray(productsRes.body));
    const tomatoes = productsRes.body.find((p) => p.id === "68da2e0a-38c6-4882-a044-e244a9f4bdc6");
    assert.ok(tomatoes, "Existing Tomatoes record must be preserved");
    assert.equal(tomatoes.name, "Tomatoes");
    assert.equal(tomatoes.base_unit_code, "kg");

    const detailRes = await request("GET", "/api/products/68da2e0a-38c6-4882-a044-e244a9f4bdc6");
    assert.equal(detailRes.status, 200);
    assert.equal(detailRes.body.product.name, "Tomatoes");
});

test("units and locations reference APIs work", async () => {
    const unitsRes = await request("GET", "/api/units");
    assert.equal(unitsRes.status, 200);
    assert.ok(unitsRes.body.length >= 12);
    assert.ok(unitsRes.body.some((u) => u.code === "kg" && u.decimal_places === 3));
    assert.ok(unitsRes.body.some((u) => u.code === "piece" && u.decimal_places === 0));

    const uniqueLoc = `Cold Room Test ${Date.now()}`;
    const locCreate = await request("POST", "/api/locations", { name: uniqueLoc });
    assert.equal(locCreate.status, 201);
    createdLocationIds.push(locCreate.body.location.id);

    const locDup = await request("POST", "/api/locations", { name: uniqueLoc });
    assert.equal(locDup.status, 409);

    const locList = await request("GET", "/api/locations");
    assert.equal(locList.status, 200);
    assert.ok(locList.body.some((l) => l.id === locCreate.body.location.id));
});

test("POST /api/products handles category null, updates via PATCH, and versions unit conversions", async () => {
    const suffix = Date.now();
    const createRes = await request("POST", "/api/products", {
        name: `Test Milk ${suffix}`,
        category: null,
        base_unit_code: "litre",
        tracks_expiry: true,
        default_shelf_life_days: 3,
        expiry_warning_days: 1,
        sku: `MILK-${suffix}`
    });
    assert.equal(createRes.status, 201);
    const product = createRes.body.product;
    createdProductIds.push(product.id);
    assert.equal(product.category, "Uncategorized");

    const patchRes = await request("PATCH", `/api/products/${product.id}`, {
        category: "Dairy",
        expiry_warning_days: 2
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.product.category, "Dairy");
    assert.equal(patchRes.body.product.expiry_warning_days, 2);

    const conv1 = await request("POST", `/api/products/${product.id}/conversions`, {
        input_unit_code: "crate",
        conversion_factor: "12"
    });
    assert.equal(conv1.status, 201);

    const conv2 = await request("POST", `/api/products/${product.id}/conversions`, {
        input_unit_code: "crate",
        conversion_factor: "10.5000"
    });
    assert.equal(conv2.status, 201);

    const activeConvs = await request("GET", `/api/products/${product.id}/conversions`);
    assert.equal(activeConvs.status, 200);
    assert.equal(activeConvs.body.length, 1);
    assert.equal(activeConvs.body[0].conversion_factor, "10.5000");

    const allConvs = await request("GET", `/api/products/${product.id}/conversions?include_inactive=true`);
    assert.equal(allConvs.status, 200);
    assert.equal(allConvs.body.length, 2);
});
