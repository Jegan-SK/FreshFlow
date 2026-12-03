const express = require("express");
const router = express.Router();
const pool = require("../db");
const { AppError } = require("../lib/errors");
const { getDemoBusinessId, isValidUuid } = require("../lib/context");
const {
    createGoodsReceipt,
    confirmDraftReceipt,
    cancelDraftReceipt,
    fetchReceiptWithDetails
} = require("../services/receiptService");

router.get("/", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { status } = req.query;

        const conditions = ["gr.business_id = $1"];
        const params = [businessId];

        if (status !== undefined) {
            if (!["draft", "confirmed", "cancelled"].includes(status)) {
                throw new AppError(400, "status must be draft, confirmed, or cancelled.");
            }
            params.push(status);
            conditions.push(`gr.status = $${params.length}`);
        }

        const result = await pool.query(
            `SELECT gr.*,
                    COUNT(gri.id)::integer AS line_count,
                    COALESCE(SUM(gri.base_quantity), 0)::numeric(12,3) AS total_base_quantity
             FROM goods_receipts gr
             LEFT JOIN goods_receipt_items gri
               ON gri.goods_receipt_id = gr.id
              AND gri.business_id = gr.business_id
             WHERE ${conditions.join(" AND ")}
             GROUP BY gr.id
             ORDER BY gr.received_date DESC, gr.created_at DESC`,
            params
        );

        res.json(result.rows);
    } catch (error) {
        next(error);
    }
});

router.get("/:id", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { id } = req.params;

        if (!isValidUuid(id)) {
            throw new AppError(400, "Receipt id must be a valid UUID.");
        }

        const details = await fetchReceiptWithDetails(pool, businessId, id);
        res.json(details);
    } catch (error) {
        next(error);
    }
});

router.post("/", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const result = await createGoodsReceipt(businessId, req.body);

        const statusCode = result.idempotent_replay ? 200 : 201;
        res.status(statusCode).json({
            message: result.idempotent_replay
                ? "Existing goods receipt returned for idempotency_key."
                : result.receipt.status === "confirmed"
                    ? "Goods receipt confirmed and batches created."
                    : "Draft goods receipt created.",
            ...result
        });
    } catch (error) {
        next(error);
    }
});

router.post("/:id/confirm", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const result = await confirmDraftReceipt(businessId, req.params.id);

        res.json({
            message: "Goods receipt confirmed and batches created.",
            ...result
        });
    } catch (error) {
        next(error);
    }
});

router.post("/:id/cancel", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const result = await cancelDraftReceipt(businessId, req.params.id);

        res.json({
            message: "Draft goods receipt cancelled.",
            ...result
        });
    } catch (error) {
        next(error);
    }
});

module.exports = router;
