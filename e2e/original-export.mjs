import {chromium} from 'playwright';
import {createRequire} from 'node:module';
import {readFile,mkdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
const {build}=createRequire(new URL('../extension/package.json',import.meta.url))('esbuild');
const built=await build({stdin:{contents:`export { SubtitlePanel } from './extension/src/content/ui'; export { serializeCues } from './extension/src/lib/youtube'; export { downloadTextFile } from './extension/src/lib/download';`,resolveDir:process.cwd()},bundle:true,write:false,format:'iife',globalName:'app'});
const browser=await chromium.launch({headless:true});
const cases=[];
try {
 for(const [language,width]of [['en',360],['ru',260],['ru',480]]){
  const messages=JSON.parse(await readFile(`extension/_locales/${language}/messages.json`,'utf8'));
  const page=await browser.newPage({viewport:{width,height:950}});await page.setContent('<body style="margin:0"></body>');
  await page.evaluate(messages=>{
   const attach=Element.prototype.attachShadow;Element.prototype.attachShadow=function(options){return attach.call(this,{...options,mode:'open'});};
   window.chrome={runtime:{getURL:x=>x},i18n:{getMessage:(key,args)=>{let text=messages[key]?.message??key;const values=Array.isArray(args)?args:args?[args]:[];for(const [name,placeholder]of Object.entries(messages[key]?.placeholders??{}))text=text.replaceAll(`$${name.toUpperCase()}$`,values[Number(placeholder.content.slice(1))-1]??'');return text;}}};
  },messages);
  await page.addScriptTag({content:built.outputFiles[0].text});
  await page.evaluate(()=>{
   const original=[{start:1.25,end:2.5,text:'Original English line.'},{start:5,end:7.25,text:'Second original line.'}];
   const translated=original.map((cue,index)=>({...cue,text:['Původní český řádek.','Druhý český řádek.'][index]}));
   window.original=original;window.translateCalls=0;window.downloads=[];
   const callbacks={onLoadTranscript:async()=>original,onSeek:()=>{},onCopy:async cues=>{window.copied=cues;},onDownload:async(cues,format,suffix)=>{
    downloads.push({cues,format,suffix});app.downloadTextFile(`test.${suffix}.${format}`,app.serializeCues(cues,format));
   },onTranslate:async(track,target,onProgress)=>{
    translateCalls++;onProgress({original,translated:[translated[0],{...translated[1],text:''}],completed:1,total:2});
    return new Promise(resolve=>window.finish=()=>resolve({original,translated}));
   }};
   window.panel=new app.SubtitlePanel(callbacks);panel.renderTracks([{name:'English',languageCode:'en',isDefault:true}],null);
  });
  await page.locator('.transcript-row').first().waitFor();
  const mode=value=>page.locator(`[data-export-mode="${value}"]`);
  const download=async format=>{
   await page.locator('.format-select-overlay').selectOption(format);
   const event=page.waitForEvent('download');await page.locator('.icon-cell').nth(1).click();const file=await event;
   return {name:file.suggestedFilename(),text:await readFile(await file.path(),'utf8')};
  };
  assert.equal(await mode('original').getAttribute('aria-pressed'),'true');
  assert.ok(await mode('translation').isDisabled());assert.ok(await mode('bilingual').isDisabled());
  for(const format of ['srt','vtt','txt']){
   const file=await download(format);assert.equal(file.name,`test.en.${format}`);
   assert.ok(file.text.includes('Original English line.'));assert.ok(file.text.includes('Second original line.'));assert.ok(!file.text.includes('český'));
   if(format==='srt')assert.match(file.text,/00:00:01,250 --> 00:00:02,500/);
   if(format==='vtt')assert.match(file.text,/WEBVTT[\s\S]*00:00:01\.250 --> 00:00:02\.500/);
   if(format==='txt')assert.equal(file.text,'Original English line.\nSecond original line.');
  }
  assert.equal(await page.evaluate(()=>translateCalls),0,'Original downloads never start translation');
  const label=messages.langName_CS.message;
  await page.locator('.translate-panel .searchable-select input').fill(label);
  await page.locator('.translate-panel .searchable-select-item').filter({hasText:label}).first().click();
  await page.locator('.translate-panel > button').click();await page.waitForFunction(()=>!!window.finish);
  assert.ok(await mode('translation').isDisabled());assert.ok(await mode('bilingual').isDisabled());
  assert.equal(await page.locator('.icon-cell').nth(1).isDisabled(),false);
  await mode('original').click();
  const during=await download('srt');assert.match(during.text,/Original English line/);assert.doesNotMatch(during.text,/český/);
  await page.locator('.icon-cell').nth(2).click();assert.equal(await page.evaluate(()=>copied[0].text),'Original English line.');
  await page.evaluate(()=>finish());await page.waitForFunction(()=>!document.querySelector('#yt-subs-downloader-host').shadowRoot.querySelector('[data-export-mode=translation]').disabled);
  assert.equal(await mode('original').getAttribute('aria-pressed'),'true','Explicit original choice is preserved at completion');
  const after=await download('srt');assert.equal(after.text,during.text);
  await mode('translation').click();const translated=await download('srt');assert.equal(translated.name,'test.cs.srt');assert.match(translated.text,/Původní český/);assert.doesNotMatch(translated.text,/Original English/);
  await mode('bilingual').click();const bilingual=await download('srt');assert.equal(bilingual.name,'test.en-cs.bilingual.srt');assert.match(bilingual.text,/Original English line\.\nPůvodní český/);
  await mode('original').click();await page.locator('.icon-cell').nth(3).click();
  assert.equal(await page.locator('.translate-panel').isVisible(),false);assert.equal(await mode('original').isVisible(),true);
  const hidden=await download('txt');assert.equal(hidden.text,'Original English line.\nSecond original line.');
  await page.locator('.icon-cell').nth(3).click();await mode('original').click();await page.locator('.translate-panel > button').click();
  await page.waitForFunction(()=>translateCalls===2);await page.evaluate(()=>finish());
  await page.waitForFunction(()=>!document.querySelector('#yt-subs-downloader-host').shadowRoot.querySelector('[data-export-mode=translation]').disabled);
  assert.equal(await mode('original').getAttribute('aria-pressed'),'true','Original chosen before starting translation is preserved');
  const bounds=await page.locator('[data-export-mode]').evaluateAll(nodes=>nodes.map(node=>{const r=node.getBoundingClientRect();return {left:r.left,right:r.right};}));
  assert.ok(bounds.every(r=>r.left>=0&&r.right<=width));assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await mkdir('/tmp/original-export',{recursive:true});await page.screenshot({path:`/tmp/original-export/${language}-${width}.png`,fullPage:true});
  cases.push({language,width,result:'PASS',checks:['original SRT/VTT/TXT before translation','original download/copy while translating','original after completion','translation only','bilingual','visible when settings closed','layout']});
  await page.close();
 }
 console.log(JSON.stringify(cases));
} finally {await browser.close();}
