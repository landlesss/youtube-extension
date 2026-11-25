import { build } from 'esbuild';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const built = await build({ entryPoints: ['extension/src/lib/api.ts'], bundle: true, write: false, format: 'iife', globalName: 'api' });
const token = `header.${Buffer.from(JSON.stringify({sub:'guest-one'})).toString('base64url')}.signature`;
const cues = [{start:0,end:1,text:'one'},{start:1,end:2,text:'two'},{start:2,end:3,text:'three'}];
const store = {};
let calls = [], replies = [], current = true;
const response = (body, status=200) => new Response(JSON.stringify(body), {status});
const context = vm.createContext({
  atob, Response, setTimeout: fn => setImmediate(fn),
  chrome: {
    i18n:{getMessage:key=>key},
    runtime:{sendMessage:async()=>({session:{token}})},
    storage:{local:{get:async key=>({[key]:store[key]}),set:async value=>Object.assign(store,structuredClone(value)),remove:async key=>{delete store[key];}}},
  },
  fetch:async(url,init)=>{
    calls.push({url,init});
    if(url.endsWith('/me')) return response({plan:'free',remaining:4});
    const reply = replies.shift();
    assert.ok(reply, `Unexpected request ${url}`);
    if(reply instanceof Error) throw reply;
    return reply;
  },
});
vm.runInContext(built.outputFiles[0].text,context);
const api=context.api;
const job=()=>response({jobId:'job-1',total:3,statusUrl:'/v2/translations/job-1'},202);
const progress=(status,translations,nextCursor,errorCode=null)=>response({status,total:3,translations,nextCursor,errorCode});
const run = onProgress=>api.translateAllCues('video',cues,'en','ru',{token},onProgress,()=>current);
// Out-of-order chunks, transient error, duplicate delivery: positions and cursor are stable.
replies=[job(),progress('running',[{index:2,text:'три'}],1),new Error('offline'),progress('done',[{index:0,text:'один'},{index:2,text:'три'},{index:1,text:'два'}],3)];
let updates=[];
let result=await run(p=>updates.push(structuredClone(p)));
assert.deepEqual(Array.from(result.cues,c=>c.text),['один','два','три']);
assert.equal(updates[0].translated[2].start,2);
assert.equal(updates[0].translated[0].text,'');
assert.equal(updates[0].completed,1);
assert.equal(calls.filter(c=>c.url.endsWith('?cursor=1')).length,2);
assert.equal(Object.keys(store).length,0);
// Close panel after first chunk; a new panel replays from cursor zero without another POST.
calls=[]; replies=[job(),progress('running',[{index:2,text:'три'}],1)];
await assert.rejects(run(()=>{current=false;}),/selection changed/);
assert.equal(Object.keys(store).length,1);
current=true; replies=[progress('done',[{index:0,text:'один'},{index:1,text:'два'},{index:2,text:'три'}],3)];
result=await run(()=>{});
assert.equal(calls.filter(c=>c.init.method==='POST').length,1);
assert.equal(calls.at(-2).url.endsWith('?cursor=0'),true);
// Failed job's final chunk is displayed and job remains resumable (no partial export success).
replies=[job(),progress('failed',[{index:1,text:'два'}],1,'llm_failed')]; updates=[];
await assert.rejects(run(p=>updates.push(p)),e=>e.code==='llm_failed');
assert.equal(updates[0].translated[1].text,'два');
assert.equal(Object.keys(store).length,1);
// Identity isolation, and unknown/expired jobs do not loop forever.
const otherToken=`header.${Buffer.from(JSON.stringify({sub:'guest-two'})).toString('base64url')}.signature`;
assert.equal(await api.pendingTranslation('video',{token:otherToken}),null);
replies=[response({error:{code:'not_ready',message:'gone'}},404)];
await assert.rejects(run(()=>{}));
assert.equal(Object.keys(store).length,0);
console.log('v2 translation: indexed streaming, network retries, resume, failure preservation, identity isolation, missing job passed');

// A lost POST receipt is retried with exactly the same idempotent payload.
calls=[]; replies=[new Error('receipt lost'),job(),progress('done',[{index:0,text:'один'},{index:1,text:'два'},{index:2,text:'три'}],3)];
await run(()=>{});
const posts=calls.filter(call=>call.init.method==='POST');
assert.equal(posts.length,2);
assert.equal(posts[0].init.body,posts[1].init.body);
console.log('Lost POST receipt: automatic idempotent retry passed');
// Recover a revoked daily access claim; a 401 uses the existing refresh path.
for (const status of [401,403]) {
 calls=[];
 const first=response({error:{code:status===403?'access_required':'unauthorized'}},status);
 replies=status===403?[first,response({plan:'free',remaining:4}),job(),progress('done',[{index:0,text:'один'},{index:1,text:'два'},{index:2,text:'три'}],3)]:[first,job(),progress('done',[{index:0,text:'один'},{index:1,text:'два'},{index:2,text:'три'}],3)];
 await run(()=>{});
 if(status===403) assert.ok(calls.some(c=>c.init.method==='PUT'&&c.url.endsWith('/access')));
}
for(const code of ['char_cap','video_quota','rate_limited']) {
 replies=[response({error:{code,message:code}},429)];
 await assert.rejects(run(()=>{}),error=>error.code===code);
 for(const key of Object.keys(store)) delete store[key];
}
replies=[response({detail:[{loc:['body','texts'],msg:'Invalid texts'}]},422)];
await assert.rejects(run(()=>{}),error=>error.code==='validation'&&error.message.includes('Invalid texts'));
console.log('v2 errors: 401 refresh, 403 access recovery, 422 validation, 429 quota codes passed');
