import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { api } from "../api/client";

const NAV_ITEMS = [
    { to: "/", label: "Dashboard", end: true },
    { to: "/products", label: "Products" },
    { to: "/receive", label: "Receive Stock" },
    { to: "/inventory", label: "Inventory" },
    { to: "/usage", label: "Record Usage" },
    { to: "/waste", label: "Record Waste" },
    { to: "/reports", label: "Reports" }
];

export function Layout({ showLogout = false, onLogout = null }) {
    const [connectionStatus, setConnectionStatus] = useState("checking");

    useEffect(() => {
        let active = true;
        api.getHealth()
            .then((res) => {
                if (active) {
                    setConnectionStatus(res?.status === "ok" ? "ok" : "err");
                }
            })
            .catch(() => {
                if (active) {
                    setConnectionStatus("err");
                }
            });
        return () => {
            active = false;
        };
    }, []);

    return (
        <div className="app-shell">
            <aside className="sidebar">
                <div>
                    <div className="brand">
                        <div className="brand-mark">FF</div>
                        <div>
                            <div className="brand-title">FreshFlow</div>
                            <div className="brand-subtitle">FreshFlow Demo Store</div>
                        </div>
                    </div>
                    <nav className="nav-list" aria-label="Primary">
                        {NAV_ITEMS.map((item) => (
                            <NavLink
                                key={item.to}
                                to={item.to}
                                end={item.end}
                                className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}
                            >
                                <span>{item.label}</span>
                            </NavLink>
                        ))}
                    </nav>
                </div>

                <div className="sidebar-footer">
                    <div className="db-pill">
                        <span className={`db-dot ${connectionStatus}`} />
                        <span>
                            {connectionStatus === "ok"
                                ? "Connected"
                                : connectionStatus === "err"
                                    ? "Disconnected"
                                    : "Checking..."}
                        </span>
                    </div>
                    <div>Timezone: Asia/Kolkata (INR)</div>
                    <div>Review 1 · Ledger &amp; FEFO</div>
                    {showLogout && onLogout ? (
                        <button
                            type="button"
                            className="logout-btn"
                            onClick={onLogout}
                        >
                            Log Out
                        </button>
                    ) : null}
                </div>
            </aside>

            <main className="main-area">
                <Outlet />
            </main>
        </div>
    );
}
