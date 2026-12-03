const express = require("express");
const pool = require("../db");
const { AppError } = require("../lib/errors");
const { getDemoBusinessId } = require("../lib/context");

const unitsRouter = express.Router();
const locationsRouter = express.Router();

unitsRouter.get("/", async (req, res, next) => {
    try {
        const result = await pool.query(
            `SELECT code, display_name, dimension, decimal_places, is_active
             FROM measurement_units
             WHERE is_active = TRUE
             ORDER BY code`
        );
        res.json(result.rows);
    } catch (error) {
        next(error);
    }
});

locationsRouter.get("/", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const includeInactive = req.query.include_inactive === "true";

        const result = await pool.query(
            `SELECT id, business_id, name, is_active, created_at
             FROM storage_locations
             WHERE business_id = $1
               AND ($2::boolean = TRUE OR is_active = TRUE)
             ORDER BY name`,
            [businessId, includeInactive]
        );
        res.json(result.rows);
    } catch (error) {
        next(error);
    }
});

locationsRouter.post("/", async (req, res, next) => {
    try {
        const businessId = getDemoBusinessId();
        const { name } = req.body || {};

        if (typeof name !== "string" || !name.trim()) {
            throw new AppError(400, "Storage location name is required.");
        }

        const trimmedName = name.trim();
        if (trimmedName.length > 120) {
            throw new AppError(400, "Storage location name must be 120 characters or fewer.");
        }

        const result = await pool.query(
            `INSERT INTO storage_locations (business_id, name)
             VALUES ($1, $2)
             RETURNING id, business_id, name, is_active, created_at`,
            [businessId, trimmedName]
        );

        res.status(201).json({
            message: "Storage location created successfully.",
            location: result.rows[0]
        });
    } catch (error) {
        if (error.code === "23505") {
            return next(new AppError(409, "A storage location with this name already exists."));
        }
        next(error);
    }
});

module.exports = {
    unitsRouter,
    locationsRouter
};
