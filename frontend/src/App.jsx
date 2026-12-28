import { useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import {
    api,
    clearDemoToken,
    getDemoToken,
    setUnauthorizedHandler
} from "./api/client";
import { Layout } from "./components/Layout";
import { DemoLoginPage } from "./pages/DemoLoginPage";
import { DashboardPage } from "./pages/DashboardPage";
import { ProductsPage } from "./pages/ProductsPage";
import { ReceiveStockPage } from "./pages/ReceiveStockPage";
import { InventoryPage } from "./pages/InventoryPage";
import { RecordUsagePage } from "./pages/RecordUsagePage";
import { RecordWastePage } from "./pages/RecordWastePage";
import { ReportsPage } from "./pages/ReportsPage";

export default function App() {
    const [authState, setAuthState] = useState("checking");
    const [authNotice, setAuthNotice] = useState("");

    useEffect(() => {
        setUnauthorizedHandler((message) => {
            setAuthNotice(message || "Demo session expired. Please sign in again.");
            setAuthState("login");
        });
        return () => {
            setUnauthorizedHandler(null);
        };
    }, []);

    useEffect(() => {
        let active = true;

        async function bootstrapAuth() {
            try {
                const health = await api.getHealth();
                if (!active) return;

                if (!health?.authRequired) {
                    setAuthState("open");
                    return;
                }

                const token = getDemoToken();
                if (!token) {
                    setAuthState("login");
                    return;
                }

                await api.verifyDemoSession();
                if (active) {
                    setAuthState("authenticated");
                }
            } catch (err) {
                if (!active) return;
                if (err?.status === 401) {
                    clearDemoToken();
                    setAuthNotice(err.message || "Demo session expired. Please sign in again.");
                } else {
                    setAuthNotice("");
                }
                setAuthState("login");
            }
        }

        bootstrapAuth();
        return () => {
            active = false;
        };
    }, []);

    function handleAuthenticated() {
        setAuthNotice("");
        setAuthState("authenticated");
    }

    function handleLogout() {
        clearDemoToken();
        setAuthNotice("");
        setAuthState("login");
    }

    if (authState === "checking") {
        return (
            <div className="login-shell">
                <div className="login-card">
                    <div className="login-brand">
                        <div className="brand-mark">FF</div>
                        <div>
                            <div className="brand-title">FreshFlow</div>
                            <div className="brand-subtitle">Checking access...</div>
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    if (authState === "login") {
        return <DemoLoginPage notice={authNotice} onAuthenticated={handleAuthenticated} />;
    }

    return (
        <BrowserRouter>
            <Routes>
                <Route
                    element={
                        <Layout
                            showLogout={authState === "authenticated"}
                            onLogout={handleLogout}
                        />
                    }
                >
                    <Route path="/" element={<DashboardPage />} />
                    <Route path="/products" element={<ProductsPage />} />
                    <Route path="/receive" element={<ReceiveStockPage />} />
                    <Route path="/inventory" element={<InventoryPage />} />
                    <Route path="/usage" element={<RecordUsagePage />} />
                    <Route path="/waste" element={<RecordWastePage />} />
                    <Route path="/reports" element={<ReportsPage />} />
                    <Route path="*" element={<Navigate to="/" replace />} />
                </Route>
            </Routes>
        </BrowserRouter>
    );
}
