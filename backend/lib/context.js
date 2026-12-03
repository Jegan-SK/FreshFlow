const { AppError } = require("./errors");

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUuid(value) {
    return typeof value === "string" && UUID_REGEX.test(value.trim());
}

function getDemoBusinessId() {
    const id = process.env.DEMO_BUSINESS_ID;
    if (!isValidUuid(id)) {
        throw new AppError(500, "DEMO_BUSINESS_ID is not configured properly.");
    }
    return id.trim();
}

async function getBusiness(client, businessId) {
    const result = await client.query(
        `SELECT id, name, timezone, currency_code, default_expiry_warning_days
         FROM businesses
         WHERE id = $1`,
        [businessId]
    );
    if (result.rows.length === 0) {
        throw new AppError(404, "Configured demo business was not found.");
    }
    return result.rows[0];
}

async function getDemoOwnerActor(client, businessId) {
    const result = await client.query(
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

    if (result.rows.length === 0) {
        throw new AppError(
            500,
            "Demo owner account is not seeded for this business. Run 'npm run seed:demo' in backend/ first."
        );
    }

    return result.rows[0];
}

module.exports = {
    isValidUuid,
    getDemoBusinessId,
    getBusiness,
    getDemoOwnerActor
};
