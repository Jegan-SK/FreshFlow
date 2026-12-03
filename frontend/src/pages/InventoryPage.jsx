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
    formatQuantity
} from "../utils/format";

export function InventoryPage() {
    const [batches, setBatches] = useState([]);
    const [products, setProducts] = useState([]);
    const [productFilter, setProductFilter] = useState("");
    const [expiryFilter, setExpiryFilter] = useState("");
    const [includeDepleted, setIncludeDepleted] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");

    const loadBatches = useCallback(async () => {
        setLoading(true);
        setError("");
        try {
            const [batchList, prodList] = await Promise.all([
                api.getInventoryBatches({
                    product_id: productFilter || undefined,
                    expiry_status: expiryFilter || undefined,
                    include_depleted: includeDepleted ? "true" : undefined
                }),
                api.getProducts()
            ]);
            setBatches(batchList);
            setProducts(prodList);
        } catch (err) {
            setError(err.message);
        } finally {
            setLoading(false);
        }
    }, [productFilter, expiryFilter, includeDepleted]);

    useEffect(() => {
        loadBatches();
    }, [loadBatches]);

    return (
        <div>
            <div className="page-header">
                <div>
                    <h1 className="page-title">Batch Inventory</h1>
                    <p className="page-subtitle">
                        Physical stock batches from live inventory view, showing on-hand, available, expired, and
                        unknown-expiry stock separately.
                    </p>
                </div>
                <div className="header-actions">
                    <button type="button" className="btn" onClick={loadBatches} disabled={loading}>
                        Refresh
                    </button>
                    <Link to="/receive" className="btn btn-primary">
                        + Receive Stock
                    </Link>
                </div>
            </div>

            <FeedbackBanner type="error" message={error} onDismiss={() => setError("")} />

            <div className="panel">
                <div className="toolbar">
                    <select value={productFilter} onChange={(e) => setProductFilter(e.target.value)}>
                        <option value="">All products</option>
                        {products.map((p) => (
                            <option key={p.id} value={p.id}>
                                {p.name} ({p.base_unit_code})
                            </option>
                        ))}
                    </select>

                    <select value={expiryFilter} onChange={(e) => setExpiryFilter(e.target.value)}>
                        <option value="">All active expiry statuses</option>
                        <option value="expired">Expired</option>
                        <option value="expires_today">Expires today</option>
                        <option value="expiring_soon">Expiring soon</option>
                        <option value="normal">Normal</option>
                        <option value="unknown_expiry">Unknown expiry</option>
                        <option value="not_tracked">Not tracked</option>
                        <option value="depleted">Depleted</option>
                    </select>

                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                        <input
                            type="checkbox"
                            checked={includeDepleted}
                            onChange={(e) => setIncludeDepleted(e.target.checked)}
                        />
                        Include depleted batches
                    </label>
                </div>

                {loading ? (
                    <LoadingState message="Loading batch inventory..." />
                ) : batches.length === 0 ? (
                    <EmptyState
                        title="No matching batches"
                        description="Adjust filters or receive stock to create new batches."
                    />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>Product</th>
                                    <th>Batch / Location</th>
                                    <th>Expiry / Received</th>
                                    <th>Status</th>
                                    <th className="text-right">On hand</th>
                                    <th className="text-right">Available</th>
                                    <th className="text-right">Unit cost</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {batches.map((b) => (
                                    <tr key={b.batch_id}>
                                        <td>
                                            <strong>{b.product_name}</strong>
                                        </td>
                                        <td>
                                            <div>{b.batch_code || <span className="subtext">No batch code</span>}</div>
                                            <div className="subtext">
                                                {b.supplier_name || "No supplier"}
                                                {b.effective_storage_location_name
                                                    ? ` · ${b.effective_storage_location_name}`
                                                    : ""}
                                            </div>
                                        </td>
                                        <td className="num" style={{ whiteSpace: "nowrap" }}>
                                            <div>{formatBatchExpiry(b)}</div>
                                            <div className="subtext">Rec: {formatBusinessDate(b.received_date)}</div>
                                        </td>
                                        <td>
                                            <StatusBadge status={b.expiry_status} />
                                        </td>
                                        <td className="text-right num" style={{ whiteSpace: "nowrap" }}>
                                            <div>{formatQuantity(b.on_hand_quantity, b.base_unit_code)}</div>
                                            {Number(b.expired_quantity) > 0 && (
                                                <div className="subtext">
                                                    {formatQuantity(b.expired_quantity, b.base_unit_code)} expired
                                                </div>
                                            )}
                                        </td>
                                        <td className="text-right num" style={{ whiteSpace: "nowrap" }}>
                                            {formatQuantity(b.available_quantity, b.base_unit_code)}
                                        </td>
                                        <td className="text-right num" style={{ whiteSpace: "nowrap" }}>
                                            {b.cost_status === "unknown" ? (
                                                <span className="subtext">Unpriced</span>
                                            ) : (
                                                <div>
                                                    <div>{formatCurrency(b.purchase_cost_per_base_unit)}</div>
                                                    {b.cost_status === "provisional" && (
                                                        <div className="subtext">provisional</div>
                                                    )}
                                                </div>
                                            )}
                                        </td>
                                        <td>
                                            {Number(b.on_hand_quantity) > 0 ? (
                                                <div className="inline-actions">
                                                    {Number(b.available_quantity) > 0 && (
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
                                            ) : (
                                                <span className="subtext">—</span>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}
