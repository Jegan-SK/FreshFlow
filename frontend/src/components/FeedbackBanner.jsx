export function FeedbackBanner({ type = "info", message, details = null, onDismiss = null }) {
    if (!message) return null;

    return (
        <div className={`banner banner-${type}`} role={type === "error" ? "alert" : "status"}>
            <div>
                <div>{message}</div>
                {details && typeof details === "object" && (
                    <div className="subtext" style={{ marginTop: 4 }}>
                        {details.available_quantity !== undefined && (
                            <span>
                                Available: {details.available_quantity} {details.base_unit_code || ""}
                                {details.shortfall_quantity ? ` · Shortfall: ${details.shortfall_quantity} ${details.base_unit_code || ""}` : ""}
                            </span>
                        )}
                    </div>
                )}
            </div>
            {onDismiss && (
                <button
                    type="button"
                    className="btn btn-sm"
                    onClick={onDismiss}
                    aria-label="Dismiss message"
                >
                    Dismiss
                </button>
            )}
        </div>
    );
}
