"use client";
import { useState } from "react";

type Change = { reference:string; changes:{
  images:Array<{url:string;proof:string}>; documents:Array<{url:string;proof:string}>;
  features:Array<{label:string;value:string}>;
  text:null | {currentName:string;proposedName:string;currentDescription:string;proposedDescription:string};
} };
type Preview = { preview:string; canApply:boolean; changes:Change[] };

export default function StockmanDraftEnrichmentCard() {
  const [draftText,setDraftText]=useState("");
  const [manifest,setManifest]=useState<unknown>(null);
  const [plan,setPlan]=useState<Preview|null>(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [audit,setAudit]=useState("");
  const [history,setHistory]=useState<Array<{id:string; date:string; restored:boolean}>>([]);
  async function loadHistory() {
    const response=await fetch("/api/admin/suppliers/stockman/draft-enrichment",{cache:"no-store"});
    if(!response.ok)throw Error("Journal indisponible.");
    setHistory((await response.json()).history);
  }
  function replaceText(text:string) {
    setDraftText(text);setManifest(null);setPlan(null);setMessage("");
  }
  async function run(action:"preview"|"apply"|"rollback") {
    if(action==="apply"&&!window.confirm("Appliquer les modifications affichées aux seuls brouillons sélectionnés ?"))return;
    if(action==="rollback"&&!window.confirm("Restaurer uniquement les variantes inchangées de ce journal ?"))return;
    setBusy(true);
    setMessage("");
    try {
      let input=manifest;
      if(action==="preview"){
        if(draftText.length>3_000_000)throw Error("Le lot dépasse la taille autorisée.");
        try {input=JSON.parse(draftText.replace(/^\uFEFF/,""));}
        catch {throw Error("Le contenu sélectionné ou collé n’est pas un manifeste valide.");}
      }
      const response=await fetch("/api/admin/suppliers/stockman/draft-enrichment",{
        method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(action==="preview"?{action,manifest:input}:action==="rollback"?{action,auditId:audit.trim(),confirmed:true}:{action,manifest,preview:plan?.preview,confirmed:true}),
      });
      const data=await response.json();
      if(!response.ok)throw Error(data.message);
      if(action==="preview"){setManifest(input);setPlan(data);}
      else {setPlan(null);setMessage(`${action==="rollback"?"Variantes restaurées":"Variantes enrichies"} ${data.changed} · journal ${data.auditId??"aucune modification"}`);
        if(action==="apply"&&data.auditId)setAudit(data.auditId);
        void loadHistory().catch(()=>{});}
    } catch(error) {setMessage(error instanceof Error?error.message:"Opération indisponible.");}
    finally {setBusy(false);}
  }
  return <section className="rounded-2xl border bg-white p-6">
    <h2 className="text-lg font-bold">Enrichir des brouillons STOCKMAN</h2>
    <label className="my-3 block">Données et preuves des modifications
      <input className="block" type="file" accept=".json,application/json" disabled={busy} onChange={async event=>{
        const file=event.target.files?.[0];event.target.value="";
        if(!file)return;
        try {if(file.size>3_000_000)throw Error();replaceText(await file.text());}
        catch {setMessage("Fichier non valide.");}
      }} />
    </label>
    <label className="my-3 block">Ou coller le contenu du manifeste
      <textarea className="mt-1 block w-full rounded border p-2" rows={4} value={draftText} disabled={busy}
        onChange={event=>replaceText(event.target.value)} />
    </label>
    <button className="rounded border px-3 py-2" disabled={!draftText.trim()||busy} onClick={()=>void run("preview")}>Prévisualiser</button>
    {plan&&<div className="mt-3 space-y-2">
      <p>{plan.changes.length} variantes à enrichir</p>
      {plan.changes.map(({reference,changes})=><details key={reference}><summary>{reference}</summary>
        {changes.text&&<dl><dt className="font-semibold">Texte actuel</dt><dd>{changes.text.currentName} · {changes.text.currentDescription}</dd>
          <dt className="font-semibold">Texte proposé</dt><dd>{changes.text.proposedName} · {changes.text.proposedDescription}</dd></dl>}
        <ul className="list-disc pl-5">{changes.features.map(f=><li key={f.label}>{f.label} · {f.value}</li>)}
          {[...changes.images,...changes.documents].map(item=><li key={item.url}><a className="underline" href={item.url} target="_blank" rel="noreferrer">{item.proof}</a></li>)}</ul>
      </details>)}
      <button className="rounded border px-3 py-2" disabled={!plan.canApply||busy||!plan.changes.length} onClick={()=>void run("apply")}>Valider les modifications</button>
    </div>}
    <details className="mt-4"><summary>Restaurer un enrichissement</summary>
      <button className="my-2 rounded border px-3 py-2" disabled={busy} onClick={()=>void loadHistory().catch(error=>setMessage(error.message))}>Afficher le journal des enrichissements</button>
      <label className="block">Opération à restaurer
        <select className="ml-2 rounded border px-2 py-1" value={audit} onChange={event=>setAudit(event.target.value)}>
          <option value="">Choisir une opération</option>
          {audit&&!history.some(row=>row.id===audit)&&<option value={audit}>Dernière opération · {audit.slice(0,8)}</option>}
          {history.map(row=><option key={row.id} value={row.id} disabled={row.restored}>{new Date(row.date).toLocaleString("fr-FR")}{row.restored?" · restaurée":""} · {row.id.slice(0,8)}</option>)}
        </select>
      </label>
      <button className="mt-2 rounded border px-3 py-2" disabled={busy||audit.trim().length<10} onClick={()=>void run("rollback")}>Restaurer les brouillons inchangés</button>
    </details>
    {message&&<p role="status">{message}</p>}
  </section>;
}
