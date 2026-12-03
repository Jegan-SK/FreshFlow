const express = require("express");
const router = express.Router();
const { getDemoBusinessId } = require("../lib/context");
const { previewWaste, recordWaste } = require("../services/wasteService");

router.post("/preview", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const preview = await previewWaste(businessId, req.body);
        res.json(preview);
    } catch (error) {
        next(error);
    }
});

router.post("/", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const result = await recordWaste(businessId, req.body);
        const statusCode = result.idempotent_replay ? 200 : 201;

        res.status(statusCode).json({
            message: result.idempotent_replay
                ? "Existing waste movement returned for idempotency_key."
                : "Waste recorded successfully.",
            ...result
        });
    } catch (error) {
        next(error);
    }
});

module.exports = router;
