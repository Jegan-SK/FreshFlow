import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { Layout } from "./components/Layout";
import { DashboardPage } from "./pages/DashboardPage";
import { ProductsPage } from "./pages/ProductsPage";
import { ReceiveStockPage } from "./pages/ReceiveStockPage";
import { InventoryPage } from "./pages/InventoryPage";
import { RecordUsagePage } from "./pages/RecordUsagePage";
import { RecordWastePage } from "./pages/RecordWastePage";
import { ReportsPage } from "./pages/ReportsPage";

export default function App() {
    return (
        <BrowserRouter>
            <Routes>
                <Route element={<Layout />}>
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
