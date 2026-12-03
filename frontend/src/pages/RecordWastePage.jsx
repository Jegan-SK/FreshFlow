import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { FeedbackBanner } from "../components/FeedbackBanner";
import { EmptyState, LoadingState } from "../components/StateBoxes";
import {
    createIdempotencyKey,
    formatBatchExpiry,
    formatCurrency,
    formatQuantity,
    getTodayBusinessDate
} from "../utils/format";

export function RecordWastePage() {
    const [searchParams] = useSearchParams();
    const initialProductId = searchParams.get("product_id") || "";
    const initialBatchId = searchParams.get("batch_id") || "";
    const initialReason = searchParams.get("reason") || "spoiled";

    const [products, setProducts] = useState([]);
    const [batches, setBatches] = useState([]);
    const [conversions, setConversions] = useState([]);
    const [loading, setLoading] = useState(true);

    const [mode, setMode] = useState(initialBatchId ? "explicit" : "auto");
    const [form, setForm] = useState({
        product_id: initialProductId,
        batch_id: initialBatchId,
        input_quantity: "",
        input_unit_code: "",
        reason_code: initialReason,
        transaction_date: getTodayBusinessDate(),
        notes: ""
    });

    const [idempotencyKey, setIdempotencyKey] = useState(createIdempotencyKey);
    const [preview, setPreview] = useState(null);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [submitting, setSubmitting] = useState(false);
    const [confirmedResult, setConfirmedResult] = useState(null);
    const [banner, setBanner] = useState({ type: "", message: "", details: null });

    const loadProducts = useCallback(async () => {
        setLoading(true);
        try {
            const list = await api.getProducts();
            const usable = list.filter((p) => p.status !== "archived");
            setProducts(usable);
            if (initialProductId) {
                const match = usable.find((p) => p.id === initialProductId);
                if (match) {
                    setForm((prev) => ({
                        ...prev,
                        product_id: match.id,
                        input_unit_code: prev.input_unit_code || match.base_unit_code
                    }));
                }
            }
        } catch (err) {
            setBanner({ type: "error", message: err.message, details: null });
        } finally {
            setLoading(false);
        }
    }, [initialProductId]);

    useEffect(() => {
        loadProducts();
    }, [loadProducts]);

    const selectedProduct = products.find((p) => p.id === form.product_id) || null;

    const loadProductContext = useCallback(async (productId) => {
        if (!productId) {
            setBatches([]);
            setConversions([]);
            return;
        }
        try {
            const [batchList, convList] = await Promise.all([
                api.getInventoryBatches({ product_id: productId }),
                api.getProductConversions(productId)
            ]);
            setBatches(batchList);
            setConversions(convList);
        } catch {
            setBatches([]);
            setConversions([]);
        }
    }, []);

    useEffect(() => {
        loadProductContext(form.product_id);
    }, [form.product_id, loadProductContext]);

    function getUnitOptions() {
        if (!selectedProduct) return [];
        const options = [selectedProduct.base_unit_code];
        if (selectedProduct.base_unit_code === "kg") options.push("g");
        if (selectedProduct.base_unit_code === "litre") options.push("ml");
        for (const c of conversions) {
            if (!options.includes(c.input_unit_code)) {
                options.push(c.input_unit_code);
            }
        }
        return options;
    }

    function handleProductSelect(productId) {
        const prod = products.find((p) => p.id === productId);
        setForm((prev) => ({
            ...prev,
            product_id: productId,
            batch_id: "",
            input_unit_code: prod ? prod.base_unit_code : ""
        }));
        setPreview(null);
        setConfirmedResult(null);
        setBanner({ type: "", message: "", details: null });
    }

    function handleFieldChange(patch) {
        setForm((prev) => ({ ...prev, ...patch }));
        setPreview(null);
        setConfirmedResult(null);
        setBanner({ type: "", message: "", details: null });
    }

    function buildPayload(includeIdempotency = false) {
        const payload = {
            product_id: form.product_id,
            input_quantity: form.input_quantity,
            input_unit_code: form.input_unit_code || selectedProduct?.base_unit_code,
            reason_code: form.reason_code,
            transaction_date: form.transaction_date,
            event_time_precision: "date_only",
            notes: form.notes.trim() ? form.notes.trim() : null
        };
        if (mode === "explicit" && form.batch_id) {
            payload.batch_id = form.batch_id;
        }
        if (includeIdempotency) {
            payload.idempotency_key = idempotencyKey;
        }
        return payload;
    }

    async function handlePreview(e) {
        e.preventDefault();
        setPreviewLoading(true);
        setBanner({ type: "", message: "", details: null });
        setConfirmedResult(null);
        try {
            const res = await api.previewWaste(buildPayload(false));
            setPreview(res);
            if (!res.can_fulfill) {
                setBanner({ type: "warning", message: res.message, details: res });
            }
        } catch (err) {
            setPreview(null);
            setBanner({ type: "error", message: err.message, details: err.details });
        } finally {
            setPreviewLoading(false);
        }
    }

    async function handleConfirm() {
        setSubmitting(true);
        setBanner({ type: "", message: "", details: null });
        try {
            const res = await api.recordWaste(buildPayload(true));
            setConfirmedResult(res);
            setPreview(null);
            setForm((prev) => ({ ...prev, input_quantity: "", notes: "" }));
            setIdempotencyKey(createIdempotencyKey());
            setBanner({ type: "success", message: res.message, details: null });
            await loadProductContext(form.product_id);
        } catch (err) {
            setBanner({ type: "error", message: err.message, details: err.details });
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <div>
            <div className="page-header">
                <div>
                    <h1 className="page-title">Record Waste</h1>
                    <p className="page-subtitle">
                        Discard spoiled, expired, or damaged stock against batches and preserve known cost snapshots.
                    </p>
                </div>
            </div>

            <FeedbackBanner
                type={banner.type || "info"}
                message={banner.message}
                details={banner.details}
                onDismiss={() => setBanner({ type: "", message: "", details: null })}
            />

            <div className="two-col">
                <div className="panel">
                    <div className="panel-header">
                        <h2 className="panel-title">Waste Entry</h2>
                    </div>

                    {loading ? (
                        <LoadingState message="Loading products..." />
                    ) : products.length === 0 ? (
                        <EmptyState
                            title="No products available"
                            description="Create a product and receive stock before recording waste."
                        />
                    ) : (
                        <form onSubmit={handlePreview}>
                            <div className="form-grid">
                                <div className="field" style={{ gridColumn: "1 / -1" }}>
                                    <label htmlFor="waste-product">Product *</label>
                                    <select
                                        id="waste-product"
                                        required
                                        value={form.product_id}
                                        onChange={(e) => handleProductSelect(e.target.value)}
                                    >
                                        <option value="">Select product...</option>
                                        {products.map((p) => (
                                            <option key={p.id} value={p.id}>
                                                {p.name} ({p.base_unit_code})
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <div className="field">
                                    <label htmlFor="waste-reason">Reason *</label>
                                    <select
                                        id="waste-reason"
                                        required
                                        value={form.reason_code}
                                        onChange={(e) => handleFieldChange({ reason_code: e.target.value })}
                                    >
                                        <option value="expired">Expired</option>
                                        <option value="spoiled">Spoiled</option>
                                        <option value="damaged">Damaged</option>
                                        <option value="contaminated">Contaminated</option>
                                        <option value="overproduction">Overproduction</option>
                                        <option value="other">Other</option>
                                    </select>
                                </div>

                                <div className="field">
                                    <label htmlFor="waste-mode">Batch selection</label>
                                    <select
                                        id="waste-mode"
                                        value={mode}
                                        onChange={(e) => {
                                            setMode(e.target.value);
                                            setPreview(null);
                                            setConfirmedResult(null);
                                        }}
                                    >
                                        <option value="explicit">Select specific batch</option>
                                        <option value="auto">Auto-suggest by expiry</option>
                                    </select>
                                </div>

                                {mode === "explicit" && (
                                    <div className="field" style={{ gridColumn: "1 / -1" }}>
                                        <label htmlFor="waste-batch">Batch *</label>
                                        <select
                                            id="waste-batch"
                                            required
                                            disabled={!selectedProduct}
                                            value={form.batch_id}
                                            onChange={(e) => handleFieldChange({ batch_id: e.target.value })}
                                        >
                                            <option value="">Select physical batch...</option>
                                            {batches.map((b) => (
                                                <option key={b.batch_id} value={b.batch_id}>
                                                    {b.batch_code || "No code"} · On hand:{" "}
                                                    {formatQuantity(b.on_hand_quantity, b.base_unit_code)} · Expiry:{" "}
                                                    {formatBatchExpiry(b)} ({b.expiry_status})
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                )}

                                <div className="field">
                                    <label htmlFor="waste-qty">Quantity *</label>
                                    <input
                                        id="waste-qty"
                                        type="number"
                                        step="0.001"
                                        min="0.001"
                                        required
                                        placeholder="e.g. 2"
                                        value={form.input_quantity}
                                        onChange={(e) => handleFieldChange({ input_quantity: e.target.value })}
                                    />
                                </div>

                                <div className="field">
                                    <label htmlFor="waste-unit">Unit *</label>
                                    <select
                                        id="waste-unit"
                                        required
                                        disabled={!selectedProduct}
                                        value={form.input_unit_code}
                                        onChange={(e) => handleFieldChange({ input_unit_code: e.target.value })}
                                    >
                                        {!selectedProduct && <option value="">Select product first</option>}
                                        {getUnitOptions().map((u) => (
                                            <option key={u} value={u}>
                                                {u}
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <div className="field">
                                    <label htmlFor="waste-date">Transaction date *</label>
                                    <input
                                        id="waste-date"
                                        type="date"
                                        required
                                        max={getTodayBusinessDate()}
                                        value={form.transaction_date}
                                        onChange={(e) => handleFieldChange({ transaction_date: e.target.value })}
                                    />
                                </div>

                                <div className="field" style={{ gridColumn: "1 / -1" }}>
                                    <label htmlFor="waste-notes">Notes</label>
                                    <input
                                        id="waste-notes"
                                        placeholder="Optional context (e.g. bruised in transport)"
                                        value={form.notes}
                                        onChange={(e) => handleFieldChange({ notes: e.target.value })}
                                    />
                                </div>
                            </div>

                            <div className="inline-actions" style={{ marginTop: 16, justifyContent: "flex-end" }}>
                                <button type="submit" className="btn btn-primary" disabled={previewLoading}>
                                    {previewLoading ? "Checking..." : "Preview Waste & Cost"}
                                </button>
                            </div>
                        </form>
                    )}
                </div>

                <div className="panel">
                    <div className="panel-header">
                        <h2 className="panel-title">Waste Preview &amp; Cost Snapshot</h2>
                    </div>

                    {!preview && !confirmedResult && (
                        <EmptyState
                            title="No waste preview yet"
                            description="Select a product, batch or auto-suggest mode, reason, and quantity, then click Preview Waste & Cost."
                        />
                    )}

                    {preview && (
                        <div>
                            <div className="kpi-grid" style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
                                <div className="kpi-card">
                                    <div className="kpi-label">Waste quantity</div>
                                    <div className="kpi-value num">
                                        {formatQuantity(preview.requested_base_quantity, preview.base_unit_code)}
                                    </div>
                                    <div className="kpi-note">Reason: {preview.reason_code}</div>
                                </div>
                                <div className="kpi-card">
                                    <div className="kpi-label">Known waste cost</div>
                                    <div className="kpi-value num">
                                        {formatCurrency(preview.cost_summary?.known_cost_total || "0.00", "₹0.00")}
                                    </div>
                                    <div className="kpi-note">
                                        {preview.cost_summary?.priced_allocation_count || 0} priced ·{" "}
                                        {preview.cost_summary?.unpriced_allocation_count || 0} unpriced
                                    </div>
                                </div>
                            </div>

                            {preview.cost_summary?.has_unpriced_allocations && (
                                <FeedbackBanner
                                    type="warning"
                                    message="Some selected batches have no recorded purchase cost. Known cost above covers priced batches only."
                                />
                            )}

                            {preview.allocations.length > 0 && (
                                <div className="table-wrap" style={{ marginBottom: 14 }}>
                                    <table>
                                        <thead>
                                            <tr>
                                                <th>Batch</th>
                                                <th>Expiry</th>
                                                <th className="text-right">Waste qty</th>
                                                <th className="text-right">After</th>
                                                <th className="text-right">Cost</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {preview.allocations.map((a) => (
                                                <tr key={a.batch_id}>
                                                    <td>{a.batch_code || "No code"}</td>
                                                    <td className="num">{formatBatchExpiry(a)}</td>
                                                    <td className="text-right num">
                                                        {formatQuantity(a.waste_quantity, preview.base_unit_code)}
                                                    </td>
                                                    <td className="text-right num">
                                                        {formatQuantity(a.remaining_after, preview.base_unit_code)}
                                                    </td>
                                                    <td className="text-right num">
                                                        {a.cost_status === "unknown"
                                                            ? "Unpriced"
                                                            : formatCurrency(a.cost_amount_snapshot)}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}

                            <div className="inline-actions" style={{ justifyContent: "flex-end" }}>
                                <button
                                    type="button"
                                    className="btn btn-danger"
                                    disabled={!preview.can_fulfill || submitting}
                                    onClick={handleConfirm}
                                >
                                    {submitting ? "Recording..." : "Confirm Waste"}
                                </button>
                            </div>
                        </div>
                    )}

                    {confirmedResult && (
                        <div>
                            <p style={{ marginTop: 0 }}>
                                <strong>Recorded Waste:</strong>{" "}
                                {formatQuantity(
                                    confirmedResult.movement.base_quantity,
                                    confirmedResult.movement.base_unit_code
                                )}{" "}
                                of {confirmedResult.movement.product_name} ({confirmedResult.movement.reason_code})
                            </p>
                            <p className="subtext">
                                Known cost: {formatCurrency(confirmedResult.cost_summary?.known_cost_total || "0.00")} ·{" "}
                                {confirmedResult.cost_summary?.priced_allocation_count || 0} priced /{" "}
                                {confirmedResult.cost_summary?.unpriced_allocation_count || 0} unpriced
                            </p>
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Batch</th>
                                            <th className="text-right">Delta</th>
                                            <th className="text-right">Balance now</th>
                                            <th className="text-right">Cost snapshot</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {confirmedResult.allocations.map((a) => (
                                            <tr key={a.id}>
                                                <td>{a.batch_code || "No code"}</td>
                                                <td className="text-right num">
                                                    {formatQuantity(
                                                        a.quantity_delta,
                                                        confirmedResult.movement.base_unit_code
                                                    )}
                                                </td>
                                                <td className="text-right num">
                                                    {formatQuantity(
                                                        a.current_batch_on_hand,
                                                        confirmedResult.movement.base_unit_code
                                                    )}
                                                </td>
                                                <td className="text-right num">
                                                    {a.cost_status === "unknown"
                                                        ? "Unpriced"
                                                        : formatCurrency(a.cost_amount_snapshot)}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
