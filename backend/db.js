const fs = require("node:fs");
const path = require("node:path");
const { Pool } = require("pg");
require("dotenv").config({ path: path.resolve(__dirname, ".env"), quiet: true });

function isLocalHostname(hostname) {
    if (!hostname) {
        return false;
    }
    const normalized = hostname.toLowerCase();
    return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

function resolvePoolMax(connectionString) {
    const raw = (process.env.DB_POOL_MAX || "").trim();
    if (raw) {
        const parsed = Number.parseInt(raw, 10);
        if (Number.isInteger(parsed) && parsed > 0) {
            return parsed;
        }
        throw new Error("DB_POOL_MAX must be a positive integer.");
    }

    return connectionString ? 5 : 10;
}

function resolveSslConfig(connectionString) {
    const caPath = (process.env.DB_SSL_CA_PATH || "").trim();
    if (caPath) {
        const resolvedCaPath = path.isAbsolute(caPath)
            ? caPath
            : path.resolve(__dirname, caPath);
        if (!fs.existsSync(resolvedCaPath)) {
            throw new Error(`Database SSL CA certificate file not found: ${resolvedCaPath}`);
        }
        return {
            rejectUnauthorized: true,
            ca: fs.readFileSync(resolvedCaPath, "utf8")
        };
    }

    const dbSsl = (process.env.DB_SSL || "").trim().toLowerCase();

    if (dbSsl === "false" || dbSsl === "disable") {
        return false;
    }

    if (dbSsl === "true" || dbSsl === "require" || dbSsl === "verify-full") {
        return { rejectUnauthorized: true };
    }

    if (connectionString) {
        try {
            const parsedUrl = new URL(connectionString);
            if (parsedUrl.searchParams.has("sslmode")) {
                // Defer to pg-connection-string so explicit sslmode (e.g., verify-full) is honored.
                return undefined;
            }
            if (!isLocalHostname(parsedUrl.hostname)) {
                return { rejectUnauthorized: true };
            }
        } catch {
            return { rejectUnauthorized: true };
        }
    }

    return undefined;
}

function buildPoolConfig() {
    const connectionString = process.env.DATABASE_URL ? process.env.DATABASE_URL.trim() : "";
    const ssl = resolveSslConfig(connectionString);
    const max = resolvePoolMax(connectionString);

    if (connectionString) {
        const config = {
            connectionString,
            max,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 15000
        };
        if (ssl !== undefined) {
            config.ssl = ssl;
        }
        return config;
    }

    const config = {
        host: process.env.DB_HOST,
        port: process.env.DB_PORT,
        database: process.env.DB_NAME,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        max,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 15000
    };
    if (ssl !== undefined) {
        config.ssl = ssl;
    }
    return config;
}

const pool = new Pool(buildPoolConfig());

pool.on("error", (error) => {
    console.error("Unexpected PostgreSQL pool error:", error.message);
});

pool.buildPoolConfig = buildPoolConfig;

module.exports = pool;
