const crypto = require("node:crypto");
const path = require("node:path");
const { getBusiness } = require("../lib/context");
const {
    createSupabasePool,
    getSupabaseDemoBusinessId,
    sanitizeErrorMessage
} = require("./supabaseClient");

const DEMO_OWNER_EMAIL = "demo-owner@freshflow.local";
const DEMO_OWNER_NAME = "FreshFlow Demo Owner";

function generateNonPlaintextPasswordHash() {
    const randomSecret = crypto.randomBytes(32).toString("hex");
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(randomSecret, salt, 64).toString("hex");
    return `scrypt$${salt}$${derived}`;
}

async function seedDemoOwnerWithPool(targetPool, businessId) {
    const client = await targetPool.connect();
    try {
        await client.query("BEGIN");

        const business = await getBusiness(client, businessId);

        const existingMember = await client.query(
            `SELECT u.id AS user_id, u.full_name, u.email, bm.role, bm.status
             FROM business_members bm
             JOIN users u ON u.id = bm.user_id
             WHERE bm.business_id = $1
               AND bm.role = 'owner'
               AND bm.status = 'active'
               AND u.is_active = TRUE
             ORDER BY bm.joined_at ASC
             LIMIT 1`,
            [businessId]
        );

        if (existingMember.rows.length > 0) {
            await client.query("COMMIT");
            return {
                created: false,
                businessId: business.id,
                businessName: business.name,
                owner: existingMember.rows[0]
            };
        }

        let userRow;
        const existingUser = await client.query(
            `SELECT id, full_name, email, is_active
             FROM users
             WHERE lower(email) = lower($1)
             LIMIT 1`,
            [DEMO_OWNER_EMAIL]
        );

        if (existingUser.rows.length > 0) {
            userRow = existingUser.rows[0];
            if (!userRow.is_active) {
                await client.query(
                    `UPDATE users SET is_active = TRUE, updated_at = NOW() WHERE id = $1`,
                    [userRow.id]
                );
            }
        } else {
            const passwordHash = generateNonPlaintextPasswordHash();
            const insertedUser = await client.query(
                `INSERT INTO users (full_name, email, password_hash, is_active)
                 VALUES ($1, $2, $3, TRUE)
                 RETURNING id, full_name, email, is_active`,
                [DEMO_OWNER_NAME, DEMO_OWNER_EMAIL, passwordHash]
            );
            userRow = insertedUser.rows[0];
        }

        await client.query(
            `INSERT INTO business_members (business_id, user_id, role, status)
             VALUES ($1, $2, 'owner', 'active')
             ON CONFLICT (business_id, user_id)
             DO UPDATE SET role = 'owner', status = 'active'`,
            [businessId, userRow.id]
        );

        await client.query("COMMIT");

        return {
            created: true,
            businessId: business.id,
            businessName: business.name,
            owner: {
                user_id: userRow.id,
                full_name: userRow.full_name,
                email: userRow.email,
                role: "owner",
                status: "active"
            }
        };
    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch (rollbackError) {
            console.error("Transaction rollback failed:", sanitizeErrorMessage(rollbackError.message));
        }
        throw error;
    } finally {
        client.release();
    }
}

async function seedDemoOwner() {
    require("dotenv").config({ path: path.resolve(__dirname, "../.env"), quiet: true });
    const pool = require("../db");
    const { getDemoBusinessId } = require("../lib/context");
    return seedDemoOwnerWithPool(pool, getDemoBusinessId());
}

if (require.main === module) {
    const useSupabase = process.argv.includes("--supabase");
    let targetPool;

    (async () => {
        try {
            if (useSupabase) {
                console.log("Target: Supabase (loaded explicitly from backend/.env.supabase; IPv6-first + verified SSL)");
                targetPool = createSupabasePool();
                const businessId = getSupabaseDemoBusinessId();
                const result = await seedDemoOwnerWithPool(targetPool, businessId);
                console.log(result.created ? "Demo owner seeded:" : "Demo owner already present:", result);
            } else {
                require("dotenv").config({ path: path.resolve(__dirname, "../.env"), quiet: true });
                targetPool = require("../db");
                const { getDemoBusinessId } = require("../lib/context");
                const result = await seedDemoOwnerWithPool(targetPool, getDemoBusinessId());
                console.log(result.created ? "Demo owner seeded:" : "Demo owner already present:", result);
            }
        } catch (error) {
            console.error("Demo owner seed failed:", sanitizeErrorMessage(error.message));
            process.exitCode = 1;
        } finally {
            if (targetPool) {
                await targetPool.end().catch(() => {});
            }
        }
    })();
}

module.exports = {
    seedDemoOwner,
    seedDemoOwnerWithPool
};
