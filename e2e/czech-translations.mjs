import {chromium} from 'playwright';
import {createRequire} from 'node:module';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const {build}=createRequire(new URL('../extension/package.json',import.meta.url))('esbuild');
const bundles=await Promise.all(['content/ui','lib/api'].map(async(entry)=>(await build({entryPoints:[`extension/src/${entry}.ts`],bundle:true,write:false,format:'iife',globalName:entry==='lib/api'?'api':'panelLib'})).outputFiles[0].text));
const messages=JSON.parse(await readFile('extension/_locales/en/messages.json','utf8'));
const cases=[
 {name:'English to Czech (UI code CS)',source:'en',target:'CS',texts:['Hello, welcome to this video.','The elephants have very long trunks.','Thank you for watching.']},
 {name:'Russian to Czech',source:'ru',target:'CS',texts:['Здравствуйте! Сегодня мы изучаем чешский язык.','Этот перевод должен сохранять порядок строк.','Спасибо за просмотр.']},
 {name:'Czech to English',source:'cs',target:'EN',texts:['Dobrý den, vítejte u tohoto videa.','Sloni mají velmi dlouhé choboty.','Děkujeme za sledování.']},
];
const browser=await chromium.launch({headless:true});
const report=[];
try {
 const context=await browser.newContext({viewport:{width:380,height:900}});
 const auth=await context.request.post('https://api.downloadsubtitles.online/auth/anonymous');
 assert.ok(auth.ok(),`Anonymous auth ${auth.status()}`);
 const {token}=await auth.json();assert.ok(token);
 await mkdir('/tmp/czech-translations',{recursive:true});
 for (const [index,test] of cases.entries()) {
  const page=await context.newPage();
  const requests=[];const responses=[];
  await page.route('https://api.downloadsubtitles.online/**',async route=>{
   const request=route.request();const url=new URL(request.url());
   if(request.method()==='POST'&&url.pathname.startsWith('/v2/')) requests.push(JSON.parse(request.postData()));
   const res=await route.fetch({timeout:60000});
   responses.push({method:request.method(),path:url.pathname,status:res.status()});
   await route.fulfill({response:res,headers:{...res.headers(),'access-control-allow-origin':'*'}});
  });
  await page.setContent('<body style="margin:0"></body>');
  await page.evaluate(({token,messages})=>{
   const attach=Element.prototype.attachShadow;
   Element.prototype.attachShadow=function(options){return attach.call(this,{...options,mode:'open'});};
   const values={};window.session={token};
   window.chrome={i18n:{getMessage:(key,args)=>{let text=messages[key]?.message??key;for(const [i,value]of (Array.isArray(args)?args:args?[args]:[]).entries())text=text.replace(`$${i+1}`,value);return text;}},runtime:{getURL:x=>x,sendMessage:async()=>({session})},storage:{local:{get:async key=>({[key]:values[key]}),set:async value=>Object.assign(values,value),remove:async key=>delete values[key]}}};
  },{token,messages});
  for(const content of bundles) await page.addScriptTag({content});
  await page.evaluate(test=>{
   const cues=test.texts.map((text,index)=>({start:index*3,end:index*3+2,text}));
   window.progress=[];
   window.panel=new panelLib.SubtitlePanel({onLoadTranscript:async()=>cues,onSeek:()=>{},onTranslate:async(track,target,onProgress,isCurrent)=>{
    try {
     await api.claimVideoAccess('jNQXAC9IVRw',session);
     const result=await api.translateAllCues('jNQXAC9IVRw',cues,track.languageCode,target,session,p=>{progress.push({completed:p.completed,total:p.total});onProgress(p);},isCurrent);
     window.result=result;return {original:cues,translated:result.cues};
    } catch(error) {window.failure={message:error.message,code:error.code};throw error;}
   }});
   panel.renderTracks([{languageCode:test.source,name:test.source}],session);
  },test);
  await page.locator('.transcript-row').first().waitFor();
  const target=page.locator('.translate-panel .searchable-select input').first();
  const label=messages[`langName_${test.target}`].message;
  await target.fill(label);
  await page.locator('.translate-panel .searchable-select-item').filter({hasText:label}).first().click();
  await page.locator('.translate-panel > button').click();
  await page.waitForFunction(()=>window.result||window.failure,{},{timeout:180000});
  const outcome=await page.evaluate(()=>({failure:window.failure,progress:window.progress,cues:window.result?.cues}));
  const result={name:test.name,...outcome,requests,responses};
  report.push(result);
  console.log(JSON.stringify(result));
  await page.screenshot({path:`/tmp/czech-translations/${index}.png`,fullPage:true});
  await page.close();
 }
 await writeFile('/tmp/czech-translations/report.json',JSON.stringify(report,null,2));
 assert.ok(report.every(test=>!test.failure),'At least one Czech translation failed');
 for(const [index,result]of report.entries()) {
  assert.equal(result.requests[0].targetLang,cases[index].target);
  assert.equal(result.cues.length,3);assert.ok(result.cues.every(cue=>cue.text.trim()));
 }
 console.log('PASS: Czech target and source through real API and UI language selection');
} finally {await browser.close();}
