import { createClient } from 'npm:@supabase/supabase-js@2.95.0';
const url=Deno.env.get('SUPABASE_URL')!;
const secret=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const admin=createClient(url,secret,{auth:{persistSession:false,autoRefreshToken:false}});
const encoder=new TextEncoder();
const hmac=crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
const aes=crypto.subtle.digest('SHA-256',encoder.encode('homedos-code-encryption:'+secret)).then(b=>crypto.subtle.importKey('raw',b,'AES-GCM',false,['encrypt','decrypt']));
const b64=(b:Uint8Array)=>btoa(String.fromCharCode(...b));
const bytes=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function hash(s:string){return b64(new Uint8Array(await crypto.subtle.sign('HMAC',await hmac,encoder.encode(s))));}
async function encrypt(code:string){const iv=crypto.getRandomValues(new Uint8Array(12));return b64(iv)+'.'+b64(new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},await aes,encoder.encode(code))));}
async function decrypt(cipher:string){const [iv,data]=cipher.split('.');return new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(iv)},await aes,bytes(data)));}
function check(result:any){if(result.error)throw result.error;return result.data;}
async function limited(key:string,limit:number,seconds=900){const allowed=check(await admin.rpc('orbit_code_rate',{p_key:await hash(key),p_limit:limit,p_seconds:seconds}));if(!allowed)throw {status:429};}
async function issue(userId:string){
 const existing=check(await admin.from('orbit_access_codes').select('code_cipher').eq('user_id',userId).maybeSingle());if(existing)return decrypt(existing.code_cipher);
 for(let i=0;i<40;i++){
  let n;do{n=crypto.getRandomValues(new Uint32Array(1))[0];}while(n>=4200000000);
  const code=String(n%100000000).padStart(8,'0');
  const result=await admin.from('orbit_access_codes').insert({user_id:userId,code_hash:await hash('code:'+code),prefix:code.slice(0,4),code_cipher:await encrypt(code)});
  if(!result.error)return code;
  if(result.error.code!=='23505')throw result.error;
  const concurrent=check(await admin.from('orbit_access_codes').select('code_cipher').eq('user_id',userId).maybeSingle());if(concurrent)return decrypt(concurrent.code_cipher);
 }
 throw {status:503};
}
async function sessionFor(userId:string){
 const user=check(await admin.auth.admin.getUserById(userId)).user;
 const link=check(await admin.auth.admin.generateLink({type:'magiclink',email:user.email!}));
 // generateLink does not send an email. Exchange its single-use token server-side.
 const temporary=createClient(url,secret,{auth:{persistSession:false,autoRefreshToken:false}});
 const data=check(await temporary.auth.verifyOtp({type:'magiclink',token_hash:link.properties.hashed_token}));
 return {access_token:data.session!.access_token,refresh_token:data.session!.refresh_token};
}
Deno.serve(async req=>{
 const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'authorization, apikey, content-type, x-client-info','Access-Control-Allow-Methods':'POST, OPTIONS','Cache-Control':'no-store'};
 const response=(data:unknown,status=200)=>Response.json(data,{status,headers:cors});
 if(req.method==='OPTIONS')return new Response(null,{headers:cors});if(req.method!=='POST')return response({error:'method'},405);
 try{
  if(Number(req.headers.get('content-length')||0)>11000000)return response({error:'too_large'},413);
  const body=await req.json();const action=body.action;
  const ip=req.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()||'unknown';
  if(action==='create'||action==='login'){
   await limited('auth-ip:'+ip,30);
   if(action==='login'){
    if(typeof body.code!=='string'||!/^\d{8}$/.test(body.code))return response({error:'invalid_code'},400);
    await limited('auth-prefix:'+body.code.slice(0,4),10,3600);
    const row=check(await admin.from('orbit_access_codes').select('user_id').eq('code_hash',await hash('code:'+body.code)).maybeSingle());
    if(!row)return response({error:'invalid_code'},401);
    return response({session:await sessionFor(row.user_id)});
   }
   await limited('create-ip:'+ip,5,86400);
   const user=check(await admin.auth.admin.createUser({email:crypto.randomUUID()+'@codes.homedos.invalid',email_confirm:true})).user;
   const code=await issue(user.id);return response({code,session:await sessionFor(user.id)});
  }
  const token=req.headers.get('authorization')?.replace(/^Bearer /i,'')||'';
  const {data,error}=await admin.auth.getUser(token);if(error||!data.user)return response({error:'unauthorized'},401);const user=data.user;
  if(action==='code')return response({code:await issue(user.id)});
  if(action==='join'){
   if(typeof body.prefix!=='string'||!/^\d{4}$/.test(body.prefix))return response({error:'invalid_prefix'},400);
   await limited('join-user:'+user.id,20);await limited('join-ip:'+ip,40);
   const owner=check(await admin.from('orbit_access_codes').select('user_id').eq('prefix',body.prefix).maybeSingle());
   if(!owner)return response({error:'not_found'},404);
   const boards=check(await admin.from('orbit_collab_boards').select('id').eq('owner_id',owner.user_id).eq('enabled',true).limit(1));if(!boards.length)return response({error:'not_found'},404);
   check(await admin.from('orbit_collab_members').upsert({owner_id:owner.user_id,user_id:user.id}));return response({ok:true});
  }
  if(action==='publish'){
   const b=body.board;
   if(!b||typeof b.id!=='string'||typeof b.name!=='string'||!Array.isArray(b.nodes)||!Array.isArray(b.edges)||b.nodes.length>1000)return response({error:'invalid_board'},400);
   const existing=check(await admin.from('orbit_collab_boards').select('id,enabled').eq('owner_id',user.id).eq('source_id',b.id).maybeSingle());
   if(existing)return response(existing);
   const row=check(await admin.from('orbit_collab_boards').insert({owner_id:user.id,source_id:b.id,board:{...b,nodes:[],edges:[],trash:[]}}).select('id,enabled').single());return response(row);
  }
  if(action==='publish-finish'||action==='unshare'){
   const row=check(await admin.from('orbit_collab_boards').select('*').eq('id',body.id).eq('owner_id',user.id).single());
   if(action==='publish-finish'){
    if(row.enabled)return response({error:'already_shared'},409);
    const b=body.board;if(!b||b.id!==row.source_id||!Array.isArray(b.nodes)||!Array.isArray(b.edges)||typeof b.name!=='string')return response({error:'invalid_board'},400);
    check(await admin.from('orbit_collab_boards').update({enabled:true,board:b,revision:row.revision+1,updated_at:new Date().toISOString()}).eq('id',row.id).eq('revision',row.revision));return response({ok:true});
   }
   // Lock out guests atomically before returning the latest snapshot to the owner.
   const updated=check(await admin.from('orbit_collab_boards').update({enabled:false,revision:row.revision+1}).eq('id',row.id).eq('revision',body.revision).select().single());return response({row:updated});
  }
  return response({error:'unknown_action'},400);
 }catch(e){const status=(e as any)?.status;return response({error:status===429?'rate_limited':'request_failed'},status===429?429:400);}
});
