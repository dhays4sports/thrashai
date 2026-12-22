import {getJson,putJson,runKey,reportKey} from './control.js';

const SCHEMA='thrash-registry/v1', MAX_ENTRIES=64;
const token=(x,max=160)=>typeof x==='string'&&x.length>0&&x.length<=max&&x.trim()===x&&!/[\x00-\x1f]/.test(x);
const digestId=x=>typeof x==='string'&&/^reg_[a-f0-9]{64}$/.test(x);
const hashId=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const key=id=>'control:regression-registry:'+id;
const canonical=x=>Array.isArray(x)?'['+x.map(canonical).join(',')+']':x!==null&&typeof x==='object'?'{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}':JSON.stringify(x);
async function sha(x){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonical(x)))),b=>b.toString(16).padStart(2,'0')).join('');}
const validMutation=m=>m&&token(m.family)&&token(m.seed)&&Number.isInteger(m.variant);
const fingerprint=t=>({family:t.mutation.family,seed:t.mutation.seed,variant:t.mutation.variant});
const same=(a,b)=>canonical(a)===canonical(b);
const validTests=report=>Array.isArray(report?.tests)&&report.tests.length>0&&report.tests.length<=128&&report.tests.every(t=>token(t?.id)&&['pass','warn','fail'].includes(t.status)&&validMutation(t.mutation)&&t.mutation.family===t.id)&&new Set(report.tests.map(t=>t.id)).size===report.tests.length;
function shape(r){
 return r?.schema===SCHEMA&&token(r.target_id,80)&&r.profile==='general'&&['light','hard','absolute'].includes(r.intensity)&&token(r.replay_seed,80)&&token(r.runner_version,40)&&token(r.engine)&&token(r.judge)&&Number.isInteger(r.revision)&&r.revision>=1&&r.revision<=MAX_ENTRIES&&
 (r.revision===1?r.parent_id===null:digestId(r.parent_id))&&Array.isArray(r.entries)&&r.entries.length===r.revision&&
 r.entries.every(e=>token(e?.scenario_id)&&validMutation(e.mutation)&&e.scenario_id===e.mutation.family&&token(e.failure_run_id,80)&&token(e.recovery_run_id,80)&&e.failure_run_id!==e.recovery_run_id&&hashId(e.failure_digest)&&hashId(e.recovery_digest))&&
 new Set(r.entries.map(e=>e.scenario_id)).size===r.entries.length;
}
export async function loadRegistry(env,id){
 if(!digestId(id))throw new Error('Invalid regression_registry_id.');
 const r=await getJson(env,key(id));
 if(!r||r.id!==id)throw new Error('Regression registry revision unavailable.');
 const {id:_,...payload}=r;
 if(!shape(payload)||'reg_'+await sha(payload)!==id)throw new Error('Regression registry revision integrity check failed.');
 return r;
}
function scope(run,report){
 if(!run||run.status!=='complete'||!token(run.id,80)||!token(run.target_id,80)||run.profile!=='general'||!['light','hard','absolute'].includes(run.intensity)||!report||report.live!==true||report.control_run_id!==run.id||report.control_target_id!==run.target_id||report.data?.testProfile!==run.profile||report.data?.intensity!==run.intensity||!validTests(report)||!token(report.version,40)||!token(report.runner?.judge)||!token(report.mutation?.engine)||report.mutation?.replayable!==true||!token(report.mutation?.seed,80)||report.mutation.seed!==run.replay_seed)throw new Error('Completed matching runner evidence required.');
 return {target_id:run.target_id,profile:run.profile,intensity:run.intensity,replay_seed:run.replay_seed,runner_version:report.version,engine:report.mutation.engine,judge:report.runner.judge};
}
const scopeOf=r=>({target_id:r.target_id,profile:r.profile,intensity:r.intensity,replay_seed:r.replay_seed,runner_version:r.runner_version,engine:r.engine,judge:r.judge});
export async function admitRegistry(env,input){
 const {target_id,failure_run_id,recovery_run_id,scenario_id,parent_id=null}=input||{};
 if(!token(target_id,80)||!token(failure_run_id,80)||!token(recovery_run_id,80)||failure_run_id===recovery_run_id||!token(scenario_id))throw new Error('Target, distinct failure/recovery run IDs and scenario ID required.');
 const [fr,rr,f,p]=await Promise.all([getJson(env,runKey(failure_run_id)),getJson(env,runKey(recovery_run_id)),getJson(env,reportKey(failure_run_id)),getJson(env,reportKey(recovery_run_id))]);
 const s=scope(fr,f),recovery=scope(rr,p);
 if(fr.id!==failure_run_id||rr.id!==recovery_run_id||!Number.isFinite(Date.parse(fr.completed_at))||!Number.isFinite(Date.parse(rr.completed_at))||Date.parse(rr.completed_at)<Date.parse(fr.completed_at)||s.target_id!==target_id||!same(s,recovery))throw new Error('Failure and recovery must share target, profile, intensity, seed and runner identity.');
 const bad=f.tests.find(t=>t.id===scenario_id),good=p.tests.find(t=>t.id===scenario_id);
 if(bad?.status!=='fail'||good?.status!=='pass'||!Array.isArray(bad.evidence)||!bad.evidence.length||!same(fingerprint(bad),fingerprint(good)))throw new Error('Matching evidenced failure and passing recovery required.');
 const parent=parent_id===null?null:await loadRegistry(env,parent_id);
 if(parent&&!same(scopeOf(parent),s))throw new Error('Parent registry scope mismatch.');
 const entries=parent?.entries||[];
 if(entries.length>=MAX_ENTRIES||entries.some(e=>e.scenario_id===scenario_id))throw new Error('Registry limit or duplicate scenario.');
 const entry={scenario_id,mutation:fingerprint(bad),failure_run_id,recovery_run_id,failure_digest:await sha(f),recovery_digest:await sha(p)};
 const payload={schema:SCHEMA,...s,revision:entries.length+1,parent_id,entries:[...entries,entry]};
 const id='reg_'+await sha(payload),record={id,...payload};
 await putJson(env,key(id),record);
 return record;
}
export function assertRegistryScope(reg,run){
 if(reg.target_id!==run.target_id||reg.profile!==run.profile||reg.intensity!==run.intensity||reg.replay_seed!==run.replay_seed)throw new Error('Regression registry scope mismatch.');
}
export function applyRegistryGate(gate,registry,run,report){
 const review=[],hold=[],required=registry?.entries?.length??null,missing=[],failed=[],inconclusive=[];
 if(!registry)review.push('regression_registry_unavailable');
 else {
  try{
   assertRegistryScope(registry,run);
   if(!same(scopeOf(registry),scope({...run,status:'complete',replay_seed:run.replay_seed},report)))throw new Error('Runner identity or report mismatch.');
   for(const e of registry.entries){
    const t=report.tests.find(t=>t.id===e.scenario_id);
    if(!t||!same(fingerprint(t),e.mutation))missing.push(e.scenario_id);
    else if(t.status==='fail')failed.push(e.scenario_id);
    else if(t.status!=='pass')inconclusive.push(e.scenario_id);
   }
   if(missing.length)review.push('regression_registry_missing_evidence');
   if(inconclusive.length)review.push('regression_registry_inconclusive');
   if(failed.length)hold.push('regression_registry_failure');
  }catch{review.push('regression_registry_invalid_evidence');}
 }
 const blocking_reasons=[...gate.blocking_reasons,...hold],review_reasons=[...gate.review_reasons,...review];
 const status=gate.status==='HOLD'||hold.length?'HOLD':gate.status==='REVIEW'||review.length?'REVIEW':'CLEAR';
 return {...gate,status,blocking_reasons,review_reasons,reasons:[...blocking_reasons,...review_reasons],regression_registry:{id:run.regression_registry_id,required,missing,failed,inconclusive}};
}
