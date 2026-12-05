import {build} from 'esbuild';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const result=await build({entryPoints:['extension/src/lib/transcriptPanel.ts'],bundle:true,write:false,format:'iife',globalName:'transcript'});
let requests=[];
const context=vm.createContext({URL,AbortSignal,location:{href:'https://www.youtube.com/watch?v=languageTest'},chrome:{i18n:{getMessage:key=>key}},fetch:async(url,init)=>{
 requests.push(url);
 if(String(url).includes('/api/timedtext'))return {ok:false,status:403};
 if(!init?.method)return {ok:true,text:async()=>'{"getTranscriptEndpoint":{"params":"default-English"}},"INNERTUBE_CLIENT_VERSION":"version"'};
 return {ok:true,json:async()=>({actions:[{transcriptSegmentRenderer:{startMs:'0',endMs:'2000',snippet:{simpleText:'This is English, not the selected Czech.'}}}]})};
}});
vm.runInContext(result.outputFiles[0].text,context);
await assert.rejects(context.transcript.fetchCuesFromPanel({baseUrl:'https://www.youtube.com/api/timedtext?lang=cs',languageCode:'cs',isDefault:false}),/selectedTrackUnavailableError/);
assert.equal(requests.length,1,'A non-default Czech track must not fall back to an English transcript');
requests=[];
const cues=await context.transcript.fetchCuesFromPanel({baseUrl:'https://www.youtube.com/api/timedtext?lang=en',languageCode:'en',isDefault:true});
assert.equal(cues[0].text,'This is English, not the selected Czech.');
assert.equal(requests.length,3,'Verified default track retains transcript fallback');
console.log('Transcript fallback cannot silently replace the chosen language with the default language');
