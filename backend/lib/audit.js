async function recordAuditLog(client, {
    businessId,
    actorUserId,
    action,
    entityType,
    entityId,
    oldValues = null,
    newValues = null
}) {
    await client.query(
        `INSERT INTO audit_logs (
            business_id,
            actor_user_id,
            action,
            entity_type,
            entity_id,
            old_values,
            new_values
        )
        VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
        [
            businessId,
            actorUserId,
            action,
            entityType,
            entityId,
            oldValues === null ? null : JSON.stringify(oldValues),
            newValues === null ? null : JSON.stringify(newValues)
        ]
    );
}

module.exports = {
    recordAuditLog
};
