// ============================================================================
// portable_bylines.js — show an author's registered .s2s handle in place of the
// Safe address, and a click card with their bio and curated works.
//
// Drop-in, no dependencies, no build step. It reads the chain directly:
//
//   S2SRegistry.nameOf(address)                  -> handle (empty if none)
//   S2SRegistry.entry(handle)                    -> recordsLocation
//   S2SRecordsModule.getRecord('bio')            -> string
//   S2SRecordsModule.getRecord('works')          -> {"v":1,"works":[...]}
//
// The `works` record carries `genesis`, `publication` (the publication *module*
// address), `path` and `title`; `publicationName` is only an override key. The
// card shows the title only, linked to one base plus the work path. The base
// comes from the publication's on-chain config record: the module's
// `FACTORY()`, the factory's `provenance(module)` and
// `moduleOf(safe, records kind)` give the records module,
// `getRecord('config')` gives a CID, and the JSON at that CID over the stack's
// path gateway carries an alias or a name. The CID's `aliases` first entry wins
// when present, otherwise its `name`. A `.eth` name is served from
// `<name>.link`, any other name from `https://<name>`. The `publications` map in
// `window.S2S_BYLINES` is now only an override, keyed by module address or
// publication name, and an http(s) URL in `publication` is still accepted. An
// override without a scheme is read as `https://`, except a page-relative one,
// which stays relative to the page. When nothing resolves, the title is not a
// link.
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
    factory: '0x2dd31000',
    provenance: '0xcfb26428',
    moduleOf: '0x4038f6b3',
  };

  // keccak256('s2s.module.records'), the records module kind.
  const RECORDS_KIND =
    '0x32af023b4fa285854135acd8d8f76ae902589e07e53598d9ded061f3398448bf';

  const NAME_SUFFIX = '.s2s';
  const RPC_TIMEOUT_MS = 8000;
  const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

  // The live S2SRegistry proxy on Base, and the Base dRPC endpoint from
  // `s2s/.env` (`BASE_RPC_URL`). The RPC URL carries an API key; do not serve
  // this file from a public host unless that exposure is intended.
  const DEFAULT_REGISTRY = '0x6850a2ddd3c67865e69876e0ccc23c85f2533c85';
  const DEFAULT_RPC = 'https://lb.drpc.live/base/AouQTyDbwExLrOsOS2mMBR_2kteqUQMR8az6tiKh6MJI';

  // The stack's path gateway for publication config JSON, and the one fallback.
  const CONFIG_GATEWAY = 'https://ipfs.transport-union.dev/ipfs/';
  const CONFIG_GATEWAY_FALLBACK = 'https://ipfs.io/ipfs/';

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

  // The byline mark: a small line-drawn animal, filled with the byline color.
  const BYLINE_ICON_PATHS = [
    'm24.785 55.32c0.25391 0.58984 0.55078 1.5625 1.0352 1.9922 2.3672 1.9844 4.918 2.7695 7.832 1.4297-1.9688-1.1562-3.7773-2.5703-5.4727-4.0977-0.80469-0.72656-1.6094-1.4766-2.2969-2.3125-0.625-0.76562-1.1602-2.0039-2.0078-2.5391-0.27344 1.1875-0.10156 2.4375 0.21875 3.5977 0.18359 0.65625 0.42188 1.3008 0.69141 1.9297z',
    'm26.027 57.484c-0.082032-0.070313-0.15234-0.12891-0.18359-0.15625-0.011719-0.007813-0.027344-0.023437-0.023438-0.019531 0.36719 0.30859 0.48047 0.40234 0.46875 0.39453 0.67188 0.5625 0.085938 0.074219-0.26172-0.21875z',
    'm17.719 60.078c-0.011719 0-0.03125-0.007813-0.039062-0.019531h-0.011719c-0.050781-0.03125-0.10156-0.050782-0.14062-0.070313-0.89844-0.48828-1.8281-1.3789-2.8281-1.5273 0.57812 3.1719 4.5 6.2891 7.7578 8.1719-0.87891-1.7109-1.5781-3.5391-2.0781-5.4922-1.0273-0.35156-1.9492-0.71875-2.6602-1.0625z',
    'm81.719 57.309c-0.12891-0.1875-0.21094-0.30078-0.21094-0.30078-0.007812-0.007812-0.015624-0.027343-0.027343-0.039062-0.078125-0.12109-0.13281-0.17969-0.14844-0.21094-0.87109-1.1992-1.8008-2.3398-2.7305-3.4805-0.23828-0.28906-0.48047-0.57812-0.71875-0.87891-0.089843-0.10938-0.1875-0.23047-0.28906-0.33984-3.9297-4.7305-8.4922-9.3516-10.82-15.148-1.1406-2.8086-1.4375-5.8789 0.17969-8.5703 1.4609-2.4414 4.3516-4.1289 7.1016-2.6094-0.007813 6.0703 3 4.8906 5.1914 7.4922 0.82031-0.80859 1.5508-1.6797 2.2812-2.5703 0.51953 0.30859 1.0391 0.64062 1.5898 0.91016 0.32812-1.2891 0.78906-2.4219 0.73047-3.7812-0.050781-1.3984-0.5-2.7812-1.2891-3.9414-1.5781-2.3711-4.1602-3.2383-6.8008-3.8984-2.7812-0.69141-5.3086-0.62109-7.9492 0.51172-2.3711 1.0078-4.4219 2.6992-5.7578 4.9102-3.0898 5.0859-2.1094 11.465 0.69922 16.426 3.0898 5.4492 7.3594 10.199 11.129 15.172 1.6992 2.2422 3.5625 4.7109 4.3008 7.4688 0.25 0.92187 0.39062 2.0781-0.19922 2.9102-0.82812 1.1719-2.4922 0.71094-3.6016 0.28906-5.5078-2.0781-9.7188-6.6719-14.828-9.5-5.3008-2.9375-11.461-4.668-17.32-2.3086-2.6484 1.0703-4.9219 2.8008-7.4688 4.0586-2.6484 1.3203-5.3594 1.4688-7.9688-0.050781-2.5-1.4609-4.9414-3.8516-5.9102-6.6289 0 7.1211 2.4297 14.078 7.6719 19.031 5.1211 4.8398 12.41 7.6484 19.379 8.1602 4.7852 0.28906 9.5664 0.16797 14.336-0.39062 4.8203-0.55859 9.8008-1.3984 14.34-3.1719 3.5508-1.3906 7.0703-3.7305 8.2578-7.5312 1.3516-4.2578-0.73828-8.5391-3.1484-11.988zm-1.8398-30.551c0.007813-0.03125 0.019532-0.058593 0.039063-0.089843 0.007812-0.03125 0.019531-0.058594 0.039062-0.078125v-0.007813c0.023438-0.023437 0.042969-0.042969 0.050781-0.0625v-0.011719l0.023438-0.007812h0.007812c0.69922-0.30859 1.5391 0.80859 1.3008 1.4805-0.007813 0.050781-0.03125 0.10156-0.058594 0.14062l-0.011719 0.007812c-0.039062 0.12109-0.11719 0.17188-0.23828 0.17188-0.10156 0-0.21875-0.039062-0.33984-0.10938-0.011718 0-0.011718-0.007812-0.019531-0.007812-0.24219-0.14062-0.49219-0.39062-0.64844-0.67188-0.015626-0.011719-0.015626-0.019531-0.015626-0.03125-0.019531-0.019531-0.03125-0.03125-0.03125-0.050781-0.089843-0.17188-0.14062-0.35156-0.12109-0.51172 0.003906-0.058594 0.003906-0.10938 0.023437-0.16016z',
    'm81.867 32.582c-0.50781 0.625-1.0742 1.1992-1.6445 1.7656 0.31641 0.52734 2.375 4.0508 3.0938 3.5273 1.4844-1.0781-0.28125-3.4336-0.28125-4.6992-0.39453-0.17578-0.79297-0.37109-1.168-0.59375z'
  ];

  function makeBylineIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 's2s-byline-icon');
    svg.setAttribute('viewBox', '13 18 73 64');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    for (const d of BYLINE_ICON_PATHS) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    return svg;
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

  // The last 20 bytes of a 32-byte word.
  function wordToAddress(value) {
    if (typeof value !== 'string') return '';
    const hex = value.replace(/^0x/, '');
    if (hex.length < 40) return '';
    return '0x' + hex.slice(-40).toLowerCase();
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

  async function fetchJson(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CONFIG.timeoutMs);
    try {
      const response = await fetch(url, {
        signal: controller.signal,
        credentials: 'omit',
        mode: 'cors',
      });
      if (!response.ok) throw new Error('IPFS ' + response.status);
      return await response.json();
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

    const icon = el.querySelector(':scope > .s2s-byline-icon');
    if (icon) {
      if (!(el.textContent || '').trim()) {
        el.insertBefore(document.createTextNode(text), icon);
      }
      return;
    }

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
  // The card
  // --------------------------------------------------------------------------

  let card = null;
  let current = null;
  let frame = 0;

  function ensureCard() {
    if (card) return card;

    card = element('div', 's2s-byline-card');
    card.id = 's2s-byline-card';
    card.setAttribute('role', 'tooltip');
    card.hidden = true;
    document.body.appendChild(card);
    return card;
  }

  let copyTimer = 0;

  function makeCopyIcon(kind) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const ICON_CLASS = {
      check: 's2s-byline-copy-check',
      fail: 's2s-byline-copy-fail',
    };
    svg.setAttribute('class', ICON_CLASS[kind] || 's2s-byline-copy-icon');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');

    const add = (tag, attrs) => {
      const node = document.createElementNS(ns, tag);
      for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
      svg.appendChild(node);
    };

    if (kind === 'check') {
      add('polyline', { points: '20 6 9 17 4 12' });
    } else if (kind === 'fail') {
      add('path', { d: 'M18 6 6 18' });
      add('path', { d: 'm6 6 12 12' });
    } else {
      add('rect', { x: '8', y: '2', width: '8', height: '4', rx: '1' });
      add('path', { d: 'M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2' });
    }

    return svg;
  }

  // The Clipboard API needs a secure context; the textarea path is the fallback
  // for a page served over plain http or a browser that refuses the call.
  function legacyCopy(text, button) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.setAttribute('aria-hidden', 'true');
    area.style.position = 'fixed';
    area.style.top = '-9999px';
    document.body.appendChild(area);
    area.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch (err) {
      copied = false;
    }
    area.remove();
    if (button && button.isConnected) button.focus();
    return copied;
  }

  function copyText(text, button) {
    return new Promise((resolve) => {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(text).then(
          () => resolve(true),
          () => resolve(legacyCopy(text, button)),
        );
        return;
      }
      resolve(legacyCopy(text, button));
    });
  }

  function copyAddress(button, address) {
    clearTimeout(copyTimer);
    copyTimer = 0;
    button.classList.remove('is-copied', 'is-failed');
    button.setAttribute('title', 'Copy address');
    button.setAttribute('aria-label', 'Copy address');
    copyText(address, button).then((copied) => {
      if (!button.isConnected) return;
      const feedback = copied
        ? { className: 'is-copied', label: 'Copied' }
        : { className: 'is-failed', label: 'Copy failed' };
      button.classList.remove('is-copied', 'is-failed');
      button.classList.add(feedback.className);
      button.setAttribute('title', feedback.label);
      button.setAttribute('aria-label', feedback.label);
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        copyTimer = 0;
        if (!button.isConnected) return;
        button.classList.remove('is-copied', 'is-failed');
        button.setAttribute('title', 'Copy address');
        button.setAttribute('aria-label', 'Copy address');
      }, 1200);
    });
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

  // A page-relative base is left alone so safeUrl() resolves it against the
  // page. A configured host without a scheme is read as https://. A value with
  // an explicit scheme is passed through and left for safeUrl() to accept or
  // reject.
  function baseUrl(value) {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed) return '';
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed;
    if (trimmed[0] === '/' || trimmed.startsWith('./') || trimmed.startsWith('../')) {
      return trimmed;
    }
    return 'https://' + trimmed;
  }

  // Publication domains resolved from the chain, per lowercased module address.
  // A success stays for the page. A failure carries `url: ''` and may be
  // retried after 60 seconds; the timestamp gates the retry so a render does
  // not repeat it.
  const publicationDomains = new Map(); // address -> { url, done, at }
  const publicationLookups = new Map(); // address -> Promise<string>
  const FAILED_RETRY_MS = 60000;

  function nameBase(value) {
    const name = String(value || '')
      .trim()
      .toLowerCase()
      .replace(/\.$/, '');
    if (!name) return '';
    return 'https://' + name + (name.endsWith('.eth') ? '.link' : '');
  }

  // The config JSON names the publication in `aliases[0]`, else `name`.
  function configName(doc) {
    if (!doc || typeof doc !== 'object') return '';
    const alias = Array.isArray(doc.aliases) ? doc.aliases[0] : '';
    if (typeof alias === 'string' && alias.trim()) return alias;
    if (typeof doc.name === 'string' && doc.name.trim()) return doc.name;
    return '';
  }

  // A config that yields no name, like a failed request, moves to the fallback
  // gateway once. Any failure, on either gateway, means no base.
  async function readConfigName(cid) {
    const path = String(cid || '').trim().replace(/^\/+/, '');
    if (!path) return '';

    let name = '';
    try {
      name = configName(await fetchJson(CONFIG_GATEWAY + path));
    } catch (err) {
      name = '';
    }
    if (name) return name;

    try {
      name = configName(await fetchJson(CONFIG_GATEWAY_FALLBACK + path));
    } catch (err) {
      name = '';
    }
    return name;
  }

  async function readPublicationBase(module) {
    const factory = wordToAddress(await ethCall(module, SELECTOR.factory));
    if (!isAddress(factory) || isZeroAddress(factory)) return '';

    const provenance = await ethCall(
      factory,
      SELECTOR.provenance + encodeAddress(module),
    );
    const safe = wordToAddress(readWord(provenance, 0));
    if (!isAddress(safe) || isZeroAddress(safe)) return '';

    const records = wordToAddress(
      await ethCall(factory, SELECTOR.moduleOf + encodeAddress(safe) + RECORDS_KIND.slice(2)),
    );
    if (!isAddress(records) || isZeroAddress(records)) return '';

    const cid = decodeString(
      await ethCall(records, SELECTOR.getRecord + encodeString('config')),
    ).trim();
    if (!cid) return '';

    return nameBase(await readConfigName(cid));
  }

  // Refresh the open card once a base arrives, so a title that rendered as a
  // span becomes a link.
  function refreshCurrent() {
    if (!current || !card || card.hidden) return;
    renderCard(current);
    place(current.el);
  }

  function startPublicationLookup(key) {
    const pending = publicationLookups.get(key);
    if (pending) return pending;

    publicationDomains.set(key, { url: '', done: false, at: 0 });
    const lookup = (async () => {
      let url = '';
      try {
        url = await readPublicationBase(key);
      } catch (err) {
        url = '';
      }
      publicationDomains.set(key, { url: url, done: true, at: Date.now() });
      publicationLookups.delete(key);
      if (url) {
        try {
          refreshCurrent();
        } catch (err) {
          // A failed re-render is not the lookup's failure.
        }
      }
      return url;
    })();
    publicationLookups.set(key, lookup);
    return lookup;
  }

  // Synchronous for the renderer: this render uses whatever is cached, and the
  // lookup that fills the cache re-renders the card when it resolves.
  function publicationBase(work) {
    const publication =
      typeof work.publication === 'string' ? work.publication.trim() : '';
    if (publication) {
      const byAddress = CONFIG.publications[publication.toLowerCase()];
      if (byAddress) return byAddress;
    }

    const name =
      typeof work.publicationName === 'string' ? work.publicationName.trim() : '';
    if (name) {
      const byName = CONFIG.publications[name.toLowerCase()];
      if (byName) return byName;
    }

    if (isAddress(publication) && !isZeroAddress(publication)) {
      const key = publication.toLowerCase();
      const state = publicationDomains.get(key);
      if (state && state.done) {
        if (state.url) return state.url;
        // A failed lookup may be retried, but not on every render.
        if (typeof state.at === 'number' && Date.now() - state.at < FAILED_RETRY_MS) {
          return '';
        }
      }
      startPublicationLookup(key);
    }

    if (/^https?:\/\//i.test(publication)) return publication;

    return '';
  }

  function workHref(work) {
    const base = baseUrl(publicationBase(work));
    const joined = joinUrl(base, work.path);
    return joined ? safeUrl(joined) : null;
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

      const title = element(href ? 'a' : 'span', 's2s-byline-work-title');
      title.textContent = work.title || titleFromPath(work.path) || 'Untitled';
      if (href) {
        title.href = href;
        title.target = '_blank';
        title.rel = 'noopener noreferrer';
      }
      item.appendChild(title);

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

    if (handle) {
      const name = element('div', 's2s-byline-handle');
      name.textContent = handle + CONFIG.suffix;
      head.appendChild(name);
    }

    const copy = element('button', 's2s-byline-copy');
    copy.type = 'button';
    copy.setAttribute('aria-label', 'Copy address');
    copy.setAttribute('title', 'Copy address');
    copy.appendChild(makeCopyIcon('copy'));
    copy.appendChild(makeCopyIcon('check'));
    copy.appendChild(makeCopyIcon('fail'));
    copy.addEventListener('click', (event) => {
      event.preventDefault();
      copyAddress(copy, state.address);
    });
    head.appendChild(copy);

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

    // Anchor the card's top-right corner to the element's bottom-right corner,
    // then keep it inside the viewport.
    let left = box.right - width;
    let top = box.bottom + gap;
    if (left < gap) left = gap;
    if (left + width > viewportWidth - gap) left = Math.max(gap, viewportWidth - gap - width);
    if (top + height > viewportHeight - gap) top = Math.max(gap, box.top - height - gap);

    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
  }

  function hideCard() {
    clearTimeout(copyTimer);
    copyTimer = 0;
    if (card) card.hidden = true;
    if (current && current.el) current.el.setAttribute('aria-expanded', 'false');
    current = null;
  }

  function toggle(state) {
    if (current === state && card && !card.hidden) {
      hideCard();
      return;
    }
    show(state);
  }

  function show(state) {
    if (current && current !== state) current.el.setAttribute('aria-expanded', 'false');
    current = state;
    state.el.setAttribute('aria-expanded', 'true');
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
    const native = /^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
    if (!native && !el.hasAttribute('tabindex')) el.setAttribute('tabindex', '0');
    el.setAttribute('aria-expanded', 'false');

    el.addEventListener('click', (event) => {
      // The starter wraps the author line in the post link; the byline opens
      // the card instead of following that link.
      event.preventDefault();
      event.stopPropagation();
      toggle(state);
    });

    if (!native) {
      el.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
          event.preventDefault();
          event.stopPropagation();
          toggle(state);
        }
      });
    }

    applyName(state);
    if (!el.querySelector(':scope > .s2s-byline-icon')) el.appendChild(makeBylineIcon());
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
      .s2s-byline-card {
        position: fixed;
        z-index: 2147483000;
        box-sizing: border-box;
        max-width: min(22rem, calc(100vw - 1rem));
        max-height: 70vh;
        overflow: auto;
        padding: .85rem .95rem;
        background: #191b1c;
        color: #f7f8f9;
        border: 1px solid rgba(255, 255, 255, .16);
        border-radius: .6rem;
        box-shadow: 0 12px 32px rgba(0, 0, 0, .18);
        font: 400 .82rem/1.45 var(--s2s-byline-font, system-ui, -apple-system, "Segoe UI", sans-serif);
        text-align: left;
        pointer-events: auto;
      }
      .s2s-byline-card[hidden] { display: none !important; }
      .s2s-byline-icon {
        display: inline-block;
        width: 1.15em;
        height: 1.01em;
        margin-left: .35em;
        vertical-align: -.12em;
        fill: currentColor;
        opacity: .55;
        user-select: none;
      }
      .s2s-byline-card,
      .s2s-byline-card * { color: #f7f8f9 !important; }
      .s2s-byline-handle {
        font-weight: 700;
        font-size: .95rem;
        line-height: 1.2;
        overflow-wrap: anywhere;
      }
      .s2s-byline-head {
        display: flex;
        align-items: center;
        gap: .3rem;
      }
      .s2s-byline-head .s2s-byline-handle { flex: 1 1 auto; min-width: 0; }
      .s2s-byline-copy {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 auto;
        width: 1.4rem;
        height: 1.4rem;
        padding: 0;
        background: none;
        border: 0;
        border-radius: .3rem;
        cursor: pointer;
        opacity: .55;
      }
      .s2s-byline-copy:hover,
      .s2s-byline-copy:focus-visible { opacity: .9; }
      .s2s-byline-copy svg {
        width: 1em;
        height: 1em;
        pointer-events: none;
      }
      .s2s-byline-copy .s2s-byline-copy-check,
      .s2s-byline-copy .s2s-byline-copy-fail { display: none; }
      .s2s-byline-copy.is-copied .s2s-byline-copy-icon { display: none; }
      .s2s-byline-copy.is-copied .s2s-byline-copy-check { display: block; }
      .s2s-byline-copy.is-failed .s2s-byline-copy-icon { display: none; }
      .s2s-byline-copy.is-failed .s2s-byline-copy-fail { display: block; }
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
        border-top: 1px solid rgba(255, 255, 255, .12);
      }
      .s2s-byline-works li:first-child { border-top: 0; }
      .s2s-byline-work-title {
        display: block;
        font-size: .78rem;
        font-weight: 500;
        overflow-wrap: anywhere;
      }
      a.s2s-byline-work-title {
        text-decoration: underline;
        text-underline-offset: 2px;
      }
      a.s2s-byline-work-title:hover { opacity: .9; }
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
      if (event.key === 'Escape') hideCard();
    });
    document.addEventListener('click', (event) => {
      if (!current) return;
      if (card && card.contains(event.target)) return;
      if (current.el.contains(event.target)) return;
      hideCard();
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
