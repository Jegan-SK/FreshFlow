const { AppError } = require("./errors");

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function isValidDateOnly(value) {
    if (typeof value !== "string" || !DATE_ONLY_REGEX.test(value)) {
        return false;
    }
    const [year, month, day] = value.split("-").map(Number);
    const utc = new Date(Date.UTC(year, month - 1, day));
    return (
        utc.getUTCFullYear() === year &&
        utc.getUTCMonth() === month - 1 &&
        utc.getUTCDate() === day
    );
}

function formatDateInTimezone(date, timezone) {
    const formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    });
    return formatter.format(date);
}

function getTodayInTimezone(timezone) {
    return formatDateInTimezone(new Date(), timezone);
}

function addDaysToDateOnly(dateStr, days) {
    if (!isValidDateOnly(dateStr)) {
        throw new AppError(400, "Invalid date format; expected YYYY-MM-DD.");
    }
    const [year, month, day] = dateStr.split("-").map(Number);
    const utc = new Date(Date.UTC(year, month - 1, day + days));
    const y = utc.getUTCFullYear();
    const m = String(utc.getUTCMonth() + 1).padStart(2, "0");
    const d = String(utc.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

function resolveEventTime({
    eventTimePrecision,
    eventDate,
    eventTimestamp,
    timezone,
    dateFieldLabel = "event date",
    timestampFieldLabel = "event timestamp"
}) {
    const today = getTodayInTimezone(timezone);

    let precision = eventTimePrecision;
    if (!precision) {
        precision = eventTimestamp ? "exact" : "date_only";
    }

    if (!["date_only", "exact"].includes(precision)) {
        throw new AppError(400, "event_time_precision must be 'date_only' or 'exact'.");
    }

    if (precision === "date_only") {
        const resolvedDate = eventDate || today;
        if (!isValidDateOnly(resolvedDate)) {
            throw new AppError(400, `${dateFieldLabel} must be a valid YYYY-MM-DD date.`);
        }
        if (resolvedDate > today) {
            throw new AppError(400, `${dateFieldLabel} cannot be in the future.`);
        }
        // DB BEFORE INSERT triggers normalize date_only timestamps in business timezone.
        return {
            precision: "date_only",
            eventDate: resolvedDate,
            eventTimestamp: null
        };
    }

    if (!eventTimestamp) {
        throw new AppError(400, `${timestampFieldLabel} is required when event_time_precision is 'exact'.`);
    }

    const parsed = new Date(eventTimestamp);
    if (Number.isNaN(parsed.getTime())) {
        throw new AppError(400, `${timestampFieldLabel} must be a valid ISO-8601 timestamp.`);
    }
    if (parsed.getTime() > Date.now() + 60_000) {
        throw new AppError(400, `${timestampFieldLabel} cannot be in the future.`);
    }

    const localDate = formatDateInTimezone(parsed, timezone);
    if (eventDate && eventDate !== localDate) {
        throw new AppError(
            400,
            `${timestampFieldLabel} must fall on ${dateFieldLabel} (${eventDate}) in timezone ${timezone}.`
        );
    }
    if (localDate > today) {
        throw new AppError(400, `${dateFieldLabel} cannot be in the future.`);
    }

    return {
        precision: "exact",
        eventDate: localDate,
        eventTimestamp: parsed.toISOString()
    };
}

module.exports = {
    isValidDateOnly,
    formatDateInTimezone,
    getTodayInTimezone,
    addDaysToDateOnly,
    resolveEventTime
};
