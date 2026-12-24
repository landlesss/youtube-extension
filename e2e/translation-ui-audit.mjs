import {chromium} from 'playwright';
import {createRequire} from 'node:module';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
const {build}=createRequire(new URL('../extension/package.json',import.meta.url))('esbuild');
const bundle=(await build({entryPoints:['extension/src/content/ui.ts'],bundle:true,write:false,format:'iife',globalName:'ui'})).outputFiles[0].text;
const messages=JSON.parse(await readFile('extension/_locales/en/messages.json','utf8'));
const browser=await chromium.launch({headless:true});const findings=[];
const record=(name,passed)=>{findings.push({name,passed});console.log(`${passed?'PASS':'BUG'}: ${name}`);};
try {
 const context=await browser.newContext({viewport:{width:360,height:800}});
 const page=await context.newPage();await page.setContent('<body style="margin:0"></body>');
 await page.evaluate(messages=>{
  const original=Element.prototype.attachShadow;Element.prototype.attachShadow=function(options){return original.call(this,{...options,mode:'open'});};
  window.chrome={runtime:{getURL:x=>x},i18n:{getMessage:(key,args)=>{let text=messages[key]?.message??key;for(const [i,value]of(Array.isArray(args)?args:args?[args]:[]).entries())text=text.replace(`$${i+1}`,value);return text;}}};
 },messages);await page.addScriptTag({content:bundle});
 await page.evaluate(()=>{
  const original=[{start:0,end:2,text:'Hello.'},{start:3,end:5,text:'Thank you.'}];const translated=original.map((cue,i)=>({...cue,text:['Dobrý den.','Děkuji.'][i]}));
  window.load=()=>{};window.finished=()=>{};
  window.panel=new ui.SubtitlePanel({onLoadTranscript:()=>new Promise(resolve=>window.load=()=>resolve(original)),onTranslate:async()=>({original,translated}),onDownload:()=>new Promise(resolve=>window.downloadDone=resolve),onCopy:async()=>{}});
  panel.renderTracks([{name:'English',languageCode:'en'}],null);
 });
 record('Export disabled while original subtitles are loading',await page.locator('.icon-cell').nth(1).isDisabled());
 await page.evaluate(()=>window.load());await page.locator('.transcript-row').first().waitFor();
 const pick=async label=>{await page.waitForTimeout(30);await page.locator('.translate-panel .searchable-select input').fill(label);await page.locator('.translate-panel .searchable-select-item').filter({hasText:label}).first().click();};
 await pick('Czech');await page.locator('.translate-panel > button').click();await page.locator('.transcript-line-translation').first().waitFor();
 await pick('German');await pick('Czech');
 record('Returning to a completed language restores its visible translation',(await page.locator('.transcript-line-translation').count())===2);
 await page.evaluate(()=>{
  panel.callbacks.onTranslate=()=>new Promise(resolve=>window.translateDone=resolve);
 });
 await page.locator('.icon-cell').nth(1).click();await page.locator('.translate-panel > button').click();
 await page.evaluate(()=>window.downloadDone());await page.waitForTimeout(100);
 record('Original remains available during translation; translated export remains blocked',!await page.locator('.icon-cell').nth(1).isDisabled()&&await page.locator('[data-export-mode=translation]').isDisabled());
 await mkdir('/tmp/translation-audit',{recursive:true});await writeFile('/tmp/translation-audit/ui.json',JSON.stringify(findings,null,2));
} finally {await browser.close();}
if(findings.some(f=>!f.passed))process.exitCode=2;
