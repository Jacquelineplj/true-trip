// Explicit, paid evaluation of the chat with the real model: never part of npm test.
//   node scripts/evaluate-chat.mjs [--only id,id] [--repeat 3] [--out out/validation/chat-eval.json]
// Replays questions against a real page snapshot (fixtures/chat-snapshot-boston.json) and checks, per case:
//   request  the question was understood (limits, ranking, hotels named, language, how many to show)
//   cards    the first card is the hotel the page data says it should be, and the count is right
//   answer   short, in the traveler's language, names the pick first, mentions only hotels on the cards,
//            and quotes only figures it was given
// About 2 small model calls per case (roughly $0.001 per case on gpt-4o-mini).
import '../providers/config.js';
import fs from 'node:fs';
import path from 'node:path';
import { runLLM } from '../providers/llm.js';
import { answerHotelChat } from '../providers/hotel-chat.js';
import { describeHotel, selectHotels } from '../providers/hotel-chat-context.js';
import { mapLimit } from '../providers/http.js';

const args = process.argv.slice(2);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const only = option('--only', '').split(',').filter(Boolean);
const repeat = Math.max(1, Number(option('--repeat', 1)));
const outFile = option('--out', 'out/validation/chat-eval.json');
const snapshot = JSON.parse(fs.readFileSync(option('--snapshot', 'fixtures/chat-snapshot-boston.json'), 'utf8'));
const MIT = snapshot.settings.anchors[0], BCEC = snapshot.settings.anchors[1];
const ref = name => { const h = snapshot.hotels.find(x => x.name.toLowerCase().includes(name.toLowerCase())); if (!h) throw new Error('no hotel ' + name); return h.ref; };
// A page where TrueTrip has priced only the first five hotels, as with the default settings.
const firstFive = { ...snapshot, hotels: snapshot.hotels.map((h, i) => (i < 5 ? h : { ...h, state: 'not-priced', priceCard: null })) };
const UNKNOWN = /no listing|can(?:'|’|no)t (?:tell|confirm)|not (?:listed|mentioned|shown|say)|doesn(?:'|’)t (?:say|mention|list|show)|does not (?:say|mention|list|show)|no (?:mention|information)|unknown|无法|没有(?:列出|说明|显示)|未列出|不确定/i;

// `request` is the reading the question should produce (only the listed fields are compared).
// The expected first card is derived from that reading by the product's own selection code, unless `first` is given.
const CASES = [
  { id: 'best', q: 'Which hotel should I book?', request: { intent: 'choose', rank: 'value', count: 1 }, cards: 1, answer: /true trip cost/i },
  { id: 'cheapest', q: 'Which is cheapest?', request: { intent: 'choose', rank: 'price', count: 1 }, cards: 1, answer: /\$140/ },
  { id: 'closest-mit', q: "What's the closest hotel to MIT?", request: { rank: 'commute', destination: MIT, count: 1 }, cards: 1, answer: /5 min/ },
  { id: 'budget-commute', q: 'Under $300 all-in, which has the shortest commute to the convention center?', request: { rank: 'commute', maxTotal: 300, destination: BCEC, count: 1 }, cards: 1, answer: /3 min/ },
  { id: 'cancel-score', q: 'I need free cancellation and a Booking score of 8+. Which is cheapest?', request: { rank: 'price', minScore: 8, needs: ['cancel'], count: 1 }, cards: 1, answer: /\$272/ },
  { id: 'top3-rated', q: 'Top 3 best rated under $350', request: { rank: 'rating', count: 3, maxTotal: 350 }, cards: 3 },
  { id: 'compare', q: 'Compare the Westin and Hotel Commonwealth', request: { intent: 'choose', hotels: [ref('Westin'), ref('Hotel Commonwealth')] }, cards: 2, first: ref('Hotel Commonwealth') },
  { id: 'fact-parking', q: 'How much is parking at the Verb?', request: { intent: 'ask', hotels: [ref('Verb')] }, cards: 0, answer: /\$73/, maxWords: 25 },
  { id: 'fact-pool', q: 'Does the Hampton Inn at the airport have a pool?', request: { intent: 'ask', hotels: [ref('Hampton Inn Boston Logan')] }, cards: 0, answer: UNKNOWN, never: /does not have a pool|doesn(?:'|’)t have a pool|there is no pool|^yes|it has a pool/i },
  { id: 'no-car', after: 'best', q: "What if I don't have a car?", request: { intent: 'choose', rank: 'value', mode: 'ride', count: 1 }, cards: 1 },
  { id: 'follow-score', after: 'cheapest', q: 'what about one rated 8.5 or higher?', request: { rank: 'price', minScore: 8.5, count: 1 }, cards: 1, answer: /\$182/ },
  { id: 'zh-budget', q: '我开车，预算 300 美元以内（含停车），到 MIT 最近的是哪家？', request: { language: 'zh', rank: 'commute', maxTotal: 300, destination: MIT, mode: 'drive', count: 1 }, cards: 1, answer: /6 ?分钟/ },
  { id: 'zh-best', q: '推荐一家', request: { language: 'zh', intent: 'choose', rank: 'value', count: 1 }, cards: 1 },
  { id: 'zh-breakfast', q: '含早餐的最便宜是哪家？', request: { language: 'zh', rank: 'price', needs: ['breakfast|早餐'], count: 1 }, cards: 1, answer: /\$142/ },
  { id: 'soft-prefs', q: "I'd prefer breakfast included, ideally under $250. What do you recommend?", request: { rank: 'value', maxTotal: null, maxLodging: null, needs: [], count: 1 }, cards: 2, first: ref('Hampton Inn Boston Logan'), answer: /breakfast/i },
  { id: 'pool', q: 'Which hotels have a pool?', request: { intent: 'choose', needs: ['pool'] }, cards: 1, first: ref('Verb'), never: /DoubleTree|Hampton/ },
  { id: 'sauna', q: 'I need a sauna. Which one?', request: { intent: 'choose', needs: ['sauna'] }, cards: 1, answer: UNKNOWN, never: /has a sauna|with a sauna/i },
  { id: 'both-8min', q: 'Anything within 8 minutes of both places?', request: { maxMinutes: 8, destination: null } },
  { id: 'room-cap', q: 'Room under $150 a night, best rated', request: { rank: 'rating', maxLodging: 150, maxTotal: null, count: 1 }, cards: 1, answer: /8\.3/ },
  { id: 'why', q: 'Why is the DoubleTree Bayside so much cheaper than the Westin?', request: { intent: 'ask' }, cards: 0, answer: /\$113|\$354|\$27|\$70/ },
  { id: 'define', q: 'What does true trip cost include?', request: { intent: 'ask', hotels: [] }, cards: 0, answer: /park/i },
  { id: 'book', q: 'Can you book it for me?', after: 'best', request: { intent: 'ask' }, cards: 0, answer: /can(?:'|’|no)t|unable|not able/i, maxWords: 30 },
  { id: 'fenway', q: 'Which is closest to Fenway Park?', request: { rank: 'commute', destination: /fenway/i }, cards: 0, notes: /Fenway Park/, answer: /Fenway/ },
  { id: 'nothing-fits', q: 'I can spend $100 total at most. What fits?', request: { maxTotal: 100 }, cards: 2, first: ref('DoubleTree by Hilton Hotel Boston Bayside'), answer: /\$40|nothing|no hotel|none/i },
  { id: 'second-one', after: 'top3-rated', q: 'Is breakfast included at the second one?', request: { intent: 'ask', hotels: [ref('citizenM')] }, cards: 0, answer: UNKNOWN },
  { id: 'score-9', q: 'Best hotel with a Booking score of at least 9', request: { rank: 'value', minScore: 9, count: 1 }, cards: 1 },
  { id: 'es-cancel', q: '¿Cuál es el más barato con cancelación gratuita?', request: { language: 'es', rank: 'price', needs: ['cancel'], count: 1 }, cards: 1, answer: /\$272/ },
  { id: 'ride-budget', q: "I won't have a car. Cheapest option under $300 total?", request: { mode: 'ride', rank: 'price', maxTotal: 300, count: 1 }, cards: 1 },
  { id: 'worth-it', q: 'Is the Westin worth it over the Hilton at the airport?', request: { intent: 'choose', hotels: [ref('Westin'), ref('Hilton Boston Logan')] }, cards: 2 },
  { id: 'three-near', q: 'Show me 3 options near the convention center under $280', request: { count: 3, rank: 'commute', destination: BCEC, maxTotal: 280 }, cards: 3 },
  { id: 'nicest', q: 'Which is the nicest?', request: { rank: 'rating', count: 1 }, cards: 1, answer: /9\.3/ },
  { id: 'five-priced', page: firstFive, q: 'Which is the best value?', request: { rank: 'value', count: 1 }, cards: 1, notes: /Compared 5 of the 25/, unpriced: 20 },
  { id: 'zh-compare', q: 'Verb 和 Omni 哪个更值？', request: { language: 'zh', intent: 'choose', hotels: [ref('Verb'), ref('Omni')] }, cards: 2, first: ref('Verb') },
  { id: 'not-here', q: 'How much is the Four Seasons?', request: { intent: 'ask' }, cards: 0, answer: /not (?:on|among|listed|one of)|isn(?:'|’)t (?:on|among|listed|one of)|no .*Four Seasons/i },
  { id: 'zh-soft', q: '最好含早餐，预算 200 左右，推荐一家', request: { language: 'zh', maxTotal: null, maxLodging: null, needs: [], count: 1 }, cards: 2, first: ref('Hampton Inn Boston Logan'), answer: /早餐/ },
];

// Held-out questions: written after the prompts were settled and never used to adjust them.
// Run with --set heldout. A failure here is reported, not tuned away.
const HELDOUT = [
  { id: 'h-stay', q: "Where's the best place to stay for this trip?", request: { intent: 'choose', rank: 'value', count: 1 }, cards: 1 },
  { id: 'h-lowest', q: 'I just want the lowest price, whatever it is.', request: { rank: 'price', count: 1 }, cards: 1 },
  { id: 'h-nearest-bcec', q: 'Which of these is nearest the convention center?', request: { rank: 'commute', destination: BCEC, count: 1 }, cards: 1 },
  { id: 'h-250-8', q: "Find me something under $250 total that's rated at least 8.", request: { maxTotal: 250, minScore: 8, count: 1 }, cards: 1 },
  { id: 'h-two-picks', q: 'Give me your two best picks.', request: { rank: 'value', count: 2 }, cards: 2 },
  { id: 'h-rated-200', q: "What's the highest rated hotel I can get for $200 or less?", request: { rank: 'rating', maxTotal: 200, count: 1 }, cards: 1 },
  { id: 'h-how-far', q: 'How far is the Omni from MIT?', request: { intent: 'ask', hotels: [ref('Omni')] }, cards: 0, answer: /11 min/ },
  { id: 'h-free-parking', q: 'Is parking free anywhere?', answer: /\bno\b|none|not free|isn(?:'|’)t free|aren(?:'|’)t free|nothing/i },
  { id: 'h-zh-ride', q: '我不开车，哪家最划算？', request: { language: 'zh', mode: 'ride', rank: 'value', count: 1 }, cards: 1 },
  { id: 'h-zh-9', q: '有没有评分 9 分以上的？', request: { language: 'zh', minScore: 9 } },
  { id: 'h-zh-5min', q: '离会展中心 5 分钟以内最便宜的是哪家？', request: { language: 'zh', maxMinutes: 5, destination: BCEC, rank: 'price', count: 1 }, cards: 1 },
  { id: 'h-compare', q: 'Compare citizenM with the Cambria', request: { intent: 'choose', hotels: [ref('citizenM'), ref('Cambria')] }, cards: 2 },
  { id: 'h-omni-cancel', q: 'Does the Omni have free cancellation?', request: { intent: 'ask', hotels: [ref('Omni')] }, cards: 0, answer: /yes|free cancellation|does/i, never: /cannot tell|can(?:'|’)t tell|does not|doesn(?:'|’)t/i },
  { id: 'h-cheap-10min', q: "What's the cheapest place within 10 minutes of MIT?", request: { rank: 'price', maxMinutes: 10, destination: MIT, count: 1 }, cards: 1 },
  { id: 'h-soft-200', q: "I'd like to keep it under $200 if possible, but being close to MIT matters most.", request: { rank: 'commute', destination: MIT, maxTotal: null, count: 1 } },
  { id: 'h-three-mit', q: 'Which three are closest to MIT?', request: { rank: 'commute', destination: MIT, count: 3 }, cards: 3 },
  { id: 'h-pricier', q: 'Is the Verb more expensive than Hotel Commonwealth?', request: { hotels: [ref('Verb'), ref('Hotel Commonwealth')] }, answer: /\$/ },
  { id: 'h-why-high', q: "Why is the Westin's true cost so high?", request: { intent: 'ask', hotels: [ref('Westin')] }, cards: 0, answer: /\$354|\$70|\$304|\$50/ },
  { id: 'h-breakfast-near', q: 'Anything with breakfast near the convention center?', request: { rank: 'commute', destination: BCEC, needs: ['breakfast'] } },
  { id: 'h-five', q: 'Show me the cheapest five.', request: { rank: 'price', count: 5 }, cards: 5 },
  { id: 'h-tax', q: "What's the tax on the Hilton at Logan?", request: { intent: 'ask', hotels: [ref('Hilton Boston Logan')] }, cards: 0, answer: /\$44/ },
  { id: 'h-thanks', q: 'Thanks!', request: { intent: 'ask' }, cards: 0, maxWords: 20 },
  { id: 'h-low-parking', q: 'Which hotel has the lowest parking fee?', first: ref('Holiday Inn Express'), answer: /Holiday Inn Express/ },
  { id: 'h-300-85', q: 'under 300 and at least 8.5, closest to the convention center', request: { maxTotal: 300, minScore: 8.5, rank: 'commute', destination: BCEC, count: 1 }, cards: 1 },
  { id: 'h-pool-cancel', q: 'Is there a hotel with a pool and free cancellation?', request: { intent: 'choose', needs: ['pool', 'cancel'] } },
  { id: 'h-refundable', q: "What's the cheapest refundable one?", request: { rank: 'price', needs: ['cancel|refund'], count: 1 }, cards: 1, answer: /\$272/ },
  { id: 'h-150-max', q: "I'm on a tight budget: $150 is the absolute max. Options?", request: { maxTotal: 150 }, cards: 2 },
  { id: 'h-zh-near-breakfast', q: '哪家离 MIT 最近而且含早餐？', request: { language: 'zh', rank: 'commute', destination: MIT, needs: ['breakfast|早餐'], count: 1 }, cards: 1, first: ref('Verb') },
];
// A second held-out set, written after the first one exposed gaps (how many hotels to show, small talk,
// ranking by parking fee) and those were fixed. Run once; its failures are reported as they are.
const HELDOUT2 = [
  { id: 'g-pick', q: 'what would you pick?', request: { intent: 'choose', rank: 'value', count: 1 }, cards: 1 },
  { id: 'g-cheap-near', q: 'Got anything cheap near MIT?', request: { intent: 'choose', destination: MIT } },
  { id: 'g-four-rated', q: 'Could you list four hotels sorted by rating?', request: { rank: 'rating', count: 4 }, cards: 4 },
  { id: 'g-versus', q: 'The Godfrey vs the AC Hotel?', request: { intent: 'choose', hotels: [ref('Godfrey'), ref('AC Hotel')] }, cards: 2 },
  { id: 'g-total', q: "What's the total for Hotel Commonwealth including parking?", request: { hotels: [ref('Hotel Commonwealth')] }, answer: /\$365/ },
  { id: 'g-closer', q: 'Which is closer to the convention center, the Omni or the Westin?', request: { hotels: [ref('Omni'), ref('Westin')], rank: 'commute', destination: BCEC }, cards: 2, first: ref('Omni') },
  { id: 'g-zh-near-250', q: '我想住得离 MIT 近一点，预算 250 以内', request: { language: 'zh', rank: 'commute', destination: MIT, maxTotal: 250 } },
  { id: 'g-priciest', q: 'Which one is the most expensive?', answer: /Hotel AKA Back Bay/ },
  { id: 'g-gym', q: 'any hotels with a gym?', request: { intent: 'choose', needs: ['gym|fitness'] }, answer: UNKNOWN, never: /has a gym|with a gym,/i },
  { id: 'g-parking-there', after: 'g-pick', q: 'ok and what about parking there?', request: { intent: 'ask', hotels: [ref('DoubleTree by Hilton Hotel Boston Bayside')] }, cards: 0, answer: /\$27/ },
  { id: 'g-how-long', q: 'How long does it take to get from the Verb to the convention center?', request: { intent: 'ask', hotels: [ref('Verb')] }, cards: 0, answer: /11 min/ },
  { id: 'g-thank-you', q: 'Thank you!', cards: 0, maxWords: 10 },
  { id: 'g-two-parking', q: 'Which two have the cheapest parking?', request: { rank: 'parking', count: 2 }, cards: 2, first: ref('Holiday Inn Express'), answer: /\$20/ },
  { id: 'g-10min-reviews', q: 'I need to be within 10 minutes of the convention center and I want the best reviews', request: { maxMinutes: 10, destination: BCEC, rank: 'rating', count: 1 }, cards: 1 },
];
const SETS = { dev: CASES, heldout: HELDOUT, heldout2: HELDOUT2, all: [...CASES, ...HELDOUT, ...HELDOUT2] };

const words = text => (/[一-鿿]/.test(text) ? Math.ceil(text.replace(/[^一-鿿]/g, '').length / 1.8) + text.replace(/[一-鿿]/g, ' ').split(/\s+/).filter(Boolean).length : text.split(/\s+/).filter(Boolean).length);
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
function requestProblems(expected, got) {
  const problems = [];
  for (const [key, want] of Object.entries(expected)) {
    const have = got[key];
    const ok = want instanceof RegExp ? typeof have === 'string' && want.test(have)
      : key === 'needs' ? want.every(w => have.some(h => new RegExp(w, 'i').test(h))) && (want.length > 0 || have.length === 0)
      : Array.isArray(want) ? sameSet(want, have)
      : key === 'language' ? String(have).startsWith(want)
      : have === want;
    if (!ok) problems.push(`request.${key}: wanted ${want instanceof RegExp ? want : JSON.stringify(want)}, got ${JSON.stringify(have)}`);
  }
  return problems;
}
// How a hotel may be referred to in prose: its full name, or the part before "by", "," or "-".
const aliases = name => [name, name.split(/,| by | - |\//)[0].trim()].filter((a, i, all) => a.length > 4 && all.indexOf(a) === i);
const firstMention = (text, name) => Math.min(...aliases(name).map(a => text.indexOf(a)).filter(i => i >= 0), Infinity);

async function runCase(c, results) {
  if (results.has(c.id)) return results.get(c.id);
  const page = c.page ?? snapshot;
  const parent = c.after ? await runCase(SETS.all.find(x => x.id === c.after), results) : null;
  const sent = [];
  const run = async (prompt, options) => { sent.push(prompt); return runLLM(prompt, options); };
  const started = Date.now();
  const out = { id: c.id, q: c.q, problems: [] };
  try {
    const reply = await answerHotelChat({ ...page, question: c.q,
      history: parent ? [{ question: parent.q, answer: parent.reply.answer, shown: parent.reply.hotels.map(h => h.ref) }] : [],
      previous: parent ? parent.reply.request : null }, run);
    out.ms = Date.now() - started; out.reply = reply;
    // Small talk is answered without a model call, so there may be no prompt to inspect.
    const context = sent.at(-1) ?? '{}';
    out.problems.push(...requestProblems(c.request ?? {}, reply.request));

    // cards: what the same page data yields for the reading the question should produce
    const expected = { ...reply.request, ...Object.fromEntries(Object.entries(c.request ?? {}).filter(([k, v]) => !(v instanceof RegExp) && k !== 'needs')) };
    const selection = selectHotels(page.hotels.map(h => describeHotel(h, expected.mode)), expected, page.settings);
    const cards = reply.hotels.map(h => h.ref);
    if (c.cards != null && cards.length !== c.cards) out.problems.push(`cards: wanted ${c.cards}, got ${cards.length} (${reply.hotels.map(h => h.name).join('; ')})`);
    // A question answered as a fact has no cards to check, unless the case says which card must lead.
    const want = c.cards === 0 ? null : c.first ?? (reply.request.intent === 'choose' ? selection.cards[0]?.row.ref : null);
    if (want && cards[0] !== want) out.problems.push(`first card: wanted ${page.hotels.find(h => h.ref === want)?.name}, got ${reply.hotels[0]?.name ?? 'none'}`);

    // answer
    const a = reply.answer;
    const n = words(a);
    if (n > (c.maxWords ?? 45)) out.problems.push(`answer too long (${n} words)`);
    if (/\b(?:were|was|been) removed\b|\bno other hotels?\b|\bnot priced yet\b|\bare shown\b|被移除|未核算/i.test(a)) out.problems.push('answer talks about the list instead of the hotel');
    if (reply.hotels.length && !/breakfast|cancel|refund|早餐|取消|退款|desayuno|cancelaci/i.test(c.q) && /breakfast|free cancellation|早餐|免费取消/i.test(a)) out.problems.push('answer mentions a perk nobody asked about');
    if (/\bH\d{1,2}\b|\bJSON\b|true_trip_cost|booking_score|\bleft_out\b|near miss|key_fact|decided_by/i.test(a)) out.problems.push('answer leaks internal terms');
    if (/^(?:sure|certainly|great question|hello|hi\b)|let me know|feel free|hope this helps|great choice|good balance|perfect for/i.test(a)) out.problems.push('answer has filler');
    if (/[*#]|^\s*[-•]/m.test(a)) out.problems.push('answer has markdown or bullets');
    const lang = c.request?.language ?? 'en';
    if (lang === 'zh' ? !/[一-鿿]/.test(a) : /[一-鿿]/.test(a)) out.problems.push(`answer language is not ${lang}`);
    if (lang === 'es' && !/\b(?:el|la|es|con|más|de|por|cancelación)\b/i.test(a)) out.problems.push('answer language is not es');
    if (reply.hotels.length) {
      // The pick is named, it is named before any other hotel, and no hotel outside the cards is mentioned.
      const onCards = new Set(cards);
      const lead = firstMention(a, reply.hotels[0].name);
      if (lead === Infinity && reply.hotels.length <= 2 && selection.candidates.length) out.problems.push(`answer does not name the first card (${reply.hotels[0].name})`);
      for (const h of page.hotels) {
        const at = a.indexOf(h.name);
        if (at < 0) continue;
        if (!onCards.has(h.ref)) out.problems.push(`answer mentions ${h.name}, which is not on a card`);
        else if (at < lead && h.ref !== cards[0]) out.problems.push(`answer leads with ${h.name}, not the first card`);
      }
    }
    // Every dollar figure must be one the model was given, or the difference of two of them.
    const given = new Set([...context.matchAll(/\$\s?([\d,]+(?:\.\d+)?)/g)].map(m => Math.round(Number(m[1].replace(/,/g, '')))));
    const allowed = new Set(given);
    for (const x of given) for (const y of given) allowed.add(Math.abs(x - y));
    for (const m of a.matchAll(/\$\s?([\d,]+(?:\.\d+)?)/g)) {
      const value = Math.round(Number(m[1].replace(/,/g, '')));
      if (!allowed.has(value)) out.problems.push(`answer quotes $${value}, which is not in its data`);
    }
    // The true trip cost is not what they pay: it must be called by its name, never "total" or "price".
    const shown = JSON.parse(context).shown ?? [];
    const namesTrueCost = /true trip cost|真实|行程成本|costo real|coste real/i.test(a);
    const trueCosts = [...JSON.stringify(shown).matchAll(/true trip cost of (\$[\d,]+)/g)].map(m => m[1]);
    for (const value of trueCosts) {
      if (new RegExp(`\\${value}(?![\\d,])`).test(a) && !namesTrueCost) out.problems.push(`answer quotes the true trip cost ${value} without calling it that`);
    }
    if (shown.length && namesTrueCost && !trueCosts.length) out.problems.push('answer names the true trip cost but was given totals: a total is quoted under the wrong name');
    if (/\bmeets? (?:every|all|the|your)(?: of)?(?: your| the)? (?:\w+ )?(?:limits?|requirements?|criteria|needs)\b|\bother hotels (?:also )?fit\b|其他酒店也符合/i.test(a)) out.problems.push('answer says "meets the limits" or talks about other hotels instead of naming the limit');
    if (shown.length && shown.every(h => h.role !== 'near miss') && /\bover (?:your|the) (?:budget|limit)\b|超出/.test(a)) out.problems.push('answer says a hotel that fits is over a limit');
    if (/\bthe only\b|\bonly (?:hotel|option|one)\b|唯一|único/i.test(a) && selection.candidates.length !== 1 && expected.intent === 'choose') out.problems.push(`answer says "the only" but ${selection.candidates.length} hotels fit`);
    if (c.answer && !c.answer.test(a)) out.problems.push(`answer should match ${c.answer}`);
    if (c.never && c.never.test(a)) out.problems.push(`answer must not match ${c.never}`);
    if (c.notes && !reply.notes.some(x => c.notes.test(x))) out.problems.push(`notes should match ${c.notes}: ${JSON.stringify(reply.notes)}`);
    if (c.unpriced != null && reply.unpriced !== c.unpriced) out.problems.push(`unpriced: wanted ${c.unpriced}, got ${reply.unpriced}`);
  } catch (e) { out.problems.push('error: ' + e.message); out.ms = Date.now() - started; }
  results.set(c.id, out);
  return out;
}

const set = option('--set', 'dev');
if (!SETS[set]) throw new Error('--set must be dev, heldout or all');
const selected = SETS[set].filter(c => !only.length || only.includes(c.id));
const started = Date.now();
const rounds = [];
for (let i = 0; i < repeat; i++) rounds.push(await (async () => { const results = new Map(); return mapLimit(selected, 4, c => runCase(c, results)); })());
const done = rounds[0];
for (const r of done) {
  console.log(`\n${r.problems.length ? '✖' : '✔'} ${r.id}  (${r.ms} ms)\n  Q: ${r.q}`);
  if (r.reply) {
    console.log(`  A: ${r.reply.answer}`);
    for (const h of r.reply.hotels) console.log(`     ▸ ${h.name} [${h.score ?? '-'}]  ${h.lines.join('  |  ')}${h.tags.length ? `  {${h.tags.join(', ')}}` : ''}${h.notes.length ? `  ! ${h.notes.join('; ')}` : ''}`);
    for (const note of r.reply.notes) console.log(`     · ${note}`);
    const q = r.reply.request, soft = Object.entries(q.soft).filter(([, v]) => v != null).map(([k, v]) => `${k}~${v}`).join(' ');
    console.log(`     request: ${q.intent} rank=${q.rank} count=${q.count} mode=${q.mode}${q.maxTotal != null ? ` maxTotal=${q.maxTotal}` : ''}${q.maxLodging != null ? ` maxLodging=${q.maxLodging}` : ''}${q.maxMinutes != null ? ` maxMinutes=${q.maxMinutes}` : ''}${q.minScore != null ? ` minScore=${q.minScore}` : ''}${q.destination ? ` dest="${q.destination.split(',')[0]}"` : ''}${q.hotels.length ? ` hotels=${q.hotels}` : ''}${q.needs.length ? ` needs=${JSON.stringify(q.needs)}` : ''}${q.wants.length ? ` wants=${JSON.stringify(q.wants)}` : ''}${soft ? ` soft: ${soft}` : ''} lang=${q.language}`);
  }
  for (const p of r.problems) console.log(`  !! ${p}`);
}
const all = rounds.flat();
const latencies = all.map(r => r.ms).sort((a, b) => a - b);
const failures = {};
for (const r of all) if (r.problems.length) failures[r.id] = (failures[r.id] ?? 0) + 1;
const summary = { at: new Date().toISOString(), set, model: process.env.TRUETRIP_OPENAI_MODEL ?? 'gpt-4o-mini', cases: selected.length, rounds: repeat, runs: all.length, passed: all.filter(r => !r.problems.length).length,
  failedRunsByCase: failures, latencyMs: { p50: latencies[Math.floor(latencies.length / 2)], p90: latencies[Math.floor(latencies.length * 0.9)], max: latencies.at(-1) }, elapsedSec: Math.round((Date.now() - started) / 1000) };
console.log('\n' + JSON.stringify(summary));
if (repeat > 1) for (const r of rounds.slice(1).flat().filter(x => x.problems.length)) console.log(`  (later round) ✖ ${r.id}: ${r.reply?.answer ?? ''}\n     !! ${r.problems.join('\n     !! ')}`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, JSON.stringify({ summary, rounds }, null, 1));
process.exit(0);
