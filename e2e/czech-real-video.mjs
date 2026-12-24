import {chromium} from 'playwright';
import path from 'node:path';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const output='/tmp/czech-real-video';
const videoId=process.argv[2]||'jNQXAC9IVRw';
await fs.mkdir(output,{recursive:true});
const context=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,viewport:{width:380,height:900},acceptDownloads:true,args:[`--disable-extensions-except=${path.resolve('extension/dist')}`,`--load-extension=${path.resolve('extension/dist')}`]});
await context.grantPermissions(['clipboard-read','clipboard-write']);
const steps=[]; const pass=step=>{steps.push(step);console.log('PASS:',step);};
try {
const worker=context.serviceWorkers()[0]??await context.waitForEvent('serviceworker');
const id=new URL(worker.url()).host;
let posts=0;
await context.exposeBinding('countTranslationPost',()=>{posts++;});
await context.addInitScript(()=>{
 window.testFetches=[];
 const fetchOriginal=window.fetch;
 window.fetch=async function(input,init) {
  window.testFetches.push({path:String(input).split('?')[0],method:init?.method});
  if(init?.method==='POST'&&String(input).includes('/v2/videos/')) await window.countTranslationPost();
  return fetchOriginal.call(this,input,init);
 };
 const original=Element.prototype.attachShadow;
 Element.prototype.attachShadow=function(options){return original.call(this,{...options,mode:'open'});};
});
const yt=await context.newPage();
await yt.goto(`https://www.youtube.com/watch?v=${videoId}`,{waitUntil:'domcontentloaded',timeout:60000});
const tabId=await worker.evaluate(async()=> (await chrome.tabs.query({url:'https://www.youtube.com/*'}))[0].id);
let page=await context.newPage();
const panelUrl=`chrome-extension://${id}/sidepanel.html?tabId=${tabId}`;
await page.goto(panelUrl);
await page.locator('.transcript-row').first().waitFor({timeout:60000});
const rowCount=await page.locator('.transcript-row').count();
assert.ok(rowCount>0);
pass(`Actual YouTube transcript loaded: ${rowCount} cues`);
const exportButtons=()=>page.locator('.icon-cell');
const originalDownload=page.waitForEvent('download');
await exportButtons().nth(1).click();
const original=await originalDownload; const originalPath=path.join(output,'original.srt');await original.saveAs(originalPath);
const originalText=await fs.readFile(originalPath,'utf8');assert.match(originalText,/-->/);
pass('Original SRT downloaded with timestamps');
const target=page.locator('.translate-panel .searchable-select input').first();
await target.fill('Czech');
await page.locator('.translate-panel .searchable-select-item').filter({hasText:'Czech'}).first().click();
await page.locator('.translate-panel > button').click();
await page.locator('.transcript-line-translation').first().waitFor({timeout:180000});
await page.waitForFunction(()=>{
 const s=document.querySelector('#yt-subs-downloader-host')?.shadowRoot;
 return s?.querySelector('.quota-line:not(.hidden)')&&s?.querySelector('.transcript-line-translation')&&!s.querySelector('.translate-panel > button').disabled;
},{},{timeout:180000});
assert.equal(posts,1);
assert.equal(await page.locator('.transcript-row').count(),rowCount);
assert.match(await page.locator('.transcript-list').innerText(),/[ěščřžýáíéůúťďň]/i);
pass('Actual YouTube subtitles translated to Czech through the installed 0.2.9 build');
const translatedDownload=page.waitForEvent('download');await exportButtons().nth(1).click();
const translated=await translatedDownload;await translated.saveAs(path.join(output,'translated.srt'));
const text=await fs.readFile(path.join(output,'translated.srt'),'utf8');assert.match(text,/[ěščřžýáíéůúťďň]/i);assert.equal((text.match(/-->/g)||[]).length,rowCount);
pass('Full translated SRT downloaded with every original timestamp');
await page.screenshot({path:path.join(output,'completed.png')});
await fs.writeFile(path.join(output,'report.json'),JSON.stringify({result:'PASS',steps,posts,rowCount},null,2));
} catch(error) {
 console.log('FULL CYCLE FAILED:',error.message);
 for(const tab of context.pages()) if(tab.url().includes('youtube.com/watch')) {
  console.log('YouTube diagnostics:',{url:tab.url(),title:await tab.title()});
  await tab.screenshot({path:path.join(output,'youtube.png')}).catch(()=>{});
 }
 for(const page of context.pages()) {
  if(page.url().includes('/sidepanel.html')) {
   console.log('Panel text:',(await page.locator('body').innerText().catch(()=>'' )).slice(0,200));
   console.log('Shadow text:',await page.evaluate(()=>document.querySelector('#yt-subs-downloader-host')?.shadowRoot?.textContent?.slice(-1600)).catch(()=>''));
   await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
  }
 }
 throw error;
} finally {await context.close();}
