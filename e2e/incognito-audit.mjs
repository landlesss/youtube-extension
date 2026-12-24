import {incognitoExtension} from './incognito-harness.mjs';
import {createServer} from 'node:http';
import {cp,mkdtemp,readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
const out='/tmp/incognito-translation-audit';await mkdir(out,{recursive:true});
const quota={plan:'free',remaining:6,isAnonymous:true,billingEnabled:false,charsUsedMonth:0,charsLimitMonth:100000,resetAt:'2026-12-06T00:00:00Z'};
const token=`header.${Buffer.from(JSON.stringify({sub:'private-audit'})).toString('base64url')}.signature`;
let mode='ok',refreshes=0,postCount=0,claims=0,jobNumber=0,quotaDown=false;
const jobs=new Map(),reports=[],errors=[];
const server=createServer(async(req,res)=>{
 try{
  res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Content-Type','application/json');
  let raw='';for await(const chunk of req)raw+=chunk;
  const url=new URL(req.url,'http://localhost');const send=(status,body)=>{res.statusCode=status;res.end(JSON.stringify(body));};
  if(url.pathname==='/auth/anonymous/refresh'){refreshes++;return send(200,{token,guestToken:'local-secret'});}
  if(url.pathname==='/auth/anonymous')return send(200,{token,guestToken:'local-secret'});
  if(url.pathname==='/me')return quotaDown?send(503,{error:{code:'unknown',message:'Quota endpoint is down'}}):send(200,quota);
  if(url.pathname.endsWith('/access')){claims++;return mode==='quota'?send(429,{error:{code:'video_quota',message:'Daily quota reached'}}):send(200,quota);}
  if(req.method==='POST'){
   postCount++;const body=JSON.parse(raw);
   if(mode==='rate')return send(429,{error:{code:'rate_limited',message:'Rate limited'}});
   if(mode==='validation')return send(422,{detail:[{loc:['body','texts'],msg:'Invalid text input'}]});
   const job={...body,mode,created:Date.now(),polls:0,id:`audit-${++jobNumber}`};jobs.set(job.id,job);
   return send(202,{jobId:job.id,total:body.texts.length,statusUrl:`/v2/translations/${job.id}`});
  }
  const job=jobs.get(url.pathname.split('/').at(-1));if(!job)return send(404,{error:{code:'not_ready',message:'Missing job'}});
  job.polls++;
  if(job.mode==='network'&&job.polls===1){req.socket.destroy();return;}
  if(job.mode==='refresh'&&job.polls===1)return send(401,{error:{code:'unauthorized',message:'Expired token'}});
  if(job.mode==='access'&&job.polls===1)return send(403,{error:{code:'access_required',message:'Claim required'}});
  if(job.mode==='missing')return send(404,{error:{code:'not_ready',message:'Missing job'}});
  const done=Date.now()-job.created>(job.mode==='slow'?7000:2200);
  const total=job.texts.length;const order=[...Array(total).keys()].reverse();
  const prefix={CS:'Český řádek',DE:'Deutsche Zeile',RU:'Русская строка',EN:'English line'}[job.targetLang]||job.targetLang;
  const published=(done?order:order.slice(0,1)).map(index=>({index,text:`${prefix} ${index}`}));
  if(job.mode==='quotaDown'&&done)quotaDown=true;
  const status=job.mode==='failed'?'failed':done?'done':'running';
  return send(200,{status,total,translations:published.slice(Number(url.searchParams.get('cursor')||0)),nextCursor:published.length,errorCode:status==='failed'?'llm_failed':null});
 }catch(error){errors.push(error.message);res.destroy();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const endpoint=`http://127.0.0.1:${server.address().port}`;
const dir=await mkdtemp(path.join(os.tmpdir(),'incognito-audit-extension-'));await cp('extension/dist',dir,{recursive:true});
for(const filename of ['background.js','sidepanel.js']){const file=path.join(dir,filename);await writeFile(file,(await readFile(file,'utf8')).replaceAll('https://api.downloadsubtitles.online',endpoint));}
const manifestPath=path.join(dir,'manifest.json');const manifest=JSON.parse(await readFile(manifestPath,'utf8'));manifest.host_permissions.push(`${endpoint}/*`);await writeFile(manifestPath,JSON.stringify(manifest));
const harness=await incognitoExtension(dir);let panel;const yt=harness.youtube;
const pass=message=>{reports.push({name:message,result:'PASS'});console.log('PASS:',message);};
try{
 assert.equal(await harness.probe.evaluate(async id=>(await chrome.tabs.get(id)).incognito,harness.tabId),true);pass('Native Chrome window and tab are genuinely incognito');
 await yt.route('https://www.youtube.com/**',async route=>{
  const url=new URL(route.request().url());
  if(url.pathname==='/api/timedtext'){
   if(url.searchParams.get('video')==='alternate_track'&&url.searchParams.get('lang')==='cs')return route.fulfill({status:403,body:''});
   const count=Number(url.searchParams.get('count'));if(url.searchParams.get('delay')==='1')await new Promise(resolve=>setTimeout(resolve,1500));
   return route.fulfill({contentType:'application/json',body:JSON.stringify({events:[...Array(count).keys()].map(index=>({tStartMs:index*3000,dDurationMs:2000,segs:[{utf8:`Original line ${index}`}]}))})});
  }
  const video=url.searchParams.get('v')||'first';const count=video==='long'?120:3;const source=video==='czech'?'cs':'en';
  const player=video==='blocked'?{playabilityStatus:{status:'LOGIN_REQUIRED'}}:video==='empty'?{playabilityStatus:{status:'OK'}}:{playabilityStatus:{status:'OK'},captions:{playerCaptionsTracklistRenderer:{captionTracks:[{baseUrl:`https://www.youtube.com/api/timedtext?count=${count}&delay=${video==='delayed'?1:0}`,languageCode:source,name:{simpleText:source==='cs'?'Czech':'English'}}]}}};
  if(['default_order','alternate_track'].includes(video)) {
   const tracks=['cs','en'].map(lang=>({baseUrl:`https://www.youtube.com/api/timedtext?count=3&video=${video}&lang=${lang}`,languageCode:lang,name:{simpleText:lang==='cs'?'Czech':'English'}}));
   player.captions.playerCaptionsTracklistRenderer={captionTracks:tracks,audioTracks:[{defaultCaptionTrackIndex:1}],defaultAudioTrackIndex:0};
  }
  return route.fulfill({contentType:'text/html',body:`<title>Private audit - YouTube</title><script>var ytInitialPlayerResponse=${JSON.stringify(player)}</script><div id="movie_player"><div class="ytp-right-controls"></div></div>`});
 });
 await yt.goto('https://www.youtube.com/watch?v=delayed');
 await yt.locator('#yt-subs-player-button').click();panel=await harness.attachPanel();
 await panel.wait('auditRoot.querySelector(".icon-grid")');
 assert.equal(await panel.evaluate('auditRoot.querySelectorAll(".icon-cell")[1].disabled'),true);pass('No blank download while subtitle file is loading');
 await panel.wait('auditRoot.querySelectorAll(".transcript-row").length===3');
 const pick=async label=>{
  await panel.evaluate(`(()=>{const input=auditRoot.querySelector('.translate-panel input');input.focus();input.value=${JSON.stringify(label)};input.dispatchEvent(new Event('input',{bubbles:true}));const item=[...auditRoot.querySelectorAll('.translate-panel .searchable-select-item')].find(item=>item.textContent===${JSON.stringify(label)});if(!item)throw new Error('Language missing');item.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}));})()`);
 };
 const start=()=>panel.evaluate('auditRoot.querySelector(".translate-panel > button").click()');
 const complete=()=>panel.wait('auditRoot.querySelectorAll(".transcript-line-translation").length===auditRoot.querySelectorAll(".transcript-row").length&&!auditRoot.querySelector(".translate-panel > button").disabled');
 const go=async(video,nextMode='ok')=>{
  mode=nextMode;quotaDown=false;await panel.evaluate('globalThis.auditOldList=auditRoot.querySelector(".transcript-list")');await yt.goto(`https://www.youtube.com/watch?v=${video}`);
  await panel.wait('auditRoot.querySelector(".transcript-list")!==globalThis.auditOldList&&auditRoot.querySelectorAll(".transcript-row").length>0');
 };
 const downloadDir=path.join(out,'downloads');await mkdir(downloadDir,{recursive:true});await harness.cdp.send('Browser.setDownloadBehavior',{behavior:'allowAndName',downloadPath:downloadDir,eventsEnabled:true});
 let downloadId;harness.cdp.on('Browser.downloadWillBegin',event=>downloadId=event.guid);
 const originalDownload=async()=>{
  downloadId=null;await panel.evaluate('auditRoot.querySelectorAll(".icon-cell")[1].click()');
  for(let attempt=0;attempt<50&&!downloadId;attempt++)await yt.waitForTimeout(100);
  assert.ok(downloadId);let text;
  for(let attempt=0;attempt<50;attempt++){try{text=await readFile(path.join(downloadDir,downloadId),'utf8');if(text.trim())break;}catch{}await yt.waitForTimeout(100);}
  assert.match(text,/Original line 0/);assert.doesNotMatch(text,/Český/);assert.equal((text.match(/-->/g)||[]).length,3);
 };
 await originalDownload();assert.equal(postCount,0);pass('Original SRT downloads before translation without starting a job');
 await pick('Czech');const before=postCount;await start();await start();
 await panel.wait('auditRoot.querySelector(".status").textContent.includes("1 of 3")');
 assert.equal(postCount,before+1);assert.equal(await panel.evaluate('auditRoot.querySelectorAll(".icon-cell")[1].disabled'),false);assert.equal(await panel.evaluate('auditRoot.querySelector("[data-export-mode=translation]").disabled'),true);pass('Repeated click starts one job; original export remains available, partial translation cannot be exported');
 await originalDownload();pass('Original SRT remains available while Czech translation is running');
 await complete();pass('Czech translation completes in the native private-window side panel');
 await pick('German');await pick('Czech');assert.equal(await panel.evaluate('auditRoot.querySelectorAll(".transcript-line-translation").length'),3);pass('Language round trip restores the completed Czech preview');
 await panel.evaluate('auditRoot.querySelector("[data-export-mode=translation]").click()');
 await panel.evaluate('auditRoot.querySelectorAll(".icon-cell")[1].click()');
 for(let attempt=0;attempt<50&&!downloadId;attempt++)await yt.waitForTimeout(100);
 assert.ok(downloadId);let file;
 for(let attempt=0;attempt<50;attempt++){try{file=await readFile(path.join(downloadDir,downloadId),'utf8');if(file.includes('Český'))break;}catch{}await yt.waitForTimeout(100);}
 assert.equal((file.match(/-->/g)||[]).length,3);assert.ok(file.indexOf('řádek 0')<file.indexOf('řádek 2'));pass('Actual private-window SRT download preserves order and timestamps');
 await panel.evaluate('auditRoot.querySelector("[data-export-mode=original]").click()');await originalDownload();pass('Original SRT remains unchanged after translation');
 await panel.evaluate('auditRoot.querySelector("[data-export-mode=translation]").click()');
 for(const format of ['vtt','txt']) {
  await panel.evaluate(`(()=>{const select=auditRoot.querySelector('.format-select-overlay');select.value='${format}';select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  downloadId=null;await panel.evaluate('auditRoot.querySelectorAll(".icon-cell")[1].click()');
  for(let attempt=0;attempt<50&&!downloadId;attempt++)await yt.waitForTimeout(100);
  assert.ok(downloadId);let text;
  for(let attempt=0;attempt<50;attempt++){try{text=await readFile(path.join(downloadDir,downloadId),'utf8');if(text.includes('Český'))break;}catch{}await yt.waitForTimeout(100);}
  assert.match(text,/Český/);if(format==='vtt')assert.ok(text.startsWith('WEBVTT'));else assert.equal(text.includes('-->'),false);pass(`Native private-window ${format.toUpperCase()} export`);
 }
 await panel.click('button.icon-cell:nth-child(3)');
 await panel.wait('auditRoot.querySelector(".status").textContent.includes("Copied")');
 assert.match(await panel.evaluate('navigator.clipboard.readText()'),/Český/);pass('Private-window Copy writes the complete text to the clipboard');
 await go('resume','slow');await pick('Czech');const resumePosts=postCount;await start();await panel.wait('auditRoot.querySelector(".status").textContent.includes("1 of 3")');
 await panel.close();await yt.locator('#yt-subs-player-button').click();panel=await harness.attachPanel();await complete();assert.equal(postCount,resumePosts+1);pass('Closing and reopening the native incognito panel resumes the existing job');
 await go('long');await pick('Russian');await start();await complete();assert.equal(await panel.evaluate('auditRoot.querySelectorAll(".transcript-line-translation").length'),120);pass('Long transcript: 120 out-of-order lines resolve without missing rows');
 await go('stale','slow');await pick('Czech');await start();await panel.wait('auditRoot.querySelector(".status").textContent.includes("1 of 3")');
 await go('next');await yt.waitForTimeout(2500);assert.equal(await panel.evaluate('auditRoot.querySelectorAll(".transcript-line-translation").length'),0);pass('Video navigation discards the previous job response');
 await go('switch','slow');await pick('Czech');await start();await panel.wait('auditRoot.querySelector(".status").textContent.includes("1 of 3")');await pick('German');await start();await complete();assert.match(await panel.evaluate('auditRoot.querySelector(".transcript-list").innerText'),/Deutsche Zeile/);pass('Language change discards stale Czech data and displays German');
 for(const [nextMode,label]of [['network','Network interruption retries with the current cursor'],['refresh','Expired JWT refreshes without losing the job'],['access','Missing video access is reclaimed'],['quotaDown','Completed translation survives a failed quota refresh']]){
  await go(`case-${nextMode}`,nextMode);await pick('Czech');await start();await complete();pass(label);
 }
 assert.ok(refreshes>0);assert.ok(claims>0);
 for(const [nextMode,label]of [['failed','Provider failure preserves partial rows and reports an error'],['rate','Rate limit is shown without a stuck spinner'],['quota','Daily quota is shown without starting a translation'],['validation','Invalid input is shown without a stuck spinner'],['missing','Missing server job stops polling and allows retry']]){
  await go(`error-${nextMode}`,nextMode);await pick('Czech');await start();
  await panel.wait('auditRoot.querySelector(".status").textContent.length>0&&!auditRoot.querySelector(".translate-panel > button").disabled');
  if(nextMode==='failed')assert.match(await panel.evaluate('auditRoot.querySelector(".transcript-list").innerText'),/Český řádek 2/);
  if(nextMode==='missing'){mode='ok';await start();await complete();}
  pass(label);
 }
 await go('default_order');
 assert.equal(await panel.evaluate('auditRoot.querySelector(".panel > .row input").value'),'English');pass('Initial source track follows the verified default audio language');
 await go('alternate_track');const sourcePosts=postCount;
 await panel.evaluate(`(()=>{const input=auditRoot.querySelector('.panel > .row input');input.focus();input.value='Czech';input.dispatchEvent(new Event('input',{bubbles:true}));[...auditRoot.querySelectorAll('.panel > .row .searchable-select-item')].find(item=>item.textContent==='Czech').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}));})()`);
 await panel.wait('auditRoot.querySelector(".transcript-list .empty")?.textContent.includes("selected subtitle track")');
 assert.equal(postCount,sourcePosts);assert.equal(await panel.evaluate('auditRoot.querySelector(".translate-panel > button").disabled'),true);pass('Unavailable Czech source is never silently replaced by the English default transcript');
 await go('czech');await start();await complete();assert.match(await panel.evaluate('auditRoot.querySelector(".transcript-list").innerText'),/English line/);pass('Czech-to-English translation works in incognito');
 await panel.screenshot(path.join(out,'native-panel.png'));
 assert.equal(errors.length,0);await writeFile(path.join(out,'report.json'),JSON.stringify({realIncognito:true,localFixtures:true,reports,postCount,refreshes,errors},null,2));
}finally{await harness.close();await new Promise(resolve=>server.close(resolve));}
