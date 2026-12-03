import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { FeedbackBanner } from "../components/FeedbackBanner";
import { EmptyState, LoadingState } from "../components/StateBoxes";
import {
    createIdempotencyKey,
    formatBatchExpiry,
    formatQuantity,
    getTodayBusinessDate
} from "../utils/format";

export function RecordUsagePage() {
    const [searchParams] = useSearchParams();
    const initialProductId = searchParams.get("product_id") || "";

    const [products, setProducts] = useState([]);
    const [conversions, setConversions] = useState([]);
    const [loading, setLoading] = useState(true);

    const [form, setForm] = useState({
        product_id: initialProductId,
        input_quantity: "",
        input_unit_code: "",
        reason_code: "sale",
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

    useEffect(() => {
        if (!selectedProduct) {
            setConversions([]);
            return;
        }
        api.getProductConversions(selectedProduct.id)
            .then(setConversions)
            .catch(() => setConversions([]));
    }, [selectedProduct]);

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

    function handleFieldChange(patch) {
        setForm((prev) => ({ ...prev, ...patch }));
        setPreview(null);
        setConfirmedResult(null);
        setBanner({ type: "", message: "", details: null });
    }

    function handleProductSelect(productId) {
        const prod = products.find((p) => p.id === productId);
        setForm((prev) => ({
            ...prev,
            product_id: productId,
            input_unit_code: prod ? prod.base_unit_code : ""
        }));
        setPreview(null);
        setConfirmedResult(null);
        setBanner({ type: "", message: "", details: null });
    }

    async function handlePreview(e) {
        e.preventDefault();
        setPreviewLoading(true);
        setBanner({ type: "", message: "", details: null });
        setConfirmedResult(null);
        try {
            const res = await api.previewUsage({
                product_id: form.product_id,
                input_quantity: form.input_quantity,
                input_unit_code: form.input_unit_code || selectedProduct?.base_unit_code,
                reason_code: form.reason_code,
                transaction_date: form.transaction_date,
                event_time_precision: "date_only",
                notes: form.notes.trim() ? form.notes.trim() : null
            });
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
            const res = await api.recordUsage({
                product_id: form.product_id,
                input_quantity: form.input_quantity,
                input_unit_code: form.input_unit_code || selectedProduct?.base_unit_code,
                reason_code: form.reason_code,
                transaction_date: form.transaction_date,
                event_time_precision: "date_only",
                notes: form.notes.trim() ? form.notes.trim() : null,
                idempotency_key: idempotencyKey
            });
            setConfirmedResult(res);
            setPreview(null);
            setForm((prev) => ({ ...prev, input_quantity: "", notes: "" }));
            setIdempotencyKey(createIdempotencyKey());
            setBanner({ type: "success", message: res.message, details: null });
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
                    <h1 className="page-title">Record Usage</h1>
                    <p className="page-subtitle">
                        Preview and confirm stock consumption. Allocations are calculated on the server using FEFO
                        (expiry-tracked) or FIFO (non-expiry).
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
                        <h2 className="panel-title">Usage Entry</h2>
                    </div>

                    {loading ? (
                        <LoadingState message="Loading products..." />
                    ) : products.length === 0 ? (
                        <EmptyState
                            title="No products available"
                            description="Create a product and receive stock before recording usage."
                        />
                    ) : (
                        <form onSubmit={handlePreview}>
                            <div className="form-grid">
                                <div className="field" style={{ gridColumn: "1 / -1" }}>
                                    <label htmlFor="use-product">Product *</label>
                                    <select
                                        id="use-product"
                                        required
                                        value={form.product_id}
                                        onChange={(e) => handleProductSelect(e.target.value)}
                                    >
                                        <option value="">Select product...</option>
                                        {products.map((p) => (
                                            <option key={p.id} value={p.id}>
                                                {p.name} ({p.base_unit_code} ·{" "}
                                                {p.tracks_expiry ? "FEFO" : "FIFO"})
                                            </option>
                                        ))}
                                    </select>
                                </div>

                                <div className="field">
                                    <label htmlFor="use-qty">Quantity *</label>
                                    <input
                                        id="use-qty"
                                        type="number"
                                        step="0.001"
                                        min="0.001"
                                        required
                                        placeholder="e.g. 12"
                                        value={form.input_quantity}
                                        onChange={(e) => handleFieldChange({ input_quantity: e.target.value })}
                                    />
                                </div>

                                <div className="field">
                                    <label htmlFor="use-unit">Unit *</label>
                                    <select
                                        id="use-unit"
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
                                    <label htmlFor="use-date">Transaction date *</label>
                                    <input
                                        id="use-date"
                                        type="date"
                                        required
                                        max={getTodayBusinessDate()}
                                        value={form.transaction_date}
                                        onChange={(e) => handleFieldChange({ transaction_date: e.target.value })}
                                    />
                                </div>

                                <div className="field">
                                    <label htmlFor="use-reason">Purpose / reason</label>
                                    <select
                                        id="use-reason"
                                        value={form.reason_code}
                                        onChange={(e) => handleFieldChange({ reason_code: e.target.value })}
                                    >
                                        <option value="sale">Sale / customer order</option>
                                        <option value="internal_use">Internal / kitchen use</option>
                                        <option value="other">Other</option>
                                    </select>
                                </div>

                                <div className="field" style={{ gridColumn: "1 / -1" }}>
                                    <label htmlFor="use-notes">Notes</label>
                                    <input
                                        id="use-notes"
                                        placeholder="Optional notes"
                                        value={form.notes}
                                        onChange={(e) => handleFieldChange({ notes: e.target.value })}
                                    />
                                </div>
                            </div>

                            <div className="inline-actions" style={{ marginTop: 16, justifyContent: "flex-end" }}>
                                <button type="submit" className="btn btn-primary" disabled={previewLoading}>
                                    {previewLoading ? "Calculating..." : "Preview Allocation"}
                                </button>
                            </div>
                        </form>
                    )}
                </div>

                <div className="panel">
                    <div className="panel-header">
                        <h2 className="panel-title">Server Allocation Preview</h2>
                        {preview && <StatusBadge status={preview.allocation_method} />}
                    </div>

                    {!preview && !confirmedResult && (
                        <EmptyState
                            title="No preview requested yet"
                            description="Enter product and quantity on the left, then click Preview Allocation."
                        />
                    )}

                    {preview && (
                        <div>
                            <div className="kpi-grid" style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
                                <div className="kpi-card">
                                    <div className="kpi-label">Requested (base)</div>
                                    <div className="kpi-value num">
                                        {formatQuantity(preview.requested_base_quantity, preview.base_unit_code)}
                                    </div>
                                </div>
                                <div className="kpi-card">
                                    <div className="kpi-label">Eligible available</div>
                                    <div className="kpi-value num">
                                        {formatQuantity(preview.available_quantity, preview.base_unit_code)}
                                    </div>
                                    <div className="kpi-note">
                                        {Number(preview.expired_quantity) > 0 &&
                                            `${formatQuantity(preview.expired_quantity, preview.base_unit_code)} expired · `}
                                        {Number(preview.unknown_expiry_quantity) > 0 &&
                                            `${formatQuantity(preview.unknown_expiry_quantity, preview.base_unit_code)} unknown`}
                                    </div>
                                </div>
                            </div>

                            {preview.allocations.length > 0 && (
                                <div className="table-wrap" style={{ marginBottom: 14 }}>
                                    <table>
                                        <thead>
                                            <tr>
                                                <th>Batch</th>
                                                <th>Expiry</th>
                                                <th className="text-right">Before</th>
                                                <th className="text-right">Allocate</th>
                                                <th className="text-right">After</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {preview.allocations.map((a) => (
                                                <tr key={a.batch_id}>
                                                    <td>{a.batch_code || "No code"}</td>
                                                    <td className="num">{formatBatchExpiry(a)}</td>
                                                    <td className="text-right num">
                                                        {formatQuantity(a.available_before, preview.base_unit_code)}
                                                    </td>
                                                    <td className="text-right num">
                                                        <strong>
                                                            {formatQuantity(a.allocated_quantity, preview.base_unit_code)}
                                                        </strong>
                                                    </td>
                                                    <td className="text-right num">
                                                        {formatQuantity(a.remaining_after, preview.base_unit_code)}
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
                                    className="btn btn-primary"
                                    disabled={!preview.can_fulfill || submitting}
                                    onClick={handleConfirm}
                                >
                                    {submitting ? "Confirming..." : "Confirm & Deduct Stock"}
                                </button>
                            </div>
                        </div>
                    )}

                    {confirmedResult && (
                        <div>
                            <p style={{ marginTop: 0 }}>
                                <strong>Confirmed Usage:</strong>{" "}
                                {formatQuantity(
                                    confirmedResult.movement.base_quantity,
                                    confirmedResult.movement.base_unit_code
                                )}{" "}
                                of {confirmedResult.movement.product_name}
                            </p>
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Batch</th>
                                            <th>Method</th>
                                            <th className="text-right">Delta</th>
                                            <th className="text-right">Balance now</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {confirmedResult.allocations.map((a) => (
                                            <tr key={a.id}>
                                                <td>{a.batch_code || "No code"}</td>
                                                <td>
                                                    <StatusBadge status={a.allocation_method} />
                                                </td>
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
