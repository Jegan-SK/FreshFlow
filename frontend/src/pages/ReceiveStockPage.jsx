import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { FeedbackBanner } from "../components/FeedbackBanner";
import { EmptyState, LoadingState } from "../components/StateBoxes";
import { QuickAddProductModal } from "../components/QuickAddProductModal";
import {
    createIdempotencyKey,
    formatBatchExpiry,
    formatBusinessDate,
    formatCurrency,
    formatQuantity,
    getTodayBusinessDate
} from "../utils/format";

function createEmptyLine(defaultProduct = null) {
    return {
        key: createIdempotencyKey(),
        product_id: defaultProduct ? defaultProduct.id : "",
        input_quantity: "",
        input_unit_code: defaultProduct ? defaultProduct.base_unit_code : "",
        batch_code: "",
        expiry_mode: defaultProduct && !defaultProduct.tracks_expiry ? "not_tracked" : "date",
        expiry_date: "",
        expires_at: "",
        expiry_is_estimated: false,
        input_unit_cost: "",
        cost_status: "confirmed",
        storage_location_id: ""
    };
}

export function ReceiveStockPage() {
    const [products, setProducts] = useState([]);
    const [locations, setLocations] = useState([]);
    const [receipts, setReceipts] = useState([]);
    const [conversionsByProduct, setConversionsByProduct] = useState({});
    const [loading, setLoading] = useState(true);

    const [header, setHeader] = useState({
        supplier_name: "",
        invoice_number: "",
        received_date: getTodayBusinessDate(),
        notes: "",
        confirm: true
    });
    const [lines, setLines] = useState([createEmptyLine()]);
    const [idempotencyKey, setIdempotencyKey] = useState(createIdempotencyKey);
    const [submitting, setSubmitting] = useState(false);
    const [banner, setBanner] = useState({ type: "", message: "" });

    // Quick-add modal
    const [quickAddLineIndex, setQuickAddLineIndex] = useState(null);

    // Receipt detail modal
    const [selectedReceipt, setSelectedReceipt] = useState(null);

    const loadReferenceAndReceipts = useCallback(async () => {
        setLoading(true);
        try {
            const [prodList, locList, receiptList] = await Promise.all([
                api.getProducts({ status: "active" }),
                api.getLocations(),
                api.getReceipts()
            ]);
            setProducts(prodList);
            setLocations(locList);
            setReceipts(receiptList);
        } catch (err) {
            setBanner({ type: "error", message: err.message });
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadReferenceAndReceipts();
    }, [loadReferenceAndReceipts]);

    async function ensureProductConversions(productId) {
        if (!productId || conversionsByProduct[productId]) return;
        try {
            const list = await api.getProductConversions(productId);
            setConversionsByProduct((prev) => ({ ...prev, [productId]: list }));
        } catch {
            // Keep base and standard units selectable if conversion lookup fails
        }
    }

    function getProduct(productId) {
        return products.find((p) => p.id === productId) || null;
    }

    function getAllowedUnits(product) {
        if (!product) return [];
        const options = [product.base_unit_code];
        if (product.base_unit_code === "kg") options.push("g");
        if (product.base_unit_code === "litre") options.push("ml");
        const custom = conversionsByProduct[product.id] || [];
        for (const c of custom) {
            if (!options.includes(c.input_unit_code)) {
                options.push(c.input_unit_code);
            }
        }
        return options;
    }

    function updateLine(index, patch) {
        setLines((prev) => prev.map((line, i) => (i === index ? { ...line, ...patch } : line)));
    }

    function handleProductChange(index, productId) {
        const product = getProduct(productId);
        if (product) {
            ensureProductConversions(product.id);
        }
        updateLine(index, {
            product_id: productId,
            input_unit_code: product ? product.base_unit_code : "",
            expiry_mode: product && !product.tracks_expiry ? "not_tracked" : "date",
            expiry_date: "",
            expires_at: "",
            expiry_is_estimated: false
        });
    }

    function handleQuickAddCreated(newProduct) {
        setProducts((prev) => [...prev, newProduct].sort((a, b) => a.name.localeCompare(b.name)));
        if (quickAddLineIndex !== null) {
            updateLine(quickAddLineIndex, {
                product_id: newProduct.id,
                input_unit_code: newProduct.base_unit_code,
                expiry_mode: newProduct.tracks_expiry ? "date" : "not_tracked",
                expiry_date: "",
                expires_at: "",
                expiry_is_estimated: false
            });
        }
        setQuickAddLineIndex(null);
        setBanner({ type: "success", message: `Added '${newProduct.name}' and selected it on the receipt.` });
    }

    async function handleSubmit(e) {
        e.preventDefault();
        setSubmitting(true);
        setBanner({ type: "", message: "" });
        try {
            const itemsPayload = lines.map((line) => {
                const product = getProduct(line.product_id);
                const item = {
                    product_id: line.product_id,
                    input_quantity: line.input_quantity,
                    input_unit_code: line.input_unit_code || (product ? product.base_unit_code : undefined),
                    batch_code: line.batch_code.trim() ? line.batch_code.trim() : null,
                    storage_location_id: line.storage_location_id || null
                };

                if (product && !product.tracks_expiry) {
                    item.expiry_precision = "not_tracked";
                } else if (line.expiry_mode === "unknown") {
                    item.expiry_precision = "unknown";
                } else if (line.expiry_mode === "shelf_life") {
                    item.estimate_from_shelf_life = true;
                } else if (line.expiry_mode === "datetime") {
                    item.expiry_precision = "datetime";
                    item.expires_at = line.expires_at ? new Date(line.expires_at).toISOString() : null;
                    item.expiry_is_estimated = line.expiry_is_estimated;
                } else {
                    item.expiry_precision = "date";
                    item.expiry_date = line.expiry_date;
                    item.expiry_is_estimated = line.expiry_is_estimated;
                }

                if (line.input_unit_cost !== "") {
                    item.input_unit_cost = line.input_unit_cost;
                    item.cost_status = line.cost_status;
                }

                return item;
            });

            const res = await api.createReceipt({
                supplier_name: header.supplier_name.trim() ? header.supplier_name.trim() : null,
                invoice_number: header.invoice_number.trim() ? header.invoice_number.trim() : null,
                received_date: header.received_date,
                event_time_precision: "date_only",
                notes: header.notes.trim() ? header.notes.trim() : null,
                idempotency_key: idempotencyKey,
                confirm: header.confirm,
                items: itemsPayload
            });

            setBanner({ type: "success", message: res.message });
            setHeader({
                supplier_name: "",
                invoice_number: "",
                received_date: getTodayBusinessDate(),
                notes: "",
                confirm: true
            });
            setLines([createEmptyLine()]);
            setIdempotencyKey(createIdempotencyKey());
            await loadReferenceAndReceipts();
        } catch (err) {
            setBanner({ type: "error", message: err.message, details: err.details });
        } finally {
            setSubmitting(false);
        }
    }

    async function handleConfirmDraft(receiptId) {
        setBanner({ type: "", message: "" });
        try {
            const res = await api.confirmReceipt(receiptId);
            setBanner({ type: "success", message: res.message });
            await loadReferenceAndReceipts();
        } catch (err) {
            setBanner({ type: "error", message: err.message });
        }
    }

    async function handleCancelDraft(receiptId) {
        setBanner({ type: "", message: "" });
        try {
            const res = await api.cancelReceipt(receiptId);
            setBanner({ type: "success", message: res.message });
            await loadReferenceAndReceipts();
        } catch (err) {
            setBanner({ type: "error", message: err.message });
        }
    }

    async function handleViewReceipt(receiptId) {
        try {
            const detail = await api.getReceipt(receiptId);
            setSelectedReceipt(detail);
        } catch (err) {
            setBanner({ type: "error", message: err.message });
        }
    }

    return (
        <div>
            <div className="page-header">
                <div>
                    <h1 className="page-title">Receive Stock</h1>
                    <p className="page-subtitle">
                        Record grouped supplier deliveries and create physical stock batches atomically.
                    </p>
                </div>
            </div>

            <FeedbackBanner
                type={banner.type || "info"}
                message={banner.message}
                details={banner.details}
                onDismiss={() => setBanner({ type: "", message: "" })}
            />

            <div className="panel">
                <div className="panel-header">
                    <h2 className="panel-title">New Goods Receipt</h2>
                </div>

                <form onSubmit={handleSubmit}>
                    <div className="form-grid" style={{ marginBottom: 16 }}>
                        <div className="field">
                            <label htmlFor="rec-date">Received date *</label>
                            <input
                                id="rec-date"
                                type="date"
                                required
                                max={getTodayBusinessDate()}
                                value={header.received_date}
                                onChange={(e) => setHeader({ ...header, received_date: e.target.value })}
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="rec-supplier">Supplier name</label>
                            <input
                                id="rec-supplier"
                                placeholder="Optional"
                                value={header.supplier_name}
                                onChange={(e) => setHeader({ ...header, supplier_name: e.target.value })}
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="rec-invoice">Invoice / reference</label>
                            <input
                                id="rec-invoice"
                                placeholder="Optional"
                                value={header.invoice_number}
                                onChange={(e) => setHeader({ ...header, invoice_number: e.target.value })}
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="rec-mode">Submission action</label>
                            <select
                                id="rec-mode"
                                value={header.confirm ? "confirm" : "draft"}
                                onChange={(e) => setHeader({ ...header, confirm: e.target.value === "confirm" })}
                            >
                                <option value="confirm">Confirm immediately (create batches)</option>
                                <option value="draft">Save as draft first</option>
                            </select>
                        </div>
                        <div className="field" style={{ gridColumn: "1 / -1" }}>
                            <label htmlFor="rec-notes">Notes</label>
                            <input
                                id="rec-notes"
                                placeholder="Optional delivery notes"
                                value={header.notes}
                                onChange={(e) => setHeader({ ...header, notes: e.target.value })}
                            />
                        </div>
                    </div>

                    {lines.map((line, index) => {
                        const product = getProduct(line.product_id);
                        const unitOptions = getAllowedUnits(product);

                        return (
                            <div className="line-card" key={line.key}>
                                <div className="line-card-head">
                                    <span>Line {index + 1}</span>
                                    <div className="inline-actions">
                                        <button
                                            type="button"
                                            className="btn btn-sm"
                                            onClick={() => setQuickAddLineIndex(index)}
                                        >
                                            + Quick-Add Product
                                        </button>
                                        {lines.length > 1 && (
                                            <button
                                                type="button"
                                                className="btn btn-sm btn-danger"
                                                onClick={() =>
                                                    setLines((prev) => prev.filter((_, i) => i !== index))
                                                }
                                            >
                                                Remove
                                            </button>
                                        )}
                                    </div>
                                </div>

                                <div className="form-grid">
                                    <div className="field">
                                        <label>Product *</label>
                                        <select
                                            required
                                            value={line.product_id}
                                            onChange={(e) => handleProductChange(index, e.target.value)}
                                        >
                                            <option value="">Select active product...</option>
                                            {products.map((p) => (
                                                <option key={p.id} value={p.id}>
                                                    {p.name} ({p.base_unit_code})
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="field">
                                        <label>Quantity *</label>
                                        <input
                                            type="number"
                                            step="0.001"
                                            min="0.001"
                                            required
                                            placeholder="e.g. 20"
                                            value={line.input_quantity}
                                            onChange={(e) =>
                                                updateLine(index, { input_quantity: e.target.value })
                                            }
                                        />
                                    </div>

                                    <div className="field">
                                        <label>Input unit *</label>
                                        <select
                                            required
                                            disabled={!product}
                                            value={line.input_unit_code}
                                            onChange={(e) =>
                                                updateLine(index, { input_unit_code: e.target.value })
                                            }
                                        >
                                            {!product && <option value="">Select product first</option>}
                                            {unitOptions.map((u) => (
                                                <option key={u} value={u}>
                                                    {u}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="field">
                                        <label>Batch code</label>
                                        <input
                                            placeholder="Optional lot code"
                                            value={line.batch_code}
                                            onChange={(e) => updateLine(index, { batch_code: e.target.value })}
                                        />
                                    </div>

                                    {product && !product.tracks_expiry ? (
                                        <div className="field">
                                            <label>Expiry tracking</label>
                                            <input value="Not tracked (FIFO)" disabled />
                                        </div>
                                    ) : (
                                        <>
                                            <div className="field">
                                                <label>Expiry mode *</label>
                                                <select
                                                    value={line.expiry_mode}
                                                    onChange={(e) =>
                                                        updateLine(index, { expiry_mode: e.target.value })
                                                    }
                                                >
                                                    <option value="date">Expiry date (date-only)</option>
                                                    {product?.default_shelf_life_days !== null &&
                                                        product?.default_shelf_life_days !== undefined && (
                                                            <option value="shelf_life">
                                                                Estimate from shelf life ({product.default_shelf_life_days}d)
                                                            </option>
                                                        )}
                                                    <option value="datetime">Exact expiry date &amp; time</option>
                                                    <option value="unknown">Unknown expiry</option>
                                                </select>
                                            </div>

                                            {line.expiry_mode === "date" && (
                                                <div className="field">
                                                    <label>Expiry date *</label>
                                                    <input
                                                        type="date"
                                                        required
                                                        min={header.received_date}
                                                        value={line.expiry_date}
                                                        onChange={(e) =>
                                                            updateLine(index, { expiry_date: e.target.value })
                                                        }
                                                    />
                                                </div>
                                            )}

                                            {line.expiry_mode === "datetime" && (
                                                <div className="field">
                                                    <label>Exact expiry timestamp *</label>
                                                    <input
                                                        type="datetime-local"
                                                        required
                                                        value={line.expires_at}
                                                        onChange={(e) =>
                                                            updateLine(index, { expires_at: e.target.value })
                                                        }
                                                    />
                                                </div>
                                            )}
                                        </>
                                    )}

                                    <div className="field">
                                        <label>
                                            Cost per {line.input_unit_code || "unit"} (₹)
                                        </label>
                                        <input
                                            type="number"
                                            step="0.0001"
                                            min="0"
                                            placeholder="Optional"
                                            value={line.input_unit_cost}
                                            onChange={(e) =>
                                                updateLine(index, { input_unit_cost: e.target.value })
                                            }
                                        />
                                    </div>

                                    {line.input_unit_cost !== "" && (
                                        <div className="field">
                                            <label>Cost certainty</label>
                                            <select
                                                value={line.cost_status}
                                                onChange={(e) =>
                                                    updateLine(index, { cost_status: e.target.value })
                                                }
                                            >
                                                <option value="confirmed">Confirmed</option>
                                                <option value="provisional">Provisional</option>
                                            </select>
                                        </div>
                                    )}

                                    {locations.length > 0 && (
                                        <div className="field">
                                            <label>Storage location</label>
                                            <select
                                                value={line.storage_location_id}
                                                onChange={(e) =>
                                                    updateLine(index, { storage_location_id: e.target.value })
                                                }
                                            >
                                                <option value="">Use product default</option>
                                                {locations.map((loc) => (
                                                    <option key={loc.id} value={loc.id}>
                                                        {loc.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}
                                </div>
                            </div>
                        );
                    })}

                    <div className="inline-actions" style={{ justifyContent: "space-between", marginTop: 12 }}>
                        <button
                            type="button"
                            className="btn"
                            onClick={() => setLines((prev) => [...prev, createEmptyLine()])}
                        >
                            + Add Another Line
                        </button>
                        <button type="submit" className="btn btn-primary" disabled={submitting}>
                            {submitting
                                ? "Submitting..."
                                : header.confirm
                                    ? "Confirm Receipt & Create Batches"
                                    : "Save Draft Receipt"}
                        </button>
                    </div>
                </form>
            </div>

            <div className="panel">
                <div className="panel-header">
                    <h2 className="panel-title">Goods Receipts History</h2>
                </div>

                {loading ? (
                    <LoadingState message="Loading receipts..." />
                ) : receipts.length === 0 ? (
                    <EmptyState
                        title="No goods receipts yet"
                        description="Submit your first delivery above to create stock batches."
                    />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>Received date</th>
                                    <th>Supplier / Invoice</th>
                                    <th>Status</th>
                                    <th className="text-right">Lines</th>
                                    <th className="text-right">Total base qty</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {receipts.map((r) => (
                                    <tr key={r.id}>
                                        <td className="num">{formatBusinessDate(r.received_date)}</td>
                                        <td>
                                            <div>
                                                <strong>{r.supplier_name || "No supplier"}</strong>
                                            </div>
                                            <div className="subtext">{r.invoice_number || "No invoice #"}</div>
                                        </td>
                                        <td>
                                            <StatusBadge status={r.status} />
                                        </td>
                                        <td className="text-right num">{r.line_count}</td>
                                        <td className="text-right num">{r.total_base_quantity}</td>
                                        <td>
                                            <div className="inline-actions">
                                                <button
                                                    type="button"
                                                    className="btn btn-sm"
                                                    onClick={() => handleViewReceipt(r.id)}
                                                >
                                                    Details
                                                </button>
                                                {r.status === "draft" && (
                                                    <>
                                                        <button
                                                            type="button"
                                                            className="btn btn-sm btn-primary"
                                                            onClick={() => handleConfirmDraft(r.id)}
                                                        >
                                                            Confirm
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="btn btn-sm btn-danger"
                                                            onClick={() => handleCancelDraft(r.id)}
                                                        >
                                                            Cancel
                                                        </button>
                                                    </>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            <QuickAddProductModal
                isOpen={quickAddLineIndex !== null}
                onClose={() => setQuickAddLineIndex(null)}
                onCreated={handleQuickAddCreated}
                locations={locations}
            />

            {selectedReceipt && (
                <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Receipt details">
                    <div className="modal-card">
                        <div className="modal-header">
                            <h3>Goods Receipt Details</h3>
                            <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => setSelectedReceipt(null)}
                            >
                                Close
                            </button>
                        </div>

                        <div style={{ marginBottom: 14 }}>
                            <div>
                                <strong>Date:</strong>{" "}
                                {formatBusinessDate(selectedReceipt.receipt.received_date)} ·{" "}
                                <StatusBadge status={selectedReceipt.receipt.status} />
                            </div>
                            <div className="subtext" style={{ marginTop: 4 }}>
                                Supplier: {selectedReceipt.receipt.supplier_name || "—"} · Invoice:{" "}
                                {selectedReceipt.receipt.invoice_number || "—"}
                            </div>
                        </div>

                        <div className="table-wrap">
                            <table>
                                <thead>
                                    <tr>
                                        <th>#</th>
                                        <th>Product</th>
                                        <th className="text-right">Input</th>
                                        <th className="text-right">Base qty</th>
                                        <th>Expiry</th>
                                        <th className="text-right">Unit cost</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {selectedReceipt.items.map((it) => (
                                        <tr key={it.id}>
                                            <td className="num">{it.line_number}</td>
                                            <td>
                                                <div>
                                                    <strong>{it.product_name}</strong>
                                                </div>
                                                <div className="subtext">{it.batch_code || "No batch code"}</div>
                                            </td>
                                            <td className="text-right num">
                                                {formatQuantity(it.input_quantity, it.input_unit_code)}
                                            </td>
                                            <td className="text-right num">
                                                {formatQuantity(it.base_quantity, it.base_unit_code)}
                                            </td>
                                            <td className="num">{formatBatchExpiry(it)}</td>
                                            <td className="text-right num">
                                                {formatCurrency(it.cost_per_base_unit)}
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
