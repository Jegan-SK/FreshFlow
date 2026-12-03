import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { FeedbackBanner } from "../components/FeedbackBanner";
import { EmptyState, LoadingState } from "../components/StateBoxes";
import {
    formatBatchExpiry,
    formatBusinessDate,
    formatCurrency,
    formatMovementDate,
    formatQuantity
} from "../utils/format";

export function DashboardPage() {
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [data, setData] = useState({
        inventory: [],
        expiring: { summary: { expired: 0, expires_today: 0, expiring_soon: 0, unknown_expiry: 0 }, batches: [] },
        movements: [],
        wasteSummary: null,
        reconciliation: null
    });

    const loadDashboard = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const [inventory, expiring, movements, wasteSummary, reconciliation] = await Promise.all([
                api.getInventorySummary(),
                api.getExpiringBatches(),
                api.getMovements({ limit: 8 }),
                api.getWasteSummary(),
                api.getReconciliation()
            ]);
            setData({ inventory, expiring, movements, wasteSummary, reconciliation });
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadDashboard();
    }, [loadDashboard]);

    const inStockProducts = data.inventory.filter((p) => Number(p.on_hand_quantity) > 0);
    const expSummary = data.expiring?.summary || {};
    const urgentAlertCount =
        (expSummary.expired || 0) + (expSummary.expires_today || 0) + (expSummary.expiring_soon || 0);

    return (
        <div>
            <div className="page-header">
                <div>
                    <h1 className="page-title">Dashboard</h1>
                    <p className="page-subtitle">
                        Live inventory snapshot, expiry actions, and recent ledger activity for FreshFlow Demo Store.
                    </p>
                </div>
                <div className="header-actions">
                    <button type="button" className="btn" onClick={loadDashboard} disabled={loading}>
                        Refresh
                    </button>
                    <Link to="/receive" className="btn btn-primary">
                        + Receive Stock
                    </Link>
                    <Link to="/usage" className="btn">
                        Record Usage
                    </Link>
                </div>
            </div>

            <FeedbackBanner type="error" message={error} onDismiss={() => setError("")} />

            {loading ? (
                <div className="panel">
                    <LoadingState message="Loading live inventory dashboard..." />
                </div>
            ) : (
                <>
                    <div className="kpi-grid">
                        <div className="kpi-card">
                            <div className="kpi-label">Products in stock</div>
                            <div className="kpi-value num">{inStockProducts.length}</div>
                            <div className="kpi-note">{data.inventory.length} total catalog products</div>
                        </div>

                        <div className="kpi-card">
                            <div className="kpi-label">Expiry alerts</div>
                            <div className="kpi-value num">{urgentAlertCount}</div>
                            <div className="kpi-note">
                                {expSummary.expired || 0} expired · {expSummary.expires_today || 0} today ·{" "}
                                {expSummary.expiring_soon || 0} soon
                            </div>
                        </div>

                        <div className="kpi-card">
                            <div className="kpi-label">Unknown expiry batches</div>
                            <div className="kpi-value num">{expSummary.unknown_expiry || 0}</div>
                            <div className="kpi-note">Excluded from automatic FEFO</div>
                        </div>

                        <div className="kpi-card">
                            <div className="kpi-label">Recorded waste cost (known)</div>
                            <div className="kpi-value num">
                                {formatCurrency(data.wasteSummary?.known_cost_total || "0.00", "₹0.00")}
                            </div>
                            <div className="kpi-note">
                                {data.wasteSummary?.priced_allocation_count || 0} priced ·{" "}
                                {data.wasteSummary?.unpriced_allocation_count || 0} unpriced
                            </div>
                        </div>

                        <div className="kpi-card">
                            <div className="kpi-label">Ledger reconciliation</div>
                            <div className="kpi-value">
                                {data.reconciliation?.is_reconciled ? "Synced" : "Drift detected"}
                            </div>
                            <div className="kpi-note">
                                {data.reconciliation?.total_batches || 0} batches ·{" "}
                                {data.reconciliation?.discrepancy_count || 0} discrepancies
                            </div>
                        </div>
                    </div>

                    <div className="panel">
                        <div className="panel-header">
                            <div>
                                <h2 className="panel-title">Expiry &amp; Verification Alerts</h2>
                                <div className="subtext">
                                    Expired and unknown-expiry batches are excluded from automatic FEFO usage.
                                </div>
                            </div>
                            <Link to="/inventory" className="btn btn-sm">
                                View all batches
                            </Link>
                        </div>

                        {data.expiring.batches.length === 0 ? (
                            <EmptyState
                                title="No urgent expiry alerts"
                                description="All active batches are outside their warning windows."
                            />
                        ) : (
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Product</th>
                                            <th>Batch</th>
                                            <th>Expiry</th>
                                            <th>Status</th>
                                            <th className="text-right">On hand</th>
                                            <th className="text-right">Available</th>
                                            <th>Action</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.expiring.batches.slice(0, 12).map((b) => (
                                            <tr key={b.batch_id}>
                                                <td>
                                                    <strong>{b.product_name}</strong>
                                                </td>
                                                <td>{b.batch_code || <span className="subtext">No code</span>}</td>
                                                <td className="num">{formatBatchExpiry(b)}</td>
                                                <td>
                                                    <StatusBadge status={b.expiry_status} />
                                                </td>
                                                <td className="text-right num">
                                                    {formatQuantity(b.on_hand_quantity, b.base_unit_code)}
                                                </td>
                                                <td className="text-right num">
                                                    {formatQuantity(b.available_quantity, b.base_unit_code)}
                                                </td>
                                                <td>
                                                    <div className="inline-actions">
                                                        {(b.expiry_status === "expires_today" ||
                                                            b.expiry_status === "expiring_soon") && (
                                                            <Link
                                                                to={`/usage?product_id=${b.product_id}`}
                                                                className="btn btn-sm"
                                                            >
                                                                Use
                                                            </Link>
                                                        )}
                                                        <Link
                                                            to={`/waste?product_id=${b.product_id}&batch_id=${b.batch_id}${
                                                                b.expiry_status === "expired" ? "&reason=expired" : ""
                                                            }`}
                                                            className="btn btn-sm btn-danger"
                                                        >
                                                            {b.expiry_status === "expired" ? "Discard" : "Waste"}
                                                        </Link>
                                                    </div>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>

                    <div className="two-col">
                        <div className="panel">
                            <div className="panel-header">
                                <h2 className="panel-title">Inventory by Product</h2>
                                <Link to="/products" className="btn btn-sm">
                                    Manage products
                                </Link>
                            </div>

                            {data.inventory.length === 0 ? (
                                <EmptyState
                                    title="No products yet"
                                    description="Add a product and receive stock to begin tracking inventory."
                                />
                            ) : (
                                <div className="table-wrap">
                                    <table>
                                        <thead>
                                            <tr>
                                                <th>Product</th>
                                                <th className="text-right">On hand</th>
                                                <th className="text-right">Available</th>
                                                <th className="text-right">Expired / Unk.</th>
                                                <th>Earliest expiry</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {data.inventory.map((p) => (
                                                <tr key={p.product_id}>
                                                    <td>
                                                        <div>
                                                            <strong>{p.name}</strong>
                                                        </div>
                                                        <div className="subtext">
                                                            {p.category} · {p.active_batch_count} batch(es)
                                                        </div>
                                                    </td>
                                                    <td className="text-right num">
                                                        {formatQuantity(p.on_hand_quantity, p.base_unit_code)}
                                                    </td>
                                                    <td className="text-right num">
                                                        {formatQuantity(p.available_quantity, p.base_unit_code)}
                                                    </td>
                                                    <td className="text-right num">
                                                        {Number(p.expired_quantity) > 0 ||
                                                        Number(p.unknown_expiry_quantity) > 0 ? (
                                                            <span className="subtext">
                                                                {formatQuantity(p.expired_quantity, p.base_unit_code)} exp ·{" "}
                                                                {formatQuantity(p.unknown_expiry_quantity, p.base_unit_code)} unk
                                                            </span>
                                                        ) : (
                                                            "—"
                                                        )}
                                                    </td>
                                                    <td className="num">
                                                        {p.tracks_expiry
                                                            ? p.earliest_expiry_date
                                                                ? formatBusinessDate(p.earliest_expiry_date)
                                                                : p.earliest_expires_at
                                                                    ? formatBusinessDate(p.earliest_expires_at)
                                                                    : "—"
                                                            : "Not tracked"}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>

                        <div className="panel">
                            <div className="panel-header">
                                <h2 className="panel-title">Recent Stock Activity</h2>
                                <Link to="/reports" className="btn btn-sm">
                                    Full ledger
                                </Link>
                            </div>

                            {data.movements.length === 0 ? (
                                <EmptyState
                                    title="No stock movements yet"
                                    description="Receipts, usage, and waste records will appear here."
                                />
                            ) : (
                                <div className="table-wrap">
                                    <table>
                                        <thead>
                                            <tr>
                                                <th>Date</th>
                                                <th>Type</th>
                                                <th>Product</th>
                                                <th className="text-right">Quantity</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {data.movements.map((m) => (
                                                <tr key={m.id}>
                                                    <td className="num">{formatMovementDate(m)}</td>
                                                    <td>
                                                        <StatusBadge status={m.movement_type} />
                                                    </td>
                                                    <td>
                                                        <div>
                                                            <strong>{m.product_name}</strong>
                                                        </div>
                                                        <div className="subtext">
                                                            {m.reason_code || "—"} · {m.allocations?.length || 0} batch(es)
                                                        </div>
                                                    </td>
                                                    <td className="text-right num">
                                                        {formatQuantity(m.base_quantity, m.base_unit_code)}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
