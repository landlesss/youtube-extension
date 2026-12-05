import {incognitoExtension} from './incognito-harness.mjs';
import {mkdir,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
const out='/tmp/incognito-translation-live';await mkdir(out,{recursive:true});
const harness=await incognitoExtension('extension/dist');const yt=harness.youtube;const results=[];let panel;
try {
 const english=['Hello, welcome to this video.','The elephants have very long trunks.','Thank you for watching.'];
 const czech=['Dobrý den, vítejte u tohoto videa.','Sloni mají velmi dlouhé choboty.','Děkujeme za sledování.'];
 await yt.route('https://www.youtube.com/**',route=>{
  const url=new URL(route.request().url());const cs=url.searchParams.get('lang')==='cs'||url.searchParams.get('v')==='5MgBikgcWnY';
  if(url.pathname==='/api/timedtext')return route.fulfill({contentType:'application/json',body:JSON.stringify({events:(cs?czech:english).map((text,index)=>({tStartMs:index*3000,dDurationMs:2000,segs:[{utf8:text}]}))})});
  return route.fulfill({contentType:'text/html',body:`<title>Private live API check - YouTube</title><script>var ytInitialPlayerResponse=${JSON.stringify({playabilityStatus:{status:'OK'},captions:{playerCaptionsTracklistRenderer:{captionTracks:[{baseUrl:`https://www.youtube.com/api/timedtext?lang=${cs?'cs':'en'}`,languageCode:cs?'cs':'en',name:{simpleText:cs?'Czech':'English'}}]}}})}</script><div id="movie_player"><div class="ytp-right-controls"></div></div>`});
 });
 await yt.goto('https://www.youtube.com/watch?v=jNQXAC9IVRw');await yt.locator('#yt-subs-player-button').click();panel=await harness.attachPanel();
 await panel.wait('auditRoot.querySelectorAll(".transcript-row").length===3');
 const pick=async label=>panel.evaluate(`(()=>{const input=auditRoot.querySelector('.translate-panel input');input.focus();input.value=${JSON.stringify(label)};input.dispatchEvent(new Event('input',{bubbles:true}));[...auditRoot.querySelectorAll('.translate-panel .searchable-select-item')].find(item=>item.textContent===${JSON.stringify(label)}).dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true}));})()`);
 for(const label of (process.argv.includes('--youtube-only')?[]:['Czech','German','Russian'])){
  await pick(label);await panel.evaluate('auditRoot.querySelector(".translate-panel > button").click()');
  await panel.wait('auditRoot.querySelectorAll(".transcript-line-translation").length===3&&!auditRoot.querySelector(".translate-panel > button").disabled',180000);
  const outcome=await panel.evaluate('({status:auditRoot.querySelector(".status").textContent,translations:[...auditRoot.querySelectorAll(".transcript-line-translation")].map(row=>row.textContent)})');
  assert.equal(outcome.status,'');assert.ok(outcome.translations.every(Boolean));
  if(label==='Czech')assert.match(outcome.translations.join(' '),/[ěščřžýáíéůúťďň]/i);
  if(label==='Russian')assert.match(outcome.translations.join(' '),/[а-яё]/i);
  results.push({name:`en → ${label}`,result:'PASS',translations:outcome.translations});console.log(JSON.stringify(results.at(-1)));
 }
 if(!process.argv.includes('--youtube-only')) {
 await panel.evaluate('globalThis.previousList=auditRoot.querySelector(".transcript-list")');
 await yt.goto('https://www.youtube.com/watch?v=5MgBikgcWnY');
 await panel.wait('auditRoot.querySelector(".transcript-list")!==globalThis.previousList&&auditRoot.querySelectorAll(".transcript-row").length===3');
 await panel.evaluate('auditRoot.querySelector(".translate-panel > button").click()');
 await panel.wait('auditRoot.querySelectorAll(".transcript-line-translation").length===3&&!auditRoot.querySelector(".translate-panel > button").disabled',180000);
 const outcome=await panel.evaluate('({status:auditRoot.querySelector(".status").textContent,translations:[...auditRoot.querySelectorAll(".transcript-line-translation")].map(row=>row.textContent)})');
 assert.equal(outcome.status,'');assert.match(outcome.translations.join(' '),/welcome|elephants|watching/i);results.push({name:'cs → en',result:'PASS',translations:outcome.translations});console.log(JSON.stringify(results.at(-1)));
 await panel.screenshot(`${out}/translated.png`);
 }
 // Test live YouTube separately; a loaded document alone is not a successful caption test.
 await yt.unroute('https://www.youtube.com/**');
 await panel.evaluate('globalThis.livePreviousList=auditRoot.querySelector(".transcript-list")');
 await yt.goto('https://www.youtube.com/watch?v=H14bBuluwB8',{waitUntil:'domcontentloaded',timeout:60000});
 let contentReady=false;
 for(let attempt=0;attempt<100;attempt++) {
  contentReady=await harness.probe.evaluate(async id=>{try{const state=await chrome.tabs.sendMessage(id,{type:'GET_VIDEO_STATE'});return !!state?.videoId;}catch{return false;}},harness.tabId);
  if(contentReady)break;
  await yt.waitForTimeout(200);
 }
 console.log('Live content script ready:',contentReady);
 const playback=await yt.evaluate(()=>({status:window.ytInitialPlayerResponse?.playabilityStatus?.status,reason:window.ytInitialPlayerResponse?.playabilityStatus?.reason}));
 let live;
 try {
  await panel.wait('auditRoot.querySelector(".transcript-list")!==globalThis.livePreviousList&&(auditRoot.querySelectorAll(".transcript-row").length>0||(auditRoot.querySelector("[role=alert]")&&!auditRoot.querySelector("[role=alert]").textContent.includes("Receiving end does not exist")))',90000);
  const state=await panel.evaluate('({rows:auditRoot.querySelectorAll(".transcript-row").length,error:auditRoot.querySelector("[role=alert]")?.textContent})');
  if(!state.rows)live={name:'Live YouTube subtitles in incognito',result:'BLOCKED',playback,contentReady,error:state.error};
  else {
   await pick('Czech');await panel.evaluate('auditRoot.querySelector(".translate-panel > button").click()');
   await panel.wait('auditRoot.querySelectorAll(".transcript-line-translation").length===auditRoot.querySelectorAll(".transcript-row").length&&!auditRoot.querySelector(".translate-panel > button").disabled',180000);
   const final=await panel.evaluate('({status:auditRoot.querySelector(".status").textContent,translated:[...auditRoot.querySelectorAll(".transcript-line-translation")].filter(row=>row.textContent.trim()).length})');
   assert.equal(final.status,'');assert.equal(final.translated,state.rows);
   live={name:'Live YouTube captions → actual Czech translation in incognito',result:'PASS',rows:state.rows,playback};
  }
 }catch(error){live={name:'Live YouTube subtitles in incognito',result:'BLOCKED',playback,error:error.message.slice(0,600)};}
 results.push(live);console.log(JSON.stringify(live));
 await yt.screenshot({path:`${out}/youtube-access.png`});await panel.screenshot(`${out}/live-panel.png`);
 await writeFile(`${out}/${process.argv.includes('--youtube-only')?'youtube-only':'report'}.json`,JSON.stringify({realIncognito:true,realTranslationApi:!process.argv.includes('--youtube-only'),subtitleInputs:'Controlled test captions; live YouTube checked separately',results},null,2));
} finally {await harness.close();}
