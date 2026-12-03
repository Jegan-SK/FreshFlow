import { useState } from "react";
import { api } from "../api/client";
import { FeedbackBanner } from "./FeedbackBanner";

export function QuickAddProductModal({ isOpen, onClose, onCreated, locations = [] }) {
    const [form, setForm] = useState({
        name: "",
        category: "",
        base_unit_code: "kg",
        tracks_expiry: true,
        default_shelf_life_days: "",
        expiry_warning_days: "",
        default_storage_location_id: ""
    });
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");

    if (!isOpen) return null;

    async function handleSubmit(e) {
        e.preventDefault();
        setError("");
        setSaving(true);
        try {
            const payload = {
                name: form.name,
                category: form.category.trim() ? form.category.trim() : null,
                base_unit_code: form.base_unit_code,
                tracks_expiry: form.tracks_expiry,
                default_shelf_life_days: form.default_shelf_life_days === "" ? null : Number(form.default_shelf_life_days),
                expiry_warning_days: form.expiry_warning_days === "" ? null : Number(form.expiry_warning_days),
                default_storage_location_id: form.default_storage_location_id || null
            };
            const res = await api.createProduct(payload);
            setForm({
                name: "",
                category: "",
                base_unit_code: "kg",
                tracks_expiry: true,
                default_shelf_life_days: "",
                expiry_warning_days: "",
                default_storage_location_id: ""
            });
            onCreated(res.product);
        } catch (err) {
            setError(err.message);
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Quick add product">
            <div className="modal-card">
                <div className="modal-header">
                    <h3>Quick-Add Product</h3>
                    <button type="button" className="btn btn-sm" onClick={onClose}>
                        Close
                    </button>
                </div>

                <FeedbackBanner type="error" message={error} onDismiss={() => setError("")} />

                <form onSubmit={handleSubmit}>
                    <div className="form-grid">
                        <div className="field">
                            <label htmlFor="qa-name">Product name *</label>
                            <input
                                id="qa-name"
                                required
                                value={form.name}
                                onChange={(e) => setForm({ ...form, name: e.target.value })}
                                placeholder="e.g. Fresh Milk"
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="qa-category">Category</label>
                            <input
                                id="qa-category"
                                value={form.category}
                                onChange={(e) => setForm({ ...form, category: e.target.value })}
                                placeholder="Uncategorized"
                            />
                        </div>
                        <div className="field">
                            <label htmlFor="qa-unit">Base unit *</label>
                            <select
                                id="qa-unit"
                                value={form.base_unit_code}
                                onChange={(e) => setForm({ ...form, base_unit_code: e.target.value })}
                            >
                                <option value="kg">kg (Kilogram)</option>
                                <option value="litre">litre (Litre)</option>
                                <option value="piece">piece (Piece)</option>
                            </select>
                        </div>
                        <div className="field">
                            <label htmlFor="qa-expiry">Tracks expiry *</label>
                            <select
                                id="qa-expiry"
                                value={form.tracks_expiry ? "true" : "false"}
                                onChange={(e) => setForm({ ...form, tracks_expiry: e.target.value === "true" })}
                            >
                                <option value="true">Yes (FEFO)</option>
                                <option value="false">No (FIFO)</option>
                            </select>
                        </div>
                        {form.tracks_expiry && (
                            <>
                                <div className="field">
                                    <label htmlFor="qa-shelf">Default shelf life (days)</label>
                                    <input
                                        id="qa-shelf"
                                        type="number"
                                        min="0"
                                        value={form.default_shelf_life_days}
                                        onChange={(e) => setForm({ ...form, default_shelf_life_days: e.target.value })}
                                    />
                                </div>
                                <div className="field">
                                    <label htmlFor="qa-warn">Warning window (days)</label>
                                    <input
                                        id="qa-warn"
                                        type="number"
                                        min="0"
                                        max="365"
                                        value={form.expiry_warning_days}
                                        onChange={(e) => setForm({ ...form, expiry_warning_days: e.target.value })}
                                    />
                                </div>
                            </>
                        )}
                        {locations.length > 0 && (
                            <div className="field">
                                <label htmlFor="qa-loc">Default location</label>
                                <select
                                    id="qa-loc"
                                    value={form.default_storage_location_id}
                                    onChange={(e) => setForm({ ...form, default_storage_location_id: e.target.value })}
                                >
                                    <option value="">None</option>
                                    {locations.map((loc) => (
                                        <option key={loc.id} value={loc.id}>
                                            {loc.name}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}
                    </div>

                    <div className="inline-actions" style={{ marginTop: 16, justifyContent: "flex-end" }}>
                        <button type="button" className="btn" onClick={onClose}>
                            Cancel
                        </button>
                        <button type="submit" className="btn btn-primary" disabled={saving}>
                            {saving ? "Saving..." : "Create Product"}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
