// Explicit, paid/network evaluation: never part of npm test.
//   node scripts/evaluate-live.mjs [--cards 25] [--chat "question"] [--out out/validation/live-coverage.json]
// Opens a real Booking.com results page in a visible test browser with the unpacked extension, lets the
// shipped code price the first N hotels, and reports how much of each price component was filled in.
// It starts its own local server with an isolated cache, so the result is a fresh measurement and the
// user's running server, cache and settings are untouched. Nothing is clicked on Booking except "load more".
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {spawn} from 'node:child_process';
const {chromium}=await import(process.env.TRUETRIP_PLAYWRIGHT||'playwright');

const args=process.argv.slice(2);
const option=(name,fallback)=>args.includes(name)?args[args.indexOf(name)+1]:fallback;
const cards=Math.max(1,Math.min(50,Number(option('--cards',25))));
const question=option('--chat',null);
const outFile=path.resolve(option('--out','out/validation/live-coverage.json'));
const checkin=option('--checkin','2026-12-10'),checkout=option('--checkout','2026-12-11');
const city=option('--city','Boston');
const work=fs.mkdtempSync(path.join(os.tmpdir(),'truetrip-live-'));
const cacheDir=process.env.TRUETRIP_CACHE_DIR||path.join(work,'cache');
const SERVER_PORT=8798,PROXY_PORT=8799;

// 1) The shipped server, isolated cache.
const server=spawn(process.execPath,['cli/server.js','--port',String(SERVER_PORT)],{env:{...process.env,TRUETRIP_CACHE_DIR:cacheDir},stdio:['ignore','ignore','pipe']});
let serverLog='';server.stderr.on('data',d=>{serverLog+=d;});
await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(new Error('server did not start: '+serverLog)),15000);server.stderr.on('data',()=>{if(serverLog.includes('TrueTrip server on')){clearTimeout(t);resolve();}});});

// 2) A recording pass-through, so results survive service-worker restarts and no product code changes.
const seen={hotels:new Map(),notes:null,chat:[],calls:[]};
const proxy=http.createServer((req,res)=>{
  const chunks=[];
  req.on('data',c=>chunks.push(c));
  req.on('end',()=>{
    const body=Buffer.concat(chunks),started=Date.now();
    const upstream=http.request({host:'127.0.0.1',port:SERVER_PORT,path:req.url,method:req.method,headers:{...req.headers,host:`127.0.0.1:${SERVER_PORT}`}},up=>{
      const out=[];
      up.on('data',c=>out.push(c));
      up.on('end',()=>{
        const reply=Buffer.concat(out);
        res.writeHead(up.statusCode,up.headers);res.end(reply);
        const endpoint=req.url.split('?')[0];
        let sent=null,got=null;
        try{sent=body.length?JSON.parse(body):null;}catch{}
        try{got=JSON.parse(reply);}catch{}
        seen.calls.push({endpoint,hotel:sent?.hotel?.name??null,status:up.statusCode,ms:Date.now()-started});
        if(['/enrich-one','/reprice','/hotel-research'].includes(endpoint)&&got?.hotel)seen.hotels.set(got.hotel.id,got.hotel);
        if(endpoint==='/notes'&&got?.hotels){seen.notes=got;for(const h of got.hotels)seen.hotels.set(h.id,h);}
        if(endpoint==='/chat')seen.chat.push({request:sent,response:got,status:up.statusCode,ms:Date.now()-started});
      });
    });
    upstream.on('error',e=>{res.writeHead(502,{'Content-Type':'application/json','Access-Control-Allow-Origin':'*'});res.end(JSON.stringify({error:e.message}));});
    upstream.end(body);
  });
});
await new Promise(resolve=>proxy.listen(PROXY_PORT,'127.0.0.1',resolve));

// 3) The unpacked extension, with the evaluation port allowed.
const ext=path.join(work,'extension');
fs.cpSync('extension',ext,{recursive:true});
const manifest=JSON.parse(fs.readFileSync(path.join(ext,'manifest.json'),'utf8'));
manifest.host_permissions.push(`http://127.0.0.1:${PROXY_PORT}/*`);
fs.writeFileSync(path.join(ext,'manifest.json'),JSON.stringify(manifest,null,2));

const report={startedAt:new Date().toISOString(),city,checkin,checkout,requestedCards:cards,extensionVersion:manifest.version,settings:{mode:'drive',parking:true,ratings:false,deepSearch:false}};
const started=Date.now();
let exitCode=0,context;
try{
  context=await chromium.launchPersistentContext(path.join(work,'profile'),{headless:false,timeout:30000,viewport:{width:1280,height:900},
    ...(process.env.TRUETRIP_BROWSER?{executablePath:process.env.TRUETRIP_BROWSER}:{}),args:[`--disable-extensions-except=${ext}`,`--load-extension=${ext}`]});
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
  await worker.evaluate(({serverUrl,maxCards})=>chrome.storage.sync.set({serverUrl,maxCards,economyVersion:2,ratings:false,parking:true,deepSearch:false,mode:'drive',enabled:true}),{serverUrl:`http://127.0.0.1:${PROXY_PORT}`,maxCards:cards});
  const page=await context.newPage();
  await page.addLocatorHandler(page.getByRole('button',{name:/dismiss sign.in/i}),async button=>button.click());
  const url=new URL('https://www.booking.com/searchresults.html');
  for(const [k,v] of Object.entries({ss:city,checkin,checkout,group_adults:2,no_rooms:1,group_children:0,selected_currency:'USD',lang:'en-us'}))url.searchParams.set(k,v);
  report.url=url.href;
  await page.goto(url.href,{waitUntil:'domcontentloaded',timeout:60000});
  await page.locator('[data-testid="property-card"]').first().waitFor({timeout:60000});
  for(let i=0;i<20&&await page.locator('[data-testid="property-card"]').count()<cards;i++){
    await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));
    const more=page.getByRole('button',{name:/load more results|show more results/i});
    if(await more.count())await more.first().click().catch(()=>{});
    await page.waitForTimeout(1500);
  }
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.evaluate(fs.readFileSync('extension/reader.js','utf8'));
  const state=()=>page.evaluate(()=>{
    const blocks=[...document.querySelectorAll('.tt-block')];
    return {cards:document.querySelectorAll('[data-testid="property-card"]').length,complete:blocks.filter(b=>b.dataset.ttState==='complete').length,
      loading:blocks.filter(b=>b.dataset.ttState==='loading').length,failed:blocks.filter(b=>/^TrueTrip: /.test(b.textContent)&&!b.dataset.ttState?.startsWith('waiting')).length,
      taxPending:Number(document.documentElement.dataset.truetripTaxPending??0),status:document.querySelector('.tt-status')?.textContent??null};
  });
  // Settle: every queued card finished (complete or failed), and no tax lookups pending, for two polls in a row.
  let last=null,quiet=0;
  const deadline=Date.now()+Number(option('--timeout',480))*1000;
  while(Date.now()<deadline){
    await page.waitForTimeout(3000);
    last=await state();
    const target=Math.min(cards,last.cards);
    const done=last.complete+last.failed>=target&&last.loading===0&&last.taxPending===0;
    quiet=done?quiet+1:0;
    if(quiet>=2)break;
    if((Date.now()-started)%30000<3000)console.error(`  ${Math.round((Date.now()-started)/1000)}s: ${JSON.stringify(last)}`);
  }
  report.settled=quiet>=2;report.settleSec=Math.round((Date.now()-started)/1000);report.finalState=last;
  let readCards=cards;
  if(question){
    // Ask in the real chat panel. With --price-rest, also press "Price the other N and ask again" and wait for the repeat answer.
    await page.locator('.tt-chat-launcher').click();
    await page.locator('.tt-chat-form input').fill(question);
    await page.locator('.tt-chat-form button[type="submit"]').click();
    await page.locator('.tt-chat-assistant, .tt-chat-error').first().waitFor({timeout:70000}).catch(()=>{});
    report.chatText=await page.locator('.tt-chat-log').innerText().catch(()=>null);
    await page.screenshot({path:outFile.replace(/\.json$/,'-chat.png')});
    if(args.includes('--price-rest')&&await page.locator('.tt-chat-action').count()){
      const before=Date.now();
      report.priceRestLabel=await page.locator('.tt-chat-action').innerText();
      await page.locator('.tt-chat-action').click();
      await page.waitForFunction(()=>document.querySelectorAll('.tt-chat-assistant').length>=2||document.querySelector('.tt-chat-error'),{}, {timeout:420000,polling:1000}).catch(()=>{});
      report.priceRestSec=Math.round((Date.now()-before)/1000);
      report.chatTextAfterPricing=await page.locator('.tt-chat-log').innerText().catch(()=>null);
      await page.locator('.tt-chat-log').evaluate(log=>{log.scrollTop=log.scrollHeight;}).catch(()=>{});
      await page.screenshot({path:outFile.replace(/\.json$/,'-chat-after-pricing.png')});
      // Clicking a hotel name in the answer must bring its card into view.
      const link=page.locator('.tt-chat-assistant').last().locator('.tt-chat-hotel-name').first();
      if(await link.count()){await link.click();await page.waitForTimeout(1200);report.focusedCard=await page.evaluate(()=>!!document.querySelector('.tt-focus'));}
      readCards=50;
    }
  }
  await page.waitForTimeout(1500);
  const read=await page.evaluate(n=>({context:globalThis.TrueTripReader.readContext(),cards:[...document.querySelectorAll('[data-testid="property-card"]')].slice(0,n).map((c,i)=>{
    const r=globalThis.TrueTripReader.readCard(c,i);
    const block=(c.closest('[data-testid="property-card-container"]')??c).querySelector('.tt-block');
    return {...r,url:r.url?new URL(r.url).origin+new URL(r.url).pathname:null,blockState:block?.dataset.ttState??null,blockText:block?.innerText?.replace(/\s+/g,' ').trim()??null};
  })}),readCards);
  report.context=read.context;
  await page.screenshot({path:outFile.replace(/\.json$/,'.png')});

  const byName=new Map([...seen.hotels.values()].map(h=>[h.name,h]));
  const rows=read.cards.map(card=>{
    const h=byName.get(card.name)??null,p=h?.parking;
    const kind=!p?null:p.estimate?.method==='unverified-rate'?'estimate-unverified-rate':p.status==='estimated'?'estimate-default':p.status==='ok'&&p.type==='public'?'quoted-nearby':p.status==='ok'?'quoted-onsite':p.status==='flagged'?'flagged':'unknown';
    return {name:card.name,url:card.url,cardPrice:card.price,cardTax:card.tax,cardTaxesText:card.taxesText,cardCurrency:card.currency,bookingScore:card.bookingScore,blockState:card.blockState,
      priced:!!h,room:h?.room??null,tax:h?.costDrive?.breakdown?.tax??null,taxStatus:h?.taxLookup?.status??null,taxReason:h?.taxLookup?.reason??null,taxText:h?.taxEvidence?.text??null,taxMethod:h?.taxEvidence?.method??null,roomName:h?.taxEvidence?.roomName??null,
      parkingKind:kind,parkingPerNight:p?.perNight??null,parkingType:p?.type??null,parkingProvider:p?.provider??null,parkingSource:p?.sourceUrl??null,parkingQuote:p?.quote??null,parkingReason:p?.reason??null,
      commuteMin:h?.commute?.map(c=>c.durationMin==null?null:Math.round(c.durationMin*10)/10)??null,commuteEstimated:h?.commute?.some(c=>c.estimated)??null,locationProvider:h?.location?.provider??null,
      driveTotal:h?.costDrive?.total?.mid??null,rideTotal:h?.costRide?.total??null,unknowns:h?.cost?.unknowns??null,warnings:h?.warnings??null,blockText:card.blockText};
  });
  const n=rows.length,pct=(a,b=n)=>b?Math.round(a/b*1000)/10:null,count=fn=>rows.filter(fn).length;
  const kinds={};for(const r of rows)kinds[r.parkingKind??'not-priced']=(kinds[r.parkingKind??'not-priced']??0)+1;
  const latency=name=>{const ms=seen.calls.filter(c=>c.endpoint===name&&c.status===200).map(c=>c.ms).sort((a,b)=>a-b);return ms.length?{n:ms.length,p50:ms[Math.floor(ms.length/2)],max:ms.at(-1)}:null;};
  report.summary={
    cards:n,
    roomPriceRead:{n:count(r=>Number.isFinite(r.cardPrice)),pct:pct(count(r=>Number.isFinite(r.cardPrice)))},
    priced:{n:count(r=>r.priced),pct:pct(count(r=>r.priced))},
    taxFound:{n:count(r=>Number.isFinite(r.tax)),pct:pct(count(r=>Number.isFinite(r.tax)))},
    parkingKinds:kinds,
    parkingQuoted:{n:count(r=>r.parkingKind?.startsWith('quoted')),pct:pct(count(r=>r.parkingKind?.startsWith('quoted')))},
    parkingAnyNumeric:{n:count(r=>Number.isFinite(r.parkingPerNight)&&r.parkingKind!=='flagged'),pct:pct(count(r=>Number.isFinite(r.parkingPerNight)&&r.parkingKind!=='flagged'))},
    parkingFromBookingPage:count(r=>r.parkingProvider==='booking-page'),
    commuteAllAnchors:{n:count(r=>r.commuteMin?.length&&r.commuteMin.every(m=>m!=null)),pct:pct(count(r=>r.commuteMin?.length&&r.commuteMin.every(m=>m!=null)))},
    driveTotalComplete:{n:count(r=>r.driveTotal!=null),pct:pct(count(r=>r.driveTotal!=null))},
    driveTotalCompleteWithQuotedParking:{n:count(r=>r.driveTotal!=null&&r.parkingKind?.startsWith('quoted')),pct:pct(count(r=>r.driveTotal!=null&&r.parkingKind?.startsWith('quoted')))},
    rideTotalComplete:{n:count(r=>r.rideTotal!=null),pct:pct(count(r=>r.rideTotal!=null))},
    latencyMs:{enrichOne:latency('/enrich-one'),hotelTaxes:latency('/hotel-taxes'),chat:latency('/chat')},
    pageCost:seen.notes?.pageCost??null,
  };
  report.rows=rows;report.chat=seen.chat;report.elapsedSec=Math.round((Date.now()-started)/1000);
  console.log(JSON.stringify(report.summary,null,2));
}catch(e){report.error=e.stack;exitCode=1;console.error(e.stack);await context?.pages().at(-1)?.screenshot({path:outFile.replace(/\.json$/,'-failure.png')}).catch(()=>{});}
finally{
  fs.mkdirSync(path.dirname(outFile),{recursive:true});
  fs.writeFileSync(outFile,JSON.stringify(report,null,2));
  console.log(`Wrote ${outFile}`);
  await context?.close().catch(()=>{});
  proxy.close();server.kill('SIGTERM');
}
process.exit(exitCode);
