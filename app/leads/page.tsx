"use client";
import { ChangeEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, FileUp, Filter, Loader2, Search, ShieldCheck, Upload, X } from "lucide-react";
import { Button, Card } from "../../components/ui";
import { BusinessActions, type BusinessProfile } from "../../components/leads/business-actions";
import { createClient } from "../../lib/supabase/client";
import { parseBusinessDataset, parseCsvRows, remapBusinessDataset, suggestBusinessMapping, type ImportDataset } from "../../lib/crm/lead-import";
import { fetchWithRetry } from "../../lib/crm/fetch-with-retry";
import { settleBusinessSave } from "../../lib/crm/settle-business-save";

type Business = BusinessProfile;
const fields = ["company","branch","area","city","district","state","country","category","phone","website","notes"];
const pageSize = 25;

export default function LeadsPage() {
  const client = useMemo(() => createClient(), []);
  const fileRef = useRef<HTMLInputElement>(null);
  const sourceDataset = useRef<ImportDataset | null>(null);
  const requestId = useRef(0);
  const requestAbort = useRef<AbortController | null>(null);
  const reloadRef = useRef<() => Promise<boolean>>(async () => false);
  const [businesses,setBusinesses] = useState<Business[]>([]), [loading,setLoading] = useState(true), [error,setError] = useState(""), [notice,setNotice] = useState("");
  const [draftQuery,setDraftQuery] = useState(""), [query,setQuery] = useState(""), [city,setCity] = useState("all"), [category,setCategory] = useState("all"), [phoneFilter,setPhoneFilter] = useState("all"), [page,setPage] = useState(1), [selected,setSelected] = useState<string[]>([]);
  const [open,setOpen] = useState(false), [rawRows,setRawRows] = useState<string[][]>([]), [dataset,setDataset] = useState<ImportDataset|null>(null), [mapping,setMapping] = useState<Record<string,string>>({}), [importing,setImporting] = useState(false), [progress,setProgress] = useState(0), [lastImport,setLastImport] = useState<string|null>(null), [fileName,setFileName] = useState("browser import");
  const [mappingError,setMappingError] = useState("");
  const [total,setTotal] = useState(0), [cities,setCities] = useState<string[]>([]), [categories,setCategories] = useState<string[]>([]);
  const [refreshError,setRefreshError] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => { setQuery(draftQuery); setPage(1); }, 300);
    return () => window.clearTimeout(timer);
  }, [draftQuery]);
  const load = useCallback(async (): Promise<boolean> => {
    const currentRequest = ++requestId.current;
    requestAbort.current?.abort();
    const controller = new AbortController();
    requestAbort.current = controller;
    setLoading(true);
    const params = new URLSearchParams({page:String(page),query,city:city==="all"?"":city,category:category==="all"?"":category,phone:phoneFilter});
    try {
      const response = await fetchWithRetry(`/api/businesses?${params}`, controller.signal);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error??"Unable to load businesses");
      if (!data || !Array.isArray(data.items) || !Number.isFinite(data.total) || !Array.isArray(data.cities) || !Array.isArray(data.categories)) throw new Error("Business list returned an invalid response.");
      if (currentRequest !== requestId.current) return false;
      const lastPage = Math.max(1,Math.ceil(data.total/pageSize));
      if (page > lastPage) { setPage(lastPage); return true; }
      const items = (data.items as Business[]).map(row=>({
        ...row,
        business_phone_numbers: Array.isArray(row.business_phone_numbers)?row.business_phone_numbers:[],
      }));
      setBusinesses(items); setTotal(data.total); setCities(data.cities); setCategories(data.categories);
      setSelected(current=>current.filter(id=>items.some(row=>row.id===id)));
      setError("");
      setRefreshError("");
      return true;
    } catch (cause) {
      if (controller.signal.aborted || currentRequest !== requestId.current) return false;
      setError(cause instanceof Error?cause.message:"Unable to load businesses");
      setBusinesses([]); setTotal(0); setSelected([]);
      return false;
    } finally { if (currentRequest === requestId.current) setLoading(false); }
  }, [page,query,city,category,phoneFilter]);
  useEffect(() => { reloadRef.current = load; }, [load]);
  useEffect(() => { void load(); return () => { requestId.current += 1; requestAbort.current?.abort(); }; }, [load]);
  useEffect(() => {
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { void reloadRef.current(); }, 300);
    };
    const channel = client.channel("business-leads")
      .on("postgres_changes",{event:"*",schema:"public",table:"business_profiles"},scheduleRefresh)
      .on("postgres_changes",{event:"*",schema:"public",table:"business_phone_numbers"},scheduleRefresh)
      .subscribe();
    return () => { if (refreshTimer) clearTimeout(refreshTimer); void client.removeChannel(channel); };
  }, [client]);
  const handleChanged = async (message:string) => {
    setError("");
    setRefreshError("");
    const outcome = await settleBusinessSave(message,load);
    setNotice(outcome.message);
    if (!outcome.refreshed) setRefreshError("Your changes were saved, but the business list could not be refreshed.");
  };
  const findExistingBusiness = (phone:string) => {
    setDraftQuery(phone); setQuery(phone); setPage(1);
    setCity("all"); setCategory("all"); setPhoneFilter("all");
    setError(""); setRefreshError("");
    setNotice("Showing businesses you can access that use this phone. Ask a manager to review it if no matching business appears.");
  };
  const retrySavedRefresh = async () => {
    setRefreshError("");
    if (!await load()) setRefreshError("The business list still could not be refreshed. You can retry again.");
  };
  const totalPages=Math.max(1,Math.ceil(total/pageSize)), visible=businesses;
  const openFile=(event:ChangeEvent<HTMLInputElement>)=>{
    const file=event.target.files?.[0]; event.target.value="";
    if(!file)return;
    if(file.size>2_000_000){setError("Files must be 2 MB or smaller. Split larger imports into batches of at most 500 rows.");return;}
    setFileName(file.name);setError("");
    const reader=new FileReader();
    reader.onerror=()=>setError("Could not read the selected file.");
    reader.onload=async()=>{
      try{
        let rows:string[][];
        if(/\.(xlsx|xls)$/i.test(file.name)){
          const XLSX=await import("xlsx");
          const book=XLSX.read(reader.result,{type:"array"});
          rows=XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1,defval:""}) as string[][];
        }else rows=parseCsvRows(String(reader.result));
        const parsed=parseBusinessDataset(rows);
        if(parsed.rows.length>500)throw new Error("Imports support at most 500 parsed rows. Split this file into smaller batches.");
        sourceDataset.current=parsed;setRawRows(rows);setDataset(parsed);setMapping(suggestBusinessMapping(parsed.headers));setMappingError("");setOpen(true);
      }catch(e){setError(e instanceof Error?e.message:"Unable to parse file");}
    };
    /\.(xlsx|xls)$/i.test(file.name)?reader.readAsArrayBuffer(file):reader.readAsText(file);
  };
  const remap=(field:string,value:string)=>{
    if(!sourceDataset.current)return;
    const next={...mapping,[field]:value};
    try{const parsed=remapBusinessDataset(rawRows,sourceDataset.current,next);setMapping(next);setDataset(parsed);setMappingError("");}
    catch(cause){setMappingError(cause instanceof Error?cause.message:"Unable to remap columns");}
  };
  const importRows=async()=>{if(!dataset)return;setImporting(true);setError("");setProgress(20);try{const response=await fetch("/api/leads/import",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({rows:dataset.rows,summary:dataset.summary,mapping,fileName})});const result=await response.json();if(!response.ok)throw new Error(result.error??"Import failed");setProgress(100);setLastImport(result.importId);setNotice(`Imported ${result.imported} businesses; ${result.duplicates} duplicate rows retained for review.`);setOpen(false);await load()}catch(cause){setError(cause instanceof Error?cause.message:"Import failed")}finally{setImporting(false)}};
  const rollback=async()=>{if(!lastImport)return;try{const response=await fetch(`/api/leads/import/${lastImport}/compensate`,{method:"POST"});const result=await response.json();if(!response.ok)throw new Error(result.error??"Unable to compensate import");setNotice(`Archived ${result.archived} imported businesses; ${result.reviewRequired} require review. History was preserved.`);setLastImport(null);await load()}catch(cause){setError(cause instanceof Error?cause.message:"Unable to compensate import")}};
  return <main className="min-h-screen bg-paper text-ink"><header className="flex min-h-[68px] flex-wrap items-center justify-between gap-3 border-b border-line bg-navy px-5 py-3 sm:px-8"><div><p className="text-xs text-muted">Workspace / CRM</p><h1 className="mt-1 text-lg font-semibold">Business leads</h1></div><div className="flex gap-2"><input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" onChange={openFile} className="hidden"/><Button onClick={()=>fileRef.current?.click()} className="bg-accent text-onaccent"><Upload size={15}/>Import CSV / Excel</Button><BusinessActions business={null} client={client} onChanged={handleChanged} onFindExistingBusiness={findExistingBusiness}/></div></header><section className="mx-auto max-w-[1700px] p-5 sm:p-8"><div className="mb-5 rounded-xl border border-violet/30 bg-violet/10 px-4 py-3 text-xs text-accent"><ShieldCheck size={14} className="mr-2 inline"/>Real Supabase records. Missing-phone businesses are retained and excluded from calling queues; consent and DNC are enforced at phone level.</div>{notice&&<div role="status" className="mb-5 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-4 py-3 text-xs text-success">{notice}<button className="ml-3" onClick={()=>setNotice("")} aria-label="Dismiss message"><X size={14}/></button></div>}{refreshError&&<div role="status" className="mb-5 flex items-center justify-between gap-3 rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-xs text-warning"><span>{refreshError}</span><button type="button" onClick={()=>void retrySavedRefresh()} className="rounded border border-amber-300/40 px-3 py-1.5 text-ink">Retry list refresh</button></div>}{error&&<div className="mb-5 flex justify-between rounded-lg border border-rose-400/30 bg-rose-400/10 px-4 py-3 text-xs text-danger">{error}<button onClick={()=>setError("")}><X size={15}/></button></div>}<div className="mb-5 grid gap-4 sm:grid-cols-4"><Stat label="Businesses" value={loading||error?"—":total}/><Stat label="With phone on page" value={loading||error?"—":businesses.filter(x=>x.business_phone_numbers.length).length}/><Stat label="Missing phone on page" value={loading||error?"—":businesses.filter(x=>!x.business_phone_numbers.length).length}/><Stat label="Selected" value={selected.length}/></div><Card className="overflow-hidden border-line bg-panel"><div className="flex flex-col gap-3 border-b border-line p-4 xl:flex-row"><div className="relative flex-1">{loading?<Loader2 size={16} className="absolute left-3 top-2.5 animate-spin text-muted"/>:<Search size={16} className="absolute left-3 top-2.5 text-muted"/>}<input aria-label="Search businesses" value={draftQuery} onChange={e=>setDraftQuery(e.target.value)} placeholder="Search business, area, category, phone..." className="w-full rounded-lg border border-line bg-paper py-2 pl-9 text-sm outline-none focus:border-violet" /></div><select aria-label="Filter by city" value={city} onChange={e=>{setCity(e.target.value);setPage(1)}} className="rounded-lg border border-line bg-paper px-3 py-2 text-xs"><option value="all">All cities</option>{cities.map(x=><option key={x}>{x}</option>)}</select><select aria-label="Filter by category" value={category} onChange={e=>{setCategory(e.target.value);setPage(1)}} className="rounded-lg border border-line bg-paper px-3 py-2 text-xs"><option value="all">All categories</option>{categories.map(x=><option key={x}>{x}</option>)}</select><select aria-label="Filter by phone status" value={phoneFilter} onChange={e=>{setPhoneFilter(e.target.value);setPage(1)}} className="rounded-lg border border-line bg-paper px-3 py-2 text-xs"><option value="all">All phone status</option><option value="has">Has phone</option><option value="missing">Missing phone</option></select></div><div className="overflow-x-auto"><table className="w-full min-w-[1100px] text-left text-sm"><thead className="bg-paper text-[10px] uppercase tracking-wider text-muted"><tr><th className="px-5 py-3"><input type="checkbox" checked={visible.length>0&&selected.length===visible.length} onChange={()=>setSelected(selected.length===visible.length?[]:visible.map(x=>x.id))}/></th>{["Business","Location","Category","Phone numbers","Source","Notes","Phone consent","Actions"].map(x=><th key={x} className="px-5 py-3 font-medium">{x}</th>)}</tr></thead><tbody className="divide-y divide-line">{visible.map(x=><tr key={x.id} className="hover:bg-paper/60"><td className="px-5 py-4"><input type="checkbox" checked={selected.includes(x.id)} onChange={()=>setSelected(current=>current.includes(x.id)?current.filter(id=>id!==x.id):[...current,x.id])}/></td><td className="px-5 py-4"><p className="font-medium">{x.company_name||"Unnamed business"}</p><p className="text-xs text-muted">{x.branch_name||x.website||"No branch or website"}</p></td><td className="px-5 py-4 text-xs text-muted">{[x.area,x.city,x.district,x.state].filter(Boolean).join(" · ")||"—"}</td><td className="px-5 py-4 text-xs">{x.category||"Uncategorized"}</td><td className="px-5 py-4 text-xs text-muted">{x.business_phone_numbers.length?x.business_phone_numbers.map(p=><span key={p.id} className={"mr-1 inline-block rounded px-2 py-1 "+(p.do_not_contact?"bg-rose-400/10 text-danger":p.consented_to_call?"bg-emerald-400/10 text-success":"bg-paper text-muted")}>{p.phone_normalized}</span>):<span className="text-warning">Missing phone</span>}</td><td className="px-5 py-4 text-xs text-muted">{x.source}</td><td className="max-w-xs truncate px-5 py-4 text-xs text-muted">{x.notes||"—"}</td><td className="px-5 py-4 text-xs">{x.business_phone_numbers.some(p=>p.consented_to_call&&!p.do_not_contact)?<span className="text-success">Consent recorded</span>:x.business_phone_numbers.some(p=>p.do_not_contact)?<span className="text-danger">Do not contact</span>:<span className="text-muted">Consent required</span>}</td><td className="px-5 py-4"><BusinessActions business={x} client={client} onChanged={handleChanged} onFindExistingBusiness={findExistingBusiness}/></td></tr>)}</tbody></table>{loading?<LoadingRows/>:error?<div role="alert" className="flex flex-col items-center gap-3 p-12 text-center text-sm text-muted"><p>Business records could not be loaded. The count is unavailable.</p><button type="button" onClick={()=>void load()} className="rounded-lg border border-line px-4 py-2 text-ink hover:bg-paper">Retry loading</button></div>:!visible.length&&<div className="p-12 text-center text-sm text-muted">No business records match these filters.</div>}</div><div className="flex items-center justify-between border-t border-line px-5 py-3 text-xs text-muted"><span>{error?"Results unavailable":`Showing ${visible.length} of ${total} businesses`}</span><div className="flex items-center gap-2"><button aria-label="Previous page" disabled={loading||Boolean(error)||page===1} onClick={()=>setPage(page-1)} className="rounded border border-line p-1 disabled:opacity-30"><ChevronLeft size={15}/></button><span>Page {page} / {totalPages}</span><button aria-label="Next page" disabled={loading||Boolean(error)||page===totalPages} onClick={()=>setPage(page+1)} className="rounded border border-line p-1 disabled:opacity-30"><ChevronRight size={15}/></button></div></div></Card>{lastImport&&<div className="mt-4 flex items-center justify-between rounded-lg border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-xs text-warning">Last import completed. You can archive untouched imported businesses in this session.<button onClick={rollback} className="rounded border border-amber-300/30 px-3 py-1">Archive imported records</button></div>}</section>{open&&dataset&&<ImportModal dataset={dataset} sourceHeaders={sourceDataset.current?.headers??dataset.headers} mapping={mapping} mappingError={mappingError} remap={remap} importing={importing} progress={progress} close={()=>setOpen(false)} save={importRows}/>}</main>
}
function LoadingRows(){return <div role="status" aria-label="Loading business records" className="space-y-3 p-5"><span className="sr-only">Loading business records</span>{Array.from({length:5},(_,index)=><div key={index} className="h-11 animate-pulse rounded-lg bg-paper"/>)}</div>}
function Stat({label,value}:{label:string;value:number|string}){return <Card className="border-line bg-panel p-4"><p className="text-xs text-muted">{label}</p><p className="mt-2 text-2xl font-semibold">{value}</p></Card>}
function ImportModal({dataset,sourceHeaders,mapping,mappingError,remap,importing,progress,close,save}:{dataset:ImportDataset;sourceHeaders:string[];mapping:Record<string,string>;mappingError:string;remap:(field:string,value:string)=>void;importing:boolean;progress:number;close:()=>void;save:()=>void}){return <div className="fixed inset-0 z-40 overflow-y-auto bg-black/70 p-4"><div className="mx-auto my-8 w-full max-w-6xl rounded-2xl border border-line bg-panel p-6"><div className="flex justify-between"><div><p className="text-xs uppercase tracking-[.16em] text-accent">Safe import preview</p><h2 className="mt-2 text-xl font-semibold">Review business dataset</h2><p className="mt-1 text-xs text-muted">Raw rows and malformed records remain in the import audit trail.</p></div><button onClick={close} disabled={importing}><X size={18}/></button></div><div className="mt-5 grid gap-3 sm:grid-cols-6">{[["Physical",dataset.summary.totalPhysicalRows],["Parsed",dataset.summary.parsed],["Valid",dataset.summary.valid],["Duplicates",dataset.summary.duplicates],["Missing phone",dataset.summary.missingPhone],["Malformed",dataset.summary.malformed]].map(([label,value])=><div key={String(label)} className="rounded-lg border border-line bg-paper p-3"><p className="text-[10px] text-muted">{String(label)}</p><p className="mt-1 text-lg font-semibold">{String(value)}</p></div>)}</div><div className="mt-5 grid gap-5 lg:grid-cols-[320px_1fr]"><Card className="border-line bg-paper p-4"><div className="mb-3 flex items-center gap-2"><Filter size={15} className="text-accent"/><p className="text-sm font-medium">Column mapping</p></div>{fields.map(field=><label key={field} className="mb-2 block"><span className="mb-1 block text-[10px] uppercase text-muted">{field}</span><select value={mapping[field]??""} onChange={e=>remap(field,e.target.value)} className="w-full rounded border border-line bg-panel px-2 py-2 text-xs"><option value="">Not mapped</option>{sourceHeaders.map(header=><option key={header} value={header}>{header}</option>)}</select></label>)}{mappingError&&<p role="alert" className="mt-3 text-xs text-danger">{mappingError}</p>}<p className="mt-4 border-t border-line pt-4 text-xs text-muted">Duplicates are retained for manager review; no records are merged automatically.</p></Card><div className="max-h-[390px] overflow-auto rounded-lg border border-line\"><table className="w-full text-left text-xs\"><thead className="sticky top-0 bg-paper text-muted\"><tr><th className="p-3">Row</th><th className="p-3">Business</th><th className="p-3">Phones</th><th className="p-3">Status</th><th className="p-3">Issues</th></tr></thead><tbody className="divide-y divide-line">{dataset.rows.slice(0,100).map(row=><tr key={row.rowNumber}><td className="p-3 text-muted">{row.rowNumber}</td><td className="p-3">{row.company||"—"}</td><td className="p-3 text-muted">{row.phones.filter(p=>p.valid).map(p=>p.normalized).join(", ")||"Missing"}</td><td className="p-3">{row.status}</td><td className="p-3 text-muted">{row.issues.map(i=>i.message).join("; ")||"—"}</td></tr>)}</tbody></table></div></div><div className="mt-5 flex items-center justify-between border-t border-line pt-4 text-xs text-muted"><span>{dataset.introductoryRows.length} intro/blank · {dataset.separatorRows.length} separators · header {dataset.summary.headerRow??"unknown"}</span><div className="flex gap-2"><Button onClick={close} className="border border-line text-muted">Cancel</Button><Button onClick={save} disabled={importing||Boolean(mappingError)||(!dataset.summary.valid&&!dataset.summary.missingPhone)} className="bg-accent text-onaccent">{importing?<><Loader2 size={15} className="animate-spin"/>Importing {progress}%</>:<><FileUp size={15}/>Import safe rows</>}</Button></div></div></div></div>}
