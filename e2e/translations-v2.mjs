import {chromium} from 'playwright';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const {build}=createRequire(new URL('../extension/package.json',import.meta.url))('esbuild');
const result=await build({entryPoints:[new URL('../extension/src/content/ui.ts',import.meta.url).pathname],bundle:true,write:false,format:'iife',globalName:'panelLib'});
const browser=await chromium.launch({headless:true});
try {
const page=await browser.newPage({viewport:{width:360,height:800}});
await page.setContent('<body style="margin:0"></body>');
await page.evaluate(()=>{
 const attach=Element.prototype.attachShadow;
 Element.prototype.attachShadow=function(options){return attach.call(this,{...options,mode:'open'});};
 window.chrome={i18n:{getMessage:(key,args)=>key==='translationProgress'?`${args[0]}/${args[1]}`:key},runtime:{getURL:x=>x}};
});
await page.addScriptTag({content:result.outputFiles[0].text});
await page.evaluate(()=>{
 window.cues=[{start:0,end:1,text:'Hello'},{start:1,end:2,text:'World'}];
 window.panel=new panelLib.SubtitlePanel({onLoadTranscript:async()=>cues,onSeek:()=>{},onTranslate:async(track,target,progress,current)=>{
  window.translationCurrent=current;
  progress({original:cues,translated:[{...cues[0],text:''},{...cues[1],text:'Мир'}],completed:1,total:2});
  return new Promise(resolve=>window.finish=()=>resolve({original:cues,translated:[{...cues[0],text:'Привет'},{...cues[1],text:'Мир'}]}));
 }});
 panel.renderTracks([{languageCode:'en',name:'English'}],null,null,{sourceLang:'en',targetLang:'RU',cues});
});
await page.waitForFunction(()=>!!window.finish);
assert.equal(await page.locator('.status').innerText(),'1/2');
assert.equal(await page.locator('.transcript-row').count(),2);
assert.match(await page.locator('.transcript-list').innerText(),/Мир/);
const exportButtons=page.locator('.icon-cell');
assert.equal(await exportButtons.nth(1).isDisabled(),false);
assert.equal(await exportButtons.nth(2).isDisabled(),false);
assert.equal(await page.locator('[data-export-mode=translation]').isDisabled(),true);
assert.equal(await page.locator('[data-export-mode=bilingual]').isDisabled(),true);
await page.evaluate(()=>window.finish());
await page.waitForFunction(()=>document.querySelector('#yt-subs-downloader-host').shadowRoot.querySelector('.status').textContent==='');
assert.equal(await exportButtons.nth(1).isDisabled(),false);
assert.match(await page.locator('.transcript-list').innerText(),/Привет/);
// A language change invalidates old results and restores the controls.
await page.locator('.translate-panel > button').click();
await page.waitForFunction(()=>!!window.translationCurrent && window.translationCurrent());
const target=page.locator('.translate-panel .searchable-select input').first();
await target.focus();
await target.fill('langName_DE');
await page.locator('.translate-panel .searchable-select-item').first().click();
assert.equal(await page.evaluate(()=>window.translationCurrent()),false);
assert.equal(await exportButtons.nth(1).isDisabled(),false);
await page.evaluate(()=>window.finish());
console.log('Translation UI: automatic resume, incremental rows/progress, export gating, stale language response suppression passed.');
} finally {await browser.close();}
