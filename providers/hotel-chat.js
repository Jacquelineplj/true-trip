// TrueTrip chat: the model understands and words, code decides.
//   1. understand  a model call turns the message into a structured request (ranking, hard limits, hotels named)
//   2. decide      code applies the limits to the same numbers the page cards show, ranks, and picks the hotels
//   3. word        a model call explains that decision in one or two sentences
// The reply is { answer, hotels, notes }. Which hotels appear, and every figure and tag on their cards, come from
// hotel-chat-context.js. The model cannot change the pick, invent an amenity or alter a price.
import { runLLM } from './llm.js';
import { extractJSON } from './parking-prompt.js';
import { describeHotel, selectHotels, normalizeRequest, reconcileRequest, resolveHotelNames, detectLanguage, wantsCardTerms, relevantFacts, namesInMessage, modelRow, displayRow, coverageNotes, labelsFor } from './hotel-chat-context.js';

export const MAX_QUESTION_LENGTH = 1000;
const nullable = type => ({ type: [type, 'null'] });
const strings = { type: 'array', items: { type: 'string' } };

// The model extracts; code resolves. It never sees the hotel list here, so it cannot start choosing hotels while reading the question.
const requestFormat = {
  type: 'json_schema', name: 'hotel_request', strict: true,
  schema: {
    type: 'object', additionalProperties: false,
    required: ['intent', 'language', 'named', 'shown', 'count', 'rank', 'mode', 'maxTotal', 'maxLodging', 'maxMinutes', 'destination', 'minScore', 'needs', 'wants'],
    properties: {
      intent: { type: 'string', enum: ['choose', 'ask'] }, language: { type: 'string' },
      named: strings, shown: { type: 'array', items: { type: 'integer' } }, count: { type: 'integer' },
      rank: { type: 'string', enum: ['value', 'price', 'commute', 'rating', 'parking'] }, mode: { type: 'string', enum: ['drive', 'ride'] },
      maxTotal: nullable('number'), maxLodging: nullable('number'), maxMinutes: nullable('number'),
      destination: nullable('string'), minScore: nullable('number'), needs: strings, wants: strings,
    },
  },
};
const answerFormat = {
  type: 'json_schema', name: 'hotel_answer', strict: true,
  schema: { type: 'object', additionalProperties: false, required: ['answer'], properties: { answer: { type: 'string' } } },
};

export const REQUEST_INSTRUCTIONS = `You turn a traveler's chat message about a page of hotel search results into a structured request. A program then filters and ranks the hotels exactly as you specify, and a writer answers from the result. Record what the message says: nothing it does not say.

You receive JSON with: trip (nights, how they get around, the places they need to reach), lastShown (the hotels in the previous answer, numbered), previous (the request from the previous turn, or null), earlier (their recent messages) and message (the new one).

Start from these defaults and change a field only when the message gives a reason:
intent "choose", named [], shown [], count 1, rank "value", mode trip.mode, maxTotal null, maxLodging null, maxMinutes null, destination null, minScore null, needs [], wants [].

intent
- "choose": they want hotels picked, ranked, filtered or compared. This includes "which hotels have X?", "A or B?" and "is A worth it over B?".
- "ask": they want one fact or an explanation ("what does the Sheraton charge for parking?", "is there a gym?", "why is that one so expensive?", "how is the true trip cost worked out?"), or the message is not about choosing among these hotels.

language: ISO 639-1 code of the language the message is written in.

named: hotel names exactly as the traveler wrote them ("the Sheraton", "Hyatt downtown"). Only names that appear in the message. Empty when they mean the whole page.
shown: positions in lastShown that the message points to without naming: "it", "that one" or "this hotel" is [1]; "the second one" is [2]; "both" is [1, 2]. Empty otherwise.

count: how many hotels to show. 1 unless they ask for more: the number they give ("top 3" is 3), 3 for an open plural ("which hotels", "any options"), and the number of hotels named when they compare named hotels. At most 5.

rank: the one thing that decides the order.
- "value": best overall, the lowest true trip cost (money and travel time together). Use for "best", "recommend", "which should I book", "best value", and whenever nothing below applies.
- "price": "cheapest", "lowest price", "most affordable", "save money".
- "commute": "closest", "nearest", "shortest commute", "near <place>", "least driving".
- "rating": "best rated", "highest score", "nicest", "best reviews".
- "parking": the parking fee itself. "Cheapest parking", "lowest parking fee".
A minimum, a maximum or a must-have never changes rank: "best value among those rated 7.5 or above" is rank "value" with minScore 7.5.

mode: "drive" (they have a car and pay for parking) or "ride" (no car: taxis or ride-hailing). Keep trip.mode unless the message says otherwise.

maxTotal: hard cap in USD on everything they pay for the whole stay (room, taxes, parking or rides). "Under $400", "my budget is 400", "$400 with parking".
maxLodging: hard cap in USD on the room alone, taxes included, for the whole stay. Use it only when they say room or nightly rate ("room under $200", "nightly rate below $180"), multiply a nightly figure by trip.nights, and leave maxTotal null.
maxMinutes: hard cap on one-way travel minutes ("within 15 minutes").
destination: the place a time limit or "closest/near" refers to. Copy the matching entry of trip.places exactly; if they name a place that is not in trip.places, copy their words. null when they name no place or mean all of them ("both places", "everything").
minScore: hard minimum Booking.com score on its 10-point scale ("7.5+", "rated at least 8").
needs: other must-haves, as short lowercase English phrases ("free cancellation", "breakfast included", "pool", "pet friendly").
wants: nice-to-haves, in the same style.
Hard or soft: "must", "need", "only", "has to", or a condition stated flatly ("refundable", "under $500") is hard. "Prefer", "ideally", "if possible", "would be nice", "around" is soft: it goes in wants, also when it is a number ("ideally around $410" is wants ["under $410"] and maxTotal stays null).

Follow-ups
If the message adjusts the previous request, copy previous and change only the fields the message mentions; rank and every other limit stay as they were. If it starts a new question, ignore previous.

Examples (only fields that differ from the defaults are listed)
"Where should I stay?" -> (all defaults)
"Which place has the best reviews?" -> rank rating
"Give me the two closest to the stadium" -> count 2, rank commute, destination <the stadium entry of trip.places, or "the stadium" if there is none>
"Highest-rated place for no more than $520 in total" -> rank rating, maxTotal 520
"Best value among those rated 7.5 or above" -> minScore 7.5
"Is anything less than 20 minutes from everywhere I need to be?" -> count 3, maxMinutes 20
"Nightly rate below $120, cheapest" with trip.nights 3 -> rank price, maxLodging 360
"It has to be refundable. Which is nearest to the office?" -> rank commute, destination <the office entry>, needs ["free cancellation"]
"Somewhere quiet would be nice, ideally around $410 all in" -> wants ["quiet", "under $410"]
"Which ones take pets?" -> count 3, needs ["pet friendly"]
"The Marriott or the Hyatt downtown: which is the better deal?" -> named ["the Marriott", "the Hyatt downtown"], count 2
"What does the Sheraton charge for parking?" -> intent ask, named ["the Sheraton"]
"Does the first one have a gym?" -> intent ask, shown [1]
"Could you move my dates a day later?" -> intent ask
previous {rank commute, maxTotal 450}, "and if I want breakfast too?" -> rank commute, maxTotal 450, needs ["breakfast included"]
previous {rank rating, minScore 8}, "what if I rent a car after all?" -> rank rating, minScore 8, mode drive

Return only the JSON object with exactly these fields: intent, language, named, shown, count, rank, mode, maxTotal, maxLodging, maxMinutes, destination, minScore, needs, wants.`;

export const ANSWER_INSTRUCTIONS = `You are TrueTrip's assistant on a Booking.com results page. TrueTrip adds to each hotel what the trip really costs: room, taxes and fees, parking (or rides when the traveler has no car), and the travel time to the places they need to reach. The traveler asked a question in a small chat panel and wants to decide quickly.

A program has already made the decision from exact figures: which hotels meet the traveler's limits, how they rank, and which to recommend. Your job is to say that decision in one or two sentences. You do not choose, re-rank or re-check anything.

How your reply is shown
Your answer appears first. Under it the panel shows one card for each hotel in shown, in that order. A card already displays the hotel's total and what it is made of, the travel time to each place, its Booking.com score, and "Free cancellation" or "Breakfast included" when its listing has them. So give the verdict and the reason, and leave the rest to the cards.

What you receive
- decided_by: what ranked the hotels for this question. limits: the hard limits already applied, including must-haves that were confirmed.
- shown: the hotels on the cards, in order, each with a role. "pick" is the recommendation. "alternative" ranks higher overall but misses a preference (see its unmet). "option" is a further choice in a list the traveler asked for. "compared" is the other hotel in a comparison. "near miss" breaks exactly one limit (see its note).
- Per hotel you get only what this question turns on, as ready-to-quote phrases. key_fact is the fact the decision rests on. also holds other figures, for comparing hotels. Each phrase already names its figure ("$410 in total", "$350 for room and taxes", "true trip cost of $430", "9 minutes to the stadium"). Copy the name with the figure and never swap one name for another: they are different amounts. listing (sent only when they asked for a feature) holds facts printed on the hotel's Booking.com card.
- preferences: nice-to-haves. unmet on a hotel lists the ones it does not meet.
- unconfirmed: must-haves that no listing on this page mentions. They may still exist: the hotel's own Booking.com page will say.
- left_out: sent only when nothing fits; how many hotels were removed, by reason.
- Any other field is an instruction for this reply: follow it.

Writing the answer (question_type is "choose")
- Write in the language given as answer_language. Keep hotel names and place names exactly as given; never translate them.
- One sentence, 25 words at most: the pick, why it won (decided_by and the traveler's limits), and its key_fact. Translate the words of key_fact into the answer's language but keep its figures and what they are called. At most one more figure from also.
- Add a second sentence, 20 words at most, only in these cases:
  - shown has another hotel: say how it differs from the pick, in dollars or minutes. For a list, name the others briefly.
  - the pick has a note, an unmet preference, a budget_note or a parking caveat: say so.
  - unconfirmed is present: say that no listing on this page mentions it and that the hotel's Booking.com page will tell.
  In every other case the answer is that one sentence and ends there.
- When the pick has an alternative, say what the pick has that the alternative lacks and what it costs extra.
- When shown has only near misses, say that nothing fits and how far over the closest one is.
- When shown is empty, say why in plain words (see cannot_rank or left_out) and what the traveler can do.
- Every hotel in shown already passed every limit, unless its role is "near miss", so take that as settled. When a limit is worth mentioning, call it what it is ("rated 8 or higher", "under $500").
- The subject of every sentence is a hotel in shown. How many hotels exist, fit or were left out is the program's business, and whether a hotel is the only match is stated only when an instruction field says so.
- Stay on what the traveler asked. Breakfast, cancellation and other perks belong in the answer only when they asked about them, since the card shows them anyway.
- A reason is a figure or fact from the data: a price, a time, a score, a listed feature.
- Quote figures exactly as given; a range stays a range. You may state the difference between two figures of the same kind.
- Write plain prose, as one person telling another which hotel to take. Roles, field names and how the data was prepared stay out of it.

Style examples (illustrative only; the data differs every time)
- "Hotel J is the cheapest: $318 in total."
- "Hotel K is the best rated, with a Booking.com score of 9.1."
- "Hotel A has the lowest true trip cost, $512."
- "Hotel B is the cheapest refundable option: $431 in total."
- "Hotel C is the closest to the stadium within $600, 9 minutes away. Hotel D is just as close for $35 more."
- "Hotel E includes breakfast for $296 in total, $11 more than Hotel F, the best value overall."
- "Nothing is under $200. Hotel G comes closest at $228, $28 over."
- "No listing on this page mentions a hot tub, so I can't confirm one. Hotel H is the best value otherwise; its Booking.com page will say."
- "酒店 A 是 $600 预算内离体育场最近的，车程 9 分钟。"

Answering a question (question_type is "ask")
- Reply with exactly what was asked, taken from hotels, in one sentence where possible, and end there. Every figure in hotels is usable: parking, room, taxes_and_fees, total, minutes, booking_score, listing.
- If the data does not contain the answer, say you cannot tell from this page and that the hotel's own Booking.com page will have it. An amenity missing from a listing is unknown, not absent.
- If they ask about a hotel that is not in hotels, say it is not among the hotels on this page.
- When why_they_differ is sent, the answer is its one or two largest parts, with both hotels' figures. The totals alone explain nothing.
- True trip cost is room, taxes and fees, plus parking or rides, plus travel time valued at trip.time_value. Parking and tax sources are linked on each hotel's TrueTrip card on the page. Ride fares and any parking marked as an estimate are estimates. Travel times are typical drive times without live traffic.

Return only JSON: {"answer": string}.`;

const LIMIT_FIELDS = ['maxTotal', 'maxLodging', 'maxMinutes', 'minScore'];
const DECIDED_BY = {
  value: () => 'lowest true trip cost',
  price: () => 'lowest total',
  commute: place => (place ? `shortest drive to ${place}` : 'shortest average drive to their places'),
  rating: () => 'highest Booking.com score',
  parking: () => 'lowest parking fee',
};
const OPPOSITE = { value: 'highest true trip cost', price: 'highest total (the most expensive)', commute: 'longest drive (the farthest)', rating: 'lowest Booking.com score', parking: 'highest parking fee' };
// Nothing to compare, nothing to look up: answered without a model call.
const SMALL_TALK = /^\s*(?:(?:ok(?:ay)?|great|cool|nice|perfect|awesome|got it)[\s,!.]*)?(?:thanks?(?: you)?(?: so much| a lot)?|thank you(?: so much| very much)?|thx|ty|cheers|ok(?:ay)?|great|cool|nice|perfect|awesome|got it|hi|hello|hey|谢谢(?:你|您)?|多谢|好的|好|明白了|知道了|你好|您好)[\s!.。！~]*$/i;
function smallTalk(message, language) {
  const greeting = /^\s*(?:hi|hello|hey|你好|您好)/i.test(message);
  if (language === 'zh') return greeting ? '你好！告诉我预算、想去的地方和在意的条件，我来比较这一页的酒店。' : '不客气。';
  return greeting ? 'Hi! Tell me your budget, where you need to be and what matters, and I’ll compare the hotels on this page.' : 'You’re welcome.';
}

// What the wording step may know about a hotel on a card: the one figure the question turns on, the travel
// times, and any caveat. Listing text and other figures are left out unless the question is about them, so
// the answer cannot drift into perks nobody asked for or mix up the total with the true trip cost.
// One money figure per hotel, on the basis the traveler is thinking in: the true trip cost for a best-overall
// question; dollars paid as soon as a budget is in play or the hotel is shown because it misses one; and room
// plus taxes when their cap is on the room. A second figure on another basis gets quoted under the wrong name.
const moneyBasis = (request, role) => {
  if (request.maxLodging != null || request.soft.maxLodging != null) return 'room_and_taxes';
  const budget = request.maxTotal != null || request.soft.maxTotal != null;
  return request.rank === 'value' && !budget && role !== 'near miss' ? 'true_trip_cost' : 'total';
};
// For "why is A cheaper than B": the parts where two hotels differ, side by side, so the answer can cite them.
function differences(rows) {
  const [a, b] = rows.map(modelRow);
  const parts = [['room_and_taxes', 'Room and taxes'], ['parking', 'Parking'], ['rides', 'Rides']]
    .filter(([key]) => a[key] != null && b[key] != null && a[key] !== b[key])
    .map(([key, label]) => `${label}: ${a[key]} at ${a.name} against ${b[key]} at ${b.name}.`);
  for (const place of Object.keys(a.minutes ?? {})) {
    if (b.minutes?.[place] != null && Math.abs(a.minutes[place] - b.minutes[place]) >= 3) parts.push(`Drive to ${place}: ${a.minutes[place]} minutes against ${b.minutes[place]}.`);
  }
  if (a.total && b.total) parts.push(`That adds up to ${a.total} in total at ${a.name} against ${b.total} at ${b.name}.`);
  return parts.join(' ');
}
const ASKS_WHY = /^\s*(?:why|how come|what makes)\b|为什么|为何|怎么(?:会|这么)/i;
// A request to act rather than to compare: the chat cannot book, hold, or change the search.
const ASKS_ACTION = /\b(?:book|reserve|hold)\b.{0,30}\b(?:it|that|this|one|room|for me|hotel)\b|\bchange (?:my|the) (?:dates?|search|settings?|destination)\b|\b(?:move|shift) my dates\b|帮我(?:订|预订)|预订这|改(?:一下)?日期/i;
function wordingRow(card, request, anchor) {
  const full = modelRow(card.row);
  const out = { role: card.role, name: full.name };
  if (full.status) return { ...out, status: full.status, ...(full.listed_room_price ? { listed_room_price: full.listed_room_price } : {}) };
  // Figures arrive as ready-to-quote phrases, each already carrying its own name, because a bare number gets
  // relabelled ("$320 in total" for a true trip cost). key_fact is the one this question was decided on.
  const place = anchor ? anchor.split(',')[0].trim() : null;
  const times = place && full.minutes?.[place] != null ? { [place]: full.minutes[place] } : full.minutes ?? {};
  const drive = Object.entries(times).filter(([, m]) => m != null).map(([to, m]) => `${m} minutes to ${to}`).join(', ') || null;
  const basis = moneyBasis(request, card.role);
  const cost = full[basis] == null ? null
    : basis === 'true_trip_cost' ? `true trip cost of ${full[basis]}` : basis === 'room_and_taxes' ? `${full[basis]} for room and taxes` : `${full[basis]} in total`;
  const score = full.booking_score == null ? null : `Booking.com score of ${full.booking_score}`;
  const timed = request.rank === 'commute' || request.maxMinutes != null || request.soft.maxMinutes != null;
  const rated = request.rank === 'rating' || request.minScore != null || request.soft.minScore != null;
  const parkingFee = card.row.mode === 'drive' && full.parking ? `parking: ${full.parking}` : null;
  out.key_fact = { commute: drive, rating: score, parking: parkingFee }[request.rank] ?? cost;
  const also = [cost, timed || request.rank === 'value' ? drive : null, rated ? score : null].filter(fact => fact && fact !== out.key_fact);
  if (also.length) out.also = also;
  if (card.row.mode === 'drive' && ['estimate', 'nearby', 'none', 'unknown'].includes(card.row.parking.kind)) out.parking = full.parking;
  for (const key of ['missing', 'budget_note']) if (full[key]) out[key] = full[key];
  const listed = relevantFacts(card.row, request);
  if (listed.length) out.listing = listed;
  if (card.unmet.length) out.unmet = card.unmet;
  if (card.notes.length) out.note = card.notes.join('; ');
  return out;
}

const dollars = text => [...String(text).matchAll(/\$\s?([\d,]+(?:\.\d+)?)/g)].map(m => Math.round(Number(m[1].replace(/,/g, ''))));
/**
 * What is objectively wrong with an answer, given the data it was written from: a figure that was never
 * supplied, a figure under the wrong name, a claim of uniqueness nobody made, or a hotel that is not on a card.
 */
export function answerProblems(answer, { prompt, shown, hotelNames }) {
  const problems = [];
  const given = new Set(dollars(JSON.stringify(prompt)));
  const invented = dollars(answer).filter(value => !given.has(value) && ![...given].some(x => given.has(x + value)));
  if (invented.length) problems.push(`${invented.map(v => `$${v}`).join(', ')} is not a figure you were given, nor the difference between two of them.`);
  if (prompt.question_type !== 'choose') return problems;

  const trueCosts = [...JSON.stringify(shown).matchAll(/true trip cost of (\$[\d,]+)/g)].map(m => m[1]);
  const namesTrueCost = /true trip cost|真实.{0,2}(?:成本|费用)|行程成本|cost[eo] real/i.test(answer);
  if (shown.length && namesTrueCost && !trueCosts.length) problems.push('You called a figure the true trip cost, but the figures you have are totals: keep the name each figure came with ("in total", "for room and taxes").');
  if (trueCosts.some(value => new RegExp(`\\${value}(?![\\d,])`).test(answer)) && !namesTrueCost) problems.push('You quoted a true trip cost without calling it that: it is not the total they pay.');
  if (!prompt.only_match && /\bthe only\b|\bonly (?:hotel|option|one|choice)\b|唯一|\b[úu]nic[oa]\b/i.test(answer)) problems.push('Do not say it is the only one: other hotels fit as well.');
  const names = shown.map(h => h.name);
  const strangers = hotelNames.filter(name => !names.includes(name) && answer.includes(name));
  if (shown.length && strangers.length) problems.push(`Mention only the hotels being shown; leave out ${strangers.join(', ')}.`);
  const position = name => answer.indexOf(name);
  if (names.length > 1 && position(names[0]) < 0 && names.slice(1).some(name => position(name) >= 0)) problems.push(`Name ${names[0]} first: it is the recommendation.`);
  if (answer.split(/\s+/).length > 60) problems.push('Too long: two sentences at most.');
  return problems;
}
// Last resort when the model's sentence fails its check twice: the pick and its key fact, nothing else.
const ZH_FACT = [[/true trip cost of (\$[\d,–$]+)/, '真实行程成本 $1'], [/(\$[\d,–$]+) in total/, '合计 $1'], [/(\$[\d,]+) for room and taxes/, '房费含税 $1'],
  [/(\d+) minutes to ([^,]+)/g, '到 $2 $1 分钟'], [/Booking\.com score of ([\d.]+)/, 'Booking 评分 $1'], [/^parking: /, '停车：']];
function plainAnswer(shown, language) {
  const first = shown[0];
  if (!first?.key_fact && !first?.note) return null;
  const zh = String(language).startsWith('zh');
  if (first.role === 'near miss') return zh ? `没有完全符合条件的酒店，最接近的是 ${first.name}（${first.note}）。` : `Nothing fits. The closest is ${first.name} (${first.note}).`;
  if (!first.key_fact) return null;
  return zh ? `${first.name}：${ZH_FACT.reduce((text, [from, to]) => text.replace(from, to), first.key_fact)}。` : `${first.name}: ${first.key_fact}.`;
}

export function validHotelChat({ question, hotels } = {}) {
  return typeof question === 'string' && question.trim().length > 0 && question.length <= MAX_QUESTION_LENGTH &&
    Array.isArray(hotels) && hotels.length > 0 && hotels.length <= 80 && hotels.every(h => typeof h?.name === 'string' && typeof h?.ref === 'string');
}

const clip = (text, max) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
function recentTurns(history) {
  return (Array.isArray(history) ? history : []).slice(-3)
    .filter(turn => typeof turn?.question === 'string' && typeof turn?.answer === 'string')
    .map(turn => ({ question: clip(turn.question, 400), answer: clip(turn.answer, 500), shown: (Array.isArray(turn.shown) ? turn.shown : []).filter(ref => typeof ref === 'string').slice(0, 5) }));
}
function nightsBetween(checkin, checkout) {
  const nights = Math.round((Date.parse(checkout) - Date.parse(checkin)) / 86400000);
  return nights > 0 ? nights : null;
}

/**
 * @param {{question:string, hotels:object[], context?:object, settings?:object, history?:object[], previous?:object}} page
 * @returns {Promise<{answer:string, hotels:object[], notes:string[], unpriced:number, request:object}>}
 */
export async function answerHotelChat({ question, hotels, context, settings, history, previous }, run = runLLM) {
  const refs = hotels.map(h => h.ref);
  const nameOf = new Map(hotels.map(h => [h.ref, h.name]));
  const anchors = [...new Set([...(settings?.anchors ?? []), ...hotels.flatMap(h => (h.priceCard?.commute ?? []).map(c => c.anchor))].filter(Boolean))];
  const places = anchors.map(a => String(a).split(',')[0].trim());
  const turns = recentTurns(history);
  const defaultMode = settings?.mode === 'ride' ? 'ride' : 'drive';
  const nights = Number(context?.nights) || nightsBetween(context?.checkin, context?.checkout) || 1;
  const usageContext = purpose => ({ purpose, city: context?.city });
  const message = question.trim();

  const before = normalizeRequest(previous, { refs, mode: defaultMode });
  if (SMALL_TALK.test(message)) {
    const language = detectLanguage(message, before?.language);
    // The earlier request is handed back unchanged, so the next question can still build on it.
    return { answer: smallTalk(message, language), hotels: [], notes: [], unpriced: 0, request: before ?? normalizeRequest({ intent: 'ask', language }, { refs, mode: defaultMode }) };
  }

  // 1. understand
  const lastShown = (turns.at(-1)?.shown ?? []).filter(ref => refs.includes(ref));
  const understood = await run(JSON.stringify({
    trip: { nights, mode: defaultMode, places: anchors },
    lastShown: lastShown.map((ref, i) => `${i + 1}. ${nameOf.get(ref)}`),
    previous: before && (({ hotels: named, soft, ...rest }) => ({ ...rest, named: named.map(ref => nameOf.get(ref)) }))(before),
    earlier: turns.map(turn => turn.question),
    message,
  }), { instructions: REQUEST_INSTRUCTIONS, textFormat: requestFormat, webSearch: false, maxTurns: 1, temperature: 0, timeoutMs: 20000, maxOutputTokens: 300, usageContext: usageContext('hotel_chat_request') });
  const read = extractJSON(understood.text);
  if (!read || typeof read !== 'object' || Array.isArray(read)) throw new Error('Could not interpret the hotel question');
  // Names, pointers, the reply language, soft limits and the number of hotels are settled here, against the page and the message.
  const mentioned = resolveHotelNames(read.named, hotels);
  const pointed = (Array.isArray(read.shown) ? read.shown : []).map(i => lastShown[i - 1]).filter(Boolean);
  // A fact question about one hotel must be answered from that hotel's row, not by scanning the whole page.
  if (read.intent === 'ask' && !mentioned.refs.length && !pointed.length) mentioned.refs.push(...namesInMessage(message, hotels));
  const request = reconcileRequest(
    normalizeRequest({ ...read, soft: before?.soft, hotels: [...pointed, ...mentioned.refs], language: detectLanguage(message, read.language) }, { refs, mode: defaultMode }),
    message, before);

  // 2. decide
  const rows = hotels.map(h => describeHotel(h, request.mode, wantsCardTerms(request)));
  const selection = selectHotels(rows, request, settings);
  const choosing = request.intent === 'choose';
  // A place with no travel-time data cannot rank anything: say so instead of quietly ranking by something else.
  const blocked = choosing && request.rank === 'commute' && !!selection.unknownDestination;
  const cards = choosing && !blocked ? selection.cards : [];
  const limited = !selection.named && (LIMIT_FIELDS.some(key => request[key] != null) || request.needs.length > 0);
  const t = labelsFor(request.language);
  const notes = [
    ...(selection.unknownDestination ? [t.unknownPlace(selection.unknownDestination, places.join(', '))] : []),
    ...(blocked ? [] : coverageNotes(selection, request, request.language)),
  ];

  // 3. word
  const trip = {
    city: context?.city ?? null,
    stay: `${context?.checkin && context?.checkout ? `${context.checkin} to ${context.checkout}, ` : ''}${nights} night${nights === 1 ? '' : 's'}`,
    travel: request.mode === 'drive' ? 'driving; parking is part of every total' : 'no car; estimated ride fares are part of every total',
    places, time_value: `$${Number(settings?.timeValue) || 20} per hour`, round_trips_per_day: Number(settings?.roundTripsPerDay) || 1,
  };
  // The hard limits and confirmed must-haves, in words the answer can reuse.
  const limits = [
    request.maxTotal != null ? `total at most $${request.maxTotal}` : null,
    request.maxLodging != null ? `room and taxes at most $${request.maxLodging}` : null,
    request.maxMinutes != null ? `at most ${request.maxMinutes} minutes to ${selection.anchor ? selection.anchor.split(',')[0] : 'every place'}` : null,
    request.minScore != null ? `Booking.com score at least ${request.minScore}` : null,
    ...selection.confirmed,
  ].filter(Boolean);
  const prompt = {
    trip,
    conversation: turns.map(turn => ({ traveler: turn.question, assistant: turn.answer })),
    question: message,
    answer_language: request.language,
    question_type: request.intent,
    ...(choosing ? {
      // Name the true trip cost only when its figure is given; otherwise the total would be quoted under that name.
      decided_by: request.reverse ? OPPOSITE[request.rank]
        : request.rank === 'value' && moneyBasis(request, 'pick') !== 'true_trip_cost' ? 'best overall value, counting money and travel time together'
        : DECIDED_BY[request.rank](selection.anchor ? selection.anchor.split(',')[0] : null),
      limits: [...limits, ...selection.saved],
      shown: cards.map(card => wordingRow(card, request, selection.anchor)),
      ...(selection.preferences.length ? { preferences: selection.preferences } : {}),
      ...(selection.unconfirmed.length ? { unconfirmed: selection.unconfirmed } : {}),
      ...(limited && selection.candidates.length === 1 ? { only_match: `The pick is the only hotel on this page with: ${limits.join('; ')}. Say that it is the only one, in the traveler's words.` } : {}),
      // Counts of what was filtered out invite chatter; they matter only when nothing is left.
      ...(!selection.candidates.length && Object.keys(selection.leftOut).length ? { left_out: selection.leftOut } : {}),
      ...(blocked ? { cannot_rank: `There are no travel times to "${selection.unknownDestination}", only to ${places.join(' and ')}. Say that you cannot rank by it, and that adding it as a place in TrueTrip Settings will make it comparable.` } : {}),
    } : {
      ...(ASKS_ACTION.test(message) ? { cannot_do: 'The traveler asked you to do something. You can only compare the hotels on this page: say in one sentence that you cannot do it, and stop.' }
        // "Why is A cheaper than B?" is answered by the parts where they differ, so only those are sent.
        : selection.named && selection.candidates.length === 2 && ASKS_WHY.test(message) ? { why_they_differ: differences(selection.candidates) }
        : { hotels: (selection.named ? selection.candidates : rows).slice(0, 30).map(modelRow) }),
    }),
    ...(mentioned.unknown.length ? { not_on_page: `The traveler mentioned ${mentioned.unknown.map(name => `"${name}"`).join(', ')}, which matches no hotel on this page. Say so.` } : {}),
  };
  const write = async input => {
    const written = await run(JSON.stringify(input), {
      instructions: ANSWER_INSTRUCTIONS, textFormat: answerFormat, webSearch: false, maxTurns: 1, temperature: 0,
      timeoutMs: 30000, maxOutputTokens: 300, usageContext: usageContext('hotel_chat'),
    });
    return clip(extractJSON(written.text)?.answer, 700);
  };
  let answer = await write(prompt);
  if (!answer) throw new Error('Chat returned an empty answer');
  // The sentence is checked against the decision it describes. A failed check gets one rewrite with the
  // problems spelled out; if that fails too, a plain sentence built from the pick's key fact is used.
  const facts = { prompt, shown: prompt.shown ?? [], hotelNames: hotels.map(h => h.name) };
  let problems = answerProblems(answer, facts);
  if (problems.length) {
    const rewritten = await write({ ...prompt, rewrite: `Your first answer was: "${answer}". It has these problems: ${problems.join(' ')} Write it again without them.` }).catch(() => '');
    const remaining = rewritten ? answerProblems(rewritten, facts) : problems;
    if (rewritten && remaining.length < problems.length) { answer = rewritten; problems = remaining; }
    if (problems.length && choosing) answer = plainAnswer(facts.shown, request.language) ?? answer;
  }

  return {
    answer,
    hotels: cards.map(card => displayRow(card.row, request.language, card.notes)),
    notes,
    unpriced: choosing && !selection.named ? selection.unpriced : 0,
    request,
  };
}
