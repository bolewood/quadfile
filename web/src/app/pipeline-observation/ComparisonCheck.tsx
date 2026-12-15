"use client";

import { useEffect, useState } from "react";

export function ComparisonCheck() {
  const [result, setResult] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  async function check() {
    setBusy(true);
    setResult("Checking the comparison…");
    const started = performance.now();
    try {
      const schools = ["brown", "university-of-notre-dame", "yale"];
      const response = await fetch("/api/browse/schools?" + new URLSearchParams({ schools: schools.join(",") }), {
        signal: AbortSignal.timeout(15_000),
      });
      const data = await response.json();
      if (!response.ok || data.missing.length || data.rows.length !== schools.length ||
        !schools.every(id => data.rows.some((row: { school_id: string }) => row.school_id === id))) {
        throw new Error();
      }
      setResult(`All three records arrived in ${Math.round(performance.now() - started).toLocaleString("en-US")} ms.`);
    } catch {
      setResult("The comparison check failed. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="cd-card" style={{ padding: 20, marginTop: 32 }}>
      <h2 className="serif" style={{ fontSize: 22 }}>Comparison performance</h2>
      <p style={{ margin: "8px 0 14px" }}>Time a request for Brown, Notre Dame and Yale from this browser. The result includes network time and may come from a cache.</p>
      <button type="button" className="cd-btn cd-btn--ghost" disabled={!ready || busy} onClick={check}>Check comparison</button>
      <span role="status" className="nums" style={{ display: "block", marginTop: result ? 12 : 0 }}>{result}</span>
    </section>
  );
}
