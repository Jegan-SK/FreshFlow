const express = require("express");
const router = express.Router();
const { getDemoBusinessId } = require("../lib/context");
const { previewUsage, recordUsage } = require("../services/usageService");

router.post("/preview", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const preview = await previewUsage(businessId, req.body);
        res.json(preview);
    } catch (error) {
        next(error);
    }
});

router.post("/", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const result = await recordUsage(businessId, req.body);
        const statusCode = result.idempotent_replay ? 200 : 201;

        res.status(statusCode).json({
            message: result.idempotent_replay
                ? "Existing usage movement returned for idempotency_key."
                : "Usage recorded successfully using server-side allocation.",
            ...result
        });
    } catch (error) {
        next(error);
    }
});

module.exports = router;
