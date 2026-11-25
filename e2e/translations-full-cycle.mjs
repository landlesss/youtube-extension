import {chromium} from 'playwright';
import path from 'node:path';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
const output='/tmp/yt-translations-full-cycle';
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
await yt.goto('https://www.youtube.com/watch?v=jNQXAC9IVRw',{waitUntil:'domcontentloaded',timeout:60000});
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
await target.fill('Russian');
await page.locator('.translate-panel .searchable-select-item').filter({hasText:'Russian'}).first().click();
await page.locator('.translate-panel > button').click();
let savedJob = false;
for (let attempt=0; attempt<90; attempt++) {
 savedJob=await worker.evaluate(async()=>{
  const values=await chrome.storage.local.get(null);
  return Object.entries(values).some(([key,value])=>key.startsWith('translationV2:')&&typeof value.statusUrl==='string');
 });
 if(savedJob) break;
 await page.waitForTimeout(500);
}
assert.equal(savedJob,true,'Server job must be persisted before panel close');
assert.equal(posts,1);
await page.close();
pass('Panel closed with a persisted translation job');
page=await context.newPage();await page.goto(panelUrl);
await page.locator('.transcript-line-translation').first().waitFor({timeout:180000});
await page.waitForFunction(()=>{
 const s=document.querySelector('#yt-subs-downloader-host')?.shadowRoot;
 return s?.querySelector('.quota-line:not(.hidden)')&&s?.querySelector('.transcript-line-translation')&&!s.querySelectorAll('.icon-cell')[1].disabled;
},{},{timeout:180000});
assert.equal(posts,1);
assert.equal(await page.locator('.transcript-row').count(),rowCount);
assert.match(await page.locator('.transcript-list').innerText(),/[а-яё]/i);
pass('Reopened panel resumed the same real job, all cues translated, no duplicate POST');
const translatedDownload=page.waitForEvent('download');await exportButtons().nth(1).click();
const translated=await translatedDownload;await translated.saveAs(path.join(output,'translated.srt'));
const text=await fs.readFile(path.join(output,'translated.srt'),'utf8');assert.match(text,/[а-яё]/i);assert.equal((text.match(/-->/g)||[]).length,rowCount);
pass('Full translated SRT downloaded with every original timestamp');
await page.locator('.btn-row button').filter({hasText:/Original/}).click();
const bilingualDownload=page.waitForEvent('download');await exportButtons().nth(1).click();
const bilingual=await bilingualDownload;await bilingual.saveAs(path.join(output,'bilingual.srt'));
const bilingualText=await fs.readFile(path.join(output,'bilingual.srt'),'utf8');assert.match(bilingualText,/[а-яё]/i);assert.ok(bilingualText.includes(originalText.split('\n').find(line=>/[a-z]{3}/i.test(line))));
pass('Bilingual export contains original text and translation');
for(const format of ['vtt','txt']) {
 await page.locator('.format-select-overlay').selectOption(format);
 const event=page.waitForEvent('download');await exportButtons().nth(1).click();
 const file=await event;const targetPath=path.join(output,`bilingual.${format}`);await file.saveAs(targetPath);
 const content=await fs.readFile(targetPath,'utf8');
 assert.match(content,/[а-яё]/i);
 if(format==='vtt') {assert.ok(content.startsWith('WEBVTT'));assert.equal((content.match(/-->/g)||[]).length,rowCount);}
 else assert.equal(content.includes('-->'),false);
 pass(`${format.toUpperCase()} bilingual download validated`);
}
await exportButtons().nth(2).click();
await page.locator('.status').filter({hasText:'Copied'}).waitFor();
const clipboard=await page.evaluate(()=>navigator.clipboard.readText());
assert.equal(clipboard,await fs.readFile(path.join(output,'bilingual.txt'),'utf8'));
pass('Copy action writes the full bilingual text to the actual clipboard');
await page.screenshot({path:path.join(output,'completed.png')});
await yt.goto('https://www.youtube.com/watch?v=H14bBuluwB8',{waitUntil:'domcontentloaded',timeout:60000});
await page.waitForFunction(()=>!document.querySelector('#yt-subs-downloader-host')?.shadowRoot?.querySelector('.transcript-line-translation'),{},{timeout:60000});
await page.locator('.transcript-row').first().waitFor({timeout:60000});
assert.equal(posts,1);
pass('New YouTube video reset translation without starting another job');
await page.screenshot({path:path.join(output,'new-video.png')});
await fs.writeFile(path.join(output,'report.json'),JSON.stringify({result:'PASS',steps,posts,rowCount},null,2));
} catch(error) {
 console.log('FULL CYCLE FAILED:',error.message);
 for(const page of context.pages()) {
  if(page.url().includes('/sidepanel.html')) {
   console.log('Panel text:',(await page.locator('body').innerText().catch(()=>'' )).slice(0,200));
   console.log('Shadow text:',await page.evaluate(()=>document.querySelector('#yt-subs-downloader-host')?.shadowRoot?.textContent?.slice(-1600)).catch(()=>''));
   await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
  }
 }
 throw error;
} finally {await context.close();}
