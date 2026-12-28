class AppError extends Error {
    constructor(status, message, details = null, code = null) {
        super(message);
        this.name = "AppError";
        this.status = status;
        this.details = details;
        this.code = code;
    }
}

function mapPgError(error) {
    if (!error || !error.code) {
        return null;
    }

    switch (error.code) {
        case "23505":
            return new AppError(409, "A record with the same unique identifier already exists.", {
                constraint: error.constraint || null
            }, error.code);
        case "23503":
            return new AppError(400, "Referenced record does not exist or violates business ownership.", {
                constraint: error.constraint || null
            }, error.code);
        case "23514":
            return new AppError(400, "Input violates a database validation constraint.", {
                constraint: error.constraint || null
            }, error.code);
        case "22P02":
            return new AppError(400, "Invalid identifier or value format.", null, error.code);
        case "P0001":
            return new AppError(400, error.message, null, error.code);
        default:
            return null;
    }
}

function errorHandler(err, req, res, next) {
    if (err instanceof AppError) {
        const payload = { message: err.message };
        if (err.details !== null && err.details !== undefined) {
            payload.details = err.details;
        }
        return res.status(err.status).json(payload);
    }

    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
        return res.status(400).json({ message: "Invalid JSON request body." });
    }

    if (err.type === "entity.too.large" || err.status === 413) {
        return res.status(413).json({ message: "Request body exceeds the maximum allowed size." });
    }

    const mapped = mapPgError(err);
    if (mapped) {
        const payload = { message: mapped.message };
        if (mapped.details) {
            payload.details = mapped.details;
        }
        return res.status(mapped.status).json(payload);
    }

    console.error("Unhandled error:", err.message);
    return res.status(500).json({ message: "Internal server error." });
}

module.exports = {
    AppError,
    mapPgError,
    errorHandler
};
