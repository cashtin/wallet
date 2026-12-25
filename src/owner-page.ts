// One file, no outside requests, no library. Every value from the vault is set as text, never as HTML.
export const OWNER_PAGE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Owner page | Cashtin Wallet</title>
<link rel="icon" href="data:,">
<style nonce="__NONCE__">
:root{--ground:#f3e5e1;--card:#fffaf6;--ink:#3a121f;--soft:#5c3340;--dim:#74505a;--line:#3a121f24;--wine:#8f2f4d;--red:#a3261f;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--ground);color:var(--ink);font:400 16px/1.5 "DM Sans",system-ui,sans-serif}
header{background:#3a121f;color:#f7ece4}header>div,main{max-width:1040px;margin:0 auto;padding:0 clamp(16px,4vw,40px)}
header>div{display:flex;align-items:center;gap:16px;min-height:72px;flex-wrap:wrap;padding-top:10px;padding-bottom:10px}
.logo{display:flex;align-items:center;gap:9px;font:600 22px/1 "DM Sans",system-ui,sans-serif;letter-spacing:-.05em}.logo svg{width:26px;height:26px}
header small{color:#c9a9a6;font-size:14px;margin-right:auto}
button{font:600 15px/1 "DM Sans",system-ui,sans-serif;height:42px;padding:0 18px;border-radius:99px;border:1px solid #3a121f59;background:none;color:inherit;cursor:pointer}
button:hover{border-color:currentColor}button:disabled{opacity:.45;cursor:default}.main{background:var(--ink);color:var(--ground);border-color:var(--ink)}
header button{background:#ecc9a0;color:#32101b;border-color:#ecc9a0}:focus-visible{outline:2px solid currentColor;outline-offset:3px;border-radius:6px}
main{padding-top:32px;padding-bottom:80px;display:grid;gap:40px}
h1{font:600 clamp(28px,4vw,40px)/1.1 "DM Sans",system-ui,sans-serif;letter-spacing:-.035em;margin:0}h2{font:600 21px/1.2 "DM Sans",system-ui,sans-serif;letter-spacing:-.02em;margin:0 0 12px}
p{margin:0}.soft{color:var(--soft);max-width:62ch}.dim{color:var(--dim);font-size:14px}.mono{font-family:var(--mono);font-size:.92em;overflow-wrap:anywhere}
.ice{background:var(--ink);color:var(--ground);border-radius:14px;padding:18px 20px;display:flex;gap:16px;align-items:center;justify-content:space-between;flex-wrap:wrap}.ice button{border-color:#f7ece459}
ul{list-style:none;margin:0;padding:0}.rows>li{border-top:1px solid var(--line);padding:14px 0;display:flex;gap:8px 20px;align-items:center;justify-content:space-between;flex-wrap:wrap}.rows>li:last-child{border-bottom:1px solid var(--line)}
.rows>li>div:first-child{flex:1 1 260px;min-width:0}#act>li{align-items:flex-start}.acts{display:flex;gap:8px;flex-wrap:wrap}
.ask{background:var(--card);border-radius:14px;padding:18px 20px;display:grid;gap:12px}.asks{display:grid;gap:12px}
.ask strong{font-size:18px}table+p{margin-top:10px}table{width:100%;border-collapse:collapse;background:var(--card);border-radius:14px;overflow:hidden}
th,td{text-align:right;padding:13px 16px;border-top:1px solid var(--line);font-variant-numeric:tabular-nums}th:first-child,td:first-child{text-align:left}thead th{border:0;font-weight:500;font-size:14px;color:var(--dim)}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:40px}dl{margin:0}dl div{display:flex;justify-content:space-between;gap:16px;padding:10px 0;border-top:1px solid var(--line)}dd{margin:0;text-align:right;min-width:0;overflow-wrap:anywhere}dt{color:var(--soft)}
details>summary{cursor:pointer}details dl{padding:8px 0 0}.tag{font-size:14px;font-weight:600}.tag.ok{color:var(--wine)}.tag.no{color:var(--red)}
form{display:grid;gap:14px;background:var(--card);border-radius:14px;padding:18px 20px;margin-top:12px;justify-items:start}form label.b{display:grid;gap:5px;width:100%;font-size:14px;color:var(--dim)}
input[type=text],select{height:44px;width:100%;border:1px solid #3a121f59;border-radius:10px;background:#fff;color:var(--ink);padding:0 12px;font:400 16px/1 var(--mono)}.ch{display:flex;flex-wrap:wrap;gap:4px 18px}.ch label{display:flex;align-items:center;gap:8px;min-height:38px}.ch input{width:18px;height:18px;accent-color:var(--wine)}
#msg{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:var(--ink);color:var(--ground);padding:13px 20px;border-radius:12px;max-width:min(560px,92vw);width:max-content}
@media(max-width:560px){table,thead,tbody,tr,td{display:block}thead{position:absolute;clip:rect(0 0 0 0);width:1px;height:1px;overflow:hidden}tr{padding:10px 0;border-top:1px solid var(--line)}tr:first-child{border:0}td{display:flex;justify-content:space-between;border:0;padding:6px 16px}td::before{content:attr(data-l);color:var(--dim);font-size:14px}}
</style></head><body>
<header><div><span class="logo"><svg viewBox="45 2 128 196" fill="currentColor" aria-hidden="true"><path d="M145.67 40.06A73 73 0 0 1 164.31 58.87L146.95 97.87A43 43 0 0 0 133.09 68.33ZM105.51 27.02A73 73 0 1 0 113.79 172.34L131.16 133.34A43 43 0 1 1 91.3 58.92ZM123.62 6H152.08L95.15 133.86A35 35 0 0 1 73.85 117.78ZM53.55 163.37A81 81 0 0 0 76.34 176.13L68.38 194H39.92Z"/></svg>cashtin</span><small id="addr" class="mono"></small><button id="freeze" type="button" hidden>Freeze payments</button></div></header>
<main id="app" hidden>
  <div class="ice" id="ice" role="status" hidden><div><strong>Payments are frozen.</strong><p>Nothing new is signed. A payment signed just before can still settle for up to 5 minutes.</p></div><button type="button" id="thaw">Lift the freeze</button></div>
  <section id="s-wait" aria-labelledby="h-wait"><h2 id="h-wait">Waiting for you</h2><div class="asks" id="wait"></div></section>
  <section aria-labelledby="h-money"><h2 id="h-money">Money</h2>
    <table><thead><tr><th scope="col">Asset</th><th scope="col">In the wallet</th><th scope="col">Reserved</th><th scope="col">Free</th><th scope="col">Settled, 24 h</th></tr></thead><tbody id="money"></tbody></table>
    <p class="dim" id="day"></p></section>
  <section aria-labelledby="h-act"><h2 id="h-act">Payments</h2><ul class="rows" id="act"></ul></section>
  <section aria-labelledby="h-no"><h2 id="h-no">Refused before signing</h2><p class="soft">Calls the wallet stopped. They say nothing about what you would have spent.</p><ul class="rows" id="no"></ul></section>
  <div class="cols"><section aria-labelledby="h-lim"><h2 id="h-lim">Limits</h2><dl id="lim"></dl><p class="dim">Change them with <span class="mono">cashtin-wallet caps set</span>.</p></section>
  <section aria-labelledby="h-ag"><h2 id="h-ag">Agents</h2><ul class="rows" id="agents"></ul></section></div>
  <section aria-labelledby="h-pr"><h2 id="h-pr">Who can see proof of your payments</h2><p class="soft" id="pr-note"></p><p class="acts"><button type="button" id="load">Show the list</button></p><ul class="rows" id="proofs"></ul></section>
</main>
<main id="gate"><h1 id="gate-h">Opening…</h1><p class="soft" id="gate-p"></p></main>
<p id="msg" role="status" hidden></p>
<script nonce="__NONCE__">
const $=(i)=>document.getElementById(i),el=(t,p={},...k)=>{const e=document.createElement(t);for(const[a,v]of Object.entries(p))a==="on"?e.addEventListener("click",v):a==="text"?e.textContent=v:a==="cls"?e.className=v:e.setAttribute(a,v);e.append(...k.filter((x)=>x!=null));return e};
const short=(a)=>a?a.slice(0,6)+"…"+a.slice(-4):"",when=(t)=>new Date(t).toISOString().slice(0,16).replace("T"," ")+" UTC";
const WHY={frozen:"The wallet was frozen",agent_revoked:"The agent was removed",agent_expired:"The agent's permission had ended",network_not_allowed:"That network is off",host_not_allowed:"Not on the agent's list",over_per_call_cap:"Above the per-call limit",over_max_price:"Above the price the agent accepted",over_daily_cap:"Above the 24-hour limit",over_network_cap:"Above the limit for that network",over_merchant_cap:"Above the limit for that host",over_till_cap:"Above the limit for that till",over_recipient_cap:"Above the limit for that recipient",over_agent_cap:"Above the agent's 24-hour limit",over_task_budget:"Above the agent's total budget"};
const ST={settled:["Paid","ok"],unconfirmed:["Pending",""],signed:["Pending",""],error:["Pending, no answer came",""],not_charged:["Not charged, says the merchant",""],rejected:["Refused by the merchant",""],released:["Not paid, limit freed",""]};
const FIELDS={amount:"Price",date:"Date",till:"Till",merchant:"Who was paid",network:"Network",payer:"Who paid",tx:"Transaction"};
let timer;const say=(t)=>{$("msg").textContent=t;$("msg").hidden=!t;clearTimeout(timer);timer=setTimeout(()=>($("msg").hidden=true),6000)};
const gate=(h,p)=>{$("app").hidden=true;$("freeze").hidden=true;$("gate").hidden=false;$("gate-h").textContent=h;$("gate-p").textContent=p};
async function req(path,body){const r=await fetch(path,body===undefined?{}:{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}).catch(()=>null);
  if(!r){gate("Locked.","The wallet closed this page. Run cashtin-wallet owner to open it again.");throw 0}
  if(r.status===401){gate("This link was used already.","Run cashtin-wallet owner for a new one.");throw 0}
  const j=await r.json();if(!r.ok)throw new Error(j.message||j.error);return j}
const act=async(b,name,body={})=>{b.disabled=true;try{return await req("/do/"+name,body)}catch(e){if(e)say(e.message);return null}finally{b.disabled=false}};
const btn=(text,fn,cls="",label)=>{const b=el("button",{type:"button",text,cls,...(label?{"aria-label":label}:{})});b.onclick=()=>fn(b);return b};
const dl=(o)=>{const d=el("dl");for(const[k,v]of Object.entries(o))if(v!=null&&v!=="")d.append(el("div",{},el("dt",{text:k}),v instanceof Node?el("dd",{},v):el("dd",{text:v})));return d};
const none=(n,t)=>n.childNodes.length||n.append(el("li",{cls:"soft",text:t}));
let open=new Set();
function paint(s){
  $("gate").hidden=true;$("app").hidden=false;$("addr").textContent=short(s.address);$("addr").title=s.address;$("freeze").hidden=s.frozen;$("ice").hidden=!s.frozen;
  $("wait").replaceChildren(...s.waiting.map((r)=>el("div",{cls:"ask"},el("p",{},el("strong",{text:r.amount+" "+r.asset+" to "+r.place})),el("p",{cls:"soft",text:"Asked by "+r.agent+". "+r.why.map((w)=>w[0].toUpperCase()+w.slice(1)).join(". ")+"."}),dl({"Paid to":el("span",{cls:"mono",text:r.payTo}),Network:r.network,Asked:when(r.at)}),
    el("div",{cls:"acts"},btn("Approve once",async(b)=>{if(await act(b,"approve",{id:r.id})){say("Approved for 10 minutes. The agent has to repeat the same call.");load()}},"main"),btn("Refuse",async(b)=>{if(await act(b,"deny",{id:r.id}))load()})))));
  if(!s.waiting.length)$("wait").append(el("p",{cls:"soft",text:"Nothing. Calls to a new merchant, a new recipient or a higher price show up here."}));
  $("money").replaceChildren(...s.money.map((m)=>{const r=el("tr");[["Asset",m.asset+" on "+m.label],["In the wallet",m.balance??"Not readable now"],["Reserved",m.reserved],["Free",m.free??"Not known"],["Settled, 24 h",m.settled24h]].forEach(([l,v])=>r.append(el("td",{"data-l":l,text:v})));return r}));
  $("day").textContent="Last 24 hours: "+s.day.total+" of "+s.day.limit+" counted, "+s.day.reserved+" of that reserved until the chain shows the result. "+s.day.left+" left."+(s.historyUnreadable?" Names in the history can't be read; run cashtin-wallet repair.":"")+(s.chainUnreadable?" This computer can't read "+s.chainUnreadable.join(" and ")+" right now, so open payments there can't be checked.":"");
  $("act").replaceChildren(...s.activity.map((p)=>{const key=p.time+p.payTo+p.amount,[t,c]=ST[p.status]||["Pending",""],d=el("details"),li=el("li");d.open=open.has(key);d.ontoggle=()=>d.open?open.add(key):open.delete(key);
    const link=p.explorer?el("a",{href:p.explorer,target:"_blank",rel:"noopener noreferrer",cls:"mono",text:short(p.tx)}):null;
    d.append(el("summary",{},p.amount+" "+p.asset+" to "+(p.place||short(p.payTo))),dl({Time:when(p.time),Agent:p.agent==="main"?"you":p.agent,"Paid to":el("span",{cls:"mono",text:p.payTo}),Network:p.network,"API answer":p.httpStatus?String(p.httpStatus):"None",Transaction:link}));
    if(p.receipt&&p.place&&p.place.startsWith(s.site+"/"))d.append(sharer(p));li.append(el("div",{},d),el("span",{cls:"tag "+c,text:t}));return li}));none($("act"),"No payments yet.");
  $("no").replaceChildren(...s.refused.map((r)=>el("li",{},el("div",{},(r.amount?r.amount+" "+r.asset+" to ":"")+r.place,el("br"),el("span",{cls:"dim",text:when(r.at)+", asked by "+r.agent})),el("span",{cls:"tag no",text:WHY[r.why]||r.why}))));none($("no"),"None.");
  $("lim").replaceChildren(...dl({...s.limits,"Merchants without a question":s.merchants.join(", ")||"None",Networks:s.networks.join(", ")}).childNodes);
  $("agents").replaceChildren(...s.agents.map((a)=>el("li",{},el("div",{},el("strong",{text:a.name}),el("br"),el("span",{cls:"dim",text:[a.perCall&&a.perCall+" per call",a.perDay&&a.perDay+" per 24 h",a.total&&a.total+" in total",a.allow&&"only "+a.allow.join(", "),a.expiresAt&&(a.expired?"ended ":"until ")+when(a.expiresAt)].filter(Boolean).join(" | ")||"The wallet's limits"})),btn("Remove",async(b)=>{if(await act(b,"remove-agent",{name:a.name})){say(a.name+" can't pay any more.");load()}},"","Remove "+a.name))));none($("agents"),"None. Make one with cashtin-wallet agent add.");
  $("pr-note").textContent="Kept by "+s.site+". Showing the list signs a message there that can't pay.";
}
function sharer(p){const box=el("div"),start=btn("Share proof",()=>{start.hidden=true;
  const to=el("input",{type:"text",placeholder:"0x…",autocomplete:"off",spellcheck:"false"}),hrs=el("select");[["24","1 day"],["168","7 days"],["720","30 days"]].forEach(([v,t])=>hrs.append(el("option",{value:v,text:t})));
  const ch=el("div",{cls:"ch"});for(const[f,t]of Object.entries(FIELDS))ch.append(el("label",{},el("input",{type:"checkbox",value:f}),t));
  const out=el("div"),w=()=>({receipt:p.receipt,to:to.value.trim(),hours:+hrs.value,fields:["status",...[...ch.querySelectorAll("input:checked")].map((x)=>x.value)]});
  const f=el("form",{},el("label",{cls:"b"},"Wallet that may see it",to),el("div",{},el("p",{cls:"dim",text:"They see whether it was paid, and:"}),ch,el("p",{cls:"dim",text:"The transaction shows both wallets and the exact amount, whatever else you leave out."})),el("label",{cls:"b"},"For",hrs),
    btn("Preview",async(b)=>{const body=w(),r=await act(b,"share-preview",body);if(!r)return;out.replaceChildren(el("p",{text:short(r.to)+" will see exactly this:"}),dl(seen(r.sees)),btn("Share it",async(b2)=>{const x=await act(b2,"share",body);if(x){out.replaceChildren(el("p",{text:"Shared. The link opens only for their wallet:"}),el("p",{cls:"mono",text:x.url}));proofs($("load"))}},"main"))}),out);
  f.onsubmit=(e)=>e.preventDefault();f.oninput=()=>out.replaceChildren();busy=f;box.append(f)});box.append(start);return box}
let busy=null;
const seen=(s)=>({Payment:{settled:"Paid",not_charged:"Not charged",settle_failed:"Refused, nothing moved"}[s.status]||"Not proven yet",Price:s.amount&&s.amount+" "+s.asset,"Date (UTC)":s.date,Till:s.till&&s.till+" "+s.tillId,"Paid to":s.merchant,"Paid by":s.payer,Network:s.networkLabel,Transaction:s.tx,"They can look until":when(s.expiresAt)});
async function proofs(b){const r=await act(b,"shares");if(!r)return;$("proofs").replaceChildren(...r.shares.map((x)=>el("li",{},el("div",{},el("span",{cls:"mono",text:short(x.to)}),el("br"),el("span",{cls:"dim",text:"Slip "+x.receipt.slice(0,8)+": paid or not"+x.fields.filter((f)=>f!=="status").map((f)=>", "+FIELDS[f].toLowerCase()).join("")+(x.state==="open"?", until "+when(x.expiresAt):"")})),x.state==="open"?btn("Revoke",async(q)=>{if(await act(q,"unshare",{id:x.id}))proofs($("load"))},"","Revoke access for "+short(x.to)):el("span",{cls:"dim",text:x.state==="revoked"?"Revoked":"Ended"}))));none($("proofs"),"Nobody.")}
$("load").onclick=()=>proofs($("load"));
$("freeze").onclick=async()=>{if(await act($("freeze"),"freeze"))load()};$("thaw").onclick=async()=>{if(await act($("thaw"),"unfreeze"))load()};
async function load(){try{paint(await req("/state"))}catch(e){if(e)gate("The wallet stopped.",e.message)}}
(async()=>{const k=location.hash.slice(1);history.replaceState(null,"","/");try{if(k)await req("/session",{key:k});await load()}catch{}
setInterval(()=>{if(!$("app").hidden&&!document.hidden&&!(busy&&busy.isConnected))load()},10000)})();
</script></body></html>`;
