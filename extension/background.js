// Service worker: proxies requests from the content script to the local TrueTrip server
// (a content script on https://booking.com cannot fetch http://localhost directly: mixed content).
const DEFAULT_SERVER = 'http://localhost:8787';
const LOOPBACK_SERVER = 'http://127.0.0.1:8787';
const NATIVE_HOST = 'com.truetrip.launcher';
let pendingStartup;

async function serverUrl() {
  const { serverUrl } = await chrome.storage.sync.get({ serverUrl: DEFAULT_SERVER });
  const base = (serverUrl || DEFAULT_SERVER).replace(/\/$/, '');
  return base === DEFAULT_SERVER ? LOOPBACK_SERVER : base;
}

function bookingSearch(sender) {
  if (!sender.url || sender.frameId !== 0) return false;
  const url = new URL(sender.url);
  return url.protocol === 'https:' && (url.hostname === 'booking.com' || url.hostname.endsWith('.booking.com')) &&
    url.pathname.startsWith('/searchresults');
}

function startLocalServer() {
  pendingStartup ??= chrome.runtime.sendNativeMessage(NATIVE_HOST, { type: 'start' })
    .catch(error => {
      if (/native messaging host not found/i.test(error.message)) {
        throw new Error('Set up automatic startup once with npm run setup:booking -- EXTENSION_ID, then reload TrueTrip.');
      }
      throw error;
    })
    .then(reply => {
      if (!reply?.ok) throw new Error(reply?.error ?? 'TrueTrip launcher did not respond.');
    })
    .finally(() => { pendingStartup = null; });
  return pendingStartup;
}

async function health(base, sender) {
  const check = timeout => fetch(`${base}/health`, { signal: AbortSignal.timeout(timeout) });
  try {
    return await check(5000);
  } catch (error) {
    if (base !== LOOPBACK_SERVER || !bookingSearch(sender)) throw error;
    await startLocalServer();
    return check(2000);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    let base=DEFAULT_SERVER;
    try {
      base=await serverUrl();
      if (msg.type === 'open-options') { chrome.runtime.openOptionsPage(); sendResponse({ ok: true }); return; }
      if(msg.type==='hotel-html'){
        const {hotel,context}=msg.payload;
        const url=new URL(hotel.url);
        if(url.protocol!=='https:'||!url.hostname.endsWith('.booking.com')||!url.pathname.startsWith('/hotel/'))throw new Error('Unsupported hotel URL');
        url.pathname=url.pathname.replace(/\.[a-z]{2}(?:-[a-z]{2})?\.html$/i,'.html');
        if(msg.payload.variant==='en-gb')url.pathname=url.pathname.replace(/\.html$/i,'.en-gb.html');
        for(const key of ['checkin','checkout'])if(context[key])url.searchParams.set(key,context[key]);
        url.searchParams.set('selected_currency','USD');url.searchParams.set('lang',msg.payload.variant==='en-gb'?'en-gb':'en-us');url.searchParams.set('no_rooms','1');
        const r=await fetch(url.href,{credentials:'include',signal:AbortSignal.timeout(12000)});
        const finalUrl=new URL(r.url);
        const propertyPath=u=>u.pathname.replace(/\.[a-z]{2}(?:-[a-z]{2})?\.html$/i,'.html');
        if(finalUrl.hostname!==url.hostname||propertyPath(finalUrl)!==propertyPath(url))throw new Error('Hotel page redirected to a different property');
        if(!r.ok||['checkin','checkout'].some(k=>finalUrl.searchParams.get(k)!==url.searchParams.get(k)))throw new Error('Hotel page did not preserve stay dates');
        sendResponse({ok:true,data:{html:await r.text(),url:r.url}});return;
      }
      if (msg.type === 'health') {
        const r = await health(base, sender);
        sendResponse({ ok: r.ok, data: await r.json() });
        return;
      }
      if (['enrich-one','notes','reprice','hotel-taxes','hotel-research','page-load','chat'].includes(msg.type)) {
        const timeout=msg.type==='chat'?55000:['notes','reprice'].includes(msg.type)?8000:170000;
        const r = await fetch(`${base}/${msg.type}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg.payload),signal:AbortSignal.timeout(timeout) });
        const data = await r.json();
        sendResponse({ ok: r.ok, data });
        return;
      }
      sendResponse({ ok: false, error: 'unknown message' });
    } catch (e) {
      sendResponse({ ok: false, error: `TrueTrip request failed: ${e.message}. Local server: ${base}` });
    }
  })();
  return true; // keep the channel open for the async response
});
