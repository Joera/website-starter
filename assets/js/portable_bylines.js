// ============================================================================
// portable_bylines.js — show an author's registered .s2s handle in place of the
// Safe address, and a hover card with their bio and curated works.
//
// Drop-in, no dependencies, no build step. It reads the chain directly:
//
//   S2SRegistry.nameOf(address)                  -> handle (empty if none)
//   S2SRegistry.entry(handle)                    -> recordsLocation
//   S2SRecordsModule.getRecord('bio')            -> string
//   S2SRecordsModule.getRecord('works')          -> {"v":1,"works":[...]}
//
// The `works` record as written today carries `genesis`, `publication` (the
// publication *module* address) and `path`. It does not carry a title or a
// publication name, so this script uses `title`, `publicationName`,
// `publicationUrl` and `url` when a record has them and otherwise falls back to
// the path slug and a short address. Supply `publications` (module address or
// publication name -> base URL) to make the publication a link.
//
// Trust note: this is the page's own script, so it can print anything. It is a
// convenience, not a proof. The signature covers the served HTML, not what a
// script later writes into the DOM.
//
// Wiring: just load it. The registry and RPC are constants below; the tag can
// still override them with `data-registry` / `data-rpc`, and a page can set
// `window.S2S_BYLINES` before the tag.
//
//   <script defer src="/assets/js/portable_bylines.js"></script>
//
// The RPC must allow browser CORS. If it does not, point `data-rpc` at a proxy
// that does.
//
// Markup: put `data-s2s-author="0x…"` (preferred) or `data-author-address="0x…"`
// on the element that shows the address. As a fallback for this starter's
// templates, an element with class `author` inside an `[author="0x…"]` ancestor
// is picked up too.
// ============================================================================
(() => {
  'use strict';

  const SCRIPT = document.currentScript;

  const SELECTOR = {
    nameOf: '0xf5c57382',
    entry: '0xc4eee37c',
    getRecord: '0x11dd8845',
  };

  const NAME_SUFFIX = '.s2s';
  const HIDE_DELAY_MS = 180;
  const RPC_TIMEOUT_MS = 8000;
  const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

  // The live S2SRegistry proxy on Base, and the Base dRPC endpoint from
  // `s2s/.env` (`BASE_RPC_URL`). The RPC URL carries an API key; do not serve
  // this file from a public host unless that exposure is intended.
  const DEFAULT_REGISTRY = '0x6850a2ddd3c67865e69876e0ccc23c85f2533c85';
  const DEFAULT_RPC = 'https://lb.drpc.live/base/AouQTyDbwExLrOsOS2mMBR_2kteqUQMR8az6tiKh6MJI';

  // --------------------------------------------------------------------------
  // Config
  // --------------------------------------------------------------------------

  function readConfig() {
    const global = (typeof window !== 'undefined' && window.S2S_BYLINES) || {};
    const attr = (name) => (SCRIPT && SCRIPT.getAttribute('data-' + name)) || '';
    const publications = {};

    if (global.publications && typeof global.publications === 'object') {
      for (const [key, value] of Object.entries(global.publications)) {
        if (typeof value === 'string' && value) publications[key.toLowerCase()] = value;
      }
    }

    const config = {
      registry: String(global.registry || attr('registry') || DEFAULT_REGISTRY).trim(),
      rpc: String(global.rpc || attr('rpc') || DEFAULT_RPC).trim(),
      suffix: String(global.suffix || attr('suffix') || NAME_SUFFIX).trim(),
      selector: String(
        global.selector || attr('selector') || '[data-s2s-author],[data-author-address],.author',
      ),
      publications,
      timeoutMs: Number(global.timeoutMs) || RPC_TIMEOUT_MS,
    };

    if (config.suffix && config.suffix[0] !== '.') config.suffix = '.' + config.suffix;
    return config;
  }

  const CONFIG = readConfig();

  // --------------------------------------------------------------------------
  // Small helpers
  // --------------------------------------------------------------------------

  function isAddress(value) {
    return typeof value === 'string' && ADDRESS_RE.test(value.trim());
  }

  function isZeroAddress(value) {
    return typeof value === 'string' && /^0x0{40}$/i.test(value);
  }

  function shortAddress(address) {
    if (!isAddress(address)) return address || '';
    const value = address.toLowerCase();
    return value.slice(0, 6) + '\u2026' + value.slice(-4);
  }

  function element(tag, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    return node;
  }

  function safeUrl(value) {
    if (typeof value !== 'string' || !value) return null;
    try {
      const url = new URL(value, window.location.href);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
      return url.href;
    } catch (err) {
      return null;
    }
  }

  function joinUrl(base, path) {
    if (typeof base !== 'string' || !base) return null;
    if (typeof path !== 'string' || !path) return null;
    return base.replace(/\/+$/, '') + (path[0] === '/' ? path : '/' + path);
  }

  function hostOf(value) {
    try {
      return new URL(value).host;
    } catch (err) {
      return '';
    }
  }

  // --------------------------------------------------------------------------
  // ABI: encode the three calls, decode the answers. No library.
  // --------------------------------------------------------------------------

  function bytesToHex(bytes) {
    let out = '';
    for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
    return out;
  }

  function hexToBytes(hex) {
    const length = hex.length / 2;
    const bytes = new Uint8Array(length);
    for (let i = 0; i < length; i += 1) {
      bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  }

  function padRight(hex) {
    const remainder = hex.length % 64;
    return remainder === 0 ? hex : hex + '0'.repeat(64 - remainder);
  }

  function word(value) {
    return BigInt(value).toString(16).padStart(64, '0');
  }

  function encodeAddress(address) {
    return address.toLowerCase().replace(/^0x/, '').padStart(64, '0');
  }

  // A single dynamic string argument: head offset 0x20, then length, then bytes.
  function encodeString(value) {
    const bytes = new TextEncoder().encode(String(value));
    return word(32) + word(bytes.length) + padRight(bytesToHex(bytes));
  }

  function bodyOffset(data) {
    return data.startsWith('0x') ? 2 : 0;
  }

  function readWord(data, index) {
    const start = bodyOffset(data) + index * 64;
    return data.slice(start, start + 64);
  }

  function decodeStringAt(data, byteOffset) {
    const index = byteOffset / 32;
    const length = Number(BigInt('0x' + readWord(data, index)));
    const start = bodyOffset(data) + (index + 1) * 64;
    return new TextDecoder().decode(hexToBytes(data.slice(start, start + length * 2)));
  }

  function decodeString(data) {
    if (!data || data === '0x') return '';
    return decodeStringAt(data, Number(BigInt('0x' + readWord(data, 0))));
  }

  function readWordAt(data, byteOffset) {
    const start = bodyOffset(data) + byteOffset * 2;
    return data.slice(start, start + 64);
  }

  function decodeEntry(data) {
    if (!data || data === '0x') return null;

    // A function returning one dynamic tuple emits an offset to that tuple
    // first. Use it when it is plausible, otherwise read the tuple inline.
    const total = (data.length - bodyOffset(data)) / 2;
    const first = Number(BigInt('0x' + readWord(data, 0)));
    const base = first >= 32 && first % 32 === 0 && first + 32 * 5 <= total ? first : 0;
    const at = (index) => readWordAt(data, base + index * 32);

    const handleOffset = Number(BigInt('0x' + at(1)));
    return {
      safe: '0x' + at(0).slice(24),
      handle: handleOffset ? decodeStringAt(data, base + handleOffset) : '',
      version: Number(BigInt('0x' + at(2))),
      registeredAt: Number(BigInt('0x' + at(3))),
      recordsLocation: '0x' + at(4).slice(24),
    };
  }

  // --------------------------------------------------------------------------
  // RPC
  // --------------------------------------------------------------------------

  let rpcId = 0;

  async function ethCall(to, data) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CONFIG.timeoutMs);
    try {
      const response = await fetch(CONFIG.rpc, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: (rpcId += 1),
          method: 'eth_call',
          params: [{ to, data }, 'latest'],
        }),
        signal: controller.signal,
        credentials: 'omit',
        mode: 'cors',
      });
      if (!response.ok) throw new Error('RPC ' + response.status);
      const body = await response.json();
      if (body.error) throw new Error(body.error.message || 'RPC error');
      if (typeof body.result !== 'string') throw new Error('RPC returned no result');
      return body.result;
    } finally {
      clearTimeout(timer);
    }
  }

  // --------------------------------------------------------------------------
  // Reads, cached for the life of the page
  // --------------------------------------------------------------------------

  const names = new Map(); // address -> Promise<string>
  const profiles = new Map(); // address -> Promise<profile>

  function loadName(address) {
    if (!names.has(address)) {
      const call =
        SELECTOR.nameOf +
        encodeAddress(address);
      names.set(
        address,
        ethCall(CONFIG.registry, call)
          .then(decodeString)
          .then((handle) => String(handle || '').toLowerCase())
          .catch((err) => {
            names.delete(address);
            throw err;
          }),
      );
    }
    return names.get(address);
  }

  function loadProfile(address) {
    if (!profiles.has(address)) {
      profiles.set(
        address,
        (async () => {
          let name;
          try {
            name = await loadName(address);
          } catch (err) {
            profiles.delete(address);
            return { address, handle: '', bio: '', works: [], unavailable: true };
          }
          if (!name) return { address, handle: '', bio: '', works: [], unavailable: false };

          let entry;
          try {
            entry = decodeEntry(
              await ethCall(CONFIG.registry, SELECTOR.entry + encodeString(name)),
            );
          } catch (err) {
            profiles.delete(address);
            return { address, handle: name, bio: '', works: [], unavailable: true };
          }

          const handle = (entry && entry.handle) || name;
          const records =
            entry && entry.recordsLocation && !isZeroAddress(entry.recordsLocation)
              ? entry.recordsLocation
              : '';

          if (!records) return { address, handle, bio: '', works: [], unavailable: false };

          const [bio, works] = await Promise.all([
            ethCall(records, SELECTOR.getRecord + encodeString('bio'))
              .then(decodeString)
              .catch(() => ''),
            ethCall(records, SELECTOR.getRecord + encodeString('works'))
              .then(decodeString)
              .catch(() => ''),
          ]);

          return {
            address,
            handle,
            bio: String(bio || ''),
            works: parseWorks(works),
            unavailable: false,
          };
        })(),
      );
    }
    return profiles.get(address);
  }

  function parseWorks(raw) {
    if (!raw) return [];
    let doc;
    try {
      doc = JSON.parse(raw);
    } catch (err) {
      return [];
    }
    if (!doc || doc.v !== 1 || !Array.isArray(doc.works)) return [];

    const string = (value) => (typeof value === 'string' ? value : '');
    return doc.works
      .filter((row) => row && typeof row === 'object')
      .map((row) => ({
        genesis: string(row.genesis),
        publication: string(row.publication),
        path: string(row.path),
        title: string(row.title),
        publicationName: string(row.publicationName),
        publicationUrl: string(row.publicationUrl),
        url: string(row.url),
      }));
  }

  // --------------------------------------------------------------------------
  // Rendering the byline text
  // --------------------------------------------------------------------------

  function resolveAddress(el) {
    const own =
      el.getAttribute('data-s2s-author') || el.getAttribute('data-author-address') || '';
    if (isAddress(own)) return own.trim().toLowerCase();

    const holder = el.closest('[author]');
    const fromHolder = holder ? holder.getAttribute('author') : '';
    if (isAddress(fromHolder)) return fromHolder.trim().toLowerCase();

    const text = (el.textContent || '').trim();
    if (isAddress(text)) return text.toLowerCase();
    return '';
  }

  function setBylineText(el, address, text) {
    let replaced = false;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const value = node.nodeValue || '';
      if (value.toLowerCase().includes(address)) {
        node.nodeValue = value.replace(new RegExp(address, 'gi'), text);
        replaced = true;
      }
    }
    if (replaced) return;

    if (el.children.length === 0) {
      el.textContent = text;
      return;
    }
    if (!(el.textContent || '').trim()) el.textContent = text;
  }

  function applyName(state) {
    loadName(state.address)
      .then((handle) => {
        state.handle = handle;
        const text = handle ? handle + CONFIG.suffix : shortAddress(state.address);
        setBylineText(state.el, state.address, text);
      })
      .catch(() => {
        setBylineText(state.el, state.address, shortAddress(state.address));
      });
  }

  // --------------------------------------------------------------------------
  // The hover card
  // --------------------------------------------------------------------------

  let card = null;
  let current = null;
  let hideTimer = 0;
  let frame = 0;

  function ensureCard() {
    if (card) return card;

    card = element('div', 's2s-byline-card');
    card.id = 's2s-byline-card';
    card.setAttribute('role', 'tooltip');
    card.hidden = true;
    card.addEventListener('mouseenter', cancelHide);
    card.addEventListener('mouseleave', scheduleHide);
    card.addEventListener('focusin', cancelHide);
    card.addEventListener('focusout', scheduleHide);
    document.body.appendChild(card);
    return card;
  }

  function titleFromPath(path) {
    const slug = String(path || '')
      .split('/')
      .filter(Boolean)
      .pop();
    if (!slug) return '';
    let decoded = slug;
    try {
      decoded = decodeURIComponent(slug);
    } catch (err) {
      // A malformed escape is shown as written, not as an exception.
    }
    return decoded
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (character) => character.toUpperCase());
  }

  function publicationBase(work) {
    if (work.publicationUrl) return work.publicationUrl;
    if (/^https?:\/\//i.test(work.publication)) return work.publication;
    const byAddress = CONFIG.publications[work.publication.toLowerCase()];
    if (byAddress) return byAddress;
    const byName = CONFIG.publications[work.publicationName.toLowerCase()];
    if (byName) return byName;
    return '';
  }

  function workHref(work) {
    if (work.url) {
      const direct = safeUrl(work.url);
      if (direct) return direct;
    }
    const joined = joinUrl(publicationBase(work), work.path);
    return joined ? safeUrl(joined) : null;
  }

  function publicationLabel(work, href) {
    if (work.publicationName) return work.publicationName;
    const host = href ? hostOf(href) : '';
    if (host) return host;
    if (isAddress(work.publication)) return shortAddress(work.publication);
    return work.publication || 'Unknown publication';
  }

  function renderWorks(container, works) {
    if (!works.length) return;

    const label = element('div', 's2s-byline-label');
    label.textContent = 'Works';
    container.appendChild(label);

    const list = element('ul', 's2s-byline-works');
    for (const work of works) {
      const item = element('li');
      const href = workHref(work);

      const title = element('span', 's2s-byline-work-title');
      title.textContent = work.title || titleFromPath(work.path) || 'Untitled';
      item.appendChild(title);

      const publication = element(href ? 'a' : 'span', 's2s-byline-work-pub');
      publication.textContent = publicationLabel(work, href);
      if (href) {
        publication.href = href;
        publication.target = '_blank';
        publication.rel = 'noopener noreferrer';
      }
      item.appendChild(publication);

      list.appendChild(item);
    }
    container.appendChild(list);
  }

  function renderCard(state) {
    const node = ensureCard();
    node.textContent = '';
    node.hidden = false;

    const handle = (state.profile && state.profile.handle) || state.handle || '';
    const head = element('div', 's2s-byline-head');

    const name = element('div', 's2s-byline-handle');
    name.textContent = handle ? handle + CONFIG.suffix : shortAddress(state.address);
    head.appendChild(name);

    const address = element('div', 's2s-byline-address');
    address.textContent = state.address;
    head.appendChild(address);

    node.appendChild(head);

    const profile = state.profile;
    if (!profile || state.loading) {
      const loading = element('div', 's2s-byline-note');
      loading.textContent = 'Loading\u2026';
      node.appendChild(loading);
      return;
    }

    if (profile.unavailable) {
      const note = element('div', 's2s-byline-note');
      note.textContent = 'Could not read this profile.';
      node.appendChild(note);
      return;
    }

    if (profile.bio) {
      const bio = element('p', 's2s-byline-bio');
      bio.textContent = profile.bio;
      node.appendChild(bio);
    }

    renderWorks(node, profile.works);

    if (!profile.bio && !profile.works.length) {
      const note = element('div', 's2s-byline-note');
      note.textContent = 'No profile records yet.';
      node.appendChild(note);
    }
  }

  function place(el) {
    if (!card || card.hidden) return;
    const box = el.getBoundingClientRect();
    const gap = 8;
    const viewportWidth = document.documentElement.clientWidth;
    const viewportHeight = document.documentElement.clientHeight;
    const width = card.offsetWidth;
    const height = card.offsetHeight;

    let left = box.right + gap;
    let top = box.bottom + gap;
    if (left + width > viewportWidth - gap) left = Math.max(gap, box.left - width - gap);
    if (top + height > viewportHeight - gap) top = Math.max(gap, box.top - height - gap);

    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
  }

  function cancelHide() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = 0;
    }
  }

  function scheduleHide() {
    cancelHide();
    hideTimer = setTimeout(() => {
      hideTimer = 0;
      if (card) card.hidden = true;
      current = null;
    }, HIDE_DELAY_MS);
  }

  function show(state) {
    cancelHide();
    current = state;
    renderCard(state);
    place(state.el);

    if ((state.profile && !state.profile.unavailable) || state.loading) return;
    state.loading = true;
    loadProfile(state.address).then((profile) => {
      state.loading = false;
      state.profile = profile;
      if (profile.handle && profile.handle !== state.handle) {
        state.handle = profile.handle;
        setBylineText(state.el, state.address, profile.handle + CONFIG.suffix);
      }
      if (current !== state) return;
      renderCard(state);
      place(state.el);
    });
  }

  function onViewport() {
    if (!current || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (current) place(current.el);
    });
  }

  // --------------------------------------------------------------------------
  // Binding
  // --------------------------------------------------------------------------

  function bind(el) {
    if (!el || el.dataset.s2sBylineBound === '1') return;
    if (el.closest('.s2s-byline-card')) return;

    const address = resolveAddress(el);
    if (!address) return;

    el.dataset.s2sBylineBound = '1';
    el.setAttribute('data-author-address', address);
    el.classList.add('s2s-byline');

    const state = { el, address, handle: '', profile: null, loading: false };
    const link = el.closest('a');
    if (link) {
      // The starter wraps the author line in the post link. Do not add a second
      // tab stop inside it; the link's focus shows the card instead.
      link.addEventListener('focus', () => show(state));
      link.addEventListener('blur', scheduleHide);
    } else if (
      !el.hasAttribute('tabindex') &&
      !/^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName)
    ) {
      el.setAttribute('tabindex', '0');
    }

    el.addEventListener('mouseenter', () => show(state));
    el.addEventListener('mouseleave', scheduleHide);
    el.addEventListener('focusin', () => show(state));
    el.addEventListener('focusout', scheduleHide);

    applyName(state);
  }

  function scan(root) {
    const scope = root && root.querySelectorAll ? root : document;
    if (scope.matches && scope.matches(CONFIG.selector)) bind(scope);
    scope.querySelectorAll(CONFIG.selector).forEach((el) => bind(el));
  }

  // --------------------------------------------------------------------------
  // Styles, once
  // --------------------------------------------------------------------------

  function injectStyles() {
    if (document.getElementById('s2s-byline-styles')) return;
    const style = document.createElement('style');
    style.id = 's2s-byline-styles';
    style.textContent = `
      .s2s-byline { cursor: help; }
      .s2s-byline-card {
        position: fixed;
        z-index: 2147483000;
        box-sizing: border-box;
        max-width: 22rem;
        max-height: 70vh;
        overflow: auto;
        padding: .85rem .95rem;
        background: var(--s2s-byline-bg, #fff);
        color: var(--s2s-byline-fg, #191b1c);
        border: 1px solid var(--s2s-byline-border, rgba(0, 0, 0, .12));
        border-radius: .6rem;
        box-shadow: 0 12px 32px rgba(0, 0, 0, .18);
        font: 400 .82rem/1.45 var(--s2s-byline-font, system-ui, -apple-system, "Segoe UI", sans-serif);
        text-align: left;
        pointer-events: auto;
      }
      .s2s-byline-card[hidden] { display: none !important; }
      .s2s-byline-handle {
        font-weight: 700;
        font-size: .95rem;
        line-height: 1.2;
        overflow-wrap: anywhere;
      }
      .s2s-byline-address {
        margin-top: .12rem;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: .68rem;
        opacity: .62;
        overflow-wrap: anywhere;
      }
      .s2s-byline-bio {
        margin: .55rem 0 0;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .s2s-byline-note {
        margin-top: .55rem;
        font-size: .76rem;
        opacity: .62;
      }
      .s2s-byline-label {
        margin-top: .7rem;
        font-size: .66rem;
        letter-spacing: .08em;
        text-transform: uppercase;
        opacity: .55;
      }
      .s2s-byline-works {
        list-style: none;
        margin: .25rem 0 0;
        padding: 0;
      }
      .s2s-byline-works li {
        padding: .32rem 0;
        border-top: 1px solid var(--s2s-byline-rule, rgba(0, 0, 0, .08));
      }
      .s2s-byline-works li:first-child { border-top: 0; }
      .s2s-byline-work-title {
        display: block;
        font-weight: 600;
        overflow-wrap: anywhere;
      }
      .s2s-byline-work-pub {
        display: block;
        margin-top: .05rem;
        font-size: .72rem;
        opacity: .65;
        color: inherit;
        text-decoration: none;
        overflow-wrap: anywhere;
      }
      a.s2s-byline-work-pub {
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      a.s2s-byline-work-pub:hover { opacity: .9; }
      @media (prefers-color-scheme: dark) {
        .s2s-byline-card {
          background: var(--s2s-byline-bg, #191b1c);
          color: var(--s2s-byline-fg, #edeff0);
          border-color: var(--s2s-byline-border, rgba(255, 255, 255, .16));
          box-shadow: 0 12px 32px rgba(0, 0, 0, .5);
        }
        .s2s-byline-works li { border-top-color: var(--s2s-byline-rule, rgba(255, 255, 255, .1)); }
      }
    `;
    document.head.appendChild(style);
  }

  // --------------------------------------------------------------------------
  // Boot
  // --------------------------------------------------------------------------

  function init() {
    if (!isAddress(CONFIG.registry)) {
      console.warn(
        '[s2s bylines] no registry address: set data-registry on the script tag or window.S2S_BYLINES.registry',
      );
      return;
    }
    if (!document.body) return;

    injectStyles();
    ensureCard();
    scan(document);

    window.addEventListener('scroll', onViewport, true);
    window.addEventListener('resize', onViewport);
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') scheduleHide();
    });

    let scanTimer = 0;
    const observer = new MutationObserver((mutations) => {
      const outsideCard = mutations.some((mutation) => {
        const target = mutation.target;
        return !(
          target &&
          target.nodeType === 1 &&
          target.closest &&
          target.closest('.s2s-byline-card')
        );
      });
      if (!outsideCard) return;
      clearTimeout(scanTimer);
      scanTimer = setTimeout(() => scan(document), 100);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
