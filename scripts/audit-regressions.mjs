import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../dist/server.js';
import { BrowserSession } from '../dist/browser.js';
import { loadConfig } from '../dist/config.js';
const home='https://www.unknowncheats.me/forum/';
const snapshot=(url,html)=>({url,html,title:'Audit fixture',status:200,fetchedAt:new Date().toISOString(),fromCache:false});
const post=(body)=>`<div class="pagenav">Page 1 of 1</div><article id="post1"><div id="post_message_1">${body}</div></article>`;
let mode='content',reads=0;
const browser={read:async(url)=>{reads++;if(mode==='board')return snapshot(url,'<h1>Unrelated</h1><dl><dt>Posts:</dt><dd>3999999</dd></dl>');if(mode==='profile')return snapshot(url,'<div id="profile_main"><h1>Writer <span class="smallfont">Writer is offline</span></h1><dl><dt>Posts:</dt><dd>12</dd></dl></div>');if(mode==='wrong')return snapshot(home+'game/456-other.html',post('wrong'));return snapshot(url,post('a'.repeat(199)+'🙂'+Array.from({length:15},(_,n)=>`<pre>sample${n}</pre>`).join('')));},search:async()=>{throw Error('unused');}};
const service=createServer(loadConfig(),{browser,index:{upsert:async()=>({})}});
const pair=InMemoryTransport.createLinkedPair();const client=new Client({name:'uc-audit-regressions',version:'1.0.0'});
await service.server.connect(pair[0]);await client.connect(pair[1]);
const records=[];
async function check(name,args,verify){const response=await client.callTool({name,arguments:args});verify(response);records.push({name,args,verified:true,response});return response.structuredContent;}
try{
 const tools=await client.listTools();assert.equal(tools.tools.length,23);records.push({test:'discovery',tools:tools.tools.length});
 const first=await check('extract_code',{url:home+'game/123-topic.html',maxBlocks:12,maxContentChars:200},r=>{assert.equal(r.isError,undefined);assert.equal(r.structuredContent.data.blocksAvailable,15);assert.equal(r.structuredContent.data.nextBlockOffset,12);});
 await check('extract_code',{url:home+'game/123-topic.html',maxBlocks:12,blockOffset:first.data.nextBlockOffset},r=>assert.deepEqual(r.structuredContent.data.blocks.map(b=>b.code),['sample12','sample13','sample14']));
 await check('read_thread',{url:home+'game/123-topic.html',maxContentChars:200},r=>{const d=r.structuredContent.data;assert.equal(d.posts[0].text,'a'.repeat(199));assert.equal(d.posts[0].omissions.codeBlocksOmitted,3);assert.equal(d.coverage.outputTruncated,true);});
 const before=reads;await check('read_post',{post:home+'showthread.php?p=1#post2'},r=>assert.equal(r.structuredContent.error.code,'INVALID_URL'));assert.equal(reads,before);
 await check('user_profile',{user:home+'index.php'},r=>assert.equal(r.structuredContent.error.code,'INVALID_URL'));assert.equal(reads,before);
 mode='wrong';await check('read_thread',{url:home+'game/123-topic.html'},r=>assert.equal(r.structuredContent.error.code,'SOURCE_MISMATCH'));
 mode='board';await check('browse_subforum',{subforum:'game'},r=>assert.equal(r.structuredContent.error.code,'PARSE_ERROR'));
 mode='profile';await check('user_profile',{user:'9'},r=>{assert.equal(r.structuredContent.data.name,'Writer');assert.equal(r.structuredContent.data.postCount,12);});
}finally{await client.close();await service.server.close();}
// Exercise actual SDK cancellation -> registered handler -> browser queue.
let entered;const started=new Promise(r=>{entered=r;});let release;const gate=new Promise(r=>{release=r;});
const session=new BrowserSession({...loadConfig(),browserOperationTimeoutMs:5000});Object.assign(session,{start:async()=>({}),document:async(_p,url)=>{entered();await gate;return snapshot(url,post('done'));}});
const cancelService=createServer(loadConfig(),{browser:session,index:{upsert:async()=>({})}});const cancelPair=InMemoryTransport.createLinkedPair();const cancelClient=new Client({name:'uc-audit-cancel',version:'1'});await cancelService.server.connect(cancelPair[0]);await cancelClient.connect(cancelPair[1]);
try{const controller=new AbortController();const call=cancelClient.callTool({name:'read_thread',arguments:{url:home+'game/123-topic.html'}},undefined,{signal:controller.signal}).catch(e=>e);await started;controller.abort();await call;await new Promise(r=>setTimeout(r,25));assert.equal(session.cacheStats().browserQueue.quarantined,true);records.push({test:'compiled MCP cancellation reaches active browser operation',verified:true});release();await new Promise(r=>setTimeout(r,10));assert.equal(session.cacheStats().browserQueue.pending,0);}finally{release();await cancelClient.close();await cancelService.server.close();await session.close();}
await mkdir('docs/audit-evidence',{recursive:true});await writeFile('docs/audit-evidence/2026-12-06-repair-dispatch.json',JSON.stringify({kind:'compiled MCP dispatch with authored local fixtures; no upstream access',checkedAt:new Date().toISOString(),records},null,2));console.log(JSON.stringify({checks:records.length,ok:true}));
