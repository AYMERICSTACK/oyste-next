"use client";
import { useEffect, useState } from "react";

type Plan = { preview: string; canAuthorize: boolean; selection: Array<{ parent: string; references: string[] }>; expectedPrices: Record<string, number> };
const endpoint = "/api/admin/suppliers/stockman/admin-batch";
async function call<T>(input: unknown): Promise<T> {
  const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  const body = await response.json();
  if (!response.ok) throw Error(body.message ?? "Action indisponible.");
  return body;
}
export default function StockmanAdminBatchCard() {
  const [manifest, setManifest] = useState<unknown>(null);
  const [candidates, setCandidates] = useState<Array<{parent:string;name:string;references:string[];fresh:boolean}>>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [runs, setRuns] = useState<Array<{ id: string; date: string }>>([]);
  const [runId, setRunId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => { void fetch(endpoint, { cache: "no-store" }).then(async response => {
    if (response.ok) setRuns((await response.json()).runs);
  }).catch(() => {}); }, []);

  async function execute(action: "preview" | "authorize" | "step", selected?: unknown) {
    if (action === "authorize" && !window.confirm("Autoriser uniquement les familles affichées pour une création en brouillon ?")) return;
    setBusy(true);
    setMessage("");
    try {
      if (action === "preview") setPlan(await call<Plan>({ action, manifest: selected ?? manifest }));
      if (action === "authorize") {
        const run = await call<{ runId: string }>({ action, manifest, preview: plan?.preview, confirmed: true });
        setRunId(run.runId);
        setMessage("Lot autorisé. Les fiches sont créées en brouillon lors du traitement.");
      }
      if (action === "step") {
        let result: { done?: boolean; blocked?: string };
        do { result = await call({ action, runId }); } while (!result.done && !result.blocked);
        setMessage(result.done ? "Lot terminé." : `Famille bloquée ${result.blocked}. Consulter l’historique avant de reprendre.`);
      }
    } catch (error) { setMessage(error instanceof Error ? error.message : "Erreur de traitement."); }
    finally { setBusy(false); }
  }
  async function useEvidence(prepare=false) {
    setBusy(true);
    setMessage("");
    try {
      if(prepare) {
        const next=await call<{manifest:unknown}>({action:"prepare",parents:selected});
        setManifest(next.manifest);
        setPlan(await call<Plan>({action:"preview",manifest:next.manifest}));
      } else {
        setPlan(null);setManifest(null);setSelected([]);
        setCandidates((await call<{candidates:typeof candidates}>({action:"candidates"})).candidates);
      }
    } catch(error){setMessage(error instanceof Error?error.message:"Opération indisponible.");}
    finally{setBusy(false);}
  }
  return <section className="rounded-2xl border bg-white p-6">
    <h2 className="text-lg font-bold">Autoriser un lot STOCKMAN</h2>
    <button className="mt-3 rounded border px-3 py-2" disabled={busy} onClick={()=>void useEvidence()}>Afficher les familles qualifiées</button>
    {!!candidates.length&&<fieldset className="my-3 max-h-64 overflow-auto" disabled={busy}><legend>Familles complètes à sélectionner</legend>
      {candidates.map(item=><label className="block" key={item.parent}><input type="checkbox" checked={selected.includes(item.parent)}
        disabled={!item.fresh} onChange={event=>setSelected(list=>event.target.checked?[...list,item.parent]:list.filter(parent=>parent!==item.parent))}/>
        {" "}{item.parent} · {item.name} · {item.references.length} variantes{!item.fresh?" · achats à actualiser":""}
      </label>)}
      <button className="rounded border px-3 py-2" disabled={!selected.length} onClick={()=>void useEvidence(true)}>Simuler la sélection</button>
    </fieldset>}
    <label className="my-3 block">Manifeste qualifié du lot
      <input className="block" type="file" accept=".json,application/json" disabled={busy} onChange={async event => {
        const file = event.target.files?.[0]; setPlan(null); setManifest(null);
        if (!file) return;
        try { if (file.size>3_000_000) throw Error(); setManifest(JSON.parse(await file.text())); }
        catch { setMessage("Le fichier sélectionné est invalide."); }
      }} />
    </label>
    <button className="rounded border px-3 py-2" disabled={busy || !manifest} onClick={() => void execute("preview")}>Simuler le lot</button>
    {plan && <details open className="my-3"><summary>{plan.selection.length} familles · {Object.keys(plan.expectedPrices).length} références</summary>
      <ul>{plan.selection.map(group => <li key={group.parent}>{group.parent} · {group.references.join(", ")}</li>)}</ul>
      <button className="rounded border px-3 py-2" disabled={busy || !plan.canAuthorize} onClick={() => void execute("authorize")}>Autoriser les brouillons du lot</button>
    </details>}
    <div className="my-3 flex flex-wrap gap-3">
      {runs.length>0 && <label>Lot autorisé <select value={runId} onChange={event => setRunId(event.target.value)}>
        <option value="">Sélectionner un lot</option>{runs.map(run => <option key={run.id} value={run.id}>{new Date(run.date).toLocaleString("fr-FR")} · {run.id.slice(0,8)}</option>)}
      </select></label>}
      <button className="rounded border px-3 py-2" disabled={busy || !runId} onClick={() => void execute("step")}>Traiter / reprendre</button>
    </div>
    {message && <p role="status">{message}</p>}
  </section>;
}
