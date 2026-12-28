const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const jwt = require("jsonwebtoken");

// Configure isolated production-like demo gate settings BEFORE loading server.js.
// Temporary random values exist only in memory for this verification run.
const TEST_PASSCODE = `demo-${crypto.randomBytes(6).toString("hex")}`;
const TEST_SECRET = crypto.randomBytes(32).toString("hex");
const ALLOWED_ORIGIN = "https://freshflow-demo.vercel.app";
const DISALLOWED_ORIGIN = "https://evil.example.com";

process.env.NODE_ENV = "production";
process.env.CORS_ORIGINS = ALLOWED_ORIGIN;
process.env.DEMO_ACCESS_CODE = TEST_PASSCODE;
process.env.DEMO_AUTH_SECRET = TEST_SECRET;
process.env.DEMO_TOKEN_TTL = "1h";
process.env.DEMO_LOGIN_RATE_LIMIT_MAX = "4";
process.env.DEMO_LOGIN_RATE_LIMIT_WINDOW_MS = "60000";

const pool = require("../db");
const app = require("../server");
const { TOKEN_ISSUER, TOKEN_AUDIENCE } = require("../lib/demoAuth");

async function request(baseUrl, method, urlPath, { body = null, token = null, headers = {} } = {}) {
    const reqHeaders = { ...headers };
    if (token) {
        reqHeaders.Authorization = `Bearer ${token}`;
    }
    if (body !== null && !reqHeaders["Content-Type"]) {
        reqHeaders["Content-Type"] = "application/json";
    }

    const res = await fetch(`${baseUrl}${urlPath}`, {
        method,
        headers: reqHeaders,
        body: body === null ? undefined : (typeof body === "string" ? body : JSON.stringify(body))
    });

    const contentType = res.headers.get("content-type") || "";
    const parsed = contentType.includes("application/json")
        ? await res.json()
        : await res.text();

    return {
        status: res.status,
        headers: res.headers,
        body: parsed
    };
}

function testCloudPoolConfig() {
    const saved = {
        DATABASE_URL: process.env.DATABASE_URL,
        DB_SSL_CA_PATH: process.env.DB_SSL_CA_PATH,
        DB_POOL_MAX: process.env.DB_POOL_MAX
    };

    try {
        process.env.DATABASE_URL = "postgresql://postgres.test:placeholder@aws-1-ap-southeast-1.pooler.supabase.com:5432/postgres";
        process.env.DB_SSL_CA_PATH = "certs/supabase-root-ca.crt";
        delete process.env.DB_POOL_MAX;

        const cfg = pool.buildPoolConfig();
        assert.equal(cfg.max, 5, "Cloud pool max must default to 5 when DATABASE_URL is set");
        assert.equal(cfg.connectionTimeoutMillis, 15000, "Connection timeout must be 15000ms");
        assert.equal(cfg.ssl.rejectUnauthorized, true, "SSL rejectUnauthorized must remain true");
        assert.ok(cfg.ssl.ca && cfg.ssl.ca.includes("BEGIN CERTIFICATE"), "CA PEM must be loaded");

        process.env.DB_POOL_MAX = "8";
        assert.equal(pool.buildPoolConfig().max, 8, "DB_POOL_MAX override must be honored");

        console.log("PASS: backend/db.js cloud SSL + DB_POOL_MAX=5 + 15s timeout config verified");
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) {
                delete process.env[key];
            } else {
                process.env[key] = value;
            }
        }
    }
}

async function run() {
    // Safety check: confirm we are connected to local freshflow_db only
    const dbCheck = await pool.query("SELECT current_database() AS db, version()");
    assert.equal(dbCheck.rows[0].db, "freshflow_db", "Verification script must only run against local freshflow_db");
    console.log(`PASS: Local DB verified (${dbCheck.rows[0].db})`);

    testCloudPoolConfig();

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
        // 1. Health endpoint open without exposing internal DB name
        const health = await request(baseUrl, "GET", "/health");
        assert.equal(health.status, 200);
        assert.equal(health.body.status, "ok");
        assert.equal(health.body.database, "connected");
        assert.equal(health.body.authRequired, true);
        assert.ok(!JSON.stringify(health.body).includes("freshflow_db"), "/health must not expose DB name");
        console.log("PASS: GET /health returns 200 without internal DB details");

        // 2. /db-test disabled in production
        const dbTest = await request(baseUrl, "GET", "/db-test");
        assert.equal(dbTest.status, 404);
        console.log("PASS: GET /db-test returns 404 in production");

        // 3. CORS preflight allows Authorization for configured origin and blocks others
        const corsAllowed = await request(baseUrl, "OPTIONS", "/api/products", {
            headers: {
                Origin: ALLOWED_ORIGIN,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Authorization, Content-Type"
            }
        });
        assert.equal(corsAllowed.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
        assert.match(corsAllowed.headers.get("access-control-allow-headers") || "", /authorization/i);

        const corsBlocked = await request(baseUrl, "OPTIONS", "/api/products", {
            headers: {
                Origin: DISALLOWED_ORIGIN,
                "Access-Control-Request-Method": "GET",
                "Access-Control-Request-Headers": "Authorization"
            }
        });
        assert.equal(corsBlocked.headers.get("access-control-allow-origin"), null);
        console.log("PASS: CORS allows Authorization for configured origin and rejects others");

        // 4. Reject unauthenticated requests to all protected /api/* routes
        const protectedChecks = [
            ["GET", "/api/auth/session"],
            ["GET", "/api/units"],
            ["GET", "/api/locations"],
            ["GET", "/api/products"],
            ["POST", "/api/products"],
            ["GET", "/api/receipts"],
            ["POST", "/api/receipts"],
            ["GET", "/api/inventory"],
            ["GET", "/api/inventory/batches"],
            ["GET", "/api/inventory/expiring"],
            ["GET", "/api/inventory/movements"],
            ["GET", "/api/inventory/waste-summary"],
            ["GET", "/api/inventory/reconciliation"],
            ["POST", "/api/usage/preview"],
            ["POST", "/api/usage"],
            ["POST", "/api/waste/preview"],
            ["POST", "/api/waste"]
        ];
        for (const [method, urlPath] of protectedChecks) {
            const res = await request(baseUrl, method, urlPath, {
                body: method === "POST" ? {} : null
            });
            assert.equal(res.status, 401, `Expected 401 for unauthenticated ${method} ${urlPath}, got ${res.status}`);
        }
        console.log(`PASS: All ${protectedChecks.length} unauthenticated /api/* requests rejected with 401`);

        // 5. Reject invalid & expired tokens
        const invalidRes = await request(baseUrl, "GET", "/api/products", { token: "not-a-valid-token" });
        assert.equal(invalidRes.status, 401);

        const expiredToken = jwt.sign(
            { scope: "demo-access" },
            TEST_SECRET,
            {
                algorithm: "HS256",
                expiresIn: -10,
                issuer: TOKEN_ISSUER,
                audience: TOKEN_AUDIENCE
            }
        );
        const expiredRes = await request(baseUrl, "GET", "/api/products", { token: expiredToken });
        assert.equal(expiredRes.status, 401);
        assert.match(expiredRes.body.message, /expired/i);

        const wrongSecretToken = jwt.sign(
            { scope: "demo-access" },
            "wrong-signing-secret-0123456789abcdef",
            {
                algorithm: "HS256",
                expiresIn: "1h",
                issuer: TOKEN_ISSUER,
                audience: TOKEN_AUDIENCE
            }
        );
        const wrongSecretRes = await request(baseUrl, "GET", "/api/products", { token: wrongSecretToken });
        assert.equal(wrongSecretRes.status, 401);
        console.log("PASS: Invalid, wrong-secret, and expired tokens rejected with 401");

        // 6. Wrong passcode rejected (attempt 1 of rate limit)
        const badLogin = await request(baseUrl, "POST", "/api/auth/login", {
            body: { passcode: "incorrect-passcode" }
        });
        assert.equal(badLogin.status, 401);
        console.log("PASS: Incorrect demo passcode rejected with 401");

        // 7. Correct passcode issues signed JWT (attempt 2 of rate limit)
        const goodLogin = await request(baseUrl, "POST", "/api/auth/login", {
            body: { passcode: TEST_PASSCODE }
        });
        assert.equal(goodLogin.status, 200);
        assert.ok(goodLogin.body.token);
        assert.equal(goodLogin.body.tokenType, "Bearer");
        const token = goodLogin.body.token;
        console.log("PASS: Correct demo passcode returned signed Bearer JWT");

        // 8. Oversized request body (> 100kb) rejected with 413
        const bigPayload = JSON.stringify({ data: "x".repeat(120 * 1024) });
        const oversizedRes = await request(baseUrl, "POST", "/api/products", {
            token,
            body: bigPayload
        });
        assert.equal(oversizedRes.status, 413);
        console.log("PASS: Oversized request body (>100kb) rejected with 413");

        // 9. All 7 FreshFlow workflows reachable read-only with valid token (no DB writes)
        const session = await request(baseUrl, "GET", "/api/auth/session", { token });
        assert.equal(session.status, 200);
        assert.equal(session.body.authenticated, true);

        const units = await request(baseUrl, "GET", "/api/units", { token });
        assert.equal(units.status, 200);
        const locations = await request(baseUrl, "GET", "/api/locations", { token });
        assert.equal(locations.status, 200);

        // Workflow 1: Dashboard / Inventory summary
        const summary = await request(baseUrl, "GET", "/api/inventory", { token });
        assert.equal(summary.status, 200);

        // Workflow 2: Products
        const products = await request(baseUrl, "GET", "/api/products", { token });
        assert.equal(products.status, 200);
        const tomatoes = products.body.find((p) => p.id === "68da2e0a-38c6-4882-a044-e244a9f4bdc6");
        assert.ok(tomatoes, "Tomatoes product must be present");

        // Workflow 3: Receive Stock (receipts list)
        const receipts = await request(baseUrl, "GET", "/api/receipts", { token });
        assert.equal(receipts.status, 200);

        // Workflow 4: Inventory batches & expiring
        const batches = await request(baseUrl, "GET", "/api/inventory/batches", { token });
        assert.equal(batches.status, 200);
        const expiring = await request(baseUrl, "GET", "/api/inventory/expiring", { token });
        assert.equal(expiring.status, 200);

        // Workflow 5: Record Usage (read-only preview)
        const usagePreview = await request(baseUrl, "POST", "/api/usage/preview", {
            token,
            body: { product_id: tomatoes.id, input_quantity: "0.001", input_unit_code: "kg" }
        });
        assert.ok([200, 400].includes(usagePreview.status), `Unexpected usage preview status ${usagePreview.status}`);

        // Workflow 6: Record Waste (read-only preview)
        const wastePreview = await request(baseUrl, "POST", "/api/waste/preview", {
            token,
            body: { product_id: tomatoes.id, input_quantity: "0.001", input_unit_code: "kg" }
        });
        assert.ok([200, 400].includes(wastePreview.status), `Unexpected waste preview status ${wastePreview.status}`);

        // Workflow 7: Reports (movements, waste-summary, reconciliation)
        const movements = await request(baseUrl, "GET", "/api/inventory/movements", { token });
        assert.equal(movements.status, 200);
        const wasteSummary = await request(baseUrl, "GET", "/api/inventory/waste-summary", { token });
        assert.equal(wasteSummary.status, 200);
        const reconciliation = await request(baseUrl, "GET", "/api/inventory/reconciliation", { token });
        assert.equal(reconciliation.status, 200);
        console.log("PASS: All 7 FreshFlow workflows verified authenticated (read-only, zero mutations)");

        // 10. Login rate limiting triggers 429 after max attempts (attempts 3, 4, then 5)
        await request(baseUrl, "POST", "/api/auth/login", { body: { passcode: "wrong-3" } });
        await request(baseUrl, "POST", "/api/auth/login", { body: { passcode: "wrong-4" } });
        const limited = await request(baseUrl, "POST", "/api/auth/login", { body: { passcode: "wrong-5" } });
        assert.equal(limited.status, 429);
        console.log("PASS: Login rate limiting triggered 429 after 4 attempts");

        console.log("\nAll backend hardening checks passed!");
    } finally {
        server.closeAllConnections?.();
        await new Promise((resolve) => server.close(resolve));
        await pool.end();
    }
}

run().catch((error) => {
    console.error("Hardening verification failed:", error.message);
    process.exit(1);
});
