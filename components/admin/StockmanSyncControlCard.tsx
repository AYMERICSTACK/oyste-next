"use client";

import { useEffect, useState } from "react";

const endpoint = "/api/admin/suppliers/stockman/sync-control";
type Mode = "OFF" | "OBSERVE" | "APPLY";
const labels: Record<Mode, string> = { OFF: "Suspendue", OBSERVE: "Relevé seul", APPLY: "Relevé et application" };
type Status = {
  control: { mode: Mode; version: string | null };
  canChange: boolean; canObserve: boolean; canApply: boolean;
  job: null | { id: string; status: string; phase: string; pendingReconnection: boolean };
  logs: Array<{ id: string; createdAt: string; result?: string; entries: Array<{ reference?: string; outcome?: string; anomalies?: string[] }> }>;
};

async function getStatus(): Promise<Status> {
  const response = await fetch(endpoint, { cache: "no-store" });
  if (!response.ok) throw Error("Impossible de lire l’état de la synchronisation.");
  return response.json();
}

export default function StockmanSyncControlCard() {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => { void getStatus().then(setStatus).catch(error => setMessage(error.message)); }, []);

  async function change(mode?: Mode) {
    if (mode && (!status || !window.confirm(`Confirmer le réglage « ${labels[mode]} » ?`))) return;
    setBusy(true);
    setMessage("");
    try {
      if (mode && status) {
        const response = await fetch(endpoint, { method: "PUT", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode, version: status.control.version, confirmed: true }) });
        if (!response.ok) throw Error((await response.json()).message);
      }
      setStatus(await getStatus());
    } catch (error) { setMessage(error instanceof Error ? error.message : "Opération indisponible."); }
    finally { setBusy(false); }
  }

  return <section className="rounded-2xl border bg-white p-6">
    <h2 className="text-lg font-bold">Synchronisation automatique STOCKMAN</h2>
    <p>État {status ? labels[status.control.mode] : "en cours de lecture"}</p>
    <div className="my-4 flex flex-wrap gap-2">
      <button className="rounded border px-3 py-2" disabled={busy} onClick={() => void change()}>Actualiser l’état</button>
      {status?.canChange && (["OFF", "OBSERVE", "APPLY"] as const).map(mode =>
        <button key={mode} className="rounded border px-3 py-2 disabled:opacity-50" onClick={() => void change(mode)}
          disabled={busy || status.control.mode === mode || mode !== "OFF" && !status.canObserve || mode === "APPLY" && !status.canApply}>{labels[mode]}</button>)}
    </div>
    {status?.job && <p>Dernier relevé {status.job.status} · {status.job.phase}</p>}
    {status?.job?.pendingReconnection && <p role="alert">Session revendeur à renouveler. Le relevé reprendra au dernier point de contrôle.</p>}
    {message && <p role="status">{message}</p>}
    {status?.logs.length ? <details className="mt-4"><summary>Journal et anomalies des derniers lots</summary>
      {status.logs.map(log => <div key={log.id} className="my-3 border-t pt-2">
        <p>{new Date(log.createdAt).toLocaleString("fr-FR")} · {log.result}</p>
        <ul className="list-disc pl-5">{log.entries.map((entry,index) => <li key={index}>{entry.reference ?? "Lot"} · {entry.outcome} {entry.anomalies?.join(", ")}</li>)}</ul>
      </div>)}</details> : null}
  </section>;
}
