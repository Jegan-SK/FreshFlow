const dns = require("node:dns");
const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");
const { Client } = require("pg");

const ENV_FILE_PATH = path.resolve(__dirname, "../.env.supabase");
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
        throw new Error(`Missing ${ENV_FILE_PATH}. Create it with DATABASE_URL first.`);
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

async function testSupabaseConnection() {
    const envConfig = loadSupabaseEnv();
    const connectionString = envConfig.DATABASE_URL ? envConfig.DATABASE_URL.trim() : "";

    if (!connectionString) {
        console.error("Connection test aborted: DATABASE_URL is empty in backend/.env.supabase.");
        process.exitCode = 1;
        return;
    }

    if (PLACEHOLDER_TOKENS.some((token) => connectionString.includes(token))) {
        console.error(
            "Connection test aborted: replace the placeholder DATABASE_URL in backend/.env.supabase with your Supabase Session Pooler connection string first."
        );
        process.exitCode = 1;
        return;
    }

    let parsedUrl;
    try {
        parsedUrl = new URL(connectionString);
    } catch {
        console.error("Connection test failed: DATABASE_URL in backend/.env.supabase is not a valid PostgreSQL URI.");
        process.exitCode = 1;
        return;
    }

    dns.setDefaultResultOrder("ipv6first");

    try {
        const records = await dns.promises.lookup(parsedUrl.hostname, { all: true });
        const families = records.map((r) => `IPv${r.family}`);
        console.log(`DNS resolution for ${parsedUrl.hostname} (order=ipv6first): ${families.join(", ")}`);
    } catch (dnsError) {
        console.error(`DNS lookup warning for ${parsedUrl.hostname}: ${sanitizeErrorMessage(dnsError.message)}`);
    }

    const clientConfig = {
        connectionString,
        connectionTimeoutMillis: 20000
    };
    const ssl = resolveSslOptions(parsedUrl, envConfig);
    if (ssl !== undefined) {
        clientConfig.ssl = ssl;
    }

    const client = new Client(clientConfig);

    try {
        await client.connect();
        const result = await client.query("SELECT current_database(), current_user, version();");
        const row = result.rows[0] || {};

        console.log("Supabase PostgreSQL connection succeeded!");
        console.log(`Database: ${row.current_database}`);
        console.log(`User: ${row.current_user}`);
        console.log(`PostgreSQL Version: ${row.version}`);
    } catch (error) {
        console.error("Supabase PostgreSQL connection failed.");
        console.error(`Error: ${sanitizeErrorMessage(error.message)}`);
        if (error.code) {
            console.error(`Code: ${error.code}`);
        }
        if (error.code === "SELF_SIGNED_CERT_IN_CHAIN" || /self-signed certificate/i.test(error.message || "")) {
            console.error(
                "Hint: Download your Supabase SSL root certificate and set SUPABASE_CA_CERT_PATH in backend/.env.supabase, or ensure sslmode=verify-full is configured with the CA."
            );
        } else if (error.code === "28P01") {
            console.error("Hint: Verify your Supabase database password and pooler username (postgres.<project-ref>).");
        }
        process.exitCode = 1;
    } finally {
        await client.end().catch(() => {});
    }
}

if (require.main === module) {
    testSupabaseConnection();
}

module.exports = {
    testSupabaseConnection
};
