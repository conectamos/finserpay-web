"use client";

import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ArrowDown, CalendarClock, ChevronRight, CircleDollarSign, FileMinus2, List,
  MapPin, MessageCircle, MessageSquarePlus, Minus, Send, ShieldCheck, Sparkles, UserRound } from "lucide-react";
import { Button, Input } from "@/app/_components/finser-ui";
import { readSellerTurn, sellerIntents } from "@/lib/vendedor-chat/dialogue";
import { pastStudy, readSellerHistory, saveSellerHistory, verifySellerHistory, type History } from "@/lib/vendedor-chat/history-client";
import type { PublicReply, SellerIntent, SellerQuery } from "@/lib/vendedor-chat/types";
import styles from "./seller-chat.module.css";

const options = [
  ["condiciones", CircleDollarSign, "Inicial, cupo máximo y vigencia"],
  ["ubicacion", MapPin, "Aliado, sede y vendedor"],
  ["prorroga", CalendarClock, "Elegir una fecha disponible"],
  ["desistir", FileMinus2, "Revisar si se puede cerrar"],
] as const;
type Line = History["messages"][number];
type Offer = {intent:SellerIntent; choices:NonNullable<PublicReply["choices"]>; expires:number};
type Access = "loading" | "ready" | "checking" | "retry" | "denied";
const empty:History = {messages:[], open:false, showMenu:true};
const agent = (text:string, fields?:PublicReply["fields"]):Line =>
  ({from:"assistant", text, at:Date.now(), ...(fields?.length ? {fields} : {})});
const mine = (text:string):Line => ({from:"seller", text, at:Date.now()});
const mask = (value:string) => "CC ••• " + value.slice(-Math.min(4, Math.floor(value.length / 2)));
const clock = new Intl.DateTimeFormat("es-CO",{timeZone:"America/Bogota",hour:"2-digit",minute:"2-digit"});
const uncertain = "No pude confirmar el resultado. Revisa el expediente antes de repetir la operación.";
const newOffer = "Para continuar, vuelve a pedir las opciones vigentes. No confirmé la gestión.";
const historyLimit = 60;
const append = (lines:Line[], ...extra:Line[]) => [...lines,...extra].slice(-historyLimit);
const profileChanged = (error:unknown) => error instanceof Error && error.message==="PROFILE_CHANGED";

export default function SellerChat({profile}:{profile:string}) {
  const [chat,setChat] = useState<History>(empty);
  const {open,documento,draft="",messages,pending,showMenu,unread}=chat;
  const [access,setAccess]=useState<Access>("loading");
  const [retry,setRetry]=useState(0);
  const [memoryOnly,setMemoryOnly]=useState(false);
  const [busy,setBusy]=useState<"reading"|"writing"|null>(null);
  const [offer,setOffer]=useState<Offer>();
  const [selected,setSelected]=useState<number>();
  const [agreed,setAgreed]=useState(false);
  const [above,setAbove]=useState(false);
  const active=useRef(false);
  const initialized=useRef(false);
  const revoked=useRef(false);
  const visited=useRef(false);
  const scrollTop=useRef(0);
  const follow=useRef(true);
  const list=useRef<HTMLDivElement>(null);
  const input=useRef<HTMLInputElement>(null);
  const panel=useRef<HTMLElement>(null);
  const launch=useRef<HTMLButtonElement>(null);
  const sending=useRef<AbortController|null>(null);
  const panelId=useId();
  const clearChoice=useCallback(()=>{
    setOffer(undefined);
    setSelected(undefined);
    setAgreed(false);
  },[]);
  const revoke=useCallback(()=>{
    revoked.current=true;
    sending.current?.abort();
    sending.current=null;
    setBusy(null);
    clearChoice();
    setChat(empty);
    setAccess("denied");
    void saveSellerHistory(profile,null).catch(()=>{});
  },[profile,clearChoice]);

  // The dashboard layout owns the chat across routes. Only the authenticated
  // history is rehydrated on a new mount, never an actionable offer.
  useEffect(()=>{
    active.current=true;
    let current:AbortController|undefined;
    async function check(){
      if(revoked.current)return;
      current?.abort();
      current=new AbortController();
      const {signal}=current;
      try{
        if(!initialized.current){
          const saved=await readSellerHistory(profile,signal);
          if(signal.aborted||revoked.current)return;
          if(saved){
            visited.current=true;
            setChat({...saved,unread:!saved.open&&saved.unread});
          }
          initialized.current=true;
        }else if(visited.current){
          const allowed=await verifySellerHistory(profile,signal);
          if(signal.aborted||revoked.current)return;
          if(!allowed){revoke();return}
          setChat(old=>old.open&&old.unread?{...old,unread:false}:old);
        }
        setAccess("ready");
      }catch(error){
        if(signal.aborted||revoked.current)return;
        if(profileChanged(error))revoke();
        else setAccess("retry");
      }
    }
    const hide=()=>{
      current?.abort();
      if(!visited.current&&initialized.current)return;
      setAgreed(false);
      setSelected(undefined);
      setAccess(previous=>previous==="denied"?previous:"checking");
    };
    const visibility=()=>{if(document.hidden)hide();else void check()};
    const restore=(event:PageTransitionEvent)=>{if(event.persisted)void check()};
    void check();
    document.addEventListener("visibilitychange",visibility);
    window.addEventListener("pagehide",hide);
    window.addEventListener("pageshow",restore);
    return ()=>{
      active.current=false;
      current?.abort();
      document.removeEventListener("visibilitychange",visibility);
      window.removeEventListener("pagehide",hide);
      window.removeEventListener("pageshow",restore);
    };
  },[profile,retry,revoke]);
  useEffect(()=>()=>{sending.current?.abort();sending.current=null},[]);

  useEffect(()=>{
    if(access!=="ready" || !visited.current)return;
    let outdated=false;
    // A reload cannot retry a request, revive a choice or assume success.
    const warning=busy==="writing"?uncertain:offer?newOffer:busy?"La consulta se interrumpió. Puedes volver a pedirla.":null;
    const snapshot=warning?{...chat,messages:append(messages,agent(warning)),showMenu:true}:chat;
    void saveSellerHistory(profile,snapshot).then(()=>{
      if(!outdated)setMemoryOnly(false);
    }).catch(error=>{
      if(outdated)return;
      if(profileChanged(error))revoke();
      else setMemoryOnly(true);
    });
    return ()=>{outdated=true};
  },[chat,access,busy,messages,offer,profile,revoke]);

  const expireOffer=useCallback(()=>{
    clearChoice();
    setChat(old=>({...old,messages:append(old.messages,agent("La opción venció. Pídeme otra vez las fechas o la gestión que necesitas."))}));
  },[clearChoice]);
  useEffect(()=>{
    if(!offer)return;
    const id=window.setTimeout(expireOffer,Math.max(0,offer.expires-Date.now()));
    return ()=>window.clearTimeout(id);
  },[offer,expireOffer]);

  // On mobile the visual viewport can shrink independently of the page when
  // the keyboard opens. Resize only this floating window.
  useEffect(()=>{
    const viewport=window.visualViewport;
    if(!open||!viewport)return;
    const fit=()=>{
      panel.current?.style.setProperty("--available",viewport.height+"px");
      panel.current?.style.setProperty("--offset",viewport.offsetTop+"px");
      if(list.current&&follow.current&&messages.length)list.current.scrollTop=list.current.scrollHeight;
    };
    fit();
    viewport.addEventListener("resize",fit);
    viewport.addEventListener("scroll",fit);
    return ()=>{viewport.removeEventListener("resize",fit);viewport.removeEventListener("scroll",fit)};
  },[open,access,messages.length]);
  useEffect(()=>{
    if(open && list.current)list.current.scrollTop=follow.current&&messages.length?list.current.scrollHeight:scrollTop.current;
  },[messages,busy,offer,selected,showMenu,open,access]);
  function latest(){
    follow.current=true;
    scrollTop.current=0;
    setAbove(false);
    if(list.current)list.current.scrollTop=list.current.scrollHeight;
  }
  function openChat(){
    visited.current=true;
    if(unread)latest();
    setChat(old=>({...old,open:true,unread:false}));
    window.requestAnimationFrame(()=>{
      const mobile=window.matchMedia("(pointer: coarse)").matches;
      (offer||mobile?panel.current:input.current)?.focus({preventScroll:true});
    });
  }
  function minimize(){
    setChat(old=>({...old,open:false}));
    setSelected(undefined);
    setAgreed(false);
    window.requestAnimationFrame(()=>launch.current?.focus({preventScroll:true}));
  }
  function reset(){
    if(sending.current)return;
    latest();
    clearChoice();
    setChat({...empty,open:true});
    void saveSellerHistory(profile,null).catch(()=>setMemoryOnly(true));
    window.requestAnimationFrame(()=>input.current?.focus({preventScroll:true}));
  }
  function reply(line:Line, retireTerms=false){
    if(!active.current)return;
    const hidden=window.document.hidden;
    setChat(old=>({...old,messages:append(retireTerms?old.messages.map(pastStudy):old.messages,line),unread:!old.open||hidden}));
  }
  async function ask(query:SellerQuery){
    if(sending.current||access!=="ready")return;
    const controller=new AbortController();
    sending.current=controller;
    const issued=Date.now();
    setBusy(query.token?"writing":"reading");
    clearChoice();
    const timeout=window.setTimeout(()=>controller.abort(),25_000);
    try{
      const response=await fetch("/api/ventas/asistente",{
        method:"POST",cache:"no-store",credentials:"same-origin",redirect:"error",signal:controller.signal,
        headers:{"content-type":"application/json","x-finser-perfil":profile},body:JSON.stringify(query),
      });
      if(sending.current!==controller)return;
      if([401,403,404].includes(response.status)){revoke();return}
      const result:PublicReply=await response.json();
      if(sending.current!==controller)return;
      if(!result.text)throw Error("Sin respuesta");
      // A later lookup may report that the application has closed, or the
      // seller may have withdrawn it from this chat.
      reply(agent(result.text,result.fields), query.intent==="desistir" ||
        (query.intent==="ubicacion" && result.status!=="ok"));
      if(response.ok && result.status==="confirm" && result.choices?.length && !query.token &&
        (query.intent==="prorroga"||query.intent==="desistir")){
        setOffer({intent:query.intent,choices:result.choices,expires:issued+180_000});
      }
    }catch{
      if(sending.current===controller)reply(agent(query.token?uncertain:
        "No pude consultar el expediente. Revisa la conexión y vuelve a intentarlo."));
    }finally{
      window.clearTimeout(timeout);
      if(sending.current===controller){sending.current=null;setBusy(null)}
    }
  }
  function start(intent:SellerIntent,explicit?:string){
    if(sending.current||offer||access!=="ready")return;
    const target=explicit||documento;
    const changesCase=!!explicit&&!!documento&&documento!==explicit;
    if(changesCase)void saveSellerHistory(profile,null).catch(()=>setMemoryOnly(true));
    latest();
    const label=pending===intent&&explicit?mask(explicit):sellerIntents[intent]+(target?" · "+mask(target):"");
    const previous=changesCase?[]:intent==="condiciones"?messages.map(pastStudy):messages;
    const lines=append(previous,mine(label));
    setChat({...chat,messages:target?lines:append(lines,agent("¿Cuál es la cédula del cliente? Solo necesito el número.")),
      documento:target,pending:target?undefined:intent,draft:"",showMenu:false,unread:false});
    if(!target)input.current?.focus();
    else void ask({intent,documento:target});
  }
  function ambiguous(){
    latest();
    void saveSellerHistory(profile,null).catch(()=>setMemoryOnly(true));
    setChat({...empty,open:true,messages:[agent("No pude identificar una única consulta. Escribe solo una cédula o elige una opción.")]});
  }
  function choose(intent:SellerIntent){
    // A number being typed always takes precedence over the previous case.
    if(!/\d/.test(draft)){start(intent);return}
    const turn=readSellerTurn(draft);
    if((turn.kind==="document"||turn.kind==="request")&&turn.document)start(intent,turn.document);
    else ambiguous();
  }
  function submit(event:FormEvent){
    event.preventDefault();
    if(!draft.trim()||busy||offer||access!=="ready")return;
    if(/^(salir|minimizar)$/i.test(draft.trim())){
      setChat(old=>({...old,draft:""}));
      minimize();
      return;
    }
    if(/^(volver|cancelar)$/i.test(draft.trim())){
      latest();
      setChat({...chat,draft:"",showMenu:true,pending:undefined});
      return;
    }
    const turn=readSellerTurn(draft,pending);
    if(turn.kind==="reset"){reset();return}
    if(turn.kind==="request"){start(turn.intent,turn.document);return}
    if(turn.kind==="document"){start("condiciones",turn.document);return}
    latest();
    if(turn.kind==="invalid"){ambiguous();return}
    const text=pending?"Escribe la cédula sin otros datos o elige otra opción.":
      "Puedo revisar el estudio, ubicar una solicitud o ayudarte con estas gestiones. ¿Qué necesitas?";
    setChat({...chat,draft:"",showMenu:true,messages:append(messages,agent(text))});
  }
  function confirm(){
    if(!offer||selected===undefined||!agreed||!offer.choices[selected]||busy||!documento||access!=="ready")return;
    if(Date.now()>=offer.expires){expireOffer();return}
    latest();
    const {token}=offer.choices[selected];
    void ask({intent:offer.intent,documento,token,...(offer.intent==="prorroga"?{compromiso:true as const}:{})});
  }
  const notice=access==="denied"?"Tu perfil de ventas cambió. Vuelve a entrar para continuar.":
    access==="retry"?"No pude verificar tu sesión. Comprueba la conexión.":"Verificando tu sesión…";
  return <>
    {!open && <button ref={launch} type="button" className={styles.launch} onClick={openChat}
      aria-label={"Hablar con Sofía, asistente de ventas"+(unread?" · Nueva respuesta":"")} aria-expanded={open} aria-controls={panelId}>
      <MessageCircle aria-hidden size={23}/><span>Sofía</span>{unread&&<strong aria-hidden>1</strong>}
    </button>}
    <span className={styles.srOnly} role="status">{!open&&unread?"Sofía respondió a tu consulta.":""}</span>
    <aside id={panelId} ref={panel} className={styles.chat} aria-label="Chat con Sofía" hidden={!open} tabIndex={-1}
      onKeyDown={event=>{if(event.key==="Escape"){event.stopPropagation();minimize()}}}>
      <header className={styles.header}>
        <span className={styles.avatar}><Sparkles size={21} aria-hidden/></span>
        <div><h2>Sofía</h2><p>Asistente de ventas</p></div>
        <button type="button" aria-label="Minimizar chat" title="Minimizar" onClick={minimize}><Minus aria-hidden size={22}/></button>
      </header>
      {access!=="ready"?<div className={styles.reconnect}>
        <p role="status">{notice}</p>
        {access==="retry"&&<Button onClick={()=>{setAccess("checking");setRetry(n=>n+1)}}>Reintentar</Button>}
        {access==="denied"&&<Button onClick={()=>window.location.reload()}>Volver al panel</Button>}
      </div>:<>
        <div className={styles.scope}>
          <span><UserRound aria-hidden size={16}/>{documento?mask(documento):"Sin cliente seleccionado"}</span>
          <button type="button" disabled={!!busy} onClick={reset}><MessageSquarePlus size={16} aria-hidden/> Nueva consulta</button>
        </div>
        <div className={styles.body}>
          <div role="log" aria-label="Conversación privada con Sofía" className={styles.timeline} ref={list} tabIndex={0}
            onScroll={event=>{
              const node=event.currentTarget;
              scrollTop.current=node.scrollTop;
              follow.current=node.scrollHeight-node.scrollTop-node.clientHeight<40;
              setAbove(!follow.current);
            }}>
            <div className={styles.theirs}>
              <p>¡Hola! Soy Sofía. Escribe una cédula para ver las condiciones del estudio existente o elige una opción.</p>
            </div>
            {messages.map((m,i)=><div key={i} className={m.from==="seller"?styles.mine:styles.theirs}>
              <span className={styles.srOnly}>{m.from==="seller"?"Tú":"Sofía"}</span>
              <p>{m.refreshStudy && i!==messages.length-1?"Consulta de condiciones anterior.":m.text}</p>
              {m.refreshStudy && documento && i===messages.length-1 && !offer &&
                <Button type="button" variant="secondary" disabled={!!busy||!!draft.trim()}
                  onClick={()=>start("condiciones")}>Actualizar condiciones</Button>}
              {m.fields?.length?<dl>{m.fields.map(({label,value},k)=><div key={k}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>:null}
              <time dateTime={new Date(m.at).toISOString()}>{clock.format(m.at)}</time>
            </div>)}
            {showMenu && <div className={styles.options}>{options.map(([intent,Icon,help])=>
              <button key={intent} type="button" onClick={()=>choose(intent)}>
                <Icon aria-hidden size={20}/><span>{sellerIntents[intent]}<small>{help}</small></span><ChevronRight aria-hidden size={17}/>
              </button>)}</div>}
            {busy&&<p role="status" className={styles.waiting}><i aria-hidden/>{busy==="writing"?"Verificando el resultado…":"Revisando en FINSER PAY…"}</p>}
            {offer&&<section className={styles.confirm} aria-label="Confirmación de gestión">
              <div className={styles.days}>{offer.choices.map((choice,i)=>
                <button type="button" key={i} aria-pressed={selected===i} onClick={()=>{latest();setSelected(i);setAgreed(false)}}>
                  {choice.label}
                </button>)}</div>
              {selected!==undefined&&<label><input type="checkbox" checked={agreed} onChange={event=>setAgreed(event.target.checked)}/>
                {offer.intent==="prorroga"?"El titular solicitó la prórroga y se compromete a pagar el importe indicado en la fecha elegida.":
                  "Verifiqué la solicitud y confirmo que debe cerrarse, aunque pertenezca a otro vendedor."}</label>}
              <div className={styles.buttons}>
                <Button variant="secondary" onClick={()=>{clearChoice();latest();reply(agent("Cancelado. No hice cambios."))}}>Cancelar</Button>
                <Button variant={offer.intent==="prorroga"?"primary":"danger"} disabled={!agreed} onClick={confirm}>
                  {offer.intent==="prorroga"?"Confirmar prórroga":"Desistir ahora"}
                </Button>
              </div>
            </section>}
          </div>
          {above&&<button type="button" className={styles.latest} onClick={latest} aria-label="Ir al último mensaje"><ArrowDown aria-hidden size={19}/></button>}
        </div>
        <form onSubmit={submit} className={styles.compose} autoComplete="off">
          <button type="button" aria-label="Mostrar opciones" title="Opciones" aria-expanded={showMenu} disabled={!!offer||!!busy}
            onClick={()=>{latest();setChat(old=>({...old,pending:undefined,showMenu:!old.showMenu}))}}>
            <List aria-hidden size={22}/>
          </button>
          <Input ref={input} autoComplete="off" spellCheck={false} disabled={!!offer} maxLength={220}
            value={draft} onChange={event=>setChat({...chat,draft:event.target.value})} aria-label="Escribe tu consulta"
            placeholder={offer?"Confirma o cancela arriba":pending?"Número de cédula":documento?"Escribe tu pregunta…":"Cédula o pregunta…"}
            inputMode={pending?"numeric":"text"}/>
          <Button type="submit" aria-label="Enviar" disabled={!draft.trim()||!!offer||!!busy}><Send aria-hidden size={18}/></Button>
        </form>
        <div className={styles.note}><ShieldCheck aria-hidden size={15}/>{memoryOnly?"Historial disponible solo mientras sigas aquí.":"No se hacen nuevas consultas a DataCrédito."}</div>
      </>}
    </aside>
  </>;
}
