import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { StatusBadge } from "../components/StatusBadge";
import { FeedbackBanner } from "../components/FeedbackBanner";
import { EmptyState, LoadingState } from "../components/StateBoxes";
import { formatQuantity } from "../utils/format";

const EMPTY_FORM = {
    name: "",
    category: "",
    description: "",
    sku: "",
    barcode: "",
    base_unit_code: "kg",
    tracks_expiry: true,
    default_shelf_life_days: "",
    expiry_warning_days: "",
    default_storage_location_id: "",
    status: "active"
};

export function ProductsPage() {
    const [products, setProducts] = useState([]);
    const [inventoryByProduct, setInventoryByProduct] = useState({});
    const [units, setUnits] = useState([]);
    const [locations, setLocations] = useState([]);
    const [search, setSearch] = useState("");
    const [statusFilter, setStatusFilter] = useState("");
    const [loading, setLoading] = useState(true);
    const [banner, setBanner] = useState({ type: "", message: "" });

    // Create/Edit modal state
    const [editingId, setEditingId] = useState(null);
    const [showForm, setShowForm] = useState(false);
    const [form, setForm] = useState(EMPTY_FORM);
    const [saving, setSaving] = useState(false);

    // Conversions modal state
    const [convProduct, setConvProduct] = useState(null);
    const [conversions, setConversions] = useState([]);
    const [convForm, setConvForm] = useState({ input_unit_code: "crate", conversion_factor: "" });
    const [convSaving, setConvSaving] = useState(false);

    // Quick location creation
    const [newLocationName, setNewLocationName] = useState("");

    const loadData = useCallback(async () => {
        setLoading(true);
        try {
            const [prodList, invList, unitList, locList] = await Promise.all([
                api.getProducts({
                    status: statusFilter || undefined,
                    search: search.trim() || undefined
                }),
                api.getInventorySummary(),
                api.getUnits(),
                api.getLocations()
            ]);
            setProducts(prodList);
            const map = {};
            for (const row of invList) {
                map[row.product_id] = row;
            }
            setInventoryByProduct(map);
            setUnits(unitList);
            setLocations(locList);
        } catch (err) {
            setBanner({ type: "error", message: err.message });
        } finally {
            setLoading(false);
        }
    }, [search, statusFilter]);

    useEffect(() => {
        loadData();
    }, [loadData]);

    function openCreateModal() {
        setEditingId(null);
        setForm(EMPTY_FORM);
        setShowForm(true);
    }

    function openEditModal(p) {
        setEditingId(p.id);
        setForm({
            name: p.name || "",
            category: p.category || "",
            description: p.description || "",
            sku: p.sku || "",
            barcode: p.barcode || "",
            base_unit_code: p.base_unit_code,
            tracks_expiry: Boolean(p.tracks_expiry),
            default_shelf_life_days: p.default_shelf_life_days ?? "",
            expiry_warning_days: p.expiry_warning_days ?? "",
            default_storage_location_id: p.default_storage_location_id || "",
            status: p.status || "active"
        });
        setShowForm(true);
    }

    async function handleSaveProduct(e) {
        e.preventDefault();
        setSaving(true);
        setBanner({ type: "", message: "" });
        try {
            const payload = {
                name: form.name,
                category: form.category.trim() ? form.category.trim() : null,
                description: form.description.trim() ? form.description.trim() : null,
                sku: form.sku.trim() ? form.sku.trim() : null,
                barcode: form.barcode.trim() ? form.barcode.trim() : null,
                base_unit_code: form.base_unit_code,
                tracks_expiry: form.tracks_expiry,
                default_shelf_life_days:
                    form.default_shelf_life_days === "" ? null : Number(form.default_shelf_life_days),
                expiry_warning_days:
                    form.expiry_warning_days === "" ? null : Number(form.expiry_warning_days),
                default_storage_location_id: form.default_storage_location_id || null
            };

            if (editingId) {
                payload.status = form.status;
                const res = await api.updateProduct(editingId, payload);
                setBanner({ type: "success", message: res.message });
            } else {
                const res = await api.createProduct(payload);
                setBanner({ type: "success", message: res.message });
            }
            setShowForm(false);
            await loadData();
        } catch (err) {
            setBanner({ type: "error", message: err.message });
        } finally {
            setSaving(false);
        }
    }

    async function openConversionsModal(product) {
        setConvProduct(product);
        setConvForm({ input_unit_code: "crate", conversion_factor: "" });
        try {
            const list = await api.getProductConversions(product.id, true);
            setConversions(list);
        } catch (err) {
            setBanner({ type: "error", message: err.message });
        }
    }

    async function handleSaveConversion(e) {
        e.preventDefault();
        if (!convProduct) return;
        setConvSaving(true);
        try {
            const res = await api.createProductConversion(convProduct.id, {
                input_unit_code: convForm.input_unit_code,
                conversion_factor: convForm.conversion_factor
            });
            setBanner({ type: "success", message: res.message });
            const list = await api.getProductConversions(convProduct.id, true);
            setConversions(list);
            setConvForm({ ...convForm, conversion_factor: "" });
        } catch (err) {
            setBanner({ type: "error", message: err.message });
        } finally {
            setConvSaving(false);
        }
    }

    async function handleCreateLocation(e) {
        e.preventDefault();
        if (!newLocationName.trim()) return;
        try {
            const res = await api.createLocation(newLocationName);
            setNewLocationName("");
            setBanner({ type: "success", message: res.message });
            await loadData();
        } catch (err) {
            setBanner({ type: "error", message: err.message });
        }
    }

    return (
        <div>
            <div className="page-header">
                <div>
                    <h1 className="page-title">Products</h1>
                    <p className="page-subtitle">
                        Manage catalog items, expiry settings, storage locations, and packaging unit conversions.
                    </p>
                </div>
                <div className="header-actions">
                    <button type="button" className="btn btn-primary" onClick={openCreateModal}>
                        + Add Product
                    </button>
                </div>
            </div>

            <FeedbackBanner
                type={banner.type || "info"}
                message={banner.message}
                onDismiss={() => setBanner({ type: "", message: "" })}
            />

            <div className="panel">
                <div className="toolbar">
                    <input
                        type="search"
                        placeholder="Search by name, category, SKU, barcode..."
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        style={{ minWidth: 260, flex: 1 }}
                    />
                    <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                        <option value="">All statuses</option>
                        <option value="active">Active</option>
                        <option value="discontinued">Discontinued</option>
                        <option value="archived">Archived</option>
                    </select>
                </div>

                {loading ? (
                    <LoadingState message="Loading product catalog..." />
                ) : products.length === 0 ? (
                    <EmptyState
                        title="No matching products"
                        description="Create a product or adjust your search filters."
                    />
                ) : (
                    <div className="table-wrap">
                        <table>
                            <thead>
                                <tr>
                                    <th>Product</th>
                                    <th>Base unit</th>
                                    <th>Expiry tracking</th>
                                    <th className="text-right">On hand</th>
                                    <th>Status</th>
                                    <th>Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {products.map((p) => {
                                    const inv = inventoryByProduct[p.id];
                                    return (
                                        <tr key={p.id}>
                                            <td>
                                                <div>
                                                    <strong>{p.name}</strong>
                                                </div>
                                                <div className="subtext">
                                                    {p.category}
                                                    {p.sku ? ` · SKU: ${p.sku}` : ""}
                                                    {p.barcode ? ` · Barcode: ${p.barcode}` : ""}
                                                </div>
                                            </td>
                                            <td>{p.base_unit_code}</td>
                                            <td>
                                                {p.tracks_expiry ? (
                                                    <div>
                                                        <span>FEFO tracked</span>
                                                        <div className="subtext">
                                                            {p.default_shelf_life_days !== null
                                                                ? `Shelf life: ${p.default_shelf_life_days}d`
                                                                : "No default shelf life"}
                                                            {p.expiry_warning_days !== null
                                                                ? ` · Warn: ${p.expiry_warning_days}d`
                                                                : ""}
                                                        </div>
                                                    </div>
                                                ) : (
                                                    <span className="subtext">Not tracked (FIFO)</span>
                                                )}
                                            </td>
                                            <td className="text-right num">
                                                {inv ? formatQuantity(inv.on_hand_quantity, p.base_unit_code) : "0"}
                                            </td>
                                            <td>
                                                <StatusBadge status={p.status} />
                                            </td>
                                            <td>
                                                <div className="inline-actions">
                                                    <button
                                                        type="button"
                                                        className="btn btn-sm"
                                                        onClick={() => openEditModal(p)}
                                                    >
                                                        Edit
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn btn-sm"
                                                        onClick={() => openConversionsModal(p)}
                                                    >
                                                        Units
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            <div className="panel">
                <div className="panel-header">
                    <div>
                        <h2 className="panel-title">Storage Locations</h2>
                        <div className="subtext">Optional default locations for products and received batches.</div>
                    </div>
                </div>
                <form onSubmit={handleCreateLocation} className="toolbar" style={{ marginBottom: 10 }}>
                    <input
                        type="text"
                        placeholder="New location name (e.g. Walk-in Chiller)"
                        value={newLocationName}
                        onChange={(e) => setNewLocationName(e.target.value)}
                        style={{ minWidth: 240 }}
                    />
                    <button type="submit" className="btn btn-sm">
                        + Add Location
                    </button>
                </form>
                {locations.length === 0 ? (
                    <div className="subtext">No storage locations configured yet.</div>
                ) : (
                    <div className="inline-actions">
                        {locations.map((loc) => (
                            <span key={loc.id} className="badge badge-normal">
                                {loc.name}
                            </span>
                        ))}
                    </div>
                )}
            </div>

            {showForm && (
                <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Product form">
                    <div className="modal-card">
                        <div className="modal-header">
                            <h3>{editingId ? "Edit Product" : "Add Product"}</h3>
                            <button type="button" className="btn btn-sm" onClick={() => setShowForm(false)}>
                                Close
                            </button>
                        </div>

                        <form onSubmit={handleSaveProduct}>
                            <div className="form-grid">
                                <div className="field">
                                    <label htmlFor="prod-name">Name *</label>
                                    <input
                                        id="prod-name"
                                        required
                                        value={form.name}
                                        onChange={(e) => setForm({ ...form, name: e.target.value })}
                                    />
                                </div>
                                <div className="field">
                                    <label htmlFor="prod-cat">Category</label>
                                    <input
                                        id="prod-cat"
                                        value={form.category}
                                        onChange={(e) => setForm({ ...form, category: e.target.value })}
                                        placeholder="Uncategorized"
                                    />
                                </div>
                                <div className="field">
                                    <label htmlFor="prod-unit">Base unit *</label>
                                    <select
                                        id="prod-unit"
                                        value={form.base_unit_code}
                                        onChange={(e) => setForm({ ...form, base_unit_code: e.target.value })}
                                    >
                                        <option value="kg">kg</option>
                                        <option value="litre">litre</option>
                                        <option value="piece">piece</option>
                                    </select>
                                    {editingId && (
                                        <span className="field-hint">
                                            Locked by the database once a batch exists.
                                        </span>
                                    )}
                                </div>
                                <div className="field">
                                    <label htmlFor="prod-expiry">Tracks expiry *</label>
                                    <select
                                        id="prod-expiry"
                                        value={form.tracks_expiry ? "true" : "false"}
                                        onChange={(e) =>
                                            setForm({ ...form, tracks_expiry: e.target.value === "true" })
                                        }
                                    >
                                        <option value="true">Yes (FEFO)</option>
                                        <option value="false">No (FIFO)</option>
                                    </select>
                                </div>
                                <div className="field">
                                    <label htmlFor="prod-sku">SKU</label>
                                    <input
                                        id="prod-sku"
                                        value={form.sku}
                                        onChange={(e) => setForm({ ...form, sku: e.target.value })}
                                    />
                                </div>
                                <div className="field">
                                    <label htmlFor="prod-barcode">Barcode</label>
                                    <input
                                        id="prod-barcode"
                                        value={form.barcode}
                                        onChange={(e) => setForm({ ...form, barcode: e.target.value })}
                                    />
                                </div>
                                <div className="field">
                                    <label htmlFor="prod-shelf">Default shelf life (days)</label>
                                    <input
                                        id="prod-shelf"
                                        type="number"
                                        min="0"
                                        value={form.default_shelf_life_days}
                                        onChange={(e) =>
                                            setForm({ ...form, default_shelf_life_days: e.target.value })
                                        }
                                    />
                                </div>
                                <div className="field">
                                    <label htmlFor="prod-warn">Expiry warning (days)</label>
                                    <input
                                        id="prod-warn"
                                        type="number"
                                        min="0"
                                        max="365"
                                        value={form.expiry_warning_days}
                                        onChange={(e) =>
                                            setForm({ ...form, expiry_warning_days: e.target.value })
                                        }
                                    />
                                </div>
                                <div className="field">
                                    <label htmlFor="prod-loc">Default location</label>
                                    <select
                                        id="prod-loc"
                                        value={form.default_storage_location_id}
                                        onChange={(e) =>
                                            setForm({ ...form, default_storage_location_id: e.target.value })
                                        }
                                    >
                                        <option value="">None</option>
                                        {locations.map((loc) => (
                                            <option key={loc.id} value={loc.id}>
                                                {loc.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                {editingId && (
                                    <div className="field">
                                        <label htmlFor="prod-status">Status</label>
                                        <select
                                            id="prod-status"
                                            value={form.status}
                                            onChange={(e) => setForm({ ...form, status: e.target.value })}
                                        >
                                            <option value="active">Active</option>
                                            <option value="discontinued">Discontinued</option>
                                            <option value="archived">Archived (requires 0 stock)</option>
                                        </select>
                                    </div>
                                )}
                                <div className="field" style={{ gridColumn: "1 / -1" }}>
                                    <label htmlFor="prod-desc">Description</label>
                                    <textarea
                                        id="prod-desc"
                                        rows="2"
                                        value={form.description}
                                        onChange={(e) => setForm({ ...form, description: e.target.value })}
                                    />
                                </div>
                            </div>

                            <div className="inline-actions" style={{ marginTop: 16, justifyContent: "flex-end" }}>
                                <button type="button" className="btn" onClick={() => setShowForm(false)}>
                                    Cancel
                                </button>
                                <button type="submit" className="btn btn-primary" disabled={saving}>
                                    {saving ? "Saving..." : editingId ? "Save Changes" : "Create Product"}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}

            {convProduct && (
                <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Unit conversions">
                    <div className="modal-card">
                        <div className="modal-header">
                            <h3>
                                Unit Conversions — {convProduct.name} ({convProduct.base_unit_code})
                            </h3>
                            <button type="button" className="btn btn-sm" onClick={() => setConvProduct(null)}>
                                Close
                            </button>
                        </div>

                        <p className="subtext" style={{ marginTop: 0 }}>
                            Define how many base units ({convProduct.base_unit_code}) equal 1 input unit. Saving a new
                            factor for an existing unit automatically keeps historical conversions inactive.
                        </p>

                        <form onSubmit={handleSaveConversion} className="form-grid" style={{ marginBottom: 16 }}>
                            <div className="field">
                                <label htmlFor="conv-unit">Input unit</label>
                                <select
                                    id="conv-unit"
                                    value={convForm.input_unit_code}
                                    onChange={(e) => setConvForm({ ...convForm, input_unit_code: e.target.value })}
                                >
                                    {units
                                        .filter((u) => u.code !== convProduct.base_unit_code)
                                        .map((u) => (
                                            <option key={u.code} value={u.code}>
                                                {u.code} ({u.display_name})
                                            </option>
                                        ))}
                                </select>
                            </div>
                            <div className="field">
                                <label htmlFor="conv-factor">
                                    1 unit = ? {convProduct.base_unit_code}
                                </label>
                                <input
                                    id="conv-factor"
                                    type="number"
                                    step="0.0001"
                                    min="0.0001"
                                    required
                                    placeholder="e.g. 12"
                                    value={convForm.conversion_factor}
                                    onChange={(e) =>
                                        setConvForm({ ...convForm, conversion_factor: e.target.value })
                                    }
                                />
                            </div>
                            <div className="field" style={{ justifyContent: "flex-end" }}>
                                <button type="submit" className="btn btn-primary" disabled={convSaving}>
                                    {convSaving ? "Saving..." : "Save Conversion"}
                                </button>
                            </div>
                        </form>

                        {conversions.length === 0 ? (
                            <EmptyState
                                title="No custom conversions"
                                description="Base unit and standard metric conversions (g/kg, ml/litre) are built in."
                            />
                        ) : (
                            <div className="table-wrap">
                                <table>
                                    <thead>
                                        <tr>
                                            <th>Input unit</th>
                                            <th className="text-right">Factor to {convProduct.base_unit_code}</th>
                                            <th>Status</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {conversions.map((c) => (
                                            <tr key={c.id}>
                                                <td>
                                                    {c.input_unit_code} ({c.input_unit_display_name})
                                                </td>
                                                <td className="text-right num">{c.conversion_factor}</td>
                                                <td>
                                                    <StatusBadge status={c.is_active ? "active" : "archived"} label={c.is_active ? "Active" : "Historical"} />
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
