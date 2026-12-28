const express = require("express");
const { rateLimit } = require("express-rate-limit");
const { AppError } = require("../lib/errors");
const {
    isDemoAuthEnabled,
    getDemoAuthConfig,
    verifyPasscode,
    issueDemoToken,
    requireDemoAuth
} = require("../lib/demoAuth");

const router = express.Router();

const loginRateLimiter = rateLimit({
    windowMs: Number(process.env.DEMO_LOGIN_RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
    limit: Number(process.env.DEMO_LOGIN_RATE_LIMIT_MAX) || 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
        message: "Too many login attempts. Please wait before trying again."
    }
});

// Shared-demo passcode gate (NOT individual owner/staff authentication)
router.post("/login", loginRateLimiter, (req, res, next) => {
    try {
        if (!isDemoAuthEnabled()) {
            return res.status(200).json({
                authRequired: false,
                mode: "open-local-dev"
            });
        }

        const config = getDemoAuthConfig();
        const passcode = req.body && typeof req.body.passcode === "string"
            ? req.body.passcode.trim()
            : "";

        if (!passcode) {
            throw new AppError(400, "Demo access passcode is required.");
        }

        if (!verifyPasscode(passcode, config.passcode)) {
            throw new AppError(401, "Invalid demo access passcode.");
        }

        const issued = issueDemoToken(config);
        return res.status(200).json(issued);
    } catch (error) {
        return next(error);
    }
});

// Protected session check used by the frontend to validate stored tokens
router.get("/session", requireDemoAuth, (req, res) => {
    const expiresAt = req.demoAuth && req.demoAuth.exp
        ? new Date(req.demoAuth.exp * 1000).toISOString()
        : null;

    return res.status(200).json({
        authenticated: true,
        authRequired: isDemoAuthEnabled(),
        mode: isDemoAuthEnabled() ? "shared-demo-gate" : "open-local-dev",
        expiresAt
    });
});

module.exports = router;
