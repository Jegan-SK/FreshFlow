const API_BASE = (import.meta.env.VITE_API_BASE_URL || "").replace(/\/+$/, "");
const DEMO_TOKEN_STORAGE_KEY = "freshflow_demo_token";

let unauthorizedHandler = null;

export function getDemoToken() {
    try {
        return window.sessionStorage.getItem(DEMO_TOKEN_STORAGE_KEY) || "";
    } catch {
        return "";
    }
}

export function setDemoToken(token) {
    try {
        if (token) {
            window.sessionStorage.setItem(DEMO_TOKEN_STORAGE_KEY, token);
        } else {
            window.sessionStorage.removeItem(DEMO_TOKEN_STORAGE_KEY);
        }
    } catch {
        // Ignore sessionStorage restrictions.
    }
}

export function clearDemoToken() {
    setDemoToken("");
}

export function setUnauthorizedHandler(handler) {
    unauthorizedHandler = typeof handler === "function" ? handler : null;
}

export class ApiError extends Error {
    constructor(status, message, details = null) {
        super(message);
        this.name = "ApiError";
        this.status = status;
        this.details = details;
    }
}

async function request(method, path, body = null, { skipAuth = false } = {}) {
    const options = {
        method,
        headers: {}
    };

    if (!skipAuth) {
        const token = getDemoToken();
        if (token) {
            options.headers["Authorization"] = `Bearer ${token}`;
        }
    }

    if (body !== null) {
        options.headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(body);
    }

    let response;
    try {
        response = await fetch(`${API_BASE}${path}`, options);
    } catch {
        throw new ApiError(0, "Unable to reach the FreshFlow API server. Please check that the server is running and try again.");
    }

    let payload = null;
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
        payload = await response.json();
    } else {
        const text = await response.text();
        payload = text ? { message: text } : null;
    }

    if (!response.ok) {
        const message = payload?.message || `Request failed with status ${response.status}.`;
        if (response.status === 401 && !skipAuth) {
            clearDemoToken();
            if (unauthorizedHandler) {
                unauthorizedHandler(message);
            }
        }
        throw new ApiError(response.status, message, payload?.details || null);
    }

    return payload;
}

function buildQuery(params = {}) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null && value !== "") {
            search.set(key, String(value));
        }
    }
    const qs = search.toString();
    return qs ? `?${qs}` : "";
}

export const api = {
    getHealth: () => request("GET", "/health", null, { skipAuth: true }),
    getDbStatus: () => request("GET", "/db-test", null, { skipAuth: true }),

    // Shared-demo access gate
    loginDemo: (passcode) => request("POST", "/api/auth/login", { passcode }, { skipAuth: true }),
    verifyDemoSession: () => request("GET", "/api/auth/session"),

    // Reference
    getUnits: () => request("GET", "/api/units"),
    getLocations: (includeInactive = false) =>
        request("GET", `/api/locations${buildQuery({ include_inactive: includeInactive ? "true" : undefined })}`),
    createLocation: (name) => request("POST", "/api/locations", { name }),

    // Products
    getProducts: (params = {}) => request("GET", `/api/products${buildQuery(params)}`),
    getProduct: (id) => request("GET", `/api/products/${id}`),
    createProduct: (data) => request("POST", "/api/products", data),
    updateProduct: (id, data) => request("PATCH", `/api/products/${id}`, data),
    getProductConversions: (id, includeInactive = false) =>
        request("GET", `/api/products/${id}/conversions${buildQuery({ include_inactive: includeInactive ? "true" : undefined })}`),
    createProductConversion: (id, data) => request("POST", `/api/products/${id}/conversions`, data),

    // Receipts
    getReceipts: (params = {}) => request("GET", `/api/receipts${buildQuery(params)}`),
    getReceipt: (id) => request("GET", `/api/receipts/${id}`),
    createReceipt: (data) => request("POST", "/api/receipts", data),
    confirmReceipt: (id) => request("POST", `/api/receipts/${id}/confirm`),
    cancelReceipt: (id) => request("POST", `/api/receipts/${id}/cancel`),

    // Usage
    previewUsage: (data) => request("POST", "/api/usage/preview", data),
    recordUsage: (data) => request("POST", "/api/usage", data),

    // Waste
    previewWaste: (data) => request("POST", "/api/waste/preview", data),
    recordWaste: (data) => request("POST", "/api/waste", data),

    // Inventory & Reports
    getInventorySummary: (params = {}) => request("GET", `/api/inventory${buildQuery(params)}`),
    getInventoryBatches: (params = {}) => request("GET", `/api/inventory/batches${buildQuery(params)}`),
    getExpiringBatches: (params = {}) => request("GET", `/api/inventory/expiring${buildQuery(params)}`),
    getMovements: (params = {}) => request("GET", `/api/inventory/movements${buildQuery(params)}`),
    getWasteSummary: (params = {}) => request("GET", `/api/inventory/waste-summary${buildQuery(params)}`),
    getReconciliation: () => request("GET", "/api/inventory/reconciliation")
};
