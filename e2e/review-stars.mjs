import {chromium} from 'playwright';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const {build}=createRequire(new URL('../extension/package.json',import.meta.url))('esbuild');
const result=await build({entryPoints:[new URL('../extension/src/content/ui.ts',import.meta.url).pathname],bundle:true,write:false,format:'iife',globalName:'panelLib'});
const browser=await chromium.launch({headless:true});
try{
const context=await browser.newContext();
// Capture the real popup navigation, without contacting Google or posting anything.
await context.route('https://**/*',route=>route.fulfill({contentType:'text/html',body:'<h1>Destination intercepted: no rating or feedback submitted</h1>'}));
for(let rating=1;rating<=5;rating++){
 const page=await context.newPage();
 await page.setContent('<body style="margin:0"></body>');
 await page.evaluate(()=>{
  const attach=Element.prototype.attachShadow;
  Element.prototype.attachShadow=function(options){return attach.call(this,{...options,mode:'open'});};
  window.chrome={i18n:{getMessage:key=>key},runtime:{id:'cdfknipjkhdcfmbipcifggpgcdhonejp',getURL:x=>x}};
 });
 await page.addScriptTag({content:result.outputFiles[0].text});
 await page.evaluate(()=>{window.panel=new panelLib.SubtitlePanel({});panel.renderEmpty();panel.showReviewToast();panel.showReviewToast();});
 assert.equal(await page.locator('.review-toast').count(),1,'No duplicate card');
 const star=page.locator('.star-btn').nth(rating-1);
 await star.hover();
 assert.equal(await page.locator('.star-btn.lit').count(),rating);
 const popupPromise=context.waitForEvent('page');
 await star.click();
 const popup=await popupPromise;
 await popup.waitForLoadState('domcontentloaded');
 const url=new URL(popup.url());
 assert.equal(url.hostname,rating<=3?'docs.google.com':'chromewebstore.google.com');
 assert.equal(await page.locator('.review-toast').count(),0,'Card closes after selection');
 assert.equal(context.pages().length,2,'One click opens exactly one tab');
 console.log(`${rating} stars -> ${url.hostname}${url.pathname}; highlight and close passed`);
 await popup.close();await page.close();
}
await context.close();
}finally{await browser.close();}
