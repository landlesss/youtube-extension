import {build} from 'esbuild';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const built=await build({entryPoints:['extension/src/lib/api.ts'],bundle:true,write:false,format:'iife',globalName:'api'});
const token=`header.${Buffer.from(JSON.stringify({sub:'local-test'})).toString('base64url')}.signature`;
const values={};
const json=(body,status=200)=>new Response(JSON.stringify(body),{status});
const context=vm.createContext({Response,atob,setTimeout,chrome:{i18n:{getMessage:key=>key},runtime:{sendMessage:async()=>({session:{token}})},storage:{local:{get:async key=>({[key]:values[key]}),set:async value=>Object.assign(values,value),remove:async key=>delete values[key]}}},fetch:async(url)=>{
 if(url.endsWith('/me'))return json({error:{code:'unknown',message:'Quota endpoint is down'}},503);
 if(url.includes('?cursor='))return json({status:'done',total:1,translations:[{index:0,text:'Dobrý den'}],nextCursor:1,errorCode:null});
 return json({jobId:'local-job',total:1,statusUrl:'/v2/translations/local-job'},202);
}});
vm.runInContext(built.outputFiles[0].text,context);
const result=await context.api.translateAllCues('test',[{start:0,end:2,text:'Hello'}],'en','CS',{token});
assert.equal(result.cues[0].text,'Dobrý den');
assert.equal(result.quota,null);
assert.equal(Object.keys(values).length,0);
console.log('A completed translation stays successful when quota refresh fails');
