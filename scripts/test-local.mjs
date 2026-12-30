import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { preview } from 'vite';
import { chromium } from '@playwright/test';

const port = 15173;
const origin = `http://127.0.0.1:${port}`;
const checks = [];
const pass = label => { checks.push(label); console.log('PASS', label); };
const wait = ms => new Promise(r=>setTimeout(r,ms));
const bundle = await build({entryPoints:['worker/index.ts'],bundle:true,format:'esm',target:'es2022',write:false,external:['cloudflare:workers']});
const mf = new Miniflare(convertV4MiniflareOptions({
  modules:true,script:bundle.outputFiles[0].text,compatibilityDate:'2026-11-04',
  host:'127.0.0.1',port:0,bindings:{APP_ORIGIN:origin},
  d1Databases:{DB:'unknown-test-db'},durableObjects:{MATCHMAKER:{className:'MatchmakerDO',useSQLite:true},SESSION_LIMITER:{className:'RateLimiterDO',useSQLite:true}}
}));
let vite, browser;
const sockets=[];
const db = await mf.getD1Database('DB');
try {
  for (const file of (await fs.readdir('migrations')).sort().filter(f=>f.endsWith('.sql'))) {
    const text=(await fs.readFile(path.join('migrations',file),'utf8')).replace(/^--.*$/gm,'');
    await db.batch(text.split(';').map(x=>x.trim()).filter(Boolean).map(x=>db.prepare(x)));
  }
  pass('all D1 migrations applied to fresh in-memory emulator');
  const worker=(await mf.ready).origin;
  const request=(route,opts={})=>mf.dispatchFetch(worker+route,opts);
  const makeHeaders=(ip='192.0.2.1',cookie)=>({origin,'content-type':'application/json','CF-Connecting-IP':ip,...(cookie?{cookie}:{})});
  async function guest(ip){
    const res=await request('/api/sessions',{method:'POST',headers:makeHeaders(ip),body:JSON.stringify({ageAttested:true})});
    assert.equal(res.status,201);const cookie=res.headers.get('set-cookie');assert(cookie?.includes('HttpOnly')&&cookie.includes('SameSite=Strict'));
    return {cookie:cookie.split(';')[0],session:(await res.json()).session};
  }
  const health=await request('/api/health');assert.equal(health.status,200);assert.equal((await health.json()).service,'unknown-api');
  assert.equal((await request('/api/sessions',{method:'POST',headers:{...makeHeaders(),origin:'https://untrusted.invalid'},body:'{"ageAttested":true}'})).status,403);
  assert.equal((await request('/api/sessions',{method:'POST',headers:makeHeaders('192.0.2.2'),body:'{"ageAttested":false}'})).status,400);
  assert.equal((await request('/api/sessions',{method:'POST',headers:makeHeaders('192.0.2.3'),body:' '.repeat(600)})).status,400);
  assert.equal((await request('/api/admin/reports')).status,401);
  pass('health, age gate, bounded request, origin denial, moderator auth denial');
  for(let i=0;i<5;i++) await guest('192.0.2.10');
  const throttled=await request('/api/sessions',{method:'POST',headers:makeHeaders('192.0.2.10'),body:'{"ageAttested":true}'});assert.equal(throttled.status,429);assert(+throttled.headers.get('retry-after')>0);
  pass('actual Durable Object session rate limit');
  async function open(g,params='',customOrigin=origin){
    const r=await request('/api/chat'+params,{headers:{upgrade:'websocket',origin:customOrigin,cookie:g.cookie}});
    if(customOrigin!==origin){assert.equal(r.status,403);return null;}
    assert.equal(r.status,101);const ws=r.webSocket;assert(ws);
    const events=[];ws.addEventListener('message',e=>{if(typeof e.data==='string'){events.push(JSON.parse(e.data));}else events.push({type:'binary',data:e.data});});
    ws.accept();sockets.push(ws);return {
      ws,events,
      send:(event)=>ws.send(JSON.stringify(event)),
      async take(type,timeout=4000){const end=Date.now()+timeout;while(Date.now()<end){const i=events.findIndex(e=>e.type===type);if(i>=0)return events.splice(i,1)[0];await wait(15);}throw new Error('Missing '+type+'; queued '+events.map(e=>e.type).join(','));},
      close:()=>{try{ws.close(1000)}catch{}}
    };
  }
  const a=await guest('192.0.2.21'),b=await guest('192.0.2.22'),c=await guest('192.0.2.23'),d=await guest('192.0.2.24');
  assert.equal((await request('/api/gifs/search',{method:'POST',headers:makeHeaders('192.0.2.42',a.cookie),body:'{"query":"cats"}'})).status,503);
  await open(a,'','https://untrusted.invalid');
  pass('optional GIF disabled safely without a secret and WebSocket origin denied');
  const A=await open(a);await A.take('queue.waiting');
  const B=await open(b);const aMatch=await A.take('match.found'),bMatch=await B.take('match.found');assert.equal(aMatch.roomId,bMatch.roomId);assert.equal(aMatch.protocol,2);
  const room=aMatch.roomId;
  A.send({type:'message.send',text:'synthetic local message',roomId:room,clientId:'m1'});
  assert.equal((await B.take('message.new')).text,'synthetic local message');assert.equal((await A.take('message.sent')).clientId,'m1');
  A.send({type:'message.send',text:'never delivered',roomId:'old',clientId:'m2'});assert.equal((await A.take('error')).clientId,'m2');
  pass('paired WebSocket message, acknowledgement and stale-room rejection');
  A.send({type:'gif.send',url:'https://untrusted.invalid/x.gif',roomId:room,clientId:'g1'});assert.equal((await A.take('error')).clientId,'g1');
  A.send({type:'gif.send',url:'https://media.giphy.com/media/example/200.gif?tracking=synthetic',alt:'test gif',roomId:room,clientId:'g2'});
  assert.equal((await B.take('gif.new')).url,'https://media.giphy.com/media/example/200.gif');await A.take('gif.sent');
  for(let n=0;n<2;n++){
    A.send({type:'voice.begin',mimeType:'audio/webm',durationMs:1200,roomId:room,clientId:'v'+n});await A.take('voice.ready');
    A.ws.send(new Uint8Array([0,1,2,3]).buffer);const note=await B.take('voice.new');assert.equal(note.size,4);await B.take('binary');await A.take('voice.sent');
  }
  A.send({type:'voice.begin',mimeType:'audio/webm',durationMs:1200,roomId:room,clientId:'v3'});assert.match((await A.take('error')).message,/wait/i);
  pass('media allowlist, stripped tracking query and two-voice-per-window rate limit; binary relay');
  A.send({type:'report.submit',reason:'Harassment or bullying',roomId:room,clientId:'r1'});await A.take('report.received');
  A.send({type:'report.submit',reason:'Harassment or bullying',roomId:room,clientId:'r2'});assert.match((await A.take('error')).message,/already/);
  A.send({type:'block.add',roomId:room,clientId:'b1'});await A.take('block.saved');await A.take('queue.waiting');await B.take('room.closed');await B.take('queue.waiting');
  assert.equal((await db.prepare('SELECT count(*) n FROM conversation_reports').first()).n,1);assert.equal((await db.prepare('SELECT count(*) n FROM user_blocks').first()).n,1);
  pass('synthetic report deduplication and block, safe order before rematch');
  A.close(); B.close();await wait(100);
  const C=await open(c);await C.take('queue.waiting');const D=await open(d);const cr=await C.take('match.found');await D.take('match.found');
  C.send({type:'room.next',roomId:cr.roomId});await C.take('room.closed');await D.take('room.closed');await C.take('queue.waiting');await D.take('queue.waiting');
  C.close();D.close();await wait(100);pass('next detaches both sides without immediately rematching former peer');
  const e=await guest('192.0.2.25'),f=await guest('192.0.2.26'),g=await guest('192.0.2.27');
  const E=await open(e,'?mode=interests&language=English&interests=Technology');await E.take('queue.waiting');
  const F=await open(f,'?mode=interests&language=Hindi&interests=Music');await F.take('queue.waiting');
  const G=await open(g,'?mode=interests&language=Any%20language&interests=Technology');await E.take('match.found');await G.take('match.found');assert(!F.events.some(x=>x.type==='match.found'));
  const E2=await open(e,'?mode=interests&language=English&interests=Technology');await E.take('session.replaced');await G.take('room.closed');await E2.take('queue.waiting');
  assert.equal((await request('/api/sessions/me',{method:'DELETE',headers:makeHeaders('192.0.2.25',e.cookie)})).status,200);await E2.take('session.expired');
  assert.equal((await request('/api/sessions/me',{headers:{cookie:e.cookie}})).status,401);
  F.close();G.close();await wait(100);
  pass('language/interest compatibility, duplicate socket replacement, active revocation');
  const exp=await guest('192.0.2.28');
  await db.prepare('UPDATE guest_sessions SET expires_at=? WHERE id=?').bind(Math.floor(Date.now()/1000)+3,exp.session.id).run();const EX=await open(exp);await EX.take('queue.waiting');await EX.take('session.expired',7000);
  pass('active WebSocket expiration alarm');
  // Real frontend build, loopback reverse proxy, no shared staging or production data.
  const csp=(await fs.readFile('public/_headers','utf8')).split('\n').find(l=>l.includes('Content-Security-Policy:')).split('Content-Security-Policy: ')[1].replace('wss://unknown-chat-web.pages.dev',`ws://127.0.0.1:${port}`).replace('; upgrade-insecure-requests','');
  vite=await preview({configFile:false,preview:{host:'127.0.0.1',port,strictPort:true,headers:{'Content-Security-Policy':csp,'Permissions-Policy':'camera=(), microphone=(self), geolocation=()','Referrer-Policy':'no-referrer'},proxy:{'/api':{target:worker,ws:true,changeOrigin:false,configure(proxy){proxy.on('proxyReq',req=>req.setHeader('CF-Connecting-IP','192.0.2.100'));}}}}});
  browser=await chromium.launch({headless:true,...(process.env.E2E_CHROMIUM_PATH?{executablePath:process.env.E2E_CHROMIUM_PATH}:{}),args:['--no-sandbox','--disable-dev-shm-usage','--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
  const contextA=await browser.newContext({viewport:{width:1440,height:900},permissions:['microphone']});
  const contextB=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  const errors=[];
  for(const ctx of [contextA,contextB])ctx.on('page',p=>p.on('console',m=>{if(m.type()==='error'&&m.text().includes('Content Security Policy'))errors.push(m.text());}));
  const axePath=process.env.E2E_AXE_PATH;
  const axeSource=axePath?await fs.readFile(axePath,'utf8'):null;
  const checkAxe=async(p,label)=>{if(!axeSource)return;await p.evaluate(axeSource);const violations=await p.evaluate(async()=>{const data=await axe.run({runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}});return data.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)}));});assert.deepEqual(violations,[],label);console.log('AXE PASS',label);};
  for(const ctx of [contextA,contextB])await ctx.route('**/*',route=>{const u=new URL(route.request().url());return u.origin===origin?route.continue():route.abort();});
  const pa=await contextA.newPage(),pb=await contextB.newPage();
  for(const p of [pa,pb])p.on('pageerror',e=>errors.push(e.message));
  await pa.goto(origin);await pb.goto(origin);await pa.getByRole('button',{name:'Switch to light mode'}).click();assert.equal(await pa.locator('.app-shell').getAttribute('data-theme'),'light');
  if(process.env.E2E_SCREENSHOT_DIR){await fs.mkdir(process.env.E2E_SCREENSHOT_DIR,{recursive:true});await pa.screenshot({path:path.join(process.env.E2E_SCREENSHOT_DIR,'home-light.png'),fullPage:true});await pb.screenshot({path:path.join(process.env.E2E_SCREENSHOT_DIR,'home-mobile.png'),fullPage:true});}
  async function enter(p){await p.getByRole('button',{name:'Meet a stranger'}).click();await p.getByRole('button',{name:'Continue'}).click();await p.getByRole('alert').waitFor();await p.getByLabel('I confirm that I am 18 years of age or older.').check();await p.getByRole('button',{name:'Continue'}).click();await p.locator('.chat-page').waitFor();}
  await checkAxe(pa,'light desktop home');await checkAxe(pb,'dark mobile home');
  await enter(pa);await enter(pb);
  await pa.waitForFunction(()=>document.querySelector('.stranger-info small').textContent.includes('Connected'));await pb.waitForFunction(()=>document.querySelector('.stranger-info small').textContent.includes('Connected'));
  await pa.getByRole('textbox',{name:'Message'}).fill('Synthetic browser test.');await pa.getByRole('button',{name:'Send message'}).click();await pb.getByText('Synthetic browser test.',{exact:true}).waitFor();
  await pa.waitForFunction(()=>!document.querySelector('.message-meta')?.textContent.includes('Sending'));
  await checkAxe(pa,'light desktop chat');await checkAxe(pb,'dark mobile chat');
  await pa.getByRole('button',{name:'Record voice note'}).click();await pa.getByRole('button',{name:'Stop recording'}).waitFor({timeout:5000});await wait(900);await pa.getByRole('button',{name:'Stop recording'}).click();await pb.locator('audio').waitFor({timeout:5000});
  assert((await pb.locator('audio').getAttribute('src')).startsWith('blob:'));assert(await pa.locator('audio').count());pass('synthetic browser microphone, voice relay and playback controls');
  await pa.getByRole('button',{name:'Report conversation'}).click();await pa.getByRole('dialog').waitFor();await pa.keyboard.press('Escape');assert.equal(await pa.getByRole('dialog').count(),0);
  await pa.getByRole('button',{name:'Report conversation'}).click();await pa.getByRole('button',{name:'Submit report'}).click();await pa.getByText(/Report recorded/).waitFor();
  await pa.getByRole('button',{name:'Choose a GIF'}).click();await pa.getByRole('textbox',{name:'GIF search'}).fill('cats');await pa.getByRole('button',{name:'Search GIFs'}).click();await pa.getByText(/GIF search is not configured/).waitFor();await pa.getByRole('button',{name:'Close GIF picker'}).click();
  if(process.env.E2E_SCREENSHOT_DIR){await pa.screenshot({path:path.join(process.env.E2E_SCREENSHOT_DIR,'chat-light.png'),fullPage:true});await pb.screenshot({path:path.join(process.env.E2E_SCREENSHOT_DIR,'chat-mobile.png'),fullPage:true});}
  assert(await pb.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await pb.setViewportSize({width:320,height:800});assert(await pb.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await pa.getByRole('button',{name:'Block guest'}).click();await pa.getByRole('button',{name:'Block & leave'}).click();await pa.waitForFunction(()=>document.querySelector('.stranger-info small').textContent.includes('Finding'));await pb.waitForFunction(()=>document.querySelector('.stranger-info small').textContent.includes('Finding'));
  await pa.getByRole('button',{name:'UNKNOWN home'}).click();await pa.getByRole('heading',{name:/Anonymous text chat/}).waitFor();
  assert.deepEqual(errors,[]);
  await contextA.close();await contextB.close();
  pass('actual desktop/mobile browser onboarding, age, theme, text, dialog Escape/report, optional GIF, block, home cleanup; no runtime errors or overflow');
  console.log(`All ${checks.length} isolated regression groups passed. No production traffic.`);
} finally {
  for(const socket of sockets)try{socket.close(1000)}catch{}
  if(browser) await browser.close();
  if(vite) await new Promise(resolve=>vite.httpServer.close(resolve));
  await mf.dispose();
}
