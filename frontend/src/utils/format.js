export const BUSINESS_TIMEZONE = "Asia/Kolkata";

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Formats a date-only string or timestamp in the business timezone (Asia/Kolkata).
 * Never uses UTC date slicing because pg DATE values serialize to UTC midnight of the prior UTC day.
 */
export function formatBusinessDate(value) {
    if (!value) return "—";

    if (typeof value === "string" && DATE_ONLY_REGEX.test(value.trim())) {
        const [y, m, d] = value.trim().split("-").map(Number);
        const utcDate = new Date(Date.UTC(y, m - 1, d));
        return new Intl.DateTimeFormat("en-IN", {
            timeZone: "UTC",
            day: "numeric",
            month: "short",
            year: "numeric"
        }).format(utcDate);
    }

    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return "—";

    return new Intl.DateTimeFormat("en-IN", {
        timeZone: BUSINESS_TIMEZONE,
        day: "numeric",
        month: "short",
        year: "numeric"
    }).format(parsed);
}

/**
 * Formats an exact timestamp in the business timezone (Asia/Kolkata).
 */
export function formatBusinessDateTime(value) {
    if (!value) return "—";
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return "—";

    return new Intl.DateTimeFormat("en-IN", {
        timeZone: BUSINESS_TIMEZONE,
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit"
    }).format(parsed);
}

/**
 * Converts a pg DATE or TIMESTAMPTZ into YYYY-MM-DD in Asia/Kolkata.
 */
export function toBusinessDateInput(value) {
    if (!value) return "";
    if (typeof value === "string" && DATE_ONLY_REGEX.test(value.trim())) {
        return value.trim();
    }
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) return "";
    return new Intl.DateTimeFormat("en-CA", {
        timeZone: BUSINESS_TIMEZONE,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).format(parsed);
}

export function getTodayBusinessDate() {
    return toBusinessDateInput(new Date());
}

/**
 * Formats expiry consistently with expiry_precision so date-only batches show local date only.
 */
export function formatBatchExpiry(batch) {
    if (!batch) return "—";
    if (batch.expiry_precision === "not_tracked") return "Not tracked";
    if (batch.expiry_precision === "unknown") return "Unknown";
    if (batch.expiry_precision === "datetime") {
        const dt = formatBusinessDateTime(batch.expires_at);
        return batch.expiry_is_estimated ? `${dt} (est.)` : dt;
    }
    const d = formatBusinessDate(batch.expiry_date || batch.expires_at);
    return batch.expiry_is_estimated ? `${d} (est.)` : d;
}

/**
 * Formats movement date/time according to event_time_precision.
 * Never shows derived start/end-of-day timestamps for date_only movements.
 */
export function formatMovementDate(movement) {
    if (!movement) return "—";
    if (movement.event_time_precision === "exact" && movement.exact_transaction_at) {
        return formatBusinessDateTime(movement.exact_transaction_at);
    }
    return formatBusinessDate(movement.transaction_date);
}

/**
 * Formats decimal string quantities cleanly without IEEE-754 float conversion.
 */
export function formatQuantity(value, unitCode = "") {
    if (value === null || value === undefined || value === "") return "—";
    const str = String(value).trim();
    const match = /^(-?\d+)(?:\.(\d+))?$/.exec(str);
    let formatted = str;
    if (match) {
        const intPart = match[1];
        const fracPart = match[2] || "";
        if (unitCode === "piece") {
            formatted = intPart;
        } else if (fracPart) {
            const trimmedFrac = fracPart.replace(/0+$/, "");
            formatted = trimmedFrac ? `${intPart}.${trimmedFrac}` : intPart;
        } else {
            formatted = intPart;
        }
    }
    return unitCode ? `${formatted} ${unitCode}` : formatted;
}

export function formatCurrency(value, fallback = "Unpriced") {
    if (value === null || value === undefined || value === "") return fallback;
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(num);
}

export function createIdempotencyKey() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
    });
}
