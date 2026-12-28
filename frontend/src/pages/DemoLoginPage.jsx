import { useState } from "react";
import { api, setDemoToken } from "../api/client";
import { FeedbackBanner } from "../components/FeedbackBanner";

export function DemoLoginPage({ notice = "", onAuthenticated }) {
    const [passcode, setPasscode] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [error, setError] = useState(notice);

    async function handleSubmit(event) {
        event.preventDefault();
        if (!passcode.trim()) {
            setError("Please enter the demo access passcode.");
            return;
        }

        setSubmitting(true);
        setError("");
        try {
            const res = await api.loginDemo(passcode.trim());
            if (res?.token) {
                setDemoToken(res.token);
            }
            setPasscode("");
            onAuthenticated();
        } catch (err) {
            setError(err?.message || "Unable to verify passcode.");
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <div className="login-shell">
            <div className="login-card">
                <div className="login-brand">
                    <div className="brand-mark">FF</div>
                    <div>
                        <div className="brand-title">FreshFlow</div>
                        <div className="brand-subtitle">FreshFlow Demo Store</div>
                    </div>
                </div>

                <h1 className="login-title">Demo Access</h1>
                <p className="login-subtitle">
                    Enter the shared demo passcode to access the FreshFlow inventory dashboard.
                </p>

                {error ? (
                    <FeedbackBanner type="error" message={error} onClose={() => setError("")} />
                ) : null}

                <form onSubmit={handleSubmit} className="login-form">
                    <div className="form-field">
                        <label htmlFor="demo-passcode">Demo access passcode</label>
                        <input
                            id="demo-passcode"
                            type="password"
                            autoComplete="current-password"
                            placeholder="Enter passcode"
                            value={passcode}
                            onChange={(e) => setPasscode(e.target.value)}
                            disabled={submitting}
                            autoFocus
                        />
                    </div>
                    <button
                        type="submit"
                        className="btn btn-primary login-submit"
                        disabled={submitting}
                    >
                        {submitting ? "Verifying..." : "Enter Demo"}
                    </button>
                </form>

                <p className="login-note">
                    Temporary shared-demo gate for controlled review access. Individual owner and
                    staff accounts are planned for the next milestone.
                </p>
            </div>
        </div>
    );
}
