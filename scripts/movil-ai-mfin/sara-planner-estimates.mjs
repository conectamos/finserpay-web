import {createHash} from 'node:crypto';

// The signatures and normalized bodies are the exact installed routing chain
// before this release, including the composed Sara/Sofía/welcome candidate.
// Each estimate is a proven upper bound, not an execution LIMIT:
// - authorized: one scope primary key and EXISTS-based authorization;
// - policy: one scalar normalized input and one CASE projection;
// - candidate: one inbound PK, one conversation PK, single exact binding,
//   the one-row policy, scalar/limited laterals, and filtering wrappers;
// - observe: the existing fair queue LIMIT 20.
const plans=[
  {signature:'movil_collections_live.authorized(text,text,text)',rows:1,definer:true,volatility:'s',bodyHash:'df4f35bbbdc0e93cde5f54c0bfca8c574946ce73574d566a1c433ad62940b18c'},
  {signature:'movil_collections_live.policy(text,jsonb)',rows:1,definer:false,volatility:'i',bodyHash:'7ae9c6e95a8ee496dcb81201b34238ead02b364a17a3ab9623d1ea9b0f27d2d9'},
  {signature:'movil_collections_live.candidate(text,text,text,uuid,uuid)',rows:1,definer:true,volatility:'s',bodyHash:'fff2b7f67e4112d720149fd2b7575f6322a8b9aa807d22e51ee7b7e14e1705d1'},
  {signature:'movil_collections_live.observe(text,text,text)',rows:20,definer:true,volatility:'s',bodyHash:'6a356fe121b2eeb2707e4b49e2064128f006a50fc72ce9adb59f85f440bbb0bd'},
];

const hash=value=>createHash('sha256').update(value).digest('hex');
const canonicalSQL=value=>value.replaceAll('\r\n','\n')
  .replace(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|\s+/g,token=>/^\s+$/.test(token)?' ':token).trim();

// The three exact wrappers each preserve cardinality; their order may depend
// on the previous idempotent routing installations. Recognize each reviewed
// wrapper exactly once and the same inner candidate, ignoring formatting only
// outside literals and identifiers. An unknown layer or altered join fails.
const reviewedCandidateWrappers=[
  'f562afd156f37398d6b5ba7179a30ffc21364b40fcd227d861db0adedcf79731',
  'ceb851e3db0ff9dd4ec4b8940e2bb941c1b09b76e00b6e0df6bf2732d42d1c11',
  'a289e1fe79b39abbab5edc66822a744d788b17cdceddef990b46f048221d64cb',
];
const reviewedCandidateCore='5d5c147b4e7714f5313e62c29c1a1914baac123d20892b836a51691c0d209a79';

function reviewedCandidate(body) {
  const remaining=new Set(reviewedCandidateWrappers);
  for(let n=0;n<reviewedCandidateWrappers.length;n++){
    const match=/\bFROM\s*\(/i.exec(body);
    if(!match)return false;
    const open=match.index+match[0].length-1;
    let depth=0,close=-1;
    for(const part of body.slice(open).matchAll(/'(?:''|[^'])*'|"(?:""|[^"])*"|--[^\n]*|\/\*[\s\S]*?\*\/|[()]/g)){
      if(part[0]==='(')depth++;
      else if(part[0]===')'&&--depth===0){close=open+part.index;break;}
    }
    if(close<0)return false;
    const wrapper=hash(canonicalSQL(body.slice(0,open+1))+'\0'+canonicalSQL(body.slice(close)));
    if(!remaining.delete(wrapper))return false;
    body=body.slice(open+1,close);
  }
  return remaining.size===0&&hash(canonicalSQL(body))===reviewedCandidateCore;
}

async function read(db,plan) {
  const {rows}=await db.query(`SELECT p.prosrc AS body,p.prorows::int AS estimate,p.procost::int AS cost,
    p.proowner::text AS owner,p.proacl::text AS acl,p.prosecdef AS definer,p.provolatile AS volatility,
    p.proconfig::text AS config,p.proretset AS set_returning,l.lanname AS language,
    p.proargnames::text AS args,p.proargmodes::text AS modes,pg_get_function_result(p.oid) AS result,
    p.proisstrict AS strict,p.proparallel AS parallel,p.proleakproof AS leakproof
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=$1::regprocedure`,[plan.signature]);
  if(rows.length!==1)throw Error('Missing Sara planner function');
  const {body,estimate,...authority}=rows[0];
  const normalized=body.replaceAll('\r\n','\n');
  const bodyHash=hash(normalized);
  const approvedBody=bodyHash===plan.bodyHash||(plan.signature.includes('.candidate(')&&reviewedCandidate(normalized));
  if(!approvedBody||authority.definer!==plan.definer||authority.volatility!==plan.volatility||
    authority.config!=='{search_path=pg_catalog}'||authority.cost!==100||!authority.set_returning||authority.language!=='sql')
    throw Error(`Unexpected Sara planner baseline: ${plan.signature}`);
  return {bodyHash,estimate,authority};
}

// The existing controlled owner transaction performs this metadata-only
// change. No function body, ACL, security config, or data is changed.
export async function installSaraPlannerEstimates(db) {
  const before=[];
  for(const plan of plans)before.push(await read(db,plan));
  const installed=before.every((state,i)=>state.estimate===plans[i].rows);
  if(!installed){
    if(!before.every(state=>state.estimate===1000))throw Error('Unexpected Sara planner row estimate baseline');
    for(const plan of plans)await db.query(`ALTER FUNCTION ${plan.signature} ROWS ${plan.rows}`);
  }
  for(let i=0;i<plans.length;i++){
    const after=await read(db,plans[i]);
    if(after.estimate!==plans[i].rows||after.bodyHash!==before[i].bodyHash||
      JSON.stringify(after.authority)!==JSON.stringify(before[i].authority))throw Error('Sara planner authority verification failed');
  }
}
