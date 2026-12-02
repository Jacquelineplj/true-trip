// Explicit, paid/network evaluation: never part of npm test.
//   TRUETRIP_CACHE_DIR=/tmp/fresh node scripts/evaluate-prices.mjs [--deep] [--out out/validation/price-eval.json]
// Runs the shipped pipeline (real providers, product defaults) on the fixed 30-property Boston set and
// scores the parking price that reaches the total against validation/parking-reference.json.
// Set TRUETRIP_CACHE_DIR to an empty folder for a fresh measurement; the reference is never an input.
import '../providers/config.js';
import fs from 'node:fs';
import path from 'node:path';
import {enrichHotels} from '../core/pipeline.js';
import {realProviders} from '../providers/index.js';

const args=process.argv.slice(2);
const flag=name=>args.includes(name);
const option=(name,fallback)=>args.includes(name)?args[args.indexOf(name)+1]:fallback;
const deep=flag('--deep');
const outFile=option('--out',`out/validation/price-eval${deep?'-deep':''}.json`);
const input=JSON.parse(fs.readFileSync(option('--hotels','fixtures/boston-parking-audit.json'),'utf8'));
const reference=JSON.parse(fs.readFileSync(option('--reference','validation/parking-reference.json'),'utf8'));
const settings={anchors:['MIT Media Lab, 75 Amherst St, Cambridge MA','Boston Convention and Exhibition Center'],mode:'drive',timeValue:20,roundTripsPerDay:1,parking:true,ratings:false,deepSearch:deep};

const started=Date.now();
const providers=await realProviders({ratingsFallback:'none'});
const result=await enrichHotels({context:input.context,hotels:input.hotels,settings},providers,{log:m=>console.error('  '+m),concurrency:4,mapLimit:providers.mapLimit});

// What the product shows for this hotel's parking, in the words used on the card.
function parkingKind(p){
  if(p.estimate?.method==='unverified-rate')return 'estimate-unverified-rate';
  if(p.status==='estimated')return 'estimate-default';
  if(p.status==='ok'&&p.type==='public')return 'quoted-nearby';
  if(p.status==='ok')return 'quoted-onsite';
  if(p.status==='flagged')return 'flagged';
  return 'unknown';
}
const rows=result.hotels.map(h=>{
  const ref=reference.rows.find(r=>r.name===h.name)??null;
  const p=h.parking,kind=parkingKind(p);
  const numeric=Number.isFinite(p.perNight)&&['ok','estimated'].includes(p.status);
  const row={name:h.name,kind,perNight:numeric?p.perNight:null,type:p.type,provider:p.provider??null,sourceUrl:p.sourceUrl??null,quote:p.quote??null,reason:p.reason??null,
    reference:ref?{fee:ref.fee,type:ref.type,quality:ref.quality,url:ref.url,note:ref.note??null}:null,
    commuteMin:h.commute.map(c=>c.durationMin==null?null:Math.round(c.durationMin*10)/10),locationProvider:h.location?.provider??null,
    driveTotal:h.costDrive.total?.mid??null,rideTotal:h.costRide.total?.mid??null,unknowns:h.cost.unknowns};
  // Score only against a published on-site fee. "No on-site parking" references are scored on the policy.
  if(ref?.fee!=null){
    row.scorable='fee';
    row.answered=kind==='quoted-onsite';
    row.exact=row.answered?p.perNight===ref.fee:null;
    row.exactWithType=row.answered?p.perNight===ref.fee&&p.type===ref.type:null;
    row.errorUsd=numeric?Math.round((p.perNight-ref.fee)*100)/100:null;
  }else if(ref?.type==='none'){
    row.scorable='none-policy';
    row.policyCorrect=['estimate-default','quoted-nearby'].includes(kind)||(kind==='unknown'&&p.type==='none');
  }else row.scorable=null;
  return row;
});

const pct=(n,d)=>d?Math.round(n/d*1000)/10:null;
const count=fn=>rows.filter(fn).length;
const fee=rows.filter(r=>r.scorable==='fee'),answered=fee.filter(r=>r.answered),none=rows.filter(r=>r.scorable==='none-policy');
const absErrors=answered.map(r=>Math.abs(r.errorUsd));
const kinds=Object.fromEntries(['quoted-onsite','quoted-nearby','estimate-unverified-rate','estimate-default','flagged','unknown'].map(k=>[k,count(r=>r.kind===k)]));
const summary={
  at:new Date().toISOString(),deep,model:process.env.TRUETRIP_OPENAI_MODEL??'gpt-4o-mini',sample:rows.length,elapsedSec:Math.round((Date.now()-started)/1000),
  parkingKinds:kinds,
  coverage:{
    quotedPct:pct(kinds['quoted-onsite']+kinds['quoted-nearby'],rows.length),
    anyNumericPct:pct(count(r=>r.perNight!=null),rows.length),
    onSiteFeeFoundWhereOneExists:{found:answered.length,of:fee.length,pct:pct(answered.length,fee.length)},
    driveTotalCompletePct:pct(count(r=>r.driveTotal!=null),rows.length),
    rideTotalCompletePct:pct(count(r=>r.rideTotal!=null),rows.length),
    commuteBothAnchorsPct:pct(count(r=>r.commuteMin.every(m=>m!=null)),rows.length),
  },
  accuracy:{
    exactFee:{correct:answered.filter(r=>r.exact).length,of:answered.length,pct:pct(answered.filter(r=>r.exact).length,answered.length)},
    exactFeeAndType:{correct:answered.filter(r=>r.exactWithType).length,of:answered.length,pct:pct(answered.filter(r=>r.exactWithType).length,answered.length)},
    within5Usd:{correct:absErrors.filter(e=>e<=5).length,of:answered.length,pct:pct(absErrors.filter(e=>e<=5).length,answered.length)},
    meanAbsErrorUsd:absErrors.length?Math.round(absErrors.reduce((a,b)=>a+b,0)/absErrors.length*100)/100:null,
    noOnSitePolicy:{correct:none.filter(r=>r.policyCorrect).length,of:none.length,pct:pct(none.filter(r=>r.policyCorrect).length,none.length)},
    // A wrong number that reaches the total is worse than an abstention; report it against all 30.
    wrongNumberShown:{count:answered.filter(r=>!r.exact).length+none.filter(r=>r.policyCorrect===false&&rows.find(x=>x.name===r.name).kind==='quoted-onsite').length,of:rows.length},
  },
};
fs.mkdirSync(path.dirname(outFile),{recursive:true});
fs.writeFileSync(outFile,JSON.stringify({summary,rows},null,2));
console.log(JSON.stringify(summary,null,2));
for(const r of rows)console.log([r.name.padEnd(48).slice(0,48),r.kind.padEnd(24),String(r.perNight??'-').padStart(5),(r.type??'').padEnd(7),'ref',String(r.reference?.fee??r.reference?.type??'?').padStart(5),r.scorable==='fee'?(r.answered?(r.exact?'match':'WRONG'):'missed'):r.scorable==='none-policy'?(r.policyCorrect?'policy ok':'POLICY WRONG'):'not scored'].join(' '));
console.log(`Wrote ${outFile}`);
process.exit(0);
