export function LoadingState({ message = "Loading data..." }) {
    return <div className="loading-state">{message}</div>;
}

export function EmptyState({ title, description, action = null }) {
    return (
        <div className="empty-state">
            <div style={{ fontWeight: 600, color: "var(--text-secondary)", marginBottom: 4 }}>{title}</div>
            {description && <div className="subtext" style={{ marginBottom: action ? 12 : 0 }}>{description}</div>}
            {action}
        </div>
    );
}
