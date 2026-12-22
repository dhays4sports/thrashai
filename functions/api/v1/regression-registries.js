import {json,requireControlAuth,controlReady,getJson,targetKey,safeText} from './_lib/control.js';
import {admitRegistry,loadRegistry} from './_lib/regression-registry.js';
async function authorize(context){const a=await requireControlAuth(context.request,context.env);return !a.ok?a.response:!controlReady(context.env)?json({error:'Control plane is not configured.'},503):null;}
export async function onRequestPost(context){
 const denied=await authorize(context);if(denied)return denied;
 let body;try{body=await context.request.json();}catch{return json({error:'Invalid JSON.'},400);}
 if(body?.authorized!==true)return json({error:'authorized=true is required for regression admission.'},403);
 try{
  if(typeof body.target_id!=='string'||body.target_id.length>80||!await getJson(context.env,targetKey(body.target_id)))return json({error:'Unknown target_id.'},404);
  return json({object:'regression_registry',...await admitRegistry(context.env,body)},201);
 }catch(e){return json({error:safeText(e.message,300)},400);}
}
export async function onRequestGet(context){
 const denied=await authorize(context);if(denied)return denied;
 try{return json({object:'regression_registry',...await loadRegistry(context.env,new URL(context.request.url).searchParams.get('id'))});}
 catch{return json({error:'Regression registry revision unavailable or invalid.'},404);}
}
export function onRequestOptions(){return new Response(null,{status:204,headers:{allow:'GET, POST, OPTIONS','cache-control':'no-store'}});}
