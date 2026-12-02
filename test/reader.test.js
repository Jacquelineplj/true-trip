import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/reader.js';
import { tripCost } from '../core/cost.js';
const {readCard,money}=globalThis.TrueTripReader;
const card=(fields)=>({querySelector:(selector)=>{const key=selector.match(/data-testid="([^"]+)/)?.[1];return fields[key] == null ? null : {textContent:fields[key],href:fields[key]};}});
test('live-card reader takes discounted current price rather than crossed-out original',()=>{
 const h=readCard(card({title:'Real Hotel','price-and-discounted-price':'US$300 US$240','taxes-and-charges':'+ US$36 taxes and charges','review-score':'Scored 8.7 8.7 Excellent 2,575 reviews','title-link':'https://www.booking.com/hotel/us/example.html'}),0);
 assert.equal(h.price,240);assert.equal(h.tax,36);assert.equal(h.bookingScore,8.7);assert.equal(h.bookingReviews,2575);
});
test('missing taxes stay unknown through the cost calculation',()=>{
 const h=readCard(card({title:'Hotel','price-and-discounted-price':'$200'}),0);
 assert.equal(h.tax,null);
 const cost=tripCost({room:h.price,tax:h.tax,nights:1,parkingPerNight:20,legs:[{durationMin:5}]});
 assert.equal(cost.total,null);assert.ok(cost.unknowns.includes('taxes and fees'));
});
test('reader recognizes included taxes and does not guess prices from unrelated card text',()=>{
 assert.equal(readCard(card({'taxes-and-charges':'Includes taxes and fees'}),0).tax,0);
 assert.equal(readCard(card({title:'Hotel $50 credit'}),0).price,null);
 assert.equal(money('€120').currency,'EUR');
});

// Live cards (checked 2026-12-01) carry the price test id twice: a "Per night" figure before mandatory fees, then the stay total.
const liveCard=(prices,fields={})=>({
 querySelectorAll:selector=>selector.includes('price-and-discounted-price')?prices.map(textContent=>({textContent})):[],
 querySelector:selector=>{const key=selector.match(/data-testid="([^"]+)/)?.[1];return fields[key]==null?null:{textContent:fields[key],href:fields[key]};},
});
test('the stay total is read, not the per-night figure that precedes it',()=>{
 assert.equal(readCard(liveCard(['$269','$304'],{title:'Westin'}),0).price,304);
 // Three nights: the per-night figure must never be taken for the stay.
 assert.equal(readCard(liveCard(['$269','$912'],{title:'Westin'}),0).price,912);
 // A crossed-out original price sits inside the total element; the current price is the last amount.
 assert.equal(readCard(liveCard(['$198','$255 $238'],{title:'Commonwealth'}),0).price,238);
 // Older layout: one element only.
 assert.equal(readCard(liveCard(['$200'],{title:'Hotel'}),0).price,200);
 assert.equal(readCard(liveCard([],{title:'Hotel'}),0).price,null);
});
test('the neighbourhood is read from the current address test id',()=>{
 assert.equal(readCard(liveCard(['$100'],{title:'Hotel','address-link':'Back Bay, Boston'}),0).address,'Back Bay, Boston');
 assert.equal(readCard(liveCard(['$100'],{title:'Hotel',address:'110 Huntington Avenue','address-link':'Back Bay, Boston'}),0).address,'110 Huntington Avenue');
});
