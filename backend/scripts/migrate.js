const fs = require("node:fs");
const path = require("node:path");
const { createSupabasePool, sanitizeErrorMessage } = require("./supabaseClient");

const SQL_DIR = path.resolve(__dirname, "../sql");

async function ensureMigrationsTable(client) {
    await client.query(`
        CREATE TABLE IF NOT EXISTS public.schema_migrations (
            filename TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
    `);
}

async function runMigrations(options = {}) {
    const targetPool = options.pool || require("../db");

    if (!fs.existsSync(SQL_DIR)) {
        throw new Error(`SQL migration directory not found: ${SQL_DIR}`);
    }

    const files = fs
        .readdirSync(SQL_DIR)
        .filter((name) => name.toLowerCase().endsWith(".sql"))
        .sort();

    if (files.length === 0) {
        console.log("No SQL migration files found.");
        return { applied: [], skipped: [] };
    }

    const client = await targetPool.connect();
    const applied = [];
    const skipped = [];

    try {
        await ensureMigrationsTable(client);
        const existingResult = await client.query("SELECT filename FROM public.schema_migrations");
        const appliedSet = new Set(existingResult.rows.map((row) => row.filename));

        for (const filename of files) {
            if (appliedSet.has(filename)) {
                console.log(`Skipping already applied migration: ${filename}`);
                skipped.push(filename);
                continue;
            }

            const sql = fs.readFileSync(path.join(SQL_DIR, filename), "utf8");
            console.log(`Applying migration: ${filename}`);

            await client.query("BEGIN");
            try {
                await client.query(sql);
                await client.query(
                    "INSERT INTO public.schema_migrations (filename) VALUES ($1)",
                    [filename]
                );
                await client.query("COMMIT");
                applied.push(filename);
            } catch (error) {
                try {
                    await client.query("ROLLBACK");
                } catch (rollbackError) {
                    console.error("Rollback failed:", sanitizeErrorMessage(rollbackError.message));
                }
                throw new Error(`Migration ${filename} failed: ${sanitizeErrorMessage(error.message)}`);
            }
        }
    } finally {
        client.release();
    }

    return { applied, skipped };
}

if (require.main === module) {
    const useSupabase = process.argv.includes("--supabase");
    let targetPool;

    (async () => {
        try {
            targetPool = useSupabase ? createSupabasePool() : require("../db");
            if (useSupabase) {
                console.log("Target: Supabase (loaded explicitly from backend/.env.supabase; IPv6-first + verified SSL)");
            }
            const result = await runMigrations({ pool: targetPool });
            console.log("Migrations complete:", result);
        } catch (error) {
            console.error(sanitizeErrorMessage(error.message));
            process.exitCode = 1;
        } finally {
            if (targetPool) {
                await targetPool.end().catch(() => {});
            }
        }
    })();
}

module.exports = {
    runMigrations
};
