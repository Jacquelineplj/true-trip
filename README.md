# TrueTrip

A Chrome extension for Booking.com that shows the **true cost of a trip** under each hotel: room + tax + parking (or rides) + the value of your commute time to the places you need to go.

## Quick start

Requirements: [Node.js](https://nodejs.org) 20.12+ and an OpenAI API key.

```bash
git clone https://github.com/Jacquelineplj/true-trip.git
cd true-trip
cp .env.example .env        # then put your key after OPENAI_API_KEY=
```

## Install in Chrome

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension/` folder in this repo.
4. Click the TrueTrip icon in the toolbar → **Settings**: add 1–3 places you need to go, choose car or no car, and set the value of your time. Save.
5. On macOS with Google Chrome, copy the TrueTrip ID shown at `chrome://extensions`. Run `npm run setup:booking -- EXTENSION_ID` once from this repo, replacing `EXTENSION_ID` with the copied ID. Reload TrueTrip. The local server starts in the background the first time you open a Booking.com results page while it's stopped.
6. Search for hotels on Booking.com (e.g. Boston, one night). TrueTrip adds a block under each hotel; click **Sort by true trip cost** to reorder.

To run manually or on another platform, use `npm run server` and leave the terminal open. If the automatic launcher reports a startup error, check `.cache/native-server.log`.

After pulling updates, click the reload button on TrueTrip in `chrome://extensions` and refresh the Booking.com tab.

In drive mode, TrueTrip includes an unverified nightly parking rate in the estimate and labels it on the card. If parking is the only missing cost, it shows the cost before parking and uses it as a provisional sort value. The parking break-even note appears only when the fee that would tie the cheapest hotel with a parking quote is $75 per night or less.

Use the round **Open TrueTrip chat** button to ask which hotel to book: the best value, the cheapest within a budget, the shortest commute, a comparison of two hotels, or a single fact such as a parking fee. You get one or two sentences and a card per recommended hotel with its total (room and taxes plus parking or rides), travel times and Booking score; click a hotel name to jump to it on the page. The model only reads your question and words the answer. Which hotels fit, how they rank and every number shown are computed by the local server from the same data as the page cards. Hotels TrueTrip has not priced yet are left out of cost comparisons, and the reply offers to price them and ask again.

Measured coverage and accuracy, and how to re-run the measurements, are in [validation/PRICE-AND-CHAT-2026-12-01.md](validation/PRICE-AND-CHAT-2026-12-01.md).
