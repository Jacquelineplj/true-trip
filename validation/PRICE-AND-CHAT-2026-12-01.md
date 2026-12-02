# Price coverage, price accuracy and chat quality (2026-12-01, extension 0.6.0)

Everything here was measured on 2026-12-01 and 2026-12-02 with the shipped code, real providers and fresh caches.
Sample: Boston, one night (2026-12-10 to 2026-12-11), 2 adults, drive mode, anchors MIT Media Lab and the
Boston Convention and Exhibition Center, model `gpt-4o-mini`, ratings and "Search deeper" off (the product defaults).
One city and one date: treat the figures as a dated sample, not a general guarantee.

## 1. What is covered and how right it is

| Price component | Coverage | Accuracy | How it was measured |
| --- | --- | --- | --- |
| Room price (stay total) | 20/20 hotels on the live page | Read from Booking's own card and room table | Live run, final code |
| Taxes and fees | 20/20 live (25/25 and 25/25 in the two earlier live runs) | Computed from Booking's own "Excluded: 16.45 % Tax" terms; rates match the Boston (16.45%) and Revere (11.7%) rates | Live runs. No independent ground truth exists beyond Booking's page |
| Parking, quoted price | 19/20 live (95%); 25/30 (83.3%) on the fixed audit set | 19/21 exact (90.5%) against the hand-checked reference; 20/21 within $5; mean error $0.33 | Audit set: 30 hotels with a reference checked on 2026-11-16 |
| Parking, any number that enters the total | 20/20 live; 28/30 (93.3%) audit set | The extra ones are labeled estimates ($50 default where the hotel has no parking) | Same runs |
| "No on-site parking" recognised | 6/6 on the audit set | 6/6 | Audit set |
| Travel time to both anchors | 20/20 live (was 22/25 before the fix below) | Not measured: no traffic ground truth. OSRM typical drive times | Live runs |
| Ride fares (no-car mode) | 20/20 live | Real UberX price inside the shown range for 95/110 random Boston trips (86.4%) and 11/12 hotel trips; midpoint off by 20.5% on average | Uber quotes collected 2026-11-18, not re-collected |
| True trip cost complete, drive | 20/20 live (was 19/25 = 76% before the fixes) | Sum of the rows above | Live runs |
| True trip cost complete, no car | 20/20 live (was 22/25 = 88%) | Sum of the rows above | Live runs |

Parking on the live page, for the 14 hotels that also have a reference fee: 13/14 exact in both the first and the
final live run. The one difference is Wyndham Boston Beacon Hill: Booking's fine print lists self-parking at $58, the
hotel's own site lists valet at $70. Both are real published prices.

The two audit-set mismatches, checked by opening the pages on 2026-12-01:

* Wyndham Boston Beacon Hill: the model returned $69 with the quote "Valet: $69/day". The page says $70. A real $1
  error, and the quote was not verbatim. In search mode nothing re-reads the page, so this kind of error passes.
* Copley Square Hotel: the model returned $59 from copleysquarehotel.com/parking, which does say $59. The reference
  ($65 plus tax) comes from foundhotels.com. Two official pages disagree; this is not clearly a wrong answer.

With "Search deeper" on, the audit set finds 22/22 on-site fees (one more: Hyatt Regency Boston Harbor, $49 from
Expedia) with 20/22 exact. The one hotel still unknown publishes no parking fee.

## 2. Bugs the live measurement found, and their fixes

The first live run opened the real Booking page with a fresh cache and compared what the extension produced with
what the page shows. Four defects appeared that the earlier fixture-based tests could not see.

1. **Hotel location never came from the Booking page.** The reader looked for coordinates under ids that the live
   page does not use, so every hotel went through the free geocoders: 3 of 25 failed (including Hampton Inn Boston
   Logan Airport) and their totals stayed incomplete. Live pages carry the pin on `#map_trigger_header`. After the
   fix all hotels are located from the page: travel-time coverage 88% to 100%, per-hotel lookup 9.9 s to 2.2 s
   (median), page settle time 112 s to 50 s for 25 hotels.
2. **The card reader took the per-night figure instead of the stay total.** Live cards carry the price test id twice:
   "Per night $269" (before mandatory fees), then the stay total "$304". The reader took the first. On a one-night
   stay that understated 10 of 25 cards by the resort or cleaning fee; on longer stays it would have taken one
   night's price for the whole stay whenever the hotel-page lookup failed. The reader now takes the last one.
   The address test id had also changed (`address-link`).
3. **A search-only deal was priced at the dearer hotel-page rate.** Booking sometimes advertises a price in search
   results that is below every row of the hotel page's room table (Hotel AKA Back Bay: card $318, cheapest row $340).
   TrueTrip showed "$340 + taxes" under a card that says $318. It now keeps the advertised price and applies the
   hotel page's tax terms to it (3 of 25 hotels in that run).
4. **Parking type mislabeled** when one sentence prices both options ("self-parking USD 58 ... and valet USD 70"):
   the $58 was labeled valet. The amount is now labeled with the option named just before it.

A two-night live check (2026-12-10 to 2026-12-12) confirms the reader takes the stay total: see section 5.

## 3. Chat: what changed

The old chat asked the model to interpret the question, filter 25 raw hotel records, do the arithmetic and write
the answer, then filled fixed templates with terms such as "TrueTrip price card" and "final price or eligibility
unconfirmed". The new one splits the work so that each part does what it is reliable at.

1. **Understand** (model, about 1.4 s): the message becomes a structured request. The model never sees the hotel
   list here, so it cannot start choosing hotels. Code then settles what the model gets wrong often enough to matter,
   from the message text itself: hotel names and "the second one", the reply language, how many hotels to show,
   which criterion ranks them, and whether a number is a limit ("under $300") or a wish ("ideally around $250").
2. **Decide** (code): hard limits are applied to the same numbers the page cards show; hotels are ranked by true
   trip cost, total, travel time, Booking score or parking fee; must-haves are checked against the listing
   (found, or reported as "not listed", never guessed); a preference moves the pick to the best hotel that meets
   it and keeps the overall best beside it.
3. **Word** (model, about 1 s): one or two sentences about the decision. It receives only the hotels on the cards,
   and each figure as a phrase that already carries its name ("$140 in total", "true trip cost of $153").
4. **Check** (code): a figure that was never supplied, a figure under the wrong name, a false "the only one" or a
   hotel that is not on a card triggers one rewrite; if that fails too, a plain sentence built from the pick's key
   fact is shown.

What reaches the model, per hotel: total with its parts, true trip cost, minutes to each place, Booking score,
parking kind (published, nearby garage, estimate), and the listing facts a traveler would ask about. Booking's
interface text and marketing badges are removed. What the traveler gets: the answer, then a card per hotel with
total, room and taxes, parking or rides, travel times, score, and "Free cancellation" / "Breakfast included" when the
listing has them. Every figure on a card is written by code.

Other behaviour worth knowing:

* Hotels TrueTrip has not priced are left out of cost comparisons, the reply says how many, and a button prices
  them and repeats the question (verified live: 15 more hotels in 32 s).
* When the traveler asks for free cancellation or breakfast, each hotel is priced at the offer on the Booking card,
  the one the badge describes, not at a cheaper room that may lack those terms. The card says so.
* A place that is not one of the saved anchors is not ranked by guesswork: the reply says there are no travel times
  for it and how to add it.
* "Thanks" and greetings are answered without a model call.

## 4. Chat: measured quality

77 questions (English, Chinese, one Spanish) replayed against a real page snapshot of 25 hotels, each run twice.
A question passes when the request was understood, the first card is the hotel the page data says it should be,
the number of cards is right, and the answer is in the traveler's language, names the pick first, mentions only
hotels on the cards, and quotes only figures it was given under their own names.

| Question set | Questions | First clean run | Final code, 2 runs each |
| --- | --- | --- | --- |
| Development set (used while adjusting prompts and rules) | 35 | 15/35 with the first rewrite | 68/70 runs |
| Held-out set 1 (written afterwards, never used for tuning) | 28 | 21/28 (22/28 after fixing one wrong check in the harness) | 56/56 runs |
| Held-out set 2 (written after set 1's gaps were fixed) | 14 | 10/14 (11/14: one correct answer crashed the harness) | 27/28 runs |

The honest generalisation figure is the "first clean run" column: about three questions in four on wording the
system had never seen. The failures were not random: how many hotels to show ("your two best picks"), "Thanks!"
treated as a question, ranking by parking fee, and "most expensive" answered with the cheapest. Each was fixed and
covered by a unit test, which is why the last column is higher; that column is no longer a held-out measurement.
An earlier intermediate result of 70/70 on the development set was discarded because the prompt examples had been
copied from those questions; the examples were replaced with unrelated ones and the score fell to 61/70 before the
rules in step 1 were added.

Remaining weak spots: a follow-up sometimes ends with a filler sentence ("It meets your score requirement"), and a
listing that is silent about an amenity is occasionally worded as "lacks a gym" rather than "no gym is listed".

Median reply time 2.4 s (90th percentile 2.9 s). Cost about $0.0004 per question on gpt-4o-mini.

## 5. Two-night check

Live page for 2026-12-10 to 2026-12-12, six hotels, final code: the card price read equals the hotel page's
two-night total for 6/6 (for example citizenM $313, Omni $405, InterContinental $549), taxes found 6/6, parking
multiplied by two nights, 5/6 totals complete (Sheraton's parking fee was not found). Asked "Cheapest with free
cancellation?", the chat answered citizenM Boston Back Bay at $464 in total and said that its $50 per night parking
is an estimate. Raw result: `out/validation/live-2nights-2026-12-02.json`.

## 6. Reproduce

```bash
npm test                                             # 175 offline tests
TRUETRIP_CACHE_DIR=/tmp/tt-fresh npm run evaluate:prices            # 30-hotel audit set, about $0.50
TRUETRIP_CACHE_DIR=/tmp/tt-fresh npm run evaluate:prices -- --deep  # the same with "Search deeper"
TRUETRIP_BROWSER="$HOME/Library/Caches/ms-playwright/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
  npm run evaluate:live -- --cards 5 --chat "Which is cheapest?" --price-rest    # real Booking page, about $0.25
npm run evaluate:chat -- --set all --repeat 2        # 77 chat questions, about $0.08
```

`evaluate:live` starts its own server on ports 8798/8799 with an isolated cache and a copy of the extension, so
the installed extension, its cache and its settings are not touched. `TRUETRIP_BROWSER` is needed here because the
installed Playwright expects a newer Chromium build than the one on this machine.

Raw results: `out/validation/price-eval-2026-12-01.json`, `price-eval-deep-2026-12-01.json`,
`live-coverage-2026-12-01.json` (before the fixes), `live-coverage-after-fix-2026-12-01.json`,
`live-final-2026-12-02.json`, `chat-eval-final.json`. The previous chat implementation is kept in
`out/old-chat-2026-12-01/`.

## 7. Limits

* One city, one date, 20 to 30 hotels per run. Parking references are from 2026-11-16.
* Parking prices come from a model's web search and are not re-read from the source page. The verifier checks that
  the quoted text contains the amount, which a misquoted sentence still passes (Wyndham, above).
* Booking's fine print and a hotel's own site can list different parking options and prices.
* Travel times have no traffic ground truth. Ride fares are a calibrated formula, not live quotes.
* Booking changes its markup. Items 1 and 2 in section 2 were both caused by markup that differs from what earlier
  tests assumed; `npm run evaluate:live` is the check that would catch the next change.
