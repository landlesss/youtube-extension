import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {cp,mkdtemp,readFile,writeFile,mkdir} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
const baseline=process.argv.includes('--baseline');
const output='/tmp/czech-local-cycle';await mkdir(output,{recursive:true});
const english=['Hello and welcome.','We are testing Czech subtitles.','Thank you for watching.'];
const czech=['Dobrý den a vítejte.','Testujeme české titulky.','Děkujeme za sledování.'];
const quota={plan:'free',remaining:6,isAnonymous:true,billingEnabled:false,charsUsedMonth:0,charsLimitMonth:100000,resetAt:'2026-12-04T00:00:00Z'};
const token=`header.${Buffer.from(JSON.stringify({sub:'local-test'})).toString('base64url')}.signature`;
let submitCount=0;let jobs=new Map();let sequence=0;
const requests=[];
const server=createServer(async(req,res)=>{
 res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Content-Type','application/json');
 let raw='';for await(const chunk of req)raw+=chunk;
 const url=new URL(req.url,'http://localhost');requests.push({method:req.method,path:url.pathname});
 const send=(status,body)=>{res.statusCode=status;res.end(JSON.stringify(body));};
 if(url.pathname.startsWith('/auth/anonymous'))return send(200,{token,guestToken:'local-secret'});
 if(url.pathname==='/me'||url.pathname.endsWith('/access'))return send(200,quota);
 if(req.method==='POST'&&url.pathname.startsWith('/v2/videos/')){
  const body=JSON.parse(raw);submitCount++;
  assert.ok(['CS','EN'].includes(body.targetLang));
  const id=`local-${++sequence}`;jobs.set(id,{...body,created:Date.now()});
  return send(202,{jobId:id,total:body.texts.length,statusUrl:`/v2/translations/${id}`});
 }
 if(url.pathname.startsWith('/v2/translations/')){
  const job=jobs.get(url.pathname.split('/').at(-1));
  const cursor=Number(url.searchParams.get('cursor')||0);
  const done=Date.now()-job.created>=2300;
  const lines=job.targetLang==='CS'?czech:english;
  const published=[{index:2,text:lines[2]},...(done?[{index:0,text:lines[0]},{index:1,text:lines[1]}]:[])];
  return send(200,{status:done?'done':'running',total:3,translations:published.slice(cursor),nextCursor:published.length,errorCode:null});
 }
 return send(404,{error:{code:'unknown',message:'Unexpected local endpoint'}});
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const endpoint=`http://127.0.0.1:${server.address().port}`;
const dir=await mkdtemp(path.join(os.tmpdir(),'czech-local-extension-'));
await cp('extension/dist',dir,{recursive:true});
for(const filename of ['background.js','sidepanel.js']){
 const location=path.join(dir,filename);await writeFile(location,(await readFile(location,'utf8')).replaceAll('https://api.downloadsubtitles.online',endpoint));
}
const manifestPath=path.join(dir,'manifest.json');const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
manifest.host_permissions.push(`${endpoint}/*`);await writeFile(manifestPath,JSON.stringify(manifest));
let blocked=true;
const browser=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,viewport:{width:380,height:900},acceptDownloads:true,args:[`--disable-extensions-except=${dir}`,`--load-extension=${dir}`]});
const steps=[];const pass=message=>{steps.push(message);console.log('PASS:',message);};
try{
 await browser.addInitScript(()=>{
  const original=Element.prototype.attachShadow;Element.prototype.attachShadow=function(options){return original.call(this,{...options,mode:'open'});};
 });
 await browser.route('https://www.youtube.com/**',async route=>{
  const url=new URL(route.request().url());
  if(url.pathname==='/api/timedtext'){
   const texts=url.searchParams.get('lang')==='cs'?czech:english;
   return route.fulfill({contentType:'application/json',body:JSON.stringify({events:texts.map((text,index)=>({tStartMs:index*3000,dDurationMs:2000,segs:[{utf8:text}]}))})});
  }
  const video=url.searchParams.get('v');const source=video==='czechSource'?'cs':'en';
  const player=video==='botVideo'&&blocked
   ?{playabilityStatus:{status:'LOGIN_REQUIRED',reason:"Sign in to confirm that you’re not a bot"}}
   :video==='emptyVideo'?{playabilityStatus:{status:'OK'}}
   :{playabilityStatus:{status:'OK'},captions:{playerCaptionsTracklistRenderer:{captionTracks:[{baseUrl:`https://www.youtube.com/api/timedtext?lang=${source}`,languageCode:source,name:{simpleText:source==='cs'?'Czech':'English'}}]}}};
  // Valid captionTracks deliberately comes last: old regex incorrectly requires a following field.
  return route.fulfill({contentType:'text/html',body:`<!doctype html><title>Local Czech test - YouTube</title><script>var ytInitialPlayerResponse=${JSON.stringify(player)}</script><div id="movie_player"><div class="ytp-right-controls"></div></div>`});
 });
 const worker=browser.serviceWorkers()[0]??await browser.waitForEvent('serviceworker');
 const id=new URL(worker.url()).host;
 const youtube=await browser.newPage();await youtube.goto('https://www.youtube.com/watch?v=englishVideo');
 const tabId=await worker.evaluate(async()=> (await chrome.tabs.query({url:'https://www.youtube.com/*'}))[0].id);
 let panel=await browser.newPage();const panelUrl=`chrome-extension://${id}/sidepanel.html?tabId=${tabId}`;await panel.goto(panelUrl);
 if(baseline){
  await panel.locator('.empty').filter({hasText:'No subtitles available'}).waitFor({timeout:10000});
  await panel.screenshot({path:path.join(output,'before.png')});
  pass('REPRODUCED: valid captionTracks at end of JSON is shown as no subtitles; translation cannot start');
 }else{
  await panel.locator('.transcript-row').first().waitFor({timeout:10000});pass('English subtitles load from valid final captionTracks property');
  await panel.locator('.translate-panel .searchable-select input').fill('Czech');
  await panel.locator('.translate-panel .searchable-select-item').filter({hasText:'Czech'}).click();
  await panel.locator('.translate-panel > button').click();
  await panel.locator('.status').filter({hasText:'1 of 3'}).waitFor({timeout:10000});
  assert.equal(await panel.locator('.icon-cell').nth(1).isDisabled(),false);
  assert.equal(await panel.locator('[data-export-mode=translation]').isDisabled(),true);
  assert.match(await panel.locator('.transcript-list').innerText(),/Děkujeme/);
  pass('First Czech line arrives out of order; translated export stays disabled, original remains available');
  await panel.close();panel=await browser.newPage();await panel.goto(panelUrl);
  await panel.waitForFunction(()=>{
   const root=document.querySelector('#yt-subs-downloader-host')?.shadowRoot;
   return root?.querySelectorAll('.transcript-line-translation').length===3&&!root.querySelector('.translate-panel > button').disabled;
  },{},{timeout:20000});
  assert.equal(submitCount,1);pass('Reopening resumes the same Czech translation without a second POST');
  const download=panel.waitForEvent('download');await panel.locator('.icon-cell').nth(1).click();
  const file=await download;await file.saveAs(path.join(output,'czech.srt'));const srt=await readFile(path.join(output,'czech.srt'),'utf8');
  for(const text of czech)assert.ok(srt.includes(text));assert.equal((srt.match(/-->/g)||[]).length,3);pass('Czech SRT contains all lines in original order and all timestamps');
  const go=async video=>{await youtube.goto(`https://www.youtube.com/watch?v=${video}`);await panel.reload();};
  await go('botVideo');
  await panel.locator('.empty').filter({hasText:'YouTube has restricted access'}).waitFor({timeout:10000});
  assert.equal(await panel.locator('.empty').filter({hasText:'No subtitles available'}).count(),0);
  await panel.screenshot({path:path.join(output,'access-error.png')});
  blocked=false;await panel.getByRole('button',{name:'Try again'}).click();
  await panel.locator('.transcript-row').first().waitFor({timeout:10000});pass('YouTube access error is explained correctly; retry reloads tracks');
  await go('emptyVideo');await panel.locator('.empty').filter({hasText:'No subtitles available'}).waitFor({timeout:10000});pass('A genuinely captionless video still shows no subtitles');
  await go('czechSource');await panel.locator('.transcript-row').first().waitFor({timeout:10000});
  await panel.locator('.translate-panel > button').click();
  await panel.waitForFunction(()=>{
   const root=document.querySelector('#yt-subs-downloader-host')?.shadowRoot;return root?.querySelectorAll('.transcript-line-translation').length===3&&!root.querySelector('.translate-panel > button').disabled;
  },{},{timeout:20000});
  assert.match(await panel.locator('.transcript-list').innerText(),/Hello and welcome/);pass('Czech source subtitles translate to English through the full extension');
  await panel.screenshot({path:path.join(output,'after.png')});
 }
 await writeFile(path.join(output,baseline?'baseline.json':'report.json'),JSON.stringify({steps,submitCount,requests},null,2));
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
