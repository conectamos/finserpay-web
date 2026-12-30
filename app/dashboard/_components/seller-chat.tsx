"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUp, CalendarClock, ChevronRight, CircleDollarSign, FileMinus2, List,
  MapPin, MessageCircle, RefreshCcw, ShieldCheck, Sparkles, UserRound } from "lucide-react";
import { Button, Input } from "@/app/_components/finser-ui";
import FinserSidePanel from "@/app/_components/finser-side-panel";
import { readSellerTurn, sellerIntents } from "@/lib/vendedor-chat/dialogue";
import type { PublicReply, SellerIntent, SellerQuery } from "@/lib/vendedor-chat/types";
import styles from "./seller-chat.module.css";

const options = [
  ["condiciones", CircleDollarSign, "Inicial y cupo aprobados"],
  ["ubicacion", MapPin, "Aliado, sede y vendedor"],
  ["desistir", FileMinus2, "Revisar si se puede desistir"],
  ["prorroga", CalendarClock, "Elegir una fecha disponible"],
] as const;
type Line = {from:"seller"|"assistant";text:string;fields?:PublicReply["fields"]};
type Offer = {intent:SellerIntent; choices: NonNullable<PublicReply["choices"]>};
const agent = (text:string):Line => ({from:"assistant",text});
const mine = (text:string):Line => ({from:"seller",text});
const mask = (document:string) => "CC ••• " + document.slice(-Math.min(4, Math.floor(document.length / 2)));
const welcome = "¡Hola! Soy Sofía. ¿Qué necesitas revisar para tu cliente?";

export default function SellerChat({profile}:{profile:string}) {
  const [open,setOpen] = useState(false);
  const [busy,setBusy] = useState(false);
  const [showMenu,setShowMenu] = useState(true);
  const [messages,setMessages] = useState<Line[]>([]);
  const [draft,setDraft] = useState("");
  const [document,setDocument] = useState("");
  const [pending,setPending] = useState<SellerIntent>();
  const [offer,setOffer] = useState<Offer>();
  const [selected,setSelected] = useState<number>();
  const [agreed,setAgreed] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const sending = useRef<AbortController | null>(null);
  const append = (...lines:Line[]) => setMessages(old => [...old,...lines].slice(-24));

  function reset(close=false) {
    sending.current?.abort();
    sending.current=null;
    setBusy(false);setOffer(undefined);setSelected(undefined);setAgreed(false);
    setMessages([]);setDocument("");setDraft("");setPending(undefined);setShowMenu(true);
    if (close) setOpen(false);
  }
  useEffect(()=>{
    if (!open) return;
    const hide=()=>reset(true);
    const blur=()=>{if(window.document.hidden)hide()};
    window.addEventListener("pagehide",hide);
    window.document.addEventListener("visibilitychange",blur);
    return ()=>{
      window.removeEventListener("pagehide",hide);
      window.document.removeEventListener("visibilitychange",blur);
      sending.current?.abort();
    };
  },[open]);
  useEffect(()=>{
    if (!open) return;
    const timeout=window.setTimeout(()=>reset(true),300_000);
    return ()=>window.clearTimeout(timeout);
  },[open,messages,draft,selected,agreed]);
  useEffect(()=>{
    if (list.current) list.current.scrollTop=list.current.scrollHeight;
  },[messages,busy,offer,selected,showMenu,open]);

  async function ask(query: SellerQuery) {
    if (sending.current) return;
    const controller=new AbortController();
    sending.current=controller;
    setBusy(true);setOffer(undefined);setSelected(undefined);setAgreed(false);setPending(undefined);
    const timeout=window.setTimeout(()=>controller.abort(),25_000);
    try {
      const response=await fetch("/api/ventas/asistente",{
        method:"POST",cache:"no-store",credentials:"same-origin",redirect:"error",signal:controller.signal,
        headers:{"content-type":"application/json","x-finser-perfil":profile},body:JSON.stringify(query),
      });
      const result:PublicReply=await response.json();
      if(sending.current!==controller)return;
      if(response.status===401||response.status===403){reset();setShowMenu(false)}
      if(!result.text)throw Error("Sin respuesta");
      append({...agent(result.text),fields:result.fields});
      if(response.ok && result.status==="confirm" && result.choices?.length){
        setOffer({intent:query.intent,choices:result.choices});
      }
    } catch {
      if(sending.current===controller)append(agent(query.token?
        "No pude confirmar el resultado. Revisa el expediente antes de repetir la operación.":
        "No logré completar la consulta. Revisa la conexión e inténtalo otra vez."));
    } finally {
      window.clearTimeout(timeout);
      if(sending.current===controller){sending.current=null;setBusy(false)}
    }
  }

  function start(intent:SellerIntent, explicit?:string) {
    if(busy||offer)return;
    const target=explicit||document;
    if(explicit&&explicit!==document){setMessages([]);setDocument(explicit)}
    setShowMenu(false);setDraft("");
    append(mine(sellerIntents[intent]+(target?" · "+mask(target):"")));
    if (!target) {
      setPending(intent);
      append(agent("¿Cuál es la cédula del cliente? Solo necesito el número."));
      input.current?.focus();
    } else void ask({intent,documento:target});
  }
  function submit(e:FormEvent) {
    e.preventDefault();
    if(!draft.trim()||busy||offer)return;
    const turn=readSellerTurn(draft,pending);
    setDraft("");
    if(turn.kind==="reset"){reset();return}
    if(turn.kind==="request"){start(turn.intent,turn.document);return}
    if(turn.kind==="invalid"){
      setDocument("");setPending(undefined);setShowMenu(false);
      setMessages([agent("No pude identificar una única consulta. Escribe solo la cédula y elige una opción.")]);
      return;
    }
    setPending(undefined);setShowMenu(true);
    if(turn.kind==="document"){
      setDocument(turn.document);setMessages([mine(mask(turn.document)),agent("¿Qué quieres revisar para esta cédula?")]);
    } else append(agent("Puedo consultar un estudio o ayudarte con una solicitud o una prórroga. Elige una opción."));
  }
  function confirm(){
    if(!offer||selected===undefined||!agreed||!offer.choices[selected]||busy)return;
    const {token,label}=offer.choices[selected];
    append(mine(label));
    void ask({intent:offer.intent,documento:document,token,...(offer.intent==="prorroga"?{compromiso:true as const}:{})});
  }
  return <>
    <button type="button" className={styles.launch} onClick={()=>setOpen(true)}
      aria-haspopup="dialog" aria-label="Hablar con Sofía, asistente de ventas" aria-expanded={open}>
      <MessageCircle size={22} aria-hidden/><span>Sofía</span>
    </button>
    <FinserSidePanel open={open} title="Sofía · Ventas" closeLabel="Cerrar chat" onClose={()=>reset(true)}>
      <div className={styles.chat}>
        <div className={styles.scope}>
          <span><UserRound aria-hidden size={16}/>{document?mask(document):"Asistente de vendedores"}</span>
          <button type="button" disabled={busy} onClick={()=>reset()}><RefreshCcw size={15} aria-hidden/> Nueva consulta</button>
        </div>
        <div role="log" aria-label="Conversación privada con Sofía" className={styles.timeline} ref={list}>
          <div className={styles.hello}><span><Sparkles size={20} aria-hidden/></span><p>{welcome}</p></div>
          {messages.map((m,i)=><div key={i} className={m.from==="seller"?styles.mine:styles.theirs}>
            <p>{m.text}</p>
            {m.fields?.length?<dl>{m.fields.map(({label,value},k)=><div key={k}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>:null}
          </div>)}
          {showMenu && <div className={styles.options}>{options.map(([intent,Icon,help])=>
            <button key={intent} type="button" onClick={()=>start(intent)}>
              <Icon aria-hidden size={21}/><span>{sellerIntents[intent]}<small>{help}</small></span><ChevronRight aria-hidden size={18}/>
            </button>)}</div>}
          {busy && <p role="status" className={styles.waiting}>Revisando en FINSER PAY…</p>}
          {offer && <section className={styles.confirm} aria-label="Confirmación de gestión">
            <div className={styles.days}>{offer.choices.map((choice,i)=>
              <button type="button" key={i} aria-pressed={selected===i} onClick={()=>{setSelected(i);setAgreed(false)}}>
                {choice.label}
              </button>)}</div>
            {selected!==undefined && <label><input type="checkbox" checked={agreed} onChange={e=>setAgreed(e.target.checked)}/>
              {offer.intent==="prorroga"?"El titular solicitó la prórroga y se compromete a pagar el importe indicado en la fecha elegida.":
                "Verifiqué la solicitud y confirmo que debe cerrarse, aunque pertenezca a otro vendedor."}</label>}
            <div className={styles.buttons}>
              <Button variant="secondary" onClick={()=>{setOffer(undefined);setAgreed(false);setSelected(undefined);append(agent("Cancelado. No hice cambios."))}}>Cancelar</Button>
              <Button variant={offer.intent==="prorroga"?"primary":"danger"} disabled={!agreed} onClick={confirm}>
                {offer.intent==="prorroga"?"Confirmar prórroga":"Desistir ahora"}
              </Button>
            </div>
          </section>}
        </div>
        <form onSubmit={submit} className={styles.compose} autoComplete="off">
          <button type="button" aria-label="Mostrar opciones" disabled={!!offer||busy}
            onClick={()=>{setPending(undefined);setShowMenu(true);if(list.current)list.current.scrollTop=list.current.scrollHeight}}>
            <List aria-hidden size={21}/>
          </button>
          <Input ref={input} autoComplete="off" spellCheck={false} disabled={!!offer||busy} maxLength={220}
            value={draft} onChange={e=>setDraft(e.target.value)} aria-label="Escribe tu consulta"
            placeholder={offer?"Confirma o cancela arriba":pending?"Número de cédula":"Pregunta por una cédula…"}
            inputMode={pending?"numeric":"text"}/>
          <Button type="submit" aria-label="Enviar" disabled={!draft.trim()||!!offer||busy}><ArrowUp aria-hidden size={20}/></Button>
        </form>
        <div className={styles.note}><ShieldCheck aria-hidden size={15}/> Solo estudios existentes. No se genera una nueva consulta.</div>
      </div>
    </FinserSidePanel>
  </>;
}
