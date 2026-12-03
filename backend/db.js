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

function resolveSslConfig(connectionString) {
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

    if (connectionString) {
        const config = {
            connectionString,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 10000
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
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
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

module.exports = pool;
