const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, ".env"), quiet: true });

const express = require("express");
const cors = require("cors");
const { rateLimit } = require("express-rate-limit");
const pool = require("./db");
const { errorHandler } = require("./lib/errors");
const { isDemoAuthEnabled, requireDemoAuth } = require("./lib/demoAuth");
const { unitsRouter, locationsRouter } = require("./routes/reference");

const app = express();
const PORT = process.env.PORT || 5000;
const HOST = process.env.HOST || "0.0.0.0";

const LOCAL_ORIGIN_PATTERN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

function parseAllowedOrigins() {
    const raw = process.env.CORS_ORIGINS || "";
    return raw
        .split(",")
        .map((origin) => origin.trim().replace(/\/+$/, ""))
        .filter(Boolean);
}

const allowedOrigins = parseAllowedOrigins();

app.set("trust proxy", 1);

app.use(
    cors({
        origin(origin, callback) {
            if (!origin) {
                return callback(null, true);
            }

            const normalizedOrigin = origin.trim().replace(/\/+$/, "");

            if (allowedOrigins.length > 0) {
                return callback(null, allowedOrigins.includes(normalizedOrigin));
            }

            if (process.env.NODE_ENV !== "production" && LOCAL_ORIGIN_PATTERN.test(normalizedOrigin)) {
                return callback(null, true);
            }

            return callback(null, false);
        },
        allowedHeaders: ["Content-Type", "Authorization"],
        methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
        credentials: false
    })
);

app.use(express.json({ limit: "100kb" }));

const apiRateLimiter = rateLimit({
    windowMs: Number(process.env.API_RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
    limit: Number(process.env.API_RATE_LIMIT_MAX) || 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        message: "Too many API requests. Please wait before trying again."
    }
});

// Public demo login route & session validation (only /api/auth/login is unauthenticated)
app.use("/api", apiRateLimiter);
app.use("/api/auth", require("./routes/auth"));

// Protect all remaining /api/* endpoints when demo access gate is enabled
app.use("/api", requireDemoAuth);

// Core Review 1 APIs
app.use("/api/products", require("./routes/products"));
app.use("/api/receipts", require("./routes/receipts"));
app.use("/api/usage", require("./routes/usage"));
app.use("/api/waste", require("./routes/waste"));
app.use("/api/inventory", require("./routes/inventory"));
app.use("/api/units", unitsRouter);
app.use("/api/locations", locationsRouter);

// Home route
app.get("/", (req, res) => {
    res.json({ message: "FreshFlow API is running!" });
});

// Cloud health check endpoint (does not expose internal DB metadata)
app.get("/health", async (req, res) => {
    const authRequired = isDemoAuthEnabled();
    try {
        await pool.query("SELECT 1");
        res.status(200).json({
            status: "ok",
            database: "connected",
            authRequired
        });
    } catch (error) {
        console.error("Health check failed:", error.message);
        res.status(503).json({
            status: "error",
            database: "disconnected",
            authRequired
        });
    }
});

// Database connection test (disabled in production)
app.get("/db-test", async (req, res) => {
    if (process.env.NODE_ENV === "production") {
        return res.status(404).json({ message: "Not found." });
    }

    try {
        const result = await pool.query("SELECT current_database()");

        return res.json({
            message: "Database connected successfully!",
            database: result.rows[0].current_database
        });
    } catch (error) {
        console.error(error.message);
        return res.status(500).json({ message: "Database connection failed." });
    }
});

app.use(errorHandler);

if (require.main === module) {
    app.listen(PORT, HOST, () => {
        console.log(`FreshFlow server running at http://${HOST}:${PORT}`);
    });
}

module.exports = app;
