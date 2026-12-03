const LABELS = {
    expired: "Expired",
    expires_today: "Expires today",
    expiring_soon: "Expiring soon",
    normal: "Normal",
    unknown_expiry: "Unknown expiry",
    not_tracked: "Not tracked",
    depleted: "Depleted",
    active: "Active",
    discontinued: "Discontinued",
    archived: "Archived",
    draft: "Draft",
    confirmed: "Confirmed",
    cancelled: "Cancelled",
    provisional: "Provisional cost",
    unknown: "Unknown cost",
    fefo: "FEFO",
    fifo: "FIFO",
    manual_override: "Selected batch",
    receipt: "Receipt",
    usage: "Usage",
    waste: "Waste"
};

export function StatusBadge({ status, label }) {
    const key = String(status || "neutral").toLowerCase();
    const text = label || LABELS[key] || status;
    return <span className={`badge badge-${key}`}>{text}</span>;
}
