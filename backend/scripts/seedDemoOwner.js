const crypto = require("node:crypto");
const path = require("node:path");
require("dotenv").config({ path: path.resolve(__dirname, "../.env"), quiet: true });

const pool = require("../db");
const { withTransaction } = require("../lib/dbTransaction");
const { getDemoBusinessId, getBusiness } = require("../lib/context");

const DEMO_OWNER_EMAIL = "demo-owner@freshflow.local";
const DEMO_OWNER_NAME = "FreshFlow Demo Owner";

function generateNonPlaintextPasswordHash() {
    const randomSecret = crypto.randomBytes(32).toString("hex");
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(randomSecret, salt, 64).toString("hex");
    return `scrypt$${salt}$${derived}`;
}

async function seedDemoOwner() {
    const businessId = getDemoBusinessId();

    return withTransaction(async (client) => {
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
    });
}

if (require.main === module) {
    seedDemoOwner()
        .then(async (result) => {
            console.log(result.created ? "Demo owner seeded:" : "Demo owner already present:", result);
            await pool.end();
        })
        .catch(async (error) => {
            console.error("Demo owner seed failed:", error.message);
            await pool.end();
            process.exit(1);
        });
}

module.exports = {
    seedDemoOwner
};
