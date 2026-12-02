// Everything the chat decides, in code: which hotel facts reach the model, the numbers it may quote, which
// hotels pass the traveler's limits, which hotel is recommended, and the lines on each hotel card in the reply.
// The model reads the question and words the answer. It never filters, ranks, adds up prices or judges a listing.
import { round2 } from '../core/fare.js';

const num = x => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const usd = n => '$' + Math.round(n).toLocaleString('en-US');
const norm = s => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const isZh = language => String(language).startsWith('zh');

// ---------- listing facts ----------
// Text on a Booking card that is interface chrome or repeats a field already read as a number.
const NOISE = /^(?:opens in (?:a )?new window|show on map|see availability|show prices|select your room|ad|sponsored|per night|price|scored .+|review score|location|\d+(?:\.\d+)?|[\d,]+ (?:external )?reviews?|exceptional|wonderful|excellent|superb|fabulous|very good|good|pleasant|\d+ nights?|\d+ adults?(?:, \d+ child(?:ren)?)?|[,·•|–-]+|added by truetrip|truetrip|search this hotel|searching…?|loading .+)$/i;
// Badges that describe Booking's marketing rather than the stay.
const BADGE = /^(?:sustainability certification|travel sustainable.*|featured|genius|preferred(?: plus)? partner.*|.*\bdeal\b|limited[- ]time.*|we have \d+ left at this price|only \d+ (?:rooms? )?left.*|[–-]\s*pay at the property|getaway.*|new to booking.*)$/i;
const PRICE = /^(?:(?:US\$|USD|\$)\s*[\d,]+(?:\.\d+)?|(?:original |current )?price\b.*|\+?\s*(?:US\$|USD|\$)\s*[\d,]+(?:\.\d+)? taxes and (?:fees|charges)|includes taxes and (?:fees|charges))$/i;

export function cleanFacts(segments, hotel = {}) {
  const known = new Set([hotel.name, hotel.address, hotel.distanceText].map(norm).filter(Boolean));
  const seen = new Set(), facts = [];
  for (const raw of Array.isArray(segments) ? segments : []) {
    if (typeof raw !== 'string') continue;
    const text = raw.replace(/\s+/g, ' ').trim();
    const key = norm(text);
    if (text.length < 3 || text.length > 90 || !key || seen.has(key) || known.has(key)) continue;
    if (NOISE.test(text) || PRICE.test(text) || BADGE.test(text) || /this property spends a little extra/i.test(text)) continue;
    seen.add(key);
    facts.push(text);
    if (facts.length === 14) break;
  }
  return facts;
}

function cancellationStatus(facts) {
  const text = facts.join(' · ');
  if (/\bnon[-\s]?refundable\b|\b(?:no|without) free cancell?ation\b|\bfree cancell?ation (?:is )?(?:unavailable|not (?:available|included))\b|不可取消|不可退款|不(?:可|能)?免[费費]取消/i.test(text)) return 'restricted';
  return /\bfree cancell?ation\b|免[费費]取消/i.test(text) ? 'free' : 'not shown';
}
const hasBreakfast = facts => facts.some(f => /\bbreakfast (?:is )?included\b|\bincludes? breakfast\b|含早餐|包含早餐/i.test(f) && !/\bnot? /i.test(f));
const hasNoPrepayment = facts => facts.some(f => /\bno prepayment\b|\bpay at the property\b|无需预付|無需預付/i.test(f));

// ---------- must-haves and nice-to-haves ----------
// A badge on the Booking card describes the offer on the card, so it counts only when that is the offer
// TrueTrip priced (see offerDiffers). Anything else is looked up as a word in the listing: found, or not listed.
const PERKS = [
  { key: 'free cancellation', zh: '免费取消', test: /cancel|refund|取消|退款/i, ok: r => r.cancellation === 'free' && !r.offerDiffers },
  { key: 'breakfast included', zh: '含早餐', test: /breakfast|早餐/i, ok: r => r.breakfast && !r.offerDiffers },
  { key: 'no prepayment', zh: '无需预付', test: /prepay|pay (?:later|at)|预付|預付/i, ok: r => r.noPrepayment && !r.offerDiffers },
];
/** True when the traveler asked for terms that belong to a specific offer (cancellation, breakfast, prepayment). */
export const wantsCardTerms = request => [...request.needs, ...request.wants].some(phrase => PERKS.some(p => p.test.test(phrase)));
const SYNONYMS = [['pool', 'swimming', '泳池'], ['gym', 'fitness', '健身'], ['pet', 'pets', 'dog', 'dogs', '宠物'], ['subway', 'metro', 'train', 'transit', '地铁'],
  ['kitchen', 'kitchenette', '厨房'], ['wifi', 'wi', 'internet'], ['restaurant', 'dining', '餐厅'], ['suite', '套房'], ['shuttle', '接驳'], ['spa'], ['bar'], ['view'], ['balcony'], ['accessible', 'accessibility', 'mobility']];
const WORD_STOP = new Set(['free', 'included', 'include', 'friendly', 'access', 'with', 'a', 'an', 'the', 'hotel', 'room', 'on', 'site', 'onsite', 'near', 'nearby', 'good', 'nice', 'has', 'have', 'available']);
function requirement(phrase) {
  // Parking is known from TrueTrip's own lookup, not from the listing text.
  if (/free parking|免[费費]停车/i.test(phrase)) return { label: 'free parking', zh: '免费停车', perk: true, met: r => r.parking.kind === 'free', mentions: () => false };
  const perk = PERKS.find(p => p.test.test(phrase));
  if (perk) return { label: perk.key, zh: perk.zh, perk: true, met: r => perk.ok(r), mentions: fact => perk.test.test(fact) };
  const words = norm(phrase).split(' ').filter(w => w.length > 1 && !WORD_STOP.has(w));
  const wanted = [...new Set(words.flatMap(w => SYNONYMS.find(group => group.includes(w)) ?? [w]))];
  const mentions = fact => { const have = norm(fact); return wanted.some(w => (/^[a-z0-9]+$/.test(w) ? have.split(' ').includes(w) : have.includes(w))); };
  return { label: phrase, zh: phrase, perk: false, met: r => wanted.length > 0 && r.facts.some(mentions), mentions };
}
/** The listing facts that bear on what the traveler asked for: the only listing text the answer needs to see. */
export function relevantFacts(row, request) {
  const asked = [...request.needs, ...request.wants].map(requirement);
  return row.facts.filter(fact => asked.some(item => item.mentions(fact)));
}

// ---------- one normalized row per hotel ----------
function parkingInfo(p) {
  const perNight = num(p?.perNight);
  if (!p) return { kind: 'unknown' };
  if (p.estimate?.method === 'unverified-rate') return { kind: 'estimate', perNight, why: 'a rate was found but not confirmed at its source' };
  if (p.status === 'estimated') return { kind: 'estimate', perNight, why: 'the hotel has no parking of its own; this is a typical nearby garage rate' };
  if (p.status === 'ok' && p.type === 'public') return { kind: 'nearby', perNight };
  if (p.status === 'ok' && (p.type === 'free' || perNight === 0)) return { kind: 'free', perNight: 0 };
  if (p.status === 'ok') return { kind: 'quoted', perNight, type: p.type };
  return { kind: p.type === 'none' ? 'none' : 'unknown' };
}

/**
 * @param {object} h      hotel from the page snapshot (card fields + priceCard when TrueTrip has priced it)
 * @param {'drive'|'ride'} mode
 * @param {boolean} cardOffer  price the offer shown on the Booking card (the one its cancellation and breakfast
 *   badges describe) instead of the cheaper room found on the hotel page. Used when the traveler asks for such terms.
 */
export function describeHotel(h, mode, cardOffer = false) {
  const card = h.priceCard ?? null;
  const facts = cleanFacts(h.facts, h);
  const row = {
    ref: h.ref, name: h.name, url: h.url ?? null, mode,
    score: num(h.bookingScore ?? card?.bookingScore), reviews: num(h.bookingReviews),
    area: h.address ?? null, fromCenter: h.distanceText ?? null,
    facts, cancellation: cancellationStatus(facts), breakfast: hasBreakfast(facts), noPrepayment: hasNoPrepayment(facts),
    google: num(card?.google), tripadvisor: num(card?.tripadvisor),
    state: card ? 'priced' : ['loading', 'failed'].includes(h.state) ? h.state : 'not-priced',
    listPrice: (h.currency ?? 'USD') === 'USD' && !h.priceWarning ? num(h.price) : null,
    room: null, taxes: null, lodging: null, parking: { kind: 'unknown' }, extra: null, total: null, trueCost: null,
    minutes: [], avgMin: null, maxMin: null, missing: [], offerDiffers: false,
  };
  if (!card) return row;

  const b = (mode === 'drive' ? card.costDrive : card.costRide)?.breakdown ?? {};
  let room = num(b.room);
  let taxes = num(b.tax) == null ? null : round2(b.tax + (num(b.fees) ?? 0));
  // TrueTrip prices the lowest room on the hotel page. That is normally the offer on the Booking card;
  // when it is cheaper, the card's cancellation and breakfast badges describe a different, dearer offer.
  row.offerDiffers = room != null && row.listPrice != null && room < row.listPrice - 1;
  if (cardOffer && row.offerDiffers) {
    // Seen live 2026-12-02: card "$112, free cancellation", hotel page's lowest room $100. The traveler who asks
    // for free cancellation pays the card's price. Taxes are percentages of the room rate, so they scale with it.
    row.cheaperRoom = room;
    taxes = taxes == null ? null : round2(taxes * row.listPrice / room);
    room = row.listPrice;
    row.offerDiffers = false;
  }
  row.room = room; row.taxes = taxes;
  row.lodging = room != null && taxes != null ? round2(room + taxes) : null;
  row.parking = parkingInfo(card.parking);
  if (mode === 'drive') {
    const parking = num(b.parking);
    row.extra = parking == null ? null : { low: parking, high: parking };
  } else {
    row.extra = b.rides && num(b.rides.low) != null && num(b.rides.high) != null ? { low: b.rides.low, high: b.rides.high } : null;
  }
  if (row.lodging != null && row.extra) row.total = { low: round2(row.lodging + row.extra.low), high: round2(row.lodging + row.extra.high) };
  const timeCost = num(b.timeCost);
  if (row.total && timeCost != null) row.trueCost = round2((row.total.low + row.total.high) / 2 + timeCost);
  row.timeCost = timeCost;

  row.minutes = (card.commute ?? []).map(c => ({ anchor: c.anchor, place: String(c.anchor).split(',')[0].trim(), exact: num(c.durationMin), min: num(c.durationMin) == null ? null : Math.round(c.durationMin), approx: !!c.estimated }));
  if (row.minutes.length && row.minutes.every(m => m.exact != null)) {
    row.avgMin = row.minutes.reduce((sum, m) => sum + m.exact, 0) / row.minutes.length;
    row.maxMin = Math.max(...row.minutes.map(m => m.min));
  }
  if (room == null) row.missing.push('room price');
  if (taxes == null) row.missing.push(card.taxStatus === 'pending' ? 'taxes (still loading)' : 'taxes');
  if (!row.extra) row.missing.push(mode === 'drive' ? 'parking price' : 'ride fares');
  if (timeCost == null) row.missing.push('travel time');
  return row;
}

// ---------- the traveler's request ----------
const RANKS = ['value', 'price', 'commute', 'rating', 'parking'];
const LIMITS = ['maxTotal', 'maxLodging', 'maxMinutes', 'minScore'];
const positive = x => (num(x) != null && x > 0 ? x : null);
const phrases = x => (Array.isArray(x) ? x.filter(s => typeof s === 'string' && s.trim()).map(s => s.trim().slice(0, 60)).slice(0, 6) : []);
const limit = (key, value) => (positive(value) != null && (key !== 'minScore' || value <= 10) ? value : null);

/** Accept only known fields from the model (or from the client's copy of the previous turn). */
export function normalizeRequest(raw, { refs = [], mode = 'drive' } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const known = new Set(refs);
  const request = {
    intent: raw.intent === 'ask' ? 'ask' : 'choose',
    language: typeof raw.language === 'string' && /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.test(raw.language) ? raw.language : 'en',
    hotels: [...new Set((Array.isArray(raw.hotels) ? raw.hotels : []).filter(ref => known.has(ref)))].slice(0, 6),
    count: Math.max(1, Math.min(5, Math.round(num(raw.count) ?? 1))),
    rank: RANKS.includes(raw.rank) ? raw.rank : 'value',
    mode: ['drive', 'ride'].includes(raw.mode) ? raw.mode : mode,
    ...Object.fromEntries(LIMITS.map(key => [key, limit(key, raw[key])])),
    destination: typeof raw.destination === 'string' && raw.destination.trim() ? raw.destination.trim().slice(0, 120) : null,
    needs: phrases(raw.needs), wants: phrases(raw.wants),
    // true when the traveler asked for the other end of the ranking ("most expensive", "farthest").
    reverse: raw.reverse === true,
    // Preferred numbers ("ideally under $250"): they steer the pick but never exclude a hotel.
    soft: Object.fromEntries(LIMITS.map(key => [key, limit(key, raw.soft?.[key])])),
  };
  // A cap on the room alone is not also a cap on the whole trip.
  if (request.maxLodging != null && request.maxTotal != null && request.maxTotal <= request.maxLodging) request.maxTotal = null;
  return request;
}

/** The script of the message decides the reply language where that is unambiguous; hotel names are always Latin. */
export function detectLanguage(text, fallback = 'en') {
  const t = String(text ?? '');
  if (/[぀-ヿ]/.test(t)) return 'ja';
  if (/[가-힯]/.test(t)) return 'ko';
  if (/[一-鿿]/.test(t)) return 'zh';
  return typeof fallback === 'string' && /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/.test(fallback) && !/^(?:zh|ja|ko)/.test(fallback) ? fallback : 'en';
}

// A wish, as opposed to a condition. Hedges such as "about" count only right before the number ("around $250"),
// so that "what about under $300?" stays a hard limit.
const WISH = /\b(?:ideally|preferabl[ey]|prefer(?:red|s)?|if possible|would be nice|hopefully|nice to have|bonus)\b|最好|尽量|儘量|希望|优先/i;
const hedged = value => new RegExp(`(?:\\b(?:around|about|roughly|approximately)|~|大概|大约|约)\\s*(?:US)?\\$?\\s*${value}(?![\\d.])|(?<![\\d.])${value}\\s*(?:美元|刀|块|元|分钟|分)?\\s*(?:or so|ish|左右|上下)`, 'i');
const HARD = /\b(?:must|need(?:s|ed)?|only|required?|has to|have to|no more than|at most|max(?:imum)?|can(?:'|’)?t (?:go|spend)|cannot)\b|必须|一定|不能超过|不超过|最多/i;
const COUNT_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, 两: 2, 二: 2, 三: 3, 四: 4, 五: 5 };
/**
 * Two things the model gets wrong often enough to settle from the message text itself:
 * a number in a soft clause ("ideally under $250") is a preference, not a limit; and the number of hotels
 * to show is 1 unless the traveler asks for more.
 */
export function reconcileRequest(request, message, before = null) {
  const text = String(message ?? '');
  // Thousands separators and decimal points are not clause breaks.
  const clauses = text.replace(/(\d),(?=\d{3}\b)/g, '$1').split(/[,;!?，。；！？]|\.(?!\d)|\bbut\b|但是|不过/u);
  const out = { ...request, soft: { ...request.soft }, wants: [...request.wants] };
  const soft = clause => WISH.test(clause) && !HARD.test(clause);
  // A cap is on the room only when the traveler says so; otherwise a budget covers the whole trip.
  if (out.maxLodging != null && before?.maxLodging !== out.maxLodging && !/\b(?:rooms?|night(?:ly)?|rates?|lodging|accommodation)\b|房|每晚|一晚|住宿/i.test(text)) {
    if (out.maxTotal == null) out.maxTotal = out.maxLodging;
    out.maxLodging = null;
  }
  for (const key of LIMITS) {
    const value = out[key];
    if (value == null || before?.[key] === value) continue;
    const digits = String(value).replace('.', '\\.');
    const clause = clauses.find(c => new RegExp(`(?<![\\d.])${digits}(?![\\d.])`).test(c));
    if (clause && !HARD.test(clause) && (WISH.test(clause) || hedged(digits).test(clause))) { out.soft[key] = value; out[key] = null; }
  }
  // The same for must-haves: "ideally with breakfast" is a preference, whatever the model filed it under.
  out.needs = out.needs.filter(need => {
    const perk = PERKS.find(p => p.test.test(need));
    const words = norm(need).split(' ').filter(w => w.length > 2 && !WORD_STOP.has(w));
    const clause = clauses.find(c => (perk ? perk.test.test(c) : words.some(w => norm(c).includes(w))));
    if (!clause || !soft(clause) || before?.needs?.includes(need)) return true;
    if (!out.wants.includes(need)) out.wants.push(need);
    return false;
  });
  // The model may also have written a soft number as a phrase ("under $250"): keep one representation.
  out.wants = out.wants.filter(phrase => {
    const minutes = phrase.match(/([\d.]+)\s*(?:min(?:ute)?s?|分钟)/i);
    const dollars = phrase.match(/\$\s*([\d,]+(?:\.\d+)?)|(?:under|below|less than|at most|up to|max(?:imum)?|around|about)\s+([\d,]+(?:\.\d+)?)\b/i);
    if (!minutes && !dollars) return true;
    const value = Number((minutes ? minutes[1] : dollars[1] ?? dollars[2]).replace(/,/g, ''));
    const key = minutes ? 'maxMinutes' : /room|night|rate/i.test(phrase) ? 'maxLodging' : 'maxTotal';
    if (out.soft[key] == null && out[key] == null) out.soft[key] = value;
    return false;
  });

  const lower = text.toLowerCase();
  const explicit = lower.match(/\b(?:top|best|first)\s+(\d|two|three|four|five)\b|\b(\d|two|three|four|five)\s+(?:more\s+)?(?:hotels?|options?|choices?|places?|picks?|alternatives?|others?|more)\b|前\s*([\d两二三四五])|([\d两二三四五])\s*[家个]/);
  const said = explicit && (explicit[1] ?? explicit[2] ?? explicit[3] ?? explicit[4]);
  const plural = /\b(?:which|what|any|some|show|list|give)\b[^?.!]*\b(?:hotels|options|ones|choices|places|alternatives)\b|\banything\b|\bwhat fits\b|(?:^|[.!?]\s*)(?:options|choices|alternatives|suggestions|ideas)\s*\??\s*$|哪些|哪几|有哪|有没有|有什么/i.test(text);
  // The model's own count is believed only when the message states that number about hotels, in any word
  // order ("your two best picks", "the cheapest five"), and not as dollars, minutes, nights, guests or a score.
  const stated = n => new RegExp(`(?<![$\\d.])\\b(?:${n}|${NUMBER_WORDS[n]})\\b(?!\\.?\\d)(?!\\s*(?:\\+|%|minutes?|mins?|nights?|days?|stars?|adults?|people|guests?|dollars?|bucks|miles?|km|or (?:higher|more|above|better|over)|and (?:up|above)))`, 'i').test(lower);
  if (out.hotels.length > 1 && out.intent === 'choose') out.count = Math.min(5, out.hotels.length);
  else if (said) out.count = Math.max(1, Math.min(5, COUNT_WORDS[said] ?? Number(said)));
  else if (request.count >= 2 && request.count <= 5 && request.count !== before?.count && stated(request.count)) out.count = request.count;
  else if (plural) out.count = 3;
  else out.count = before && !out.hotels.length && request.count === before.count ? before.count : 1;

  // What decides the order. A word in the message that names one criterion settles it. Without one, a
  // follow-up keeps the earlier criterion, and a score limit alone ("rated 9 or higher") is not a reason to rank by score.
  // Asking about the parking fee itself is more specific than "cheapest" and wins over it.
  const cues = Object.entries(RANK_CUES).filter(([, cue]) => cue.test(text)).map(([rank]) => rank);
  // "Most expensive", "farthest", "worst rated": the same orderings read from the other end.
  const opposite = Object.entries(OPPOSITE_CUES).find(([, cue]) => cue.test(text));
  out.reverse = opposite ? true : !cues.length && !!before?.reverse;
  if (opposite) out.rank = opposite[0];
  else if (cues.includes('parking')) out.rank = 'parking';
  else if (cues.length === 1) out.rank = cues[0];
  else if (!cues.length && before) out.rank = before.rank;
  else if (!cues.length && out.rank === 'rating' && (out.minScore != null || out.soft.minScore != null)) out.rank = 'value';
  // "Both places", "everywhere I need to be": no single destination.
  if (out.destination && /^(?:both|all|every|each|any|either)\b|\b(?:both|all|every|each) (?:of )?(?:my |the |those |these )?(?:places?|destinations?|locations?|anchors?|stops?)\b|\beverywhere\b|\beverything\b|两个地[方点]|所有地[方点]|每个地[方点]/i.test(out.destination)) out.destination = null;
  return out;
}
const OPPOSITE_CUES = {
  price: /\b(?:most expensive|priciest|costliest|dearest|highest[- ]priced|highest (?:price|total|cost))\b|最贵|价格最高/i,
  commute: /\b(?:farthest|furthest|longest (?:commute|drive|trip))\b|最远/i,
  rating: /\b(?:worst|lowest)[- ](?:rated|reviewed)\b|\b(?:worst|lowest) (?:reviews?|ratings?|scores?)\b|评分最低|评价最差/i,
};
const NUMBER_WORDS = { 2: 'two|a couple|couple of', 3: 'three|a few', 4: 'four', 5: 'five' };
const RANK_CUES = {
  parking: /\b(?:cheapest|lowest|least|smallest)\b[^.?!,]{0,24}\bparking\b|\bparking\b[^.?!,]{0,24}\b(?:cheapest|lowest|least)\b|停车.{0,8}(?:最便宜|最低|最少)|(?:最便宜|最低|最少).{0,8}停车/i,
  rating: /\b(?:best|highest|top)[- ](?:rated|reviewed)\b|\b(?:best|highest|top) (?:reviews?|ratings?|scores?|guest scores?)\b|\bnicest\b|评分最高|评价最好|口碑最好/i,
  price: /\bcheapest\b|\b(?:lowest|least|best) (?:price|cost|total|rate)\b|\bleast expensive\b|\bmost affordable\b|\bsave (?:the most )?money\b|最便宜|最低价|最省钱|价格最低/i,
  commute: /\b(?:closest|nearest)\b|\bshortest (?:commute|drive|trip|ride|travel)\b|\bleast (?:driving|travel)\b|\bnear(?:by)? (?:to )?(?:the |my )?\w|\bclose to\b|最近|离.{0,12}近/i,
  value: /\bbest (?:value|deal|overall)\b|\brecommend\b|\bworth it\b|\bbetter deal\b|最划算|性价比|最值|更值|推荐/i,
};

const NAME_STOP = new Set(['the', 'a', 'an', 'hotel', 'hotels', 'inn', 'by', 'at', 'in', 'of', 'and', 'on', 'one', 'near']);
const nameTokens = text => norm(text).split(' ').filter(w => w && !NAME_STOP.has(w));
/**
 * Match the traveler's wording ("the Hilton at the airport", "Verb") to hotels on the page.
 * Returns the refs found and the mentions that match nothing here.
 */
export function resolveHotelNames(mentions, hotels) {
  const refs = [], unknown = [];
  for (const mention of Array.isArray(mentions) ? mentions.filter(m => typeof m === 'string' && m.trim()).slice(0, 6) : []) {
    const wanted = nameTokens(mention);
    if (!wanted.length) continue;
    const scored = hotels.map(h => {
      const have = nameTokens(h.name), all = norm(h.name).split(' ');
      const hit = wanted.filter(w => all.includes(w) || have.some(x => x.length >= 4 && w.length >= 4 && (x.startsWith(w) || w.startsWith(x)))).length;
      const lead = all.findIndex(x => wanted.includes(x));
      return { ref: h.ref, score: hit / wanted.length, lead: lead < 0 ? 99 : lead, extra: have.length };
    }).filter(x => x.score >= 0.6).sort((a, b) => b.score - a.score || a.lead - b.lead || a.extra - b.extra);
    if (!scored.length) { unknown.push(mention.trim().slice(0, 60)); continue; }
    // Several hotels can share a brand: the name that leads with the traveler's word and adds the least wins; exact ties are all kept.
    const best = scored[0];
    for (const match of scored.filter(x => x.score === best.score && x.lead === best.lead && x.extra === best.extra)) if (!refs.includes(match.ref)) refs.push(match.ref);
  }
  return { refs, unknown };
}

// Words in hotel names that also occur in ordinary questions; they never identify a hotel on their own.
const GENERIC_NAME = new Set(['hotel', 'hotels', 'suites', 'suite', 'airport', 'downtown', 'seaport', 'district', 'center', 'centre', 'place', 'square', 'house', 'common', 'garden',
  'harbor', 'harbour', 'hill', 'hall', 'club', 'quarters', 'express', 'collection', 'park', 'plaza', 'city', 'north', 'south', 'east', 'west', 'station', 'resort', 'lodge', 'studio',
  'room', 'rooms', 'guest', 'holiday', 'grand', 'royal', 'best', 'western', 'comfort', 'quality', 'central', 'boston', 'cambridge', 'found', 'back', 'beacon', 'logan', 'convention']);
/**
 * Hotels whose name contains a word found in the message and in no other hotel's name ("Verb", "Omni").
 * A fallback for fact questions when the model did not pick out the name.
 */
export function namesInMessage(message, hotels) {
  const own = h => [...new Set(nameTokens(h.name).filter(w => w.length >= 4 && !GENERIC_NAME.has(w)))];
  const uses = new Map();
  for (const h of hotels) for (const w of own(h)) uses.set(w, (uses.get(w) ?? 0) + 1);
  const said = new Set(norm(message).split(' '));
  return hotels.filter(h => own(h).some(w => uses.get(w) === 1 && said.has(w))).map(h => h.ref).slice(0, 3);
}

const STOP = new Set(['the', 'and', 'of', 'at', 'in', 'to', 'center', 'centre']);
/** Match the traveler's words to one of their saved places. */
export function resolveAnchor(destination, anchors) {
  if (!destination) return { anchor: null, unknown: null };
  const wanted = norm(destination);
  const direct = anchors.find(a => norm(a) === wanted) ?? anchors.find(a => norm(a).includes(wanted) || wanted.includes(norm(a.split(',')[0])));
  if (direct) return { anchor: direct, unknown: null };
  const words = wanted.split(' ').filter(w => w.length > 2 && !STOP.has(w));
  const best = anchors.map(a => ({ a, hit: words.filter(w => norm(a).split(' ').includes(w)).length })).sort((x, y) => y.hit - x.hit)[0];
  return words.length && best && best.hit / words.length >= 0.6 ? { anchor: best.a, unknown: null } : { anchor: null, unknown: destination };
}

// ---------- decide ----------
const shown = n => Math.round(n);
/**
 * Apply the hard limits, order the hotels, and choose what to recommend.
 * Returns the cards to show (in order, each with its notes), the candidates behind them, and what was left out.
 */
export function selectHotels(rows, request, settings = {}) {
  const anchors = [...new Set(rows.flatMap(r => r.minutes.map(m => m.anchor)))];
  const { anchor, unknown: unknownDestination } = resolveAnchor(request.destination, anchors);
  const leg = r => (anchor ? r.minutes.find(m => m.anchor === anchor) ?? null : null);
  const sortMinutes = r => (anchor ? leg(r)?.exact ?? null : r.avgMin);
  const limitMinutes = r => (anchor ? leg(r)?.min ?? null : r.maxMin);
  const mid = r => (r.total ? (r.total.low + r.total.high) / 2 : null);
  const needs = request.needs.map(requirement);
  const perks = needs.filter(n => n.perk), listed = needs.filter(n => !n.perk);
  const named = request.hotels.length ? rows.filter(r => request.hotels.includes(r.ref)) : null;
  const zh = isZh(request.language);

  // Limits saved in Settings apply unless this question sets its own.
  const savedMinutes = !named && request.maxMinutes == null ? positive(Number(settings.maxCommuteMin)) : null;
  const savedBudget = !named && request.maxTotal == null && request.maxLodging == null ? positive(Number(settings.budget)) : null;

  // A parking fee can be ranked only where a figure exists (published, nearby garage, free or estimated).
  const parkingFee = r => (r.mode === 'drive' && ['quoted', 'nearby', 'free', 'estimate'].includes(r.parking.kind) ? r.parking.perNight : null);
  const sortKey = { value: r => r.trueCost, price: mid, commute: sortMinutes, rating: r => (r.score == null ? null : -r.score), parking: parkingFee }[request.rank];
  const needed = r => [
    sortKey(r) == null ? request.rank : null,
    request.maxTotal != null && !r.total ? 'total' : null,
    request.maxLodging != null && r.lodging == null ? 'lodging' : null,
    request.maxMinutes != null && limitMinutes(r) == null ? 'minutes' : null,
    request.minScore != null && r.score == null ? 'score' : null,
  ].filter(Boolean);
  // `by` is how far past the limit, as a fraction of it, so the closest miss can be offered first.
  const over = (value, cap) => (value - cap) / cap;
  const failures = r => {
    const failed = [];
    if (request.maxTotal != null && shown(r.total.low) > request.maxTotal) failed.push({ limit: 'over budget', by: over(r.total.low, request.maxTotal), en: `${usd(shown(r.total.low) - request.maxTotal)} over your ${usd(request.maxTotal)} budget`, zh: `超出 ${usd(request.maxTotal)} 预算 ${usd(shown(r.total.low) - request.maxTotal)}` });
    if (request.maxLodging != null && shown(r.lodging) > request.maxLodging) failed.push({ limit: 'over budget', by: over(r.lodging, request.maxLodging), en: `room and taxes ${usd(shown(r.lodging) - request.maxLodging)} over your ${usd(request.maxLodging)} limit`, zh: `房费含税超出 ${usd(request.maxLodging)} 上限 ${usd(shown(r.lodging) - request.maxLodging)}` });
    if (request.maxMinutes != null && limitMinutes(r) > request.maxMinutes) failed.push({ limit: 'too far', by: over(limitMinutes(r), request.maxMinutes), en: `${limitMinutes(r) - request.maxMinutes} min over your ${request.maxMinutes}-minute limit`, zh: `超出 ${request.maxMinutes} 分钟上限 ${limitMinutes(r) - request.maxMinutes} 分钟` });
    if (request.minScore != null && r.score < request.minScore) failed.push({ limit: 'score too low', by: (request.minScore - r.score) / request.minScore, en: `Booking score ${r.score}, below your ${request.minScore}`, zh: `Booking 评分 ${r.score}，低于 ${request.minScore}` });
    for (const perk of perks) if (!perk.met(r)) failed.push({ limit: `no ${perk.label}`, by: 1, en: `${perk.label} not shown`, zh: `未显示${perk.zh}` });
    if (savedMinutes != null && r.maxMin != null && r.maxMin > savedMinutes) failed.push({ limit: 'over your saved travel limit', by: over(r.maxMin, savedMinutes), en: `over your saved ${savedMinutes}-minute limit`, zh: `超出已保存的 ${savedMinutes} 分钟上限` });
    if (savedBudget != null && r.trueCost != null && shown(r.trueCost) > savedBudget) failed.push({ limit: 'over your saved budget', by: over(r.trueCost, savedBudget), en: `over your saved ${usd(savedBudget)} budget`, zh: `超出已保存的 ${usd(savedBudget)} 预算` });
    return failed;
  };

  const leftOut = {}, misses = [];
  let candidates = [];
  const drop = reason => { leftOut[reason] = (leftOut[reason] ?? 0) + 1; };
  for (const r of named ?? rows) {
    if (named) { candidates.push(r); continue; }
    if (needed(r).length) { drop(r.state === 'priced' ? 'missing a price' : r.state === 'loading' ? 'still loading' : 'not priced yet'); continue; }
    const failed = failures(r);
    if (!failed.length) candidates.push(r);
    else {
      for (const reason of new Set(failed.map(f => f.limit))) drop(reason);
      if (failed.length === 1) misses.push({ row: r, by: failed[0].by, miss: zh ? failed[0].zh : failed[0].en });
    }
  }
  const order = (a, b) => {
    const x = sortKey(a), y = sortKey(b);
    if (x == null || y == null) return (x == null) - (y == null);
    return (request.reverse ? y - x : x - y) || (a.trueCost ?? Infinity) - (b.trueCost ?? Infinity);
  };
  // A ride-fare range that straddles the budget fits only if fares come in low: rank it after sure fits.
  const tight = r => (request.maxTotal != null && r.total && shown(r.total.high) > request.maxTotal ? 1 : 0);
  candidates.sort((a, b) => (named ? order(a, b) : tight(a) - tight(b) || order(a, b)));
  for (const r of candidates) r.budgetTight = !named && tight(r) === 1;
  misses.sort((a, b) => a.by - b.by || order(a.row, b.row));

  // A must-have that is not a Booking badge is checked as a word in the listing. Keep the hotels whose listing
  // shows every one; if none does, keep the list and say it is unconfirmed rather than pretend.
  let unconfirmed = [];
  if (listed.length && !named) {
    const confirmed = candidates.filter(r => listed.every(n => n.met(r)));
    if (confirmed.length) {
      for (let i = confirmed.length; i < candidates.length; i++) drop(`${listed.map(n => n.label).join(', ')} not listed`);
      candidates = confirmed;
    } else unconfirmed = listed.map(n => n.label);
  }

  // Nice-to-haves steer the pick without excluding anything: the best hotel that meets them all leads,
  // and the overall best is kept beside it so the traveler sees what the preference costs.
  const softTests = [
    request.soft.maxTotal != null ? { label: `total at most ${usd(request.soft.maxTotal)}`, met: r => !!r.total && shown(r.total.high) <= request.soft.maxTotal } : null,
    request.soft.maxLodging != null ? { label: `room and taxes at most ${usd(request.soft.maxLodging)}`, met: r => r.lodging != null && shown(r.lodging) <= request.soft.maxLodging } : null,
    request.soft.maxMinutes != null ? { label: `at most ${request.soft.maxMinutes} minutes away`, met: r => limitMinutes(r) != null && limitMinutes(r) <= request.soft.maxMinutes } : null,
    request.soft.minScore != null ? { label: `Booking score at least ${request.soft.minScore}`, met: r => r.score != null && r.score >= request.soft.minScore } : null,
    ...request.wants.map(requirement),
  ].filter(Boolean);
  const preferred = softTests.length && !named ? candidates.filter(r => softTests.every(t => t.met(r))) : [];

  const cards = [];
  const add = (row, role, notes = []) => { if (row && !cards.some(c => c.row === row)) cards.push({ row, role, notes: notes.filter(Boolean), unmet: [] }); };
  if (named) candidates.forEach((row, i) => add(row, i === 0 ? 'pick' : 'compared'));
  else if (!candidates.length) misses.slice(0, 2).forEach(m => add(m.row, 'near miss', [m.miss]));
  else {
    const ordered = preferred.length ? [...preferred, ...candidates.filter(r => !preferred.includes(r))] : candidates;
    if (request.count > 1) ordered.slice(0, request.count).forEach((row, i) => add(row, i === 0 ? 'pick' : 'option'));
    else {
      add(ordered[0], 'pick');
      // The preference changed the pick: show what it was chosen over.
      if (candidates[0] !== ordered[0]) add(candidates[0], 'alternative');
    }
    for (const card of cards) {
      card.unmet = softTests.filter(t => !t.met(card.row)).map(t => t.label);
      // The total on this card is dearer than the TrueTrip block on the page: say which offer it is.
      if (card.row.cheaperRoom != null) card.notes.push(zh ? `按 Booking 卡片上含这些条款的 ${usd(card.row.listPrice)} 报价计算` : `Priced at the ${usd(card.row.listPrice)} offer on the Booking card, which has these terms`);
      if (unconfirmed.length) card.notes.push(zh ? `未列出：${unconfirmed.join('、')}` : `${unconfirmed.join(', ')} not listed`);
    }
  }
  return {
    cards, candidates, leftOut, nearMisses: misses.slice(0, 2).map(({ row, miss }) => ({ row, miss })), anchor, unknownDestination, named: !!named,
    confirmed: [...perks.map(p => p.label), ...(unconfirmed.length ? [] : listed.map(n => `listing mentions ${n.label}`))], unconfirmed,
    preferences: softTests.map(t => t.label),
    saved: [savedMinutes != null ? `saved ${savedMinutes}-minute travel limit` : null, savedBudget != null ? `saved ${usd(savedBudget)} true-trip-cost budget` : null].filter(Boolean),
    unpriced: rows.filter(r => r.state === 'not-priced').length, loading: rows.filter(r => r.state === 'loading').length, total: rows.length,
  };
}

// ---------- what the model reads ----------
const money = range => (Math.round(range.low) === Math.round(range.high) ? usd(range.low) : `${usd(range.low)}–${usd(range.high)}`);
function shownParts(row) {
  // Whole dollars, added after rounding, so a card's parts always sum to its total.
  const lodging = row.lodging == null ? null : Math.round(row.lodging);
  const extra = row.extra ? { low: Math.round(row.extra.low), high: Math.round(row.extra.high) } : null;
  return { lodging, extra, total: lodging != null && extra ? { low: lodging + extra.low, high: lodging + extra.high } : null };
}
function parkingText(row) {
  const p = row.parking, perNight = p.perNight == null ? null : `${usd(p.perNight)}/night`;
  if (p.kind === 'quoted') return `${perNight} ${p.type === 'valet' ? 'valet' : 'self-parking'}`;
  if (p.kind === 'nearby') return `${perNight} at a nearby public garage (the hotel has no parking of its own)`;
  if (p.kind === 'free') return 'free';
  if (p.kind === 'estimate') return `about ${perNight}, an estimate: ${p.why}`;
  if (p.kind === 'none') return 'no on-site parking; nearby cost unknown';
  return 'unknown';
}

export function modelRow(row) {
  const s = shownParts(row);
  const out = { name: row.name };
  if (row.state !== 'priced') {
    out.status = row.state === 'loading' ? 'TrueTrip is still pricing this hotel' : 'not priced by TrueTrip yet: only its Booking listing is known';
    if (row.listPrice != null) out.listed_room_price = usd(row.listPrice);
  } else {
    out.total = s.total ? money(s.total) : null;
    out.room_and_taxes = s.lodging == null ? (row.room == null ? null : `${usd(row.room)} before taxes`) : usd(s.lodging);
    if (row.room != null && row.taxes != null) { out.room = usd(row.room); out.taxes_and_fees = usd(s.lodging - Math.round(row.room)); }
    if (row.mode === 'drive') out.parking = parkingText(row);
    else out.rides = s.extra ? `${money(s.extra)}, estimated from distance, not a live quote` : 'unknown';
    out.true_trip_cost = row.trueCost == null ? null : usd(row.trueCost);
    out.minutes = Object.fromEntries(row.minutes.map(m => [m.place, m.min]));
    if (row.missing.length) out.missing = row.missing;
    if (row.budgetTight) out.budget_note = 'fits the budget only if ride fares come in at the low end';
    if (row.offerDiffers) out.price_note = `priced on a cheaper room than the ${usd(row.listPrice)} offer on the Booking card; cancellation and breakfast terms in listing describe that dearer offer`;
  }
  if (row.score != null) out.booking_score = row.score;
  if (row.google != null) out.google_rating = row.google;
  if (row.tripadvisor != null) out.tripadvisor_rating = row.tripadvisor;
  const where = [row.area, row.fromCenter].filter(Boolean).join(' · ');
  if (where) out.location = where;
  if (row.facts.length) out.listing = row.facts;
  return out;
}

// ---------- what the traveler sees ----------
const LABELS = {
  en: {
    total: 'total', lodging: 'room & taxes', room: 'room', parking: 'parking', rides: 'rides', freeParking: 'free parking', estimate: 'est.', nearby: 'nearby garage',
    noTaxes: 'taxes not loaded', noParking: 'parking price unknown', noRides: 'ride fares unknown', listed: 'listed room price', notPriced: 'not priced by TrueTrip yet', loading: 'still loading',
    freeCancellation: 'Free cancellation', breakfast: 'Breakfast included',
    to: (min, place, approx) => `${approx ? '≈' : ''}${min} min to ${place}`, compared: (n, m) => `Compared ${n} of the ${m} hotels on this page.`,
    unpriced: n => `${n} ${n === 1 ? "isn't" : "aren't"} priced yet.`, stillLoading: n => `${n} ${n === 1 ? 'is' : 'are'} still loading.`,
    unknownPlace: (place, saved) => `I only have travel times to your saved places (${saved}). Add ${place} in TrueTrip Settings to compare by it.`,
  },
  zh: {
    total: '合计', lodging: '房费含税', room: '房费', parking: '停车', rides: '打车', freeParking: '免费停车', estimate: '估算', nearby: '附近车库',
    noTaxes: '税费未加载', noParking: '停车费未知', noRides: '打车费未知', listed: '页面标价', notPriced: 'TrueTrip 尚未核算', loading: '仍在加载',
    freeCancellation: '免费取消', breakfast: '含早餐',
    to: (min, place, approx) => `到 ${place} ${approx ? '约 ' : ''}${min} 分钟`, compared: (n, m) => `已比较本页 ${m} 家酒店中的 ${n} 家。`,
    unpriced: n => `还有 ${n} 家尚未核算。`, stillLoading: n => `${n} 家仍在加载。`,
    unknownPlace: (place, saved) => `我只有到您已保存地点（${saved}）的车程。在 TrueTrip 设置里添加 ${place} 后即可按它比较。`,
  },
};
export const labelsFor = language => (isZh(language) ? LABELS.zh : LABELS.en);

/**
 * The card shown under the answer. Every figure and tag comes from page data, never from the model: what they
 * pay and what it is made of, the travel times, the two Booking badges that most often decide a booking, and caveats.
 */
export function displayRow(row, language, notes = []) {
  const t = labelsFor(language), s = shownParts(row), lines = [];
  if (row.state !== 'priced') {
    lines.push([row.listPrice != null ? `${usd(row.listPrice)} ${t.listed}` : null, row.state === 'loading' ? t.loading : t.notPriced].filter(Boolean).join(' · '));
  } else {
    const parts = [];
    if (s.total) parts.push(`${money(s.total)} ${t.total}`);
    parts.push(s.lodging != null ? `${t.lodging} ${usd(s.lodging)}` : row.room != null ? `${t.room} ${usd(row.room)} · ${t.noTaxes}` : t.noTaxes);
    if (row.mode === 'drive') {
      const p = row.parking;
      parts.push(!s.extra ? t.noParking : p.kind === 'free' ? t.freeParking
        : `${t.parking} ${p.kind === 'estimate' ? '~' : ''}${usd(s.extra.low)}${p.kind === 'estimate' ? ` (${t.estimate})` : p.kind === 'nearby' ? ` (${t.nearby})` : ''}`);
    } else parts.push(s.extra ? `${t.rides} ~${money(s.extra)}` : t.noRides);
    lines.push(parts.join(' · '));
    const times = row.minutes.filter(m => m.min != null).map(m => t.to(m.min, m.place, m.approx));
    if (times.length) lines.push(times.join(' · '));
  }
  const tags = row.offerDiffers ? [] : [row.cancellation === 'free' ? t.freeCancellation : null, row.breakfast ? t.breakfast : null].filter(Boolean);
  return { ref: row.ref, name: row.name, url: row.url, score: row.score, lines, tags, notes: notes.filter(Boolean) };
}

/** One short line about what the comparison could not cover. */
export function coverageNotes(selection, request, language) {
  const t = labelsFor(language), notes = [];
  if (request.intent === 'choose' && !selection.named && (selection.unpriced || selection.loading)) {
    const priced = selection.total - selection.unpriced - selection.loading;
    notes.push([t.compared(priced, selection.total), selection.unpriced ? t.unpriced(selection.unpriced) : null, selection.loading ? t.stillLoading(selection.loading) : null].filter(Boolean).join(' '));
  }
  return notes;
}
