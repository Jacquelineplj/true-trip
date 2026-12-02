# TrueTrip

TrueTrip is a Chrome extension for Booking.com. Under every hotel in the search results it shows the **true cost of
the trip**, not just the room price: room, taxes and fees, parking (or rides if you have no car), and the value of
the time you spend travelling to the places you actually need to go. It can re-sort the page by that number, and a
small chat answers questions such as "cheapest under $300 with free cancellation?".

The problem it solves: a $219 airport hotel with $52 parking and a long commute can cost more than a $260 hotel next
to your venue, and Booking's list does not show that.

Contents: [Install](#install) · [Run](#run) · [How it works](#how-it-works) · [Project layout](#project-layout) ·
[Tests and measured quality](#tests-and-measured-quality) · [Limits](#limits) · [Troubleshooting](#troubleshooting)

## Install

You need:

* Google Chrome (desktop)
* [Node.js](https://nodejs.org) 20.12 or newer
* An OpenAI API key (used for the parking search and the chat; about one cent per hotel)

**1. Get the code and add your key.**

```bash
git clone https://github.com/Jacquelineplj/true-trip.git
cd true-trip
cp .env.example .env        # then put your key after OPENAI_API_KEY=
```

No `npm install` is needed to run TrueTrip: the server uses only Node's built-in modules. (`npm install` adds
Playwright, which the browser tests need and which the server uses as a fallback reader for Booking hotel pages.)

**2. Load the extension.**

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose the `extension/` folder of this repo.

**3. Tell it about your trip.** Click the TrueTrip toolbar icon, then **Settings**:

| Setting | Meaning | Default |
| --- | --- | --- |
| Anchors | 1 to 3 places you go each day (venue, office, campus) | MIT Media Lab; Boston Convention and Exhibition Center |
| Getting around | Car (parking counts) or no car (rides count) | Car |
| Value of your time | Dollars per hour of travel | $20 |
| Round trips per anchor per day | How often you go there and back | 1 |
| Max commute, Budget | Optional limits; hotels over them are flagged | none |
| Auto-search hotels per page | How many hotels are priced without a click (1 to 50) | 5 |
| Load ratings, Search deeper | Extra lookups that cost more | off |

**4. Start the local server** (see [Run](#run)). On macOS you can make this automatic, once:

```bash
npm run setup:booking -- EXTENSION_ID     # the ID shown under TrueTrip at chrome://extensions
```

Then reload TrueTrip at `chrome://extensions`. From now on the server starts in the background the first time you
open a Booking.com results page.

## Run

**Start the server.** Skip this if you set up the automatic launcher above.

```bash
npm run server        # leave the terminal open
```

It listens on `http://127.0.0.1:8787` only. Open `http://127.0.0.1:8787/health` to check it: `"configured": true`
means the API key was found.

**Use it on Booking.com.**

1. Search for hotels **with dates** (for example Boston, one night). Prices must be in US dollars.
2. A TrueTrip block appears under the first hotels. The others get a magnifier button, **Search this hotel**.
3. The banner above the list has **Sort by true trip cost**, **Sort by average travel time** and
   **Restore original order**.
4. The round **Open TrueTrip chat** button (bottom right) answers questions about the hotels on the page.

**Try it without Chrome.** This runs the same pipeline on six sample Boston hotels from the terminal (needs the API
key and a network connection, takes a few seconds):

```bash
npm run demo
```

```
  Omni Boston Hotel at the Seaport  ($329 for 1 night(s))
    Parking: $60/night x 1 = $60 (self; source: https://www.omnihotels.com/hotels/boston-seaport)
    Rides to your anchors: $49-105, about 0.4 h total travel
    True trip cost (drive): about $397
    -> MIT Media Lab, 75 Amherst St, Cambridge MA: 10 min, 5.0 km
    -> Boston Convention and Exhibition Center: 1 min, 0.4 km
```

`node cli/truetrip.js --help` lists the options (your own hotel file, anchors, `--mode ride`, `--time-value`, ...).

**See what it costs you.** Toolbar icon, then **Page-load costs**, shows the estimated API cost of each results
page. Answers are cached on disk in `.cache/`, so opening the same search again does not pay again.

**After pulling updates:** click reload on TrueTrip at `chrome://extensions`, refresh the Booking.com tab, and
restart the server.

## How it works

### The number

```
true trip cost = room + taxes and fees
               + parking per night x nights        (if you drive)
               + ride fares for every trip         (if you have no car)
               + value of your time x travel hours

travel hours   = one-way time to each anchor x 2 x round trips per day x days
```

Example: room $269, taxes and fees $35, parking $58, and anchors 14 and 11 minutes away. One round trip to each is
50 minutes, worth $16.67 at $20 per hour. True trip cost: 269 + 35 + 58 + 16.67 = **$378.67**.

A part that could not be found stays unknown; it is never counted as $0. If parking is the only missing part, the
block shows the cost before parking (for example "$260.64 + unknown parking") and the banner says at what nightly
parking rate that hotel would tie the cheapest fully priced one.

### Where each part comes from

| Part | Source | Shown as |
| --- | --- | --- |
| Room price | The Booking search card (total for the stay) | exact |
| Taxes and fees | The hotel's Booking page, read in the background without opening tabs | exact, with a link to the page |
| Parking | The parking policy on the hotel's Booking page; otherwise a web search by the model, which must return the fee, a quote and a source link | quoted with source, or labeled estimate |
| Parking, hotel has none | Nearby public garage if one is found, else a labeled $50 per night default | estimate |
| Travel time | Hotel location from its Booking page (free geocoders as a fallback), driving time from the public OSRM router | typical time, no live traffic |
| Ride fares | A formula on distance and time, calibrated on real Uber quotes in Boston | a low-high range, labeled estimated |
| Ratings (optional) | Booking score from the card; Google and Tripadvisor by API key or model search | with source |

### The moving parts

```
Booking.com results page
  content scripts   extension/reader.js    reads each card: name, address, stay total, dates
                    extension/content.js   draws the block, the banner, sorting
                    extension/chat.js      the chat panel
        |  messages
  service worker    extension/background.js  fetches hotel pages, talks to the local server
        |  HTTP, 127.0.0.1:8787 only
  local server      cli/server.js
                    providers/   outside lookups: OpenAI, OSRM, geocoders, caching, usage log
                    core/        the cost arithmetic and checks; pure functions, no network
```

The server exists so that your API key stays in `.env` on your machine and never enters the extension. What does
leave your machine: hotel names and addresses, your anchors and your chat questions go to OpenAI; coordinates go to
the public OSRM router; addresses go to the OpenStreetMap geocoders when Booking's page gives no location.

### The chat

The model does two small jobs and code does the rest, so that the answer cannot disagree with the page:

1. **Understand** (model): your message becomes a structured request, such as "rank by total, at most $300, needs
   free cancellation". The model does not see the hotel list at this step.
2. **Decide** (code): limits, ranking and the pick are computed from the same numbers the page blocks show.
3. **Word** (model): one or two sentences about that decision, using only figures it was handed.
4. **Check** (code): an invented figure or a hotel that is not on a card triggers one rewrite, then a plain
   fallback sentence.

You get the short answer plus a card per recommended hotel (total and its parts, travel times, Booking score).
Hotels that are not priced yet are left out of cost comparisons, and the reply offers to price them and ask again.
Code: `providers/hotel-chat.js` (prompts, flow, answer check) and `providers/hotel-chat-context.js` (what the model
sees, filtering, ranking, card text).

## Project layout

| Path | What is in it |
| --- | --- |
| `extension/` | The Chrome extension (Manifest V3): page reader, block and banner, chat panel, settings, popup |
| `cli/server.js` | The local server the extension calls |
| `cli/truetrip.js` | The same pipeline as a command-line tool (`npm run demo`) |
| `cli/native-host.js`, `cli/install-native-host.js` | The macOS launcher that starts the server from Chrome |
| `core/` | Cost formula, ride-fare estimate, parking evidence checks, break-even notes |
| `providers/` | Parking search, taxes, routing, geocoding, ratings, chat, cache, usage log |
| `test/` | 175 offline unit tests |
| `scripts/` | Browser tests and the paid evaluations (`evaluate:*`) |
| `fixtures/` | Sample hotels, a captured page snapshot for the chat, reference Uber quotes |
| `validation/` | Dated measurement reports |
| `HANDOFF.md` | Development log, newest entry first |

Settings in `.env` (all optional except the key):

| Variable | Meaning | Default |
| --- | --- | --- |
| `OPENAI_API_KEY` | Your key | required |
| `TRUETRIP_OPENAI_MODEL` | Model for parking search and chat | `gpt-4o-mini` |
| `TRUETRIP_PARKING_MODE` | `search` (model web search) or `verified` (also re-reads the source page) | `search` |
| `TRUETRIP_AI_CONCURRENCY` | Simultaneous model requests (1 to 12) | 6 |
| `GOOGLE_MAPS_API_KEY`, `TRIPADVISOR_API_KEY` | Ratings from the official APIs instead of model search | unset |

## Tests and measured quality

```bash
npm test          # 175 offline tests; no API key, no network, under a second
```

The browser tests and evaluations drive a real browser and need `npm install` and `npx playwright install chromium`
first. The evaluations call the model and cost a few cents to about $0.50 each.

Latest measurement (Boston, one night, 2026-12-01, `gpt-4o-mini`, default settings):

* Live Booking.com page, 20 hotels: taxes 20/20, parking with a published price 19/20, travel times 20/20,
  complete true trip cost 20/20.
* Parking fee against 21 hand-checked reference fees: 19 exact (90.5%), 20 within $5.
* Ride-fare range contains the real Uber price for 95 of 110 trips (86%).
* Chat, 77 questions run twice against a real page snapshot: 151 of 154 runs pass. On wording it had never seen,
  about three questions in four passed at the first attempt.

Method, caveats and the commands to repeat it: [validation/PRICE-AND-CHAT-2026-12-01.md](validation/PRICE-AND-CHAT-2026-12-01.md).

## Limits

* Works on Booking.com search results in desktop Chrome, with dates selected and prices in US dollars.
* Measured in one city on one date. Treat the figures above as a dated sample.
* Parking fees found by web search can be wrong or out of date; every fee links to its source so you can check.
* Travel times are typical driving times without live traffic. Ride fares are estimates, not live quotes.
* Booking changes its page markup from time to time; `npm run evaluate:live` is the check that catches it.
* The automatic launcher is for macOS with Google Chrome. Elsewhere, run `npm run server` yourself.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| The banner cannot reach the local server | Run `npm run server`. With the automatic launcher, read `.cache/native-server.log` |
| "Select check-in and check-out dates on Booking.com..." | Pick dates; TrueTrip needs a priced stay |
| "Parking: unknown" on a hotel | No published fee was found. Turn on **Search deeper** in Settings to try once more |
| Chat says the key is missing, or `/health` shows `"configured": false` | Put the key in `.env` and restart the server |
| Old behaviour after an update | Reload the extension, refresh the page, restart the server (`lsof -ti tcp:8787 \| xargs kill`, then start it again) |
