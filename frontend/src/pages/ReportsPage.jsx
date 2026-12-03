import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { FeedbackBanner } from "../components/FeedbackBanner";
import { EmptyState, LoadingState } from "../components/StateBoxes";
import { formatCurrency, formatMovementDate, formatQuantity } from "../utils/format";

export function ReportsPage() {
    const [products, setProducts] = useState([]);
    const [movements, setMovements] = useState([]);
    const [wasteSummary, setWasteSummary] = useState(null);
    const [reconciliation, setReconciliation] = useState(null);
    const [filters, setFilters] = useState({
        product_id: "",
        movement_type: "",
        date_from: "",
        date_to: ""
    });
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const loadReports = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const [prodList, movList, wasteRes, reconRes] = await Promise.all([
                api.getProducts(),
                api.getMovements({
                    product_id: filters.product_id || undefined,
                    movement_type: filters.movement_type || undefined,
                    date_from: filters.date_from || undefined,
                    date_to: filters.date_to || undefined,
                    limit: 100
                }),
                api.getWasteSummary({
                    product_id: filters.product_id || undefined,
                    date_from: filters.date_from || undefined,
                    date_to: filters.date_to || undefined
                }),
                api.getReconciliation()
            ]);
            setProducts(prodList);
            setMovements(movList);
            setWasteSummary(wasteRes);
            setReconciliation(reconRes);
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, [filters]);

    useEffect(() => {
        loadReports();
    }, [loadReports]);

    return (
        <div>
            <div className="page-header">
                <div>
                    <h1 className="page-title">Reports &amp; Ledger</h1>
                    <p className="page-subtitle">
                        Stock movement history, known-vs-unpriced waste summary, and ledger-to-balance reconciliation.
                    </p>
                </div>
                <div className="header-actions">
                    <button type="button" className="btn" onClick={loadReports} disabled={loading}>
                        Refresh
                    </button>
                </div>
            </div>

            <FeedbackBanner type="error" message={error} onDismiss={() => setError("")} />

            <div className="panel">
                <div className="toolbar" style={{ marginBottom: 0 }}>
                    <select
                        value={filters.product_id}
                        onChange={(e) => setFilters({ ...filters, product_id: e.target.value })}
                    >
                        <option value="">All products</option>
                        {products.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.name} ({p.base_unit_code})
                            </option>
                        ))}
                    </select>

                    <select
                        value={filters.movement_type}
                        onChange={(e) => setFilters({ ...filters, movement_type: e.target.value })}
                    >
                        <option value="">All movement types</option>
                        <option value="receipt">Receipt</option>
                        <option value="usage">Usage</option>
                        <option value="waste">Waste</option>
                    </select>

                    <input
                        type="date"
                        aria-label="Date from"
                        value={filters.date_from}
                        onChange={(e) => setFilters({ ...filters, date_from: e.target.value })}
                    />
                    <input
                        type="date"
                        aria-label="Date to"
                        value={filters.date_to}
                        onChange={(e) => setFilters({ ...filters, date_to: e.target.value })}
                    />
                    <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() =>
                            setFilters({ product_id: "", movement_type: "", date_from: "", date_to: "" })
                        }
                    >
                        Clear
                    </button>
                </div>
            </div>

            {loading ? (
                <div className="panel">
                    <LoadingState message="Loading reports..." />
                </div>
            ) : (
                <>
                    {reconciliation && (
                        <FeedbackBanner
                            type={reconciliation.is_reconciled ? "success" : "error"}
                            message={
                                reconciliation.is_reconciled
                                    ? `Ledger reconciliation verified: all ${reconciliation.total_batches} batch balance(s) match the allocation ledger (0 discrepancies).`
                                    : `Reconciliation drift detected in ${reconciliation.discrepancy_count} of ${reconciliation.total_batches} batch(es).`
                            }
                        />
                    )}

                    <div className="panel">
                        <div className="panel-header">
                            <div>
                                <h2 className="panel-title">Waste Cost Summary</h2>
                                <div className="subtext">
                                    Known cost:{" "}
                                    <strong>{formatCurrency(wasteSummary?.known_cost_total || "0.00", "₹0.00")}</strong>{" "}
                                    · {wasteSummary?.priced_allocation_count || 0} priced allocation(s) ·{" "}
                                    {wasteSummary?.unpriced_allocation_count || 0} unpriced allocation(s)
                                </div>
                            </div>
                        </div>

                        {!wasteSummary || wasteSummary.by_product.length === 0 ? (
                            <EmptyState
                                title="No waste recorded for selected filters"
                                description="Waste entries and cost snapshots will appear here once recorded."
                            />
                        ) : (
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Product</th>
                                            <th className="text-right">Total waste qty</th>
                                            <th className="text-right">Known cost</th>
                                            <th className="text-right">Priced / Unpriced</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {wasteSummary.by_product.map((row) => (
                                            <tr key={row.product_id}>
                                                <td>
                                                    <strong>{row.product_name}</strong>
                                                </td>
                                                <td className="text-right num">
                                                    {formatQuantity(row.waste_quantity, row.base_unit_code)}
                                                </td>
                                                <td className="text-right num">
                                                    {formatCurrency(row.known_cost_total, "₹0.00")}
                                                </td>
                                                <td className="text-right num">
                                                    {row.priced_allocation_count} / {row.unpriced_allocation_count}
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
                            <h2 className="panel-title">Stock Movement Ledger</h2>
                        </div>

                        {movements.length === 0 ? (
                            <EmptyState
                                title="No stock movements match these filters"
                                description="Receive, use, or waste stock to populate the ledger."
                            />
                        ) : (
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Event date</th>
                                            <th>Type</th>
                                            <th>Product</th>
                                            <th>Reason</th>
                                            <th className="text-right">Base qty</th>
                                            <th>Batch allocations</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {movements.map((m) => (
                                            <tr key={m.id}>
                                                <td className="num">
                                                    <div>{formatMovementDate(m)}</div>
                                                    <div className="subtext">{m.event_time_precision}</div>
                                                </td>
                                                <td>
                                                    <StatusBadge status={m.movement_type} />
                                                </td>
                                                <td>
                                                    <strong>{m.product_name}</strong>
                                                </td>
                                                <td>{m.reason_code || "—"}</td>
                                                <td className="text-right num">
                                                    {formatQuantity(m.base_quantity, m.base_unit_code)}
                                                </td>
                                                <td>
                                                    {m.allocations?.map((a) => (
                                                        <div key={a.id} className="subtext num">
                                                            {a.batch_code || "Batch"}: {a.quantity_delta}{" "}
                                                            {m.base_unit_code} ({a.allocation_method})
                                                            {a.cost_status !== "unknown" && a.cost_amount_snapshot !== null
                                                                ? ` · ${formatCurrency(a.cost_amount_snapshot)}`
                                                                : ""}
                                                        </div>
                                                    ))}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
