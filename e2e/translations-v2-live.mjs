import {chromium} from 'playwright';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const {build}=createRequire(new URL('../extension/package.json',import.meta.url))('esbuild');
const bundles=await Promise.all(['content/ui','lib/api'].map(async(entry)=>(await build({entryPoints:[`extension/src/${entry}.ts`],bundle:true,write:false,format:'iife',globalName:entry==='lib/api'?'api':'panelLib'})).outputFiles[0].text));
const browser=await chromium.launch({headless:true});
try {
 const context=await browser.newContext();
 const auth=await context.request.post('https://api.downloadsubtitles.online/auth/anonymous');
 assert.equal(auth.ok(),true,`Anonymous auth HTTP ${auth.status()}`);
 const {token}=await auth.json();
 assert.ok(token);
 const page=await context.newPage({viewport:{width:360,height:800}});
 // Forward every request to the real API, adding CORS headers for the test page only.
 await page.route('https://api.downloadsubtitles.online/**',async route=>{
  const response=await route.fetch();
  await route.fulfill({response,headers:{...response.headers(),'access-control-allow-origin':'*'}});
 });
 await page.setContent('<body style="margin:0"></body>');
 await page.evaluate(token=>{
  const attach=Element.prototype.attachShadow;
  Element.prototype.attachShadow=function(options){return attach.call(this,{...options,mode:'open'});};
  const values={};
  window.session={token};
  window.chrome={i18n:{getMessage:(key,args)=>key==='translationProgress'?`${args[0]}/${args[1]}`:key},runtime:{getURL:x=>x,sendMessage:async()=>({session})},storage:{local:{get:async key=>({[key]:values[key]}),set:async value=>Object.assign(values,value),remove:async key=>delete values[key]}}};
 },token);
 for(const content of bundles) await page.addScriptTag({content});
 await page.evaluate(()=>{
  const cues=[{start:0,end:1,text:'Hello, welcome to this video.'},{start:1,end:2,text:'Today we are learning something new.'},{start:2,end:3,text:'Thank you for watching.'}];
  window.progress=[];
  const panel=new panelLib.SubtitlePanel({onLoadTranscript:async()=>cues,onSeek:()=>{},onTranslate:async(track,target,onProgress,isCurrent)=>{
   try {
    await api.claimVideoAccess('jNQXAC9IVRw',session);
    const result=await api.translateAllCues('jNQXAC9IVRw',cues,'en','ru',session,p=>{progress.push({completed:p.completed,total:p.total});onProgress(p);},isCurrent);
    window.result=result;
    return {original:cues,translated:result.cues};
   } catch(error) {window.failure=error.message; throw error;}
  }});
  panel.renderTracks([{languageCode:'en',name:'English'}],session,null,{sourceLang:'en',targetLang:'RU',cues});
 });
 await page.waitForFunction(()=>window.result || window.failure,{},{timeout:180000});
 const outcome=await page.evaluate(()=>({failure:window.failure,progress:window.progress,cues:window.result?.cues}));
 assert.equal(outcome.failure,undefined);
 assert.equal(outcome.cues.length,3);
 assert.ok(outcome.cues.every(cue=>/[а-яё]/i.test(cue.text)));
 assert.equal(outcome.progress.at(-1).completed,3);
 await page.screenshot({path:'/tmp/translations-v2-live.png'});
 console.log(JSON.stringify({test:'real v2 API through headless UI',progress:outcome.progress,translatedLines:outcome.cues.length,result:'PASS'}));
} finally {await browser.close();}
