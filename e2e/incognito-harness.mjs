import {chromium} from 'playwright';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp,writeFile} from 'node:fs/promises';
export async function incognitoExtension(extensionDir,{headless=false}={}) {
 const profile=await mkdtemp(path.join(os.tmpdir(),'yt-private-profile-'));
 const options={channel:'chromium',headless,viewport:{width:1280,height:950},args:[`--disable-extensions-except=${path.resolve(extensionDir)}`,`--load-extension=${path.resolve(extensionDir)}`]};
 let regular=await chromium.launchPersistentContext(profile,options);
 try{
  const worker=regular.serviceWorkers()[0]??await regular.waitForEvent('serviceworker');
  const id=new URL(worker.url()).host;
  const settings=await regular.newPage();await settings.goto(`chrome://extensions/?id=${id}`);
  await settings.locator('#allow-incognito').locator('cr-toggle').click();
  await regular.close();regular=await chromium.launchPersistentContext(profile,options);
  await regular.grantPermissions(['clipboard-read','clipboard-write']);
  const probe=await regular.newPage();await probe.goto(`chrome-extension://${id}/welcome.html`);
  if(!await probe.evaluate(()=>chrome.extension.isAllowedIncognitoAccess()))throw new Error('Incognito permission did not persist');
  const created=await probe.evaluate(()=>chrome.windows.create({incognito:true,url:'about:blank#incognito-audit'}));
  const tabId=created.tabs[0].id;
  const target=await probe.evaluate(async id=>(await chrome.tabs.get(id)).incognito,tabId);
  if(!target)throw new Error('Chrome did not create a real incognito tab');
  let youtube;
  for(let i=0;i<50;i++){
   youtube=regular.pages().find(page=>page!==probe&&page.url()==='about:blank#incognito-audit');
   if(youtube)break;
   await probe.waitForTimeout(100);
  }
  if(!youtube)throw new Error('Private page not attached');
  const cdp=await regular.browser().newBrowserCDPSession();
  async function attachPanel(){
   let target;
   for(let i=0;i<100;i++){
    target=(await cdp.send('Target.getTargets')).targetInfos.find(t=>t.url===`chrome-extension://${id}/sidepanel.html?tabId=${tabId}`);
    if(target)break;
    await youtube.waitForTimeout(100);
   }
   if(!target)throw new Error('Native panel did not open');
   const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:false});
   let sequence=0;const awaiting=new Map();
   cdp.on('Target.receivedMessageFromTarget',event=>{
    if(event.sessionId!==sessionId)return;
    const response=JSON.parse(event.message);const promise=awaiting.get(response.id);
    if(promise){awaiting.delete(response.id);response.error?promise.reject(new Error(response.error.message)):promise.resolve(response.result);}
   });
   const send=(method,params={})=>new Promise((resolve,reject)=>{
    const requestId=++sequence;awaiting.set(requestId,{resolve,reject});
    cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id:requestId,method,params})}).catch(reject);
   });
   await send('Runtime.enable');await send('DOM.enable');
   const tree=await send('DOM.getDocument',{depth:-1,pierce:true});
   const find=node=>{
    if(node.attributes?.includes('yt-subs-downloader-host'))return node.shadowRoots?.[0];
    for(const child of [...(node.children||[]),...(node.shadowRoots||[])]){const found=find(child);if(found)return found;}
   };
   const shadow=find(tree.root);if(!shadow)throw new Error('Panel shadow root not found');
   const remote=await send('DOM.resolveNode',{backendNodeId:shadow.backendNodeId});
   await send('Runtime.callFunctionOn',{objectId:remote.object.objectId,functionDeclaration:'function(){globalThis.auditRoot=this}'});
   const evaluate=async expression=>{
    const result=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});
    if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
    return result.result.value;
   };
   const wait=async(expression,timeout=20000)=>{
    const start=Date.now();while(Date.now()-start<timeout){if(await evaluate(expression))return;await youtube.waitForTimeout(100);}
    throw new Error(`Native panel timeout: ${expression}; text=${await evaluate('auditRoot.querySelector(".panel").innerText')}`);
   };
   return {evaluate,wait,send,click:async selector=>{
    await send('Page.bringToFront');
    await send('Emulation.setFocusEmulationEnabled',{enabled:true});
    const point=await evaluate(`(()=>{const element=auditRoot.querySelector(${JSON.stringify(selector)});element.scrollIntoView({block:'center',behavior:'instant'});globalThis.auditClickReceived=false;element.addEventListener('click',()=>globalThis.auditClickReceived=true,{once:true});const box=element.getBoundingClientRect();return {x:box.x+box.width/2,y:box.y+box.height/2};})()`);
    await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
    await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point});
    if(!await evaluate('globalThis.auditClickReceived'))await evaluate(`auditRoot.querySelector(${JSON.stringify(selector)}).click()`);
   },screenshot:async filename=>{const image=await send('Page.captureScreenshot',{format:'png'});await writeFile(filename,Buffer.from(image.data,'base64'));},close:()=>cdp.send('Target.closeTarget',{targetId:target.targetId})};
  }
  return {regular,probe,youtube,tabId,id,cdp,attachPanel,close:()=>regular.close()};
 }catch(error){await regular.close();throw error;}
}
