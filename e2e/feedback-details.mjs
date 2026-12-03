import {chromium} from 'playwright';
import {readFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=path.resolve('docs');
const browser=await chromium.launch({headless:true});
const reports=[];
try {
 for(const [lang,width,diagnostics] of [['en',1280,true],['ru',390,true],['en',320,false]]) {
  const context=await browser.newContext({viewport:{width,height:900},locale:lang==='ru'?'ru-RU':'en-GB',timezoneId:'Europe/Moscow'});
  let submissions=[];
  await context.route('http://feedback.test/**',async route=>{
   const name=new URL(route.request().url()).pathname;
   const resource=path.join(root,name.endsWith('/')?`${name}index.html`:name);
   assert.ok(resource.startsWith(root+path.sep));
   const contentType=resource.endsWith('.html')?'text/html':resource.endsWith('.css')?'text/css':resource.endsWith('.js')?'application/javascript':'image/png';
   await route.fulfill({body:await readFile(resource),contentType});
  });
  // No request reaches Google: capture the real native form payload locally.
  await context.route('https://docs.google.com/**',async route=>{
   submissions.push(new URLSearchParams(route.request().postData()));
   await route.fulfill({body:'<p>Submission intercepted for test</p>',contentType:'text/html'});
  });
  const page=await context.newPage();
  await page.goto(`http://feedback.test/uninstall/?lang=${lang}&version=0.2.9`);
  assert.equal(await page.locator('html').getAttribute('lang'),lang);
  assert.ok(await page.locator('#include-diagnostics').isChecked());
  assert.equal(submissions.length,0);
  await page.locator('.submit').click();
  assert.equal(submissions.length,0,'A reason is required; opening page sends no response');
  await page.locator('input[value="translation"]').check();
  await page.locator('#comment').fill('Test: Czech translation is missing.');
  await page.locator('summary').click();
  await page.locator('#problem-step').selectOption('translation');
  await page.locator('#translation-languages').fill('English → Czech');
  await page.locator('#email').fill('test@example.com');
  if(!diagnostics) await page.locator('#include-diagnostics').uncheck();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await mkdir('/tmp/feedback-details',{recursive:true});
  await page.screenshot({path:`/tmp/feedback-details/${lang}-${width}.png`,fullPage:true});
  const before=Date.now();
  await Promise.all([page.waitForURL('https://docs.google.com/**'),page.locator('.submit').click()]);
  assert.equal(submissions.length,1);
  const fields=submissions[0];
  assert.equal(fields.getAll('entry.440991757').length,1);
  const text=fields.get('entry.440991757');
  assert.match(text,/Reason: Translation quality/);
  const sentAt=text.match(/Submitted at \(device clock, UTC\): (.+)/)[1];
  assert.ok(Date.parse(sentAt)>=before&&Date.parse(sentAt)<=Date.now());
  assert.match(text,/Extension version: 0.2.9/);
  assert.match(text,/Problem step: Translating/);
  assert.match(text,/English → Czech/);
  assert.equal(fields.get('entry.1081135527'),'test@example.com');
  if(diagnostics) {
   assert.match(text,/Browser \(reported\): Chrome \d+/);
   assert.match(text,/OS \(reported\):/);
   assert.match(text,/Time zone: Europe\/Moscow/);
   assert.ok(text.includes(`Form language: ${lang}`));
  } else {
   assert.doesNotMatch(text,/Browser \(reported\)|OS \(reported\)|Time zone:|Browser language:|Form language:/);
  }
  assert.doesNotMatch(text,/Bearer|guestToken|jwt|watch\?v=|Mozilla\/5/);
  reports.push({lang,width,diagnostics,result:'PASS'});
  await context.close();
 }
 console.log(JSON.stringify({reports,realSubmissions:0}));
} finally {await browser.close();}
