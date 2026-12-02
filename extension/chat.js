// TrueTrip chat panel. The server returns { answer, hotels, notes }: a short answer, then one card per
// recommended hotel whose figures were written by the server from the same data as the page cards.
(() => {
  const suggestions = [
    'Which hotel should I book?',
    'Cheapest with free cancellation?',
    'Shortest commute under $350?',
  ];
  const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  globalThis.TrueTripChat = function mountChat({ snapshot, request, focus = () => {}, priceRest = null }) {
    const root = document.createElement('aside');
    root.className = 'tt-chat';
    root.innerHTML = `
      <section class="tt-chat-panel" id="tt-chat-panel" aria-labelledby="tt-chat-title" hidden>
        <header class="tt-chat-header">
          <h2 id="tt-chat-title">TrueTrip chat</h2>
          <button type="button" class="tt-chat-close" aria-label="Close TrueTrip chat">×</button>
        </header>
        <div class="tt-chat-log" role="log" aria-label="Conversation" aria-live="polite">
          <div class="tt-chat-intro">Ask which hotel to book. I compare what each one really costs, how long it takes to reach your places, and its ratings.</div>
        </div>
        <div class="tt-chat-suggestions"></div>
        <form class="tt-chat-form">
          <input type="text" maxlength="1000" aria-label="Ask about these hotels" placeholder="Budget, must-haves, where you need to be…" required>
          <button type="submit">Send</button>
        </form>
      </section>
      <button type="button" class="tt-chat-launcher" aria-label="Open TrueTrip chat" aria-expanded="false" aria-controls="tt-chat-panel">
        <svg viewBox="0 0 24 24" width="25" height="25" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true">
          <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H5l1.3-3.4A7.5 7.5 0 1 1 20 11.5Z"/><path stroke-linecap="round" d="M9 10.5h7m-7 3h5"/>
        </svg>
      </button>`;
    document.body.append(root);
    const panel = root.querySelector('.tt-chat-panel');
    const launcher = root.querySelector('.tt-chat-launcher');
    const close = root.querySelector('.tt-chat-close');
    const log = root.querySelector('.tt-chat-log');
    const intro = root.querySelector('.tt-chat-intro');
    const prompts = root.querySelector('.tt-chat-suggestions');
    const form = root.querySelector('form');
    const input = form.querySelector('input');
    const send = form.querySelector('button');
    const turns = [];            // { question, answer, shown, before } for follow-ups
    const hotelRefs = new Map(); // hotel identity -> stable ref (H1, H2, …) for this search
    let previous = null;         // the server's reading of the last question
    let generation = 0;
    let busy = false;
    let searchKey;

    function toggle(open) {
      panel.hidden = !open;
      launcher.setAttribute('aria-expanded', String(open));
      launcher.setAttribute('aria-label', open ? 'Close TrueTrip chat' : 'Open TrueTrip chat');
      if (open) { log.scrollTop = log.scrollHeight; input.focus(); }
      else launcher.focus();
    }
    function setBusy(value) {
      busy = value;
      send.disabled = value;
      for (const button of root.querySelectorAll('.tt-chat-suggestions button, .tt-chat-action')) button.disabled = value;
    }
    function reset() {
      generation++;
      searchKey = undefined;
      turns.length = 0;
      previous = null;
      hotelRefs.clear();
      log.replaceChildren(intro);
      input.value = '';
      prompts.hidden = false;
      setBusy(false);
    }
    function message(kind, text) {
      const node = document.createElement('div');
      node.className = `tt-chat-message tt-chat-${kind}`;
      if (text) node.textContent = text;
      log.append(node);
      log.scrollTop = log.scrollHeight;
      return node;
    }
    function showOnPage(label, key, className) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = className;
      button.textContent = label;
      button.title = 'Show this hotel on the page';
      button.addEventListener('click', () => focus(key));
      return button;
    }
    function renderReply(node, reply, hotels, question) {
      const keyOf = new Map(hotels.map(hotel => [hotel.ref, hotel.key]));
      // Hotel names inside the answer jump to that hotel's card on the page.
      const answer = document.createElement('div');
      answer.className = 'tt-chat-answer';
      const names = hotels.filter(hotel => hotel.name.length > 3).sort((a, b) => b.name.length - a.name.length);
      const pattern = names.length ? new RegExp(names.map(hotel => escapeRegExp(hotel.name)).join('|'), 'g') : null;
      let offset = 0;
      for (const match of pattern ? reply.answer.matchAll(pattern) : []) {
        answer.append(reply.answer.slice(offset, match.index));
        answer.append(showOnPage(match[0], names.find(hotel => hotel.name === match[0]).key, 'tt-chat-link'));
        offset = match.index + match[0].length;
      }
      answer.append(reply.answer.slice(offset));
      node.append(answer);

      for (const hotel of reply.hotels ?? []) {
        const card = document.createElement('div');
        card.className = 'tt-chat-hotel';
        const head = document.createElement('div');
        head.className = 'tt-chat-hotel-head';
        head.append(showOnPage(hotel.name, keyOf.get(hotel.ref), 'tt-chat-hotel-name'));
        if (hotel.score != null) {
          const score = document.createElement('span');
          score.className = 'tt-chat-score';
          score.textContent = hotel.score;
          score.title = 'Booking.com guest score';
          head.append(score);
        }
        card.append(head);
        for (const line of hotel.lines ?? []) {
          const row = document.createElement('div');
          row.className = 'tt-chat-hotel-line';
          row.textContent = line;
          card.append(row);
        }
        if (hotel.tags?.length) {
          const tags = document.createElement('div');
          tags.className = 'tt-chat-hotel-tags';
          tags.textContent = hotel.tags.join(' · ');
          card.append(tags);
        }
        for (const text of hotel.notes ?? []) {
          const note = document.createElement('div');
          note.className = 'tt-chat-hotel-note';
          note.textContent = text;
          card.append(note);
        }
        node.append(card);
      }
      for (const text of reply.notes ?? []) {
        const note = document.createElement('div');
        note.className = 'tt-chat-note';
        note.textContent = text;
        node.append(note);
      }
      if (priceRest && reply.unpriced > 0) {
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'tt-chat-action';
        action.textContent = `Price the other ${reply.unpriced} and ask again`;
        action.title = 'Looks up taxes, parking and travel time for the remaining hotels (uses paid lookups), then repeats your question.';
        action.addEventListener('click', async () => {
          if (busy) return;
          const ticket = generation;
          action.remove();
          setBusy(true);
          const waiting = message('pending', `Pricing ${reply.unpriced} more hotels…`);
          try { await priceRest(); } finally { waiting.remove(); if (ticket === generation) setBusy(false); }
          if (ticket === generation) void ask(question, { repeat: true });
        });
        node.append(action);
      }
    }
    async function ask(question, { repeat = false } = {}) {
      if (!question || busy) return;
      let current;
      try { current = snapshot(); }
      catch { message('error', 'Could not read the search results. Try again or refresh the page.'); return; }
      const { key, ...page } = current;
      if (searchKey !== undefined && searchKey !== key) reset();
      searchKey = key;
      if (!page.hotels.length) {
        message('error', 'No hotel cards are available on this page yet.');
        return;
      }
      for (const hotel of page.hotels) {
        if (!hotelRefs.has(hotel.key)) hotelRefs.set(hotel.key, `H${hotelRefs.size + 1}`);
        hotel.ref = hotelRefs.get(hotel.key);
      }
      // Repeating a question (after pricing more hotels) replaces its earlier answer and keeps its context.
      const replaced = repeat ? turns.at(-1) : null;
      const before = replaced ? replaced.before : previous;
      const earlier = (replaced ? turns.slice(0, -1) : turns).slice(-3).map(({ question, answer, shown }) => ({ question, answer, shown }));
      const ticket = generation;
      const user = repeat ? null : message('user', question);
      const loading = message('pending', 'Comparing hotels…');
      prompts.hidden = true;
      if (!repeat) input.value = '';
      setBusy(true);
      try {
        const result = await request({ ...page, question, history: earlier, previous: before });
        if (ticket !== generation) return;
        const reply = result.data;
        if (!result.ok || typeof reply?.answer !== 'string') throw new Error(reply?.error ?? result.error ?? 'Could not get an answer. Try again.');
        if (replaced) turns.pop();
        turns.push({ question, answer: reply.answer, shown: (reply.hotels ?? []).map(hotel => hotel.ref), before });
        if (turns.length > 6) turns.shift();
        previous = reply.request ?? null;
        renderReply(message('assistant'), reply, page.hotels, question);
        log.scrollTop = log.scrollHeight;
      } catch (error) {
        if (ticket !== generation) return;
        user?.remove();
        if (!repeat && !input.value) input.value = question;
        prompts.hidden = turns.length > 0;
        message('error', error.message);
      } finally {
        if (ticket === generation) {
          loading.remove();
          setBusy(false);
        }
      }
    }
    for (const question of suggestions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = question;
      button.addEventListener('click', () => void ask(question));
      prompts.append(button);
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      void ask(input.value.trim());
    });
    launcher.addEventListener('click', () => toggle(panel.hidden));
    close.addEventListener('click', () => toggle(false));
    root.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !panel.hidden) toggle(false);
    });
    return { reset };
  };
})();
