import test from 'node:test';
import assert from 'node:assert/strict';
import { tripCost } from '../core/cost.js';
import { answerHotelChat, validHotelChat, REQUEST_INSTRUCTIONS, ANSWER_INSTRUCTIONS } from '../providers/hotel-chat.js';
import { cleanFacts, describeHotel, selectHotels, normalizeRequest, reconcileRequest, resolveAnchor, resolveHotelNames, namesInMessage, detectLanguage, displayRow, modelRow, coverageNotes } from '../providers/hotel-chat-context.js';

const MIT = 'MIT Media Lab, 75 Amherst St, Cambridge MA', BCEC = 'Boston Convention and Exhibition Center';
const settings = { anchors: [MIT, BCEC], mode: 'drive', timeValue: 20, roundTripsPerDay: 1 };
// A priced hotel as the content script sends it: card fields plus the numbers behind its TrueTrip card.
function hotel(ref, name, { room, tax = 0, parking = null, parkingType = 'self', parkingStatus, estimate, minutes = [10, 10], score = 8, facts = [], price = room, nights = 1 } = {}) {
  const legs = minutes.map(durationMin => ({ durationMin, fare: { low: 10, high: 20 } }));
  const input = { room, tax, nights, parkingPerNight: parking, legs };
  return {
    ref, name, key: name, price, currency: 'USD', bookingScore: score, facts, state: 'priced',
    priceCard: {
      nights, taxStatus: tax == null ? 'pending' : 'complete',
      costDrive: { breakdown: tripCost(input, { ...settings, mode: 'drive' }).breakdown },
      costRide: { breakdown: tripCost(input, { ...settings, mode: 'ride' }).breakdown },
      parking: { status: parkingStatus ?? (parking == null ? 'unknown' : 'ok'), type: parkingType, perNight: parking, estimate },
      commute: [MIT, BCEC].map((anchor, i) => ({ anchor, durationMin: minutes[i], estimated: false })),
    },
  };
}
const unpriced = (ref, name, price, score = 8.5) => ({ ref, name, key: name, price, currency: 'USD', bookingScore: score, facts: [], state: 'not-priced', priceCard: null });
const request = fields => normalizeRequest({ intent: 'choose', language: 'en', hotels: [], count: 1, rank: 'value', mode: 'drive', needs: [], wants: [], ...fields }, { refs: ['H1', 'H2', 'H3', 'H4', 'H5'] });
const rowsFor = (hotels, mode = 'drive') => hotels.map(h => describeHotel(h, mode));
const names = rows => rows.map(r => r.name);
const shownCards = selection => selection.cards.map(c => [c.row.name, c.role]);

test('listing facts keep what a traveler would ask about and drop Booking interface text and marketing badges', () => {
  const facts = cleanFacts(['Opens in new window', 'Ad', 'This property spends a little extra to appear in this spot, and it matches your search criteria.',
    'Back Bay, Boston', 'Show on map', '1.2 miles from downtown', 'Subway Access', 'Scored 8.5', '8.5', 'Very Good', '890 reviews', 'Location', '9.5',
    'Swimming pool', 'Traditional Guest Room, Guest room, 2 Queen', '2 queen beds', 'Free cancellation', 'No prepayment needed', '– pay at the property',
    'Per night', '$269', 'Price $304', 'Original price $255. Current price $238.', '+$38 taxes and fees', 'See availability', 'Search this hotel', 'TrueTrip', 'Free cancellation',
    'Sustainability certification', 'Featured', 'Black Friday Deal', 'We have 5 left at this price'],
  { name: 'The Westin Copley Place, Boston', address: 'Back Bay, Boston', distanceText: '1.2 miles from downtown' });
  assert.deepEqual(facts, ['Subway Access', 'Swimming pool', 'Traditional Guest Room, Guest room, 2 Queen', '2 queen beds', 'Free cancellation', 'No prepayment needed']);
});

test('a row carries the same money the TrueTrip card shows, split into what the traveler pays and the time value', () => {
  const h = hotel('H1', 'Harbor Inn', { room: 201, tax: 32, parking: 58, minutes: [14, 11] });
  const drive = describeHotel(h, 'drive');
  assert.equal(drive.lodging, 233);
  assert.deepEqual(drive.total, { low: 291, high: 291 });
  // 2 places x round trip x (14 + 11) min = 50 min at $20/h
  assert.equal(drive.trueCost, 307.67);
  assert.equal(drive.trueCost, tripCost({ room: 201, tax: 32, nights: 1, parkingPerNight: 58, legs: [{ durationMin: 14 }, { durationMin: 11 }] }, settings).total.mid);
  assert.deepEqual(drive.minutes.map(m => [m.place, m.min]), [['MIT Media Lab', 14], ['Boston Convention and Exhibition Center', 11]]);
  const ride = describeHotel(h, 'ride');
  assert.deepEqual(ride.total, { low: 273, high: 313 });
  assert.deepEqual(ride.missing, []);
});

test('unknown inputs stay unknown: no total without taxes or a parking price, and the reason is named', () => {
  const noTax = describeHotel(hotel('H1', 'A', { room: 200, tax: null, parking: 30 }), 'drive');
  assert.equal(noTax.total, null);
  assert.deepEqual(noTax.missing, ['taxes (still loading)']);
  const noParking = describeHotel(hotel('H2', 'B', { room: 200, tax: 20 }), 'drive');
  assert.equal(noParking.total, null);
  assert.equal(noParking.trueCost, null);
  assert.deepEqual(noParking.missing, ['parking price']);
  assert.deepEqual(describeHotel(hotel('H2', 'B', { room: 200, tax: 20 }), 'ride').total, { low: 260, high: 300 });
  const bare = describeHotel(unpriced('H3', 'C', 150), 'drive');
  assert.equal(bare.state, 'not-priced');
  assert.equal(bare.listPrice, 150);
});

test('hard limits filter on the figures shown, the rank decides the order, and the top hotel is the pick', () => {
  const hotels = [
    hotel('H1', 'Cedar', { room: 310, tax: 0, parking: 15, minutes: [9, 9], score: 8.8 }),   // total 325
    hotel('H2', 'Bay', { room: 245, tax: 0, parking: 10, minutes: [23, 23], score: 9.2 }),    // total 255, too far
    hotel('H3', 'Pine', { room: 260, tax: 0, parking: 10, minutes: [9, 9], score: 7.9 }),     // total 270, low score
    hotel('H4', 'Elm', { room: 270, tax: 0, minutes: [8, 8], score: 9.1 }),                   // parking unknown
    hotel('H5', 'Oak', { room: 330, tax: 0, parking: 30, minutes: [5, 5], score: 9.0 }),      // total 360, over budget by 10
  ];
  const picked = selectHotels(rowsFor(hotels), request({ maxTotal: 350, maxMinutes: 15, destination: MIT, minScore: 8.5, rank: 'commute' }));
  assert.deepEqual(names(picked.candidates), ['Cedar']);
  assert.deepEqual(shownCards(picked), [['Cedar', 'pick']]);
  assert.deepEqual(picked.leftOut, { 'too far': 1, 'score too low': 1, 'missing a price': 1, 'over budget': 1 });
  // The smallest overshoot comes first.
  assert.deepEqual(picked.nearMisses.map(m => [m.row.name, m.miss]), [['Oak', '$10 over your $350 budget'], ['Pine', 'Booking score 7.9, below your 8.5']]);
  assert.equal(picked.anchor, MIT);
  const order = rank => names(selectHotels(rowsFor(hotels), request({ rank })).candidates);
  assert.deepEqual(order('price'), ['Bay', 'Pine', 'Cedar', 'Oak']);
  // Travel time and rating need no price, so Elm (parking unknown) takes part; ties go to the lower true cost.
  assert.deepEqual(order('commute'), ['Oak', 'Elm', 'Pine', 'Cedar', 'Bay']);
  assert.deepEqual(order('rating'), ['Bay', 'Elm', 'Oak', 'Cedar', 'Pine']);
  assert.deepEqual(order('value'), ['Pine', 'Bay', 'Cedar', 'Oak']);
  assert.deepEqual(shownCards(selectHotels(rowsFor(hotels), request({ rank: 'price', count: 3 }))), [['Bay', 'pick'], ['Pine', 'option'], ['Cedar', 'option']]);
});

test('when nothing fits, the closest misses are shown with how far over they are, in the traveler\'s language', () => {
  const hotels = [hotel('H1', 'A', { room: 140, parking: 0, parkingType: 'free' }), hotel('H2', 'B', { room: 300, parking: 0, parkingType: 'free' }), hotel('H3', 'C', { room: 120, parking: 0, parkingType: 'free', minutes: [40, 40] })];
  const none = selectHotels(rowsFor(hotels), request({ maxTotal: 100 }));
  assert.deepEqual(none.candidates, []);
  assert.deepEqual(none.cards.map(c => [c.row.name, c.role, c.notes]), [['C', 'near miss', ['$20 over your $100 budget']], ['A', 'near miss', ['$40 over your $100 budget']]]);
  assert.deepEqual(selectHotels(rowsFor(hotels), request({ maxTotal: 100, language: 'zh' })).cards[0].notes, ['超出 $100 预算 $20']);
});

test('a Booking badge counts only for the offer that was priced; other must-haves are looked up in the listing', () => {
  const hotels = [
    hotel('H1', 'Refundable', { room: 300, parking: 0, parkingType: 'free', facts: ['Free cancellation', 'Breakfast included'] }),
    hotel('H2', 'Strict', { room: 180, parking: 0, parkingType: 'free', facts: ['Non-refundable'] }),
    hotel('H3', 'Silent', { room: 150, parking: 0, parkingType: 'free', facts: ['King Room'] }),
    // The hotel page had a cheaper room than the refundable offer on the card.
    hotel('H4', 'Cheaper room', { room: 120, price: 260, parking: 0, parkingType: 'free', facts: ['Free cancellation'] }),
    hotel('H5', 'Splash', { room: 200, parking: 0, parkingType: 'free', facts: ['Free cancellation', 'Standard King Room with Pool View', 'Fitness center'] }),
  ];
  const refundable = selectHotels(rowsFor(hotels), request({ rank: 'price', needs: ['free cancellation'] }));
  assert.deepEqual(names(refundable.candidates), ['Splash', 'Refundable']);
  assert.deepEqual(refundable.confirmed, ['free cancellation']);
  assert.equal(refundable.leftOut['no free cancellation'], 3);
  assert.match(modelRow(describeHotel(hotels[3], 'drive')).price_note, /cheaper room than the \$260 offer/);
  assert.deepEqual(names(selectHotels(rowsFor(hotels), request({ rank: 'price', needs: ['breakfast included'] })).candidates), ['Refundable']);
  // When the traveler asks for such terms, each hotel is priced at the card's offer, the one the badge describes:
  // "Cheaper room" then qualifies at $260 (plus taxes scaled to it), not at the $120 room that may not be refundable.
  const atCardOffer = selectHotels(hotels.map(h => describeHotel(h, 'drive', true)), request({ rank: 'price', needs: ['free cancellation'] }));
  assert.deepEqual(atCardOffer.candidates.map(r => [r.name, r.total.low]), [['Splash', 200], ['Cheaper room', 260], ['Refundable', 300]]);
  assert.deepEqual(selectHotels(hotels.map(h => describeHotel(h, 'drive', true)), request({ rank: 'price', count: 2, needs: ['free cancellation'] })).cards.map(c => c.notes),
    [[], ['Priced at the $260 offer on the Booking card, which has these terms']]);
  const scaled = describeHotel(hotel('H9', 'Taxed', { room: 100, tax: 11.7, price: 112, parking: 0, parkingType: 'free', facts: ['Free cancellation'] }), 'drive', true);
  assert.deepEqual([scaled.room, scaled.taxes, scaled.cheaperRoom, scaled.offerDiffers], [112, 13.1, 100, false]);
  assert.deepEqual(displayRow(scaled, 'en').tags, ['Free cancellation']);
  // "pool" and "gym" are not badges: only a listing that mentions them (or a synonym) qualifies.
  const pool = selectHotels(rowsFor(hotels), request({ rank: 'price', needs: ['pool', 'gym'] }));
  assert.deepEqual(names(pool.candidates), ['Splash']);
  assert.deepEqual(pool.confirmed, ['listing mentions pool', 'listing mentions gym']);
  assert.equal(pool.leftOut['pool, gym not listed'], 4);
  // No listing mentions a sauna: nothing is invented. The best hotel is shown with the gap spelled out.
  const sauna = selectHotels(rowsFor(hotels), request({ rank: 'price', needs: ['sauna'] }));
  assert.deepEqual(sauna.unconfirmed, ['sauna']);
  assert.deepEqual(sauna.confirmed, []);
  assert.deepEqual(sauna.cards.map(c => [c.row.name, c.notes]), [['Cheaper room', ['sauna not listed']]]);
});

test('a preference moves the pick to the best hotel that meets it and keeps the overall best beside it', () => {
  const hotels = [
    hotel('H1', 'Bare', { room: 140, parking: 0, parkingType: 'free' }),
    hotel('H2', 'Breakfast', { room: 150, parking: 0, parkingType: 'free', facts: ['Breakfast included'] }),
    hotel('H3', 'Pricey breakfast', { room: 400, parking: 0, parkingType: 'free', facts: ['Breakfast included'] }),
  ];
  const picked = selectHotels(rowsFor(hotels), request({ wants: ['breakfast included'], soft: { maxTotal: 250 } }));
  assert.deepEqual(names(picked.candidates), ['Bare', 'Breakfast', 'Pricey breakfast']);
  assert.deepEqual(picked.cards.map(c => [c.row.name, c.role, c.unmet]), [['Breakfast', 'pick', []], ['Bare', 'alternative', ['breakfast included']]]);
  assert.deepEqual(picked.preferences, ['total at most $250', 'breakfast included']);
  // Nothing meets a preference: it never excludes, and the best hotel says what it lacks.
  const unmet = selectHotels(rowsFor(hotels), request({ wants: ['pool'] }));
  assert.deepEqual(unmet.cards.map(c => [c.row.name, c.role, c.unmet]), [['Bare', 'pick', ['pool']]]);
  // The best hotel already meets it: one card.
  assert.deepEqual(shownCards(selectHotels(rowsFor(hotels), request({ soft: { maxTotal: 250 } }))), [['Bare', 'pick']]);
});

test('named hotels are compared as asked, better first; unpriced and loading hotels are counted, not guessed', () => {
  const hotels = [hotel('H1', 'A', { room: 200, parking: 20 }), hotel('H2', 'B', { room: 150, parking: 60 }), unpriced('H3', 'C', 90), { ...unpriced('H4', 'D', 95), state: 'loading' }];
  const compare = selectHotels(rowsFor(hotels), request({ hotels: ['H1', 'H2'], maxTotal: 100 }));
  assert.equal(compare.named, true);
  assert.deepEqual(shownCards(compare), [['B', 'pick'], ['A', 'compared']]);
  const all = selectHotels(rowsFor(hotels), request({ rank: 'price' }));
  assert.deepEqual(names(all.candidates), ['B', 'A']);
  assert.deepEqual(all.leftOut, { 'not priced yet': 1, 'still loading': 1 });
  assert.deepEqual(coverageNotes(all, request({}), 'en'), ["Compared 2 of the 4 hotels on this page. 1 isn't priced yet. 1 is still loading."]);
  assert.deepEqual(coverageNotes(all, request({}), 'zh'), ['已比较本页 4 家酒店中的 2 家。 还有 1 家尚未核算。 1 家仍在加载。']);
  assert.deepEqual(coverageNotes(compare, request({}), 'en'), []);
  // A rating question needs no prices, so unpriced hotels take part.
  assert.deepEqual(names(selectHotels(rowsFor(hotels), request({ rank: 'rating' })).candidates), ['C', 'D', 'B', 'A']);
});

test('limits saved in Settings apply until the question sets its own; ride budgets rank sure fits first', () => {
  const hotels = [hotel('H1', 'Near', { room: 300, parking: 20, minutes: [8, 8] }), hotel('H2', 'Far', { room: 100, parking: 20, minutes: [30, 30] })];
  const saved = selectHotels(rowsFor(hotels), request({}), { maxCommuteMin: 20, budget: 0 });
  assert.deepEqual(names(saved.candidates), ['Near']);
  assert.deepEqual(saved.saved, ['saved 20-minute travel limit']);
  assert.deepEqual(names(selectHotels(rowsFor(hotels), request({ maxMinutes: 45 }), { maxCommuteMin: 20 }).candidates), ['Far', 'Near']);
  // Ride totals are ranges: 300 + 40..80 and 310 + 40..80 against a $375 cap.
  const rides = [hotel('H1', 'Tight', { room: 300 }), hotel('H2', 'Over', { room: 340 }), hotel('H3', 'Sure', { room: 290 })];
  const ride = selectHotels(rowsFor(rides, 'ride'), request({ mode: 'ride', rank: 'price', maxTotal: 375 }));
  assert.deepEqual(ride.candidates.map(r => [r.name, r.budgetTight]), [['Sure', false], ['Tight', true]]);
  assert.equal(modelRow(ride.candidates[1]).budget_note, 'fits the budget only if ride fares come in at the low end');
});

test('the traveler\'s words resolve to a saved place and to hotels on the page, or are reported as unknown', () => {
  const anchors = [MIT, BCEC];
  assert.equal(resolveAnchor('MIT', anchors).anchor, MIT);
  assert.equal(resolveAnchor('the convention center', anchors).anchor, BCEC);
  assert.equal(resolveAnchor(BCEC, anchors).anchor, BCEC);
  assert.deepEqual(resolveAnchor('Fenway Park', anchors), { anchor: null, unknown: 'Fenway Park' });
  assert.deepEqual(resolveAnchor(null, anchors), { anchor: null, unknown: null });

  const hotels = ['Hilton Boston Logan Airport', 'Hilton Garden Inn Boston Logan Airport', 'DoubleTree by Hilton Hotel Boston Bayside', 'Hampton Inn Boston Logan Airport',
    'Hampton by Hilton at the Boston Seaport District', 'The Verb Hotel', 'Hotel AKA Back Bay', 'Hotel AKA Boston Common'].map((name, i) => ({ ref: `H${i + 1}`, name }));
  const find = (...mentions) => resolveHotelNames(mentions, hotels);
  assert.deepEqual(find('the Hilton at the airport'), { refs: ['H1'], unknown: [] });
  assert.deepEqual(find('the Hilton'), { refs: ['H1'], unknown: [] });
  assert.deepEqual(find('Hilton Garden Inn'), { refs: ['H2'], unknown: [] });
  assert.deepEqual(find('DoubleTree Bayside', 'Verb'), { refs: ['H3', 'H6'], unknown: [] });
  assert.deepEqual(find('the Hampton Inn at the airport'), { refs: ['H4'], unknown: [] });
  // Two hotels fit "AKA" equally well: both are kept.
  assert.deepEqual(find('AKA'), { refs: ['H7', 'H8'], unknown: [] });
  assert.deepEqual(find('the Marriott', 'the hotel'), { refs: [], unknown: ['the Marriott'] });
  // Fallback for fact questions: a word that belongs to exactly one hotel's name identifies it; shared or everyday words do not.
  assert.deepEqual(namesInMessage('How long from the Verb to the convention center?', hotels), ['H6']);
  assert.deepEqual(namesInMessage('is there parking at bayside', hotels), ['H3']);
  assert.deepEqual(namesInMessage('what about the hilton or the hampton at the airport in boston?', hotels), []);
  assert.deepEqual(namesInMessage('what do they have in common?', hotels), []);
});

test('the message itself settles the reply language, soft numbers and how many hotels to show', () => {
  assert.equal(detectLanguage('Verb 和 Omni 哪个更值？', 'en'), 'zh');
  assert.equal(detectLanguage('¿Cuál es el más barato?', 'es'), 'es');
  assert.equal(detectLanguage('Which is cheapest?', 'zh'), 'en');
  assert.equal(detectLanguage('Which is cheapest?', 'English'), 'en');

  const read = (fields, message, before = null) => reconcileRequest(request(fields), message, before);
  // The model turned a wish into a cap, and asked for three hotels nobody requested.
  const soft = read({ maxLodging: 250, count: 3, wants: ['breakfast included'] }, "I'd prefer breakfast included, ideally under $250. What do you recommend?");
  // ...and nobody said "room" or "per night", so the figure is about the whole trip.
  assert.deepEqual([soft.maxLodging, soft.maxTotal, soft.soft.maxLodging, soft.soft.maxTotal], [null, null, null, 250]);
  assert.equal(soft.count, 1);
  assert.deepEqual(soft.wants, ['breakfast included']);
  assert.equal(read({ maxLodging: 300 }, 'Room under $150 a night for two nights').maxLodging, 300);
  assert.equal(read({ wants: ['quiet', 'around $410'] }, 'Somewhere quiet, ideally around $410').soft.maxTotal, 410);
  assert.deepEqual(read({ wants: ['quiet', 'within 10 minutes'] }, 'quiet and ideally within 10 minutes').soft.maxMinutes, 10);
  // The same wish written as a phrase ends up in the same place.
  assert.equal(read({ wants: ['under $250'] }, 'ideally under $250').soft.maxTotal, 250);
  assert.deepEqual(read({ wants: ['under $250'] }, 'ideally under $250').wants, []);
  // A flat condition stays hard, even next to a soft one; so does "no more than" inside a soft-sounding sentence.
  const mixed = read({ maxTotal: 300, maxMinutes: 15 }, 'Under $300, ideally within 15 minutes of MIT');
  assert.equal(mixed.maxTotal, 300);
  assert.equal(mixed.maxMinutes, null);
  assert.equal(mixed.soft.maxMinutes, 15);
  assert.equal(read({ maxTotal: 300 }, 'I would prefer to spend no more than $300').maxTotal, 300);
  assert.equal(read({ maxTotal: 300 }, '预算最好 300 左右').soft.maxTotal, 300);
  assert.equal(read({ maxTotal: 1200 }, 'Around $1,200 would be nice').soft.maxTotal, 1200);

  assert.equal(read({ count: 5 }, 'Which is the nicest?').count, 1);
  assert.equal(read({ count: 1 }, 'Top 3 best rated under $350').count, 3);
  assert.equal(read({ count: 1 }, 'show me two more options').count, 2);
  assert.equal(read({ count: 1 }, 'Which hotels have a pool?').count, 3);
  assert.equal(read({ count: 1 }, '推荐三家').count, 3);
  assert.equal(read({ count: 1, hotels: ['H1', 'H2'] }, 'Hilton or Westin?').count, 2);
  // The model's count is believed when the message states that number about hotels, in any word order...
  assert.equal(read({ count: 2 }, 'Give me your two best picks.').count, 2);
  assert.equal(read({ count: 5 }, 'Show me the cheapest five.').count, 5);
  assert.equal(read({ count: 3 }, 'Which three are closest to MIT?').count, 3);
  assert.equal(read({ count: 3 }, 'Tight budget. Options?').count, 3);
  // ...and not when the number is dollars, minutes, guests or a score.
  assert.equal(read({ count: 5 }, 'Something within 5 minutes of MIT').count, 1);
  assert.equal(read({ count: 2 }, 'A room for 2 adults, best value').count, 1);
  assert.equal(read({ count: 4 }, 'Rated 4 or higher on Google').count, 1);
  assert.equal(read({ count: 3 }, 'under $3 for parking').count, 1);
  // Asking about the parking fee itself outranks the generic "cheapest".
  assert.equal(read({ rank: 'price' }, 'Which hotel has the cheapest parking?').rank, 'parking');
  assert.equal(read({ rank: 'price' }, '哪家停车费最低？').rank, 'parking');
  // A follow-up keeps the earlier count and limits unless it changes them.
  const before = request({ count: 3, maxTotal: 350 });
  const follow = read({ count: 3, maxTotal: 350, minScore: 8.5 }, 'what about ones rated around 8.5?', before);
  assert.equal(follow.count, 3);
  assert.equal(follow.maxTotal, 350);
  assert.equal(follow.minScore, null);
  assert.equal(follow.soft.minScore, 8.5);
  // "what about" is not a hedge: the number stays a hard limit.
  assert.equal(read({ minScore: 8.5 }, 'what about one rated 8.5 or higher?').minScore, 8.5);
  assert.equal(read({ maxTotal: 300 }, 'What about under $300?').maxTotal, 300);
  // The ranking criterion: one named in the message wins; a follow-up without one keeps the earlier criterion;
  // and a score limit on its own is not a reason to rank by score.
  assert.equal(read({ rank: 'value' }, 'Which is the cheapest?').rank, 'price');
  assert.equal(read({ rank: 'value' }, 'Two options near the stadium').rank, 'commute');
  assert.equal(read({ rank: 'rating', minScore: 9 }, 'Best one rated 9 or higher').rank, 'value');
  assert.equal(read({ rank: 'rating', minScore: 8 }, 'and rated 8 or higher?', request({ rank: 'price' })).rank, 'price');
  assert.equal(read({ rank: 'price' }, 'which is best rated instead?', request({ rank: 'price' })).rank, 'rating');
  assert.equal(read({ rank: 'commute' }, 'cheapest or closest, whichever').rank, 'commute');
  assert.equal(read({ rank: 'rating' }, '评分最高的是哪家？').rank, 'rating');
  assert.equal(read({ rank: 'value', maxMinutes: 8, destination: 'both places' }, 'Anything within 8 minutes of both places?').destination, null);
  assert.equal(read({ rank: 'commute', destination: MIT }, 'closest to MIT').destination, MIT);
  // A must-have the traveler only wished for becomes a preference; a flat one stays.
  const wished = read({ needs: ['breakfast included', 'free cancellation'] }, '最好含早餐，必须能免费取消');
  assert.deepEqual([wished.needs, wished.wants], [['free cancellation'], ['breakfast included']]);
  assert.deepEqual(read({ needs: ['pool'] }, 'a pool would be nice').wants, ['pool']);
  assert.deepEqual(read({ needs: ['pool'] }, 'I need a pool').needs, ['pool']);
});

test('hotel cards show whole dollars that add up, label estimates, tag the two key badges, and follow the answer language', () => {
  const quoted = describeHotel(hotel('H1', 'Harbor Inn', { room: 201.4, tax: 32.4, parking: 57.6, parkingType: 'valet', minutes: [14.4, 10.6], score: 8.2, facts: ['Free cancellation', 'Breakfast included', 'King Room'] }), 'drive');
  assert.deepEqual(displayRow(quoted, 'en', ['pool not listed']), {
    ref: 'H1', name: 'Harbor Inn', url: null, score: 8.2,
    lines: ['$292 total · room & taxes $234 · parking $58', '14 min to MIT Media Lab · 11 min to Boston Convention and Exhibition Center'],
    tags: ['Free cancellation', 'Breakfast included'], notes: ['pool not listed'],
  });
  const zh = displayRow(quoted, 'zh-CN');
  assert.deepEqual(zh.lines, ['$292 合计 · 房费含税 $234 · 停车 $58', '到 MIT Media Lab 14 分钟 · 到 Boston Convention and Exhibition Center 11 分钟']);
  assert.deepEqual(zh.tags, ['免费取消', '含早餐']);
  const estimate = describeHotel(hotel('H2', 'No Garage', { room: 100, tax: 10, parking: 50, parkingType: 'none', parkingStatus: 'estimated', estimate: { method: 'default-public-parking' } }), 'drive');
  assert.equal(displayRow(estimate, 'en').lines[0], '$160 total · room & taxes $110 · parking ~$50 (est.)');
  assert.match(modelRow(estimate).parking, /about \$50\/night, an estimate: the hotel has no parking of its own/);
  const free = describeHotel(hotel('H3', 'Free Lot', { room: 99, tax: 19.26, parking: 0, parkingType: 'free' }), 'drive');
  assert.equal(displayRow(free, 'en').lines[0], '$118 total · room & taxes $118 · free parking');
  assert.equal(displayRow(describeHotel(hotel('H3', 'Free Lot', { room: 99, tax: 19.26, parking: 0 }), 'ride'), 'en').lines[0], '$158–$198 total · room & taxes $118 · rides ~$40–$80');
  assert.equal(displayRow(describeHotel(hotel('H4', 'Pending', { room: 150, tax: null, parking: 20 }), 'drive'), 'en').lines[0], 'room $150 · taxes not loaded · parking $20');
  assert.deepEqual(displayRow(describeHotel(unpriced('H5', 'Later', 140), 'drive'), 'en').lines, ['$140 listed room price · not priced by TrueTrip yet']);
  // The badge is on a dearer offer than the room that was priced: it is not shown as this hotel's perk.
  assert.deepEqual(displayRow(describeHotel(hotel('H6', 'Other offer', { room: 120, price: 260, parking: 0, facts: ['Free cancellation'] }), 'drive'), 'en').tags, []);
});

test('only known request fields survive, from the model or from the client', () => {
  const r = normalizeRequest({ intent: 'delete', language: 'English please', hotels: ['H2', 'H9', 'H2'], count: 40, rank: 'vibes', mode: 'fly', maxTotal: -5, maxMinutes: '15', minScore: 85, destination: '  ', needs: ['pool', 7, ''], wants: 'quiet', soft: { maxTotal: 250, evil: 1 }, extra: 'x' }, { refs: ['H1', 'H2'], mode: 'ride' });
  assert.deepEqual(r, { intent: 'choose', language: 'en', hotels: ['H2'], count: 5, rank: 'value', mode: 'ride', maxTotal: null, maxLodging: null, maxMinutes: null, minScore: null, destination: null, needs: ['pool'], wants: [], reverse: false,
    soft: { maxTotal: 250, maxLodging: null, maxMinutes: null, minScore: null } });
  assert.equal(normalizeRequest(null), null);
  assert.equal(normalizeRequest({ language: 'zh-CN' }).language, 'zh-CN');
  // A cap on the room alone is not also a cap on the trip.
  assert.deepEqual((({ maxTotal, maxLodging }) => ({ maxTotal, maxLodging }))(normalizeRequest({ maxTotal: 150, maxLodging: 150 })), { maxTotal: null, maxLodging: 150 });
});

// ---------- the two model calls ----------
const page = hotels => ({ hotels, settings, context: { city: 'Boston', checkin: '2026-12-10', checkout: '2026-12-11' } });
const base = { intent: 'choose', language: 'en', named: [], shown: [], count: 1, rank: 'value', mode: 'drive', maxTotal: null, maxLodging: null, maxMinutes: null, destination: null, minScore: null, needs: [], wants: [] };
// Stand-in for the model: returns the scripted request, then the scripted answer, and records what it was sent.
function scripted(requestJson, answer, seen = []) {
  return async (prompt, options) => {
    seen.push({ data: JSON.parse(prompt), options });
    assert.equal(options.webSearch, false);
    return { text: JSON.stringify(options.textFormat.name === 'hotel_request' ? requestJson : { answer }) };
  };
}
const three = () => [
  hotel('H1', 'Harbor Inn', { room: 201, tax: 32, parking: 58, minutes: [14, 11], score: 8.2, facts: ['Free cancellation'] }),
  hotel('H2', 'Verb Hotel', { room: 249, tax: 40, parking: 73, minutes: [6, 11], score: 9.1, facts: ['Breakfast included'] }),
  hotel('H3', 'Budget Stay', { room: 120, tax: 18, parking: 30, minutes: [25, 22], score: 7.4 }),
  unpriced('H4', 'Not Yet', 99),
];

test('a recommendation: the question is read without the hotel list, code picks, and the model only words the decision', async () => {
  const seen = [];
  const reply = await answerHotelChat({ ...page(three()), question: 'Under $350 all-in, which has the shortest commute to MIT?' },
    scripted({ ...base, rank: 'commute', maxTotal: 350, destination: MIT }, 'Harbor Inn is the closest that fits your $350 budget.', seen));
  assert.equal(seen.length, 2);
  const [understand, write] = seen;
  assert.equal(understand.options.instructions, REQUEST_INSTRUCTIONS);
  assert.equal(understand.options.textFormat.strict, true);
  assert.equal(understand.options.temperature, 0);
  assert.deepEqual(understand.data, { trip: { nights: 1, mode: 'drive', places: [MIT, BCEC] }, lastShown: [], previous: null, earlier: [], message: 'Under $350 all-in, which has the shortest commute to MIT?' });
  assert.equal(write.options.instructions, ANSWER_INSTRUCTIONS);
  assert.deepEqual(write.options.textFormat.schema.required, ['answer']);
  assert.equal(write.data.question_type, 'choose');
  assert.equal(write.data.decided_by, 'shortest drive to MIT Media Lab');
  assert.deepEqual(write.data.limits, ['total at most $350']);
  // Verb Hotel is closer but costs $362: it never reaches the model. Only the decision does, with just the
  // figures this question turns on: no listing text to drift into, and no true trip cost to mistake for the total.
  // Each figure arrives as a phrase that already carries its name; key_fact is what the question was decided on.
  assert.deepEqual(write.data.shown, [{ role: 'pick', name: 'Harbor Inn', key_fact: '14 minutes to MIT Media Lab', also: ['$291 in total'] }]);
  // Filter counts are sent only when nothing fits; here two hotels fit, so the pick is not "the only match".
  assert.equal(write.data.left_out, undefined);
  assert.equal(write.data.only_match, undefined);
  assert.equal(write.data.answer_language, 'en');
  assert.deepEqual(reply, {
    answer: 'Harbor Inn is the closest that fits your $350 budget.',
    hotels: [{ ref: 'H1', name: 'Harbor Inn', url: null, score: 8.2, tags: ['Free cancellation'], notes: [],
      lines: ['$291 total · room & taxes $233 · parking $58', '14 min to MIT Media Lab · 11 min to Boston Convention and Exhibition Center'] }],
    notes: ["Compared 3 of the 4 hotels on this page. 1 isn't priced yet."],
    unpriced: 1,
    request: { intent: 'choose', language: 'en', hotels: [], count: 1, rank: 'commute', mode: 'drive', maxTotal: 350, maxLodging: null, maxMinutes: null, minScore: null, destination: MIT, needs: [], wants: [], reverse: false,
      soft: { maxTotal: null, maxLodging: null, maxMinutes: null, minScore: null } },
  });
});

test('cards never depend on the model: lists, comparisons and preferences are all decided in code', async () => {
  const ask = (question, fields) => answerHotelChat({ ...page(three()), question }, scripted({ ...base, ...fields }, 'ok'));
  assert.deepEqual((await ask('Which is cheapest?', { rank: 'price' })).hotels.map(h => h.name), ['Budget Stay']);
  // The model asked for five hotels; the message asked for one.
  assert.deepEqual((await ask('Which is the nicest?', { rank: 'rating', count: 5 })).hotels.map(h => h.name), ['Verb Hotel']);
  assert.deepEqual((await ask('Top 3 cheapest', { rank: 'price', count: 3 })).hotels.map(h => h.name), ['Budget Stay', 'Harbor Inn', 'Verb Hotel']);
  assert.deepEqual((await ask('Harbor Inn or the Verb?', { named: ['Harbor Inn', 'the Verb'] })).hotels.map(h => h.name), ['Harbor Inn', 'Verb Hotel']);
  const seen = [];
  const preferred = await answerHotelChat({ ...page(three()), question: 'Best value, ideally with breakfast' }, scripted({ ...base, needs: ['breakfast included'] }, 'ok', seen));
  // The model filed a wish as a must-have; the message says "ideally", so nothing is excluded.
  assert.deepEqual(preferred.hotels.map(h => [h.name, h.tags]), [['Verb Hotel', ['Breakfast included']], ['Budget Stay', []]]);
  assert.deepEqual(seen[1].data.shown, [
    { role: 'pick', name: 'Verb Hotel', key_fact: 'true trip cost of $373', also: ['6 minutes to MIT Media Lab, 11 minutes to Boston Convention and Exhibition Center'], listing: ['Breakfast included'] },
    { role: 'alternative', name: 'Budget Stay', key_fact: 'true trip cost of $199', also: ['25 minutes to MIT Media Lab, 22 minutes to Boston Convention and Exhibition Center'], unmet: ['breakfast included'] },
  ]);
  assert.deepEqual(seen[1].data.preferences, ['breakfast included']);
  // Two named hotels in a question: the parts where they differ are spelled out for "why" answers.
  seen.length = 0;
  await answerHotelChat({ ...page(three()), question: 'Why is Budget Stay cheaper than the Verb?' }, scripted({ ...base, intent: 'ask', named: ['Budget Stay', 'the Verb'] }, 'ok', seen));
  assert.equal(seen[1].data.why_they_differ, 'Room and taxes: $138 at Budget Stay against $289 at Verb Hotel. Parking: $30/night self-parking at Budget Stay against $73/night self-parking at Verb Hotel. Drive to MIT Media Lab: 25 minutes against 6. Drive to Boston Convention and Exhibition Center: 22 minutes against 11. That adds up to $168 in total at Budget Stay against $362 at Verb Hotel.');
  assert.equal(seen[1].data.hotels, undefined);
  // Ranking by the parking fee itself: hotels without a parking figure cannot take part.
  seen.length = 0;
  const parking = await answerHotelChat({ ...page([...three(), hotel('H5', 'No Figure', { room: 90 })]), question: 'Which has the cheapest parking?' }, scripted({ ...base, rank: 'price' }, 'ok', seen));
  assert.deepEqual(parking.hotels.map(h => h.name), ['Budget Stay']);
  assert.equal(seen[1].data.decided_by, 'lowest parking fee');
  assert.equal(seen[1].data.shown[0].key_fact, 'parking: $30/night self-parking');
  // "Most expensive" reads the price ranking from the other end, whatever the model made of it.
  seen.length = 0;
  const priciest = await answerHotelChat({ ...page(three()), question: 'Which one is the most expensive?' }, scripted({ ...base, rank: 'price' }, 'ok', seen));
  assert.deepEqual(priciest.hotels.map(h => h.name), ['Verb Hotel']);
  assert.equal(seen[1].data.decided_by, 'highest total (the most expensive)');
  assert.equal(priciest.request.reverse, true);
  // Thanks and greetings need no model call, and the earlier request survives for the next follow-up.
  const calls = [];
  const thanks = await answerHotelChat({ ...page(three()), question: 'Thanks!', previous: { rank: 'price', maxTotal: 300 } }, scripted(base, 'unused', calls));
  assert.deepEqual([thanks.answer, thanks.hotels, calls.length, thanks.request.maxTotal], ['You’re welcome.', [], 0, 300]);
  assert.equal((await answerHotelChat({ ...page(three()), question: '谢谢！' }, scripted(base, 'unused', calls))).answer, '不客气。');
  assert.match((await answerHotelChat({ ...page(three()), question: 'hello' }, scripted(base, 'unused', calls))).answer, /^Hi!/);
  assert.equal(calls.length, 0);
  // A request to act is recognised from the message itself and answered with what the chat can do.
  seen.length = 0;
  await answerHotelChat({ ...page(three()), question: 'Can you book it for me?' }, scripted({ ...base, intent: 'ask' }, 'ok', seen));
  assert.match(seen[1].data.cannot_do, /cannot do it/);
  assert.equal(seen[1].data.hotels, undefined);
});

test('a fact question gets a sentence and no cards; a follow-up carries the previous request and resolves "it"', async () => {
  const seen = [];
  const previous = { intent: 'choose', language: 'zh', hotels: [], count: 1, rank: 'price', mode: 'drive', maxTotal: 400, needs: ['free cancellation'], wants: [], soft: { maxMinutes: 15 } };
  const reply = await answerHotelChat({ ...page(three()), question: '它的停车费多少？', previous,
    history: [{ question: '400 以内最便宜的？', answer: 'Harbor Inn 最便宜。', shown: ['H1'] }, { role: 'user', text: 'old format is ignored' }] },
  scripted({ ...base, intent: 'ask', shown: [1] }, 'Harbor Inn 的停车费是每晚 $58。', seen));
  assert.equal(seen[0].data.previous.maxTotal, 400);
  assert.deepEqual(seen[0].data.previous.named, []);
  assert.equal(seen[0].data.previous.soft, undefined);
  assert.deepEqual(seen[0].data.lastShown, ['1. Harbor Inn']);
  assert.deepEqual(seen[0].data.earlier, ['400 以内最便宜的？']);
  // "它" pointed at the first hotel shown; the reply language follows the message's script, not the model's guess.
  assert.deepEqual(reply.request.hotels, ['H1']);
  assert.equal(reply.request.language, 'zh');
  assert.equal(reply.request.soft.maxMinutes, 15);
  assert.equal(seen[1].data.question_type, 'ask');
  assert.deepEqual(seen[1].data.hotels.map(h => h.name), ['Harbor Inn']);
  assert.deepEqual(seen[1].data.conversation, [{ traveler: '400 以内最便宜的？', assistant: 'Harbor Inn 最便宜。' }]);
  assert.equal(seen[1].data.shown, undefined);
  assert.deepEqual({ answer: reply.answer, hotels: reply.hotels, notes: reply.notes, unpriced: reply.unpriced }, { answer: 'Harbor Inn 的停车费是每晚 $58。', hotels: [], notes: [], unpriced: 0 });
});

test('nothing fits, a place without travel times, and a hotel that is not on the page are each said plainly', async () => {
  const seen = [];
  const none = await answerHotelChat({ ...page(three()), question: 'I can spend $150 at most' }, scripted({ ...base, maxTotal: 150, named: ['the Marriott'] }, 'Nothing is under $150.', seen));
  assert.deepEqual(seen[1].data.shown.map(h => [h.name, h.role, h.note]), [['Budget Stay', 'near miss', '$18 over your $150 budget'], ['Harbor Inn', 'near miss', '$141 over your $150 budget']]);
  assert.match(seen[1].data.not_on_page, /"the Marriott"/);
  assert.deepEqual(seen[1].data.left_out, { 'over budget': 3, 'not priced yet': 1 });
  assert.deepEqual(none.hotels.map(h => [h.name, h.notes]), [['Budget Stay', ['$18 over your $150 budget']], ['Harbor Inn', ['$141 over your $150 budget']]]);

  seen.length = 0;
  const fenway = await answerHotelChat({ ...page(three()), question: 'Which is closest to Fenway Park?' }, scripted({ ...base, rank: 'commute', destination: 'Fenway Park' }, 'I have no travel times to Fenway Park.', seen));
  assert.match(seen[1].data.cannot_rank, /Fenway Park/);
  assert.deepEqual(seen[1].data.shown, []);
  assert.deepEqual(fenway.hotels, []);
  assert.deepEqual(fenway.notes, ['I only have travel times to your saved places (MIT Media Lab, Boston Convention and Exhibition Center). Add Fenway Park in TrueTrip Settings to compare by it.']);
});

test('the written answer is checked against the decision: one rewrite, then a plain sentence from the key fact', async () => {
  // A model that answers the wording step with each scripted sentence in turn.
  const writer = (...answers) => {
    const calls = [];
    const run = async (prompt, options) => {
      if (options.textFormat.name === 'hotel_request') return { text: JSON.stringify({ ...base, rank: 'price' }) };
      calls.push(JSON.parse(prompt));
      return { text: JSON.stringify({ answer: answers[Math.min(calls.length, answers.length) - 1] }) };
    };
    return { run, calls };
  };
  const ask = (w, extra = {}) => answerHotelChat({ ...page(three()), question: 'Which is cheapest?', ...extra }, w.run);

  // A sound answer is used as written: one wording call.
  const fine = writer('Budget Stay is the cheapest at $168 in total.');
  assert.equal((await ask(fine)).answer, 'Budget Stay is the cheapest at $168 in total.');
  assert.equal(fine.calls.length, 1);

  // An invented figure, a wrong name for a figure and a false "only" each trigger one rewrite, with the problems spelled out.
  const fixed = writer('Budget Stay is the only option, with a true trip cost of $170.', 'Budget Stay is the cheapest at $168 in total.');
  assert.equal((await ask(fixed)).answer, 'Budget Stay is the cheapest at $168 in total.');
  assert.equal(fixed.calls.length, 2);
  assert.match(fixed.calls[1].rewrite, /\$170 is not a figure you were given/);
  assert.match(fixed.calls[1].rewrite, /the figures you have are totals/);
  assert.match(fixed.calls[1].rewrite, /Do not say it is the only one/);

  // Still wrong after the rewrite: the traveler gets the pick and its key fact, in their language.
  const stubborn = writer('Verb Hotel is the cheapest at $99.');
  assert.equal((await ask(stubborn)).answer, 'Budget Stay: $168 in total.');
  assert.equal(stubborn.calls.length, 2);
  const zh = writer('Verb Hotel 最便宜，只要 $99。');
  assert.equal((await ask(zh, { question: '哪家最便宜？' })).answer, 'Budget Stay：合计 $168。');
  // The difference between two supplied figures is allowed, and so is naming a hotel that is on a card.
  const difference = writer('Budget Stay is the cheapest at $168 in total, $123 less than Harbor Inn.');
  assert.equal((await answerHotelChat({ ...page(three()), question: 'Top 2 cheapest' }, difference.run)).answer, 'Budget Stay is the cheapest at $168 in total, $123 less than Harbor Inn.');
  assert.equal(difference.calls.length, 1);
});

test('requests are validated and unusable model output is an error, never a made-up answer', async () => {
  const hotels = three();
  assert.equal(validHotelChat({ question: 'Which one?', hotels }), true);
  assert.equal(validHotelChat({ question: ' ', hotels }), false);
  assert.equal(validHotelChat({ question: 'x'.repeat(1001), hotels }), false);
  assert.equal(validHotelChat({ question: 'Which one?', hotels: [] }), false);
  assert.equal(validHotelChat({ question: 'Which one?', hotels: [{ name: 'No ref' }] }), false);
  await assert.rejects(answerHotelChat({ ...page(hotels), question: 'q' }, async () => ({ text: 'not json' })), /Could not interpret/);
  await assert.rejects(answerHotelChat({ ...page(hotels), question: 'q' }, scripted({ ...base, intent: 'ask' }, '  ')), /empty answer/);
});
