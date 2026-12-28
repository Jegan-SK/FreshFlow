const dns = require("node:dns");
const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");
const { Pool } = require("pg");

const ENV_FILE_PATH = path.resolve(__dirname, "../.env.supabase");
const DEFAULT_DEMO_BUSINESS_ID = "f05c5653-873d-4a3d-bd3d-7b931c7a97ca";
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PLACEHOLDER_TOKENS = [
    "YOUR_PROJECT_REF",
    "YOUR_PASSWORD",
    "YOUR_REGION",
    "[YOUR-PASSWORD]"
];

function sanitizeErrorMessage(message) {
    if (typeof message !== "string") {
        return "Unknown error";
    }
    return message.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[REDACTED_CONNECTION_STRING]");
}

function loadSupabaseEnv() {
    if (!fs.existsSync(ENV_FILE_PATH)) {
        throw new Error(`Missing ${ENV_FILE_PATH}. Supabase commands never fall back to backend/.env.`);
    }

    const raw = fs.readFileSync(ENV_FILE_PATH, "utf8");
    return dotenv.parse(raw);
}

function resolveSslOptions(parsedUrl, envConfig) {
    const caPath = envConfig.SUPABASE_CA_CERT_PATH ? envConfig.SUPABASE_CA_CERT_PATH.trim() : "";
    if (caPath) {
        const resolvedCaPath = path.isAbsolute(caPath)
            ? caPath
            : path.resolve(__dirname, "..", caPath);
        if (!fs.existsSync(resolvedCaPath)) {
            throw new Error(`Supabase CA certificate file not found: ${resolvedCaPath}`);
        }
        return {
            rejectUnauthorized: true,
            ca: fs.readFileSync(resolvedCaPath, "utf8")
        };
    }

    if (parsedUrl.searchParams.has("sslmode")) {
        // Defer to pg-connection-string so explicit sslmode (e.g., verify-full) is honored.
        return undefined;
    }

    return { rejectUnauthorized: true };
}

function createSupabasePool() {
    const envConfig = loadSupabaseEnv();
    const connectionString = envConfig.DATABASE_URL ? envConfig.DATABASE_URL.trim() : "";

    if (!connectionString) {
        throw new Error("DATABASE_URL is empty in backend/.env.supabase.");
    }

    if (PLACEHOLDER_TOKENS.some((token) => connectionString.includes(token))) {
        throw new Error(
            "Replace the placeholder DATABASE_URL in backend/.env.supabase with your Supabase Session Pooler connection string first."
        );
    }

    let parsedUrl;
    try {
        parsedUrl = new URL(connectionString);
    } catch {
        throw new Error("DATABASE_URL in backend/.env.supabase is not a valid PostgreSQL URI.");
    }

    dns.setDefaultResultOrder("ipv6first");

    const poolConfig = {
        connectionString,
        connectionTimeoutMillis: 20000,
        idleTimeoutMillis: 30000
    };

    const ssl = resolveSslOptions(parsedUrl, envConfig);
    if (ssl !== undefined) {
        poolConfig.ssl = ssl;
    }

    const pool = new Pool(poolConfig);
    pool.on("error", (error) => {
        console.error("Unexpected Supabase PostgreSQL pool error:", sanitizeErrorMessage(error.message));
    });

    return pool;
}

function getSupabaseDemoBusinessId() {
    const envConfig = loadSupabaseEnv();
    const id = envConfig.DEMO_BUSINESS_ID ? envConfig.DEMO_BUSINESS_ID.trim() : DEFAULT_DEMO_BUSINESS_ID;
    if (!UUID_REGEX.test(id)) {
        throw new Error("DEMO_BUSINESS_ID for Supabase must be a valid UUID.");
    }
    return id;
}

module.exports = {
    ENV_FILE_PATH,
    DEFAULT_DEMO_BUSINESS_ID,
    loadSupabaseEnv,
    createSupabasePool,
    getSupabaseDemoBusinessId,
    sanitizeErrorMessage
};
