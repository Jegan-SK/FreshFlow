const crypto = require("node:crypto");
const jwt = require("jsonwebtoken");
const { AppError } = require("./errors");

const TOKEN_ISSUER = "freshflow-demo";
const TOKEN_AUDIENCE = "freshflow-demo-ui";
const DEFAULT_TOKEN_TTL = "2h";

function isDemoAuthEnabled() {
    return (
        process.env.NODE_ENV === "production" ||
        Boolean((process.env.DEMO_ACCESS_CODE || "").trim())
    );
}

function getDemoAuthConfig() {
    const passcode = (process.env.DEMO_ACCESS_CODE || "").trim();
    const secret = (process.env.DEMO_AUTH_SECRET || "").trim();
    const expiresIn = (process.env.DEMO_TOKEN_TTL || "").trim() || DEFAULT_TOKEN_TTL;

    if (!passcode || secret.length < 16) {
        throw new AppError(
            503,
            "Demo access protection is not configured on the server."
        );
    }

    return { passcode, secret, expiresIn };
}

function sha256Digest(value) {
    return crypto.createHash("sha256").update(String(value), "utf8").digest();
}

function verifyPasscode(candidate, expected) {
    if (typeof candidate !== "string" || candidate.length === 0) {
        return false;
    }
    return crypto.timingSafeEqual(sha256Digest(candidate), sha256Digest(expected));
}

function issueDemoToken(config = getDemoAuthConfig()) {
    const token = jwt.sign(
        { scope: "demo-access" },
        config.secret,
        {
            algorithm: "HS256",
            expiresIn: config.expiresIn,
            issuer: TOKEN_ISSUER,
            audience: TOKEN_AUDIENCE
        }
    );

    const decoded = jwt.decode(token);
    const expiresAt = decoded && decoded.exp
        ? new Date(decoded.exp * 1000).toISOString()
        : null;

    return {
        token,
        tokenType: "Bearer",
        expiresIn: config.expiresIn,
        expiresAt,
        mode: "shared-demo-gate"
    };
}

function verifyDemoToken(token, config = getDemoAuthConfig()) {
    try {
        return jwt.verify(token, config.secret, {
            algorithms: ["HS256"],
            issuer: TOKEN_ISSUER,
            audience: TOKEN_AUDIENCE
        });
    } catch (error) {
        if (error && error.name === "TokenExpiredError") {
            throw new AppError(401, "Demo session expired. Please sign in again.");
        }
        throw new AppError(401, "Invalid demo access token. Please sign in again.");
    }
}

function requireDemoAuth(req, res, next) {
    if (!isDemoAuthEnabled()) {
        return next();
    }

    try {
        const config = getDemoAuthConfig();
        const header = req.headers.authorization || "";
        const match = header.match(/^Bearer\s+(\S+)$/i);
        if (!match) {
            throw new AppError(401, "Demo access authentication required.");
        }

        req.demoAuth = verifyDemoToken(match[1], config);
        return next();
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    TOKEN_ISSUER,
    TOKEN_AUDIENCE,
    isDemoAuthEnabled,
    getDemoAuthConfig,
    verifyPasscode,
    issueDemoToken,
    verifyDemoToken,
    requireDemoAuth
};
