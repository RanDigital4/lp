/* RND Wallet Selector — MetaMask, Trust Wallet, TokenPocket, SafePal and other injected EVM wallets.
   No private keys or seed phrases are ever requested or handled by this file. */
(() => {
  'use strict';
  if (window.RNDWallet) return;

  const LS_KIND = 'rnd_wallet_kind';
  const LS_OFF = 'rnd_wallet_disconnected';
  const state = { provider: null, kind: null, found: [], announced: [], modal: null, resolve: null, reject: null, lastFocus: null };
  const ua = navigator.userAgent || '';
  // iPadOS Safari khud ko "Macintosh" batata hai, isliye touch points bhi check karte hain
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const ls = {
    get: k => { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} },
    del: k => { try { localStorage.removeItem(k); } catch (_) {} }
  };
  const el = (tag, attrs = {}, text = '') => {
    const e = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => { if (k === 'class') e.className = v; else e.setAttribute(k, v); });
    if (text) e.textContent = text;
    return e;
  };

  // Kaun sa wallet hai? (Trust/TokenPocket/SafePal bhi isMetaMask=true dikhate hain, isliye pehle unhe check karte hain)
  function kindOf(p, name) {
    const n = String(name || '').toLowerCase();
    if (p.isTrust || p.isTrustWallet || /trust/.test(n)) return 'trust';
    if (p.isTokenPocket || /token.?pocket/.test(n)) return 'tokenpocket';
    if (p.isSafePal || /safe.?pal/.test(n)) return 'safepal';
    if (/meta.?mask/.test(n) || (p.isMetaMask && !p.isBraveWallet && !p.isRabby && !p.isOkxWallet && !p.isBitKeep)) return 'metamask';
    return 'other';
  }
  const LABEL = { metamask: 'MetaMask', trust: 'Trust Wallet', tokenpocket: 'TokenPocket', safepal: 'SafePal', other: 'Browser Wallet' };
  const ICON = { metamask: '🦊', trust: '🛡️', tokenpocket: '👛', safepal: '🔐', other: '🌐' };

  function discover() {
    const found = [];
    const add = (p, name, icon) => {
      if (!p || typeof p.request !== 'function' || found.some(x => x.provider === p)) return;
      found.push({ provider: p, name: name || '', icon: icon || '', kind: kindOf(p, name) });
    };
    state.announced.forEach(x => add(x.provider, x.info && x.info.name, x.info && x.info.icon));
    const eth = window.ethereum;
    if (eth && Array.isArray(eth.providers) && eth.providers.length) eth.providers.forEach(p => add(p, ''));
    else if (eth) add(eth, '');
    // Kuch wallets apna alag object bhi dete hain
    if (window.trustwallet && window.trustwallet.ethereum) add(window.trustwallet.ethereum, 'Trust Wallet');
    if (window.safepalProvider) add(window.safepalProvider, 'SafePal');
    state.found = found;
    return found;
  }

  // EIP-6963 wallet discovery
  try {
    window.addEventListener('eip6963:announceProvider', event => {
      const d = event.detail || {};
      if (d.provider && !state.announced.some(x => x.provider === d.provider)) { state.announced.push(d); discover(); }
    });
    window.dispatchEvent(new Event('eip6963:requestProvider'));
  } catch (_) {}

  // Wallet ke in-app browser me provider thodi der baad inject hota hai — thoda wait karte hain.
  async function waitForProviders(tries = 10) {
    discover();
    if (state.found.length) return state.found;
    try { window.dispatchEvent(new Event('eip6963:requestProvider')); } catch (_) {}
    for (let i = 0; i < tries && !state.found.length; i++) { await sleep(150); discover(); }
    return state.found;
  }

  function styleModal() {
    if (document.getElementById('rnd-wallet-style')) return;
    const css = `
      #rnd-wallet-overlay{position:fixed;inset:0;z-index:1000000;display:none;align-items:center;justify-content:center;padding:18px;background:rgba(2,7,18,.8);-webkit-backdrop-filter:blur(10px);backdrop-filter:blur(10px)}
      #rnd-wallet-overlay.open{display:flex;animation:rndwFade .18s ease-out}
      #rnd-wallet-dialog{position:relative;width:min(440px,100%);max-height:92vh;max-height:92dvh;overflow:auto;padding:26px 22px 20px;border:1px solid rgba(216,179,78,.35);border-radius:22px;background:linear-gradient(160deg,#122a50,#071326 60%);color:#edf5ff;box-shadow:0 30px 90px #000a,0 0 0 1px rgba(255,255,255,.04) inset;font-family:'DM Sans',system-ui,sans-serif;animation:rndwUp .22s cubic-bezier(.2,.8,.2,1)}
      #rnd-wallet-dialog h3{margin:0 0 6px;font:800 21px 'Manrope',system-ui,sans-serif;padding-right:40px}
      #rnd-wallet-dialog>p{margin:0 0 16px;color:#a9bdd9;font-size:13px;line-height:1.55}
      .rnd-wallet-option{display:flex;width:100%;align-items:center;gap:13px;margin:8px 0;padding:12px 14px;border:1px solid rgba(133,173,224,.22);border-radius:14px;background:rgba(10,25,48,.9);color:#f5f8ff;text-align:left;cursor:pointer;font-size:15px;font-weight:700;font-family:inherit;transition:border-color .15s,background .15s,transform .15s}
      .rnd-wallet-option:hover,.rnd-wallet-option:focus-visible{border-color:#42c9ee;background:#102849;outline:0;transform:translateY(-1px)}
      .rnd-wallet-option.detected{border-color:rgba(85,214,163,.5)}
      .rnd-wallet-icon{display:grid;place-items:center;flex:none;width:40px;height:40px;border-radius:12px;background:#142c4d;font-size:20px;overflow:hidden}
      .rnd-wallet-icon img{width:28px;height:28px}
      .rnd-wallet-option small{display:block;color:#9db1cf;font-size:11.5px;font-weight:500;margin-top:2px}
      .rnd-wallet-option.detected small{color:#7fe3bb}
      .rnd-wallet-sep{margin:14px 0 4px;font-size:11px;letter-spacing:1.5px;color:#7f95b8;font-weight:800}
      #rnd-wallet-close{position:absolute;top:12px;right:12px;width:40px;height:40px;border:0;border-radius:12px;background:rgba(255,255,255,.06);color:#c6d7ef;font-size:24px;line-height:1;cursor:pointer}
      #rnd-wallet-close:hover{background:rgba(255,255,255,.12)}
      #rnd-wallet-help{margin-top:14px;padding:12px;border-radius:12px;background:rgba(216,179,78,.08);border:1px solid rgba(216,179,78,.22);font-size:12px;color:#c9b98c;line-height:1.55}
      @keyframes rndwFade{from{opacity:0}}@keyframes rndwUp{from{opacity:0;transform:translateY(14px) scale(.98)}}
      @media(prefers-reduced-motion:reduce){#rnd-wallet-overlay.open,#rnd-wallet-dialog{animation:none}}
    `;
    document.head.appendChild(el('style', { id: 'rnd-wallet-style' }, css));
  }

  function ensureModal() {
    if (state.modal) return state.modal;
    styleModal();
    const overlay = el('div', { id: 'rnd-wallet-overlay', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'rnd-wallet-title' });
    const dialog = el('div', { id: 'rnd-wallet-dialog' });
    const close = el('button', { id: 'rnd-wallet-close', type: 'button', 'aria-label': 'Close wallet selector' }, '×');
    close.addEventListener('click', () => finish(cancelled()));
    const title = el('h3', { id: 'rnd-wallet-title' }, 'Connect a wallet');
    const desc = el('p', {}, 'Apna wallet chunein. Wallet aapse connection approve karne ko kahega. Hum kabhi seed phrase ya private key nahi maangte.');
    const options = el('div', { id: 'rnd-wallet-options' });
    const help = el('div', { id: 'rnd-wallet-help' }, 'Mobile tip: Agar ye link WhatsApp se Chrome/Safari me khula hai, to apna wallet chunein — website us wallet ke DApp browser me khul jayegi aur wahan khud connect ho jayegi. Na khule to "Copy website link" dabakar link wallet ke DApp browser me paste karein.');
    dialog.append(close, title, desc, options, help);
    overlay.append(dialog);
    overlay.addEventListener('click', e => { if (e.target === overlay) finish(cancelled()); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && overlay.classList.contains('open')) finish(cancelled()); });
    document.body.append(overlay);
    state.modal = overlay;
    return overlay;
  }

  function cancelled() { const e = new Error('Wallet selection cancelled.'); e.rndCancelled = true; return e; }

  function finish(error, provider) {
    if (state.modal) { state.modal.classList.remove('open'); state.modal.style.display = ''; }
    if (state.lastFocus && state.lastFocus.focus) { try { state.lastFocus.focus(); } catch (_) {} }
    const resolve = state.resolve, reject = state.reject;
    state.resolve = state.reject = null;
    if (error) reject && reject(error);
    else resolve && resolve(provider);
  }

  function pageUrl() {
    const u = new URL(location.href);
    u.searchParams.set('rndwc', '1'); // wallet browser me khulte hi auto-connect ke liye
    return u;
  }

  function openWalletApp(kind) {
    const u = pageUrl();
    if (kind === 'metamask') { location.href = `https://metamask.app.link/dapp/${u.host}${u.pathname}${u.search}${u.hash}`; return; }
    if (kind === 'trust') { location.href = `https://link.trustwallet.com/open_url?coin_id=20000714&url=${encodeURIComponent(u.href)}`; return; }
    if (kind === 'tokenpocket') { location.href = `tpdapp://open?params=${encodeURIComponent(JSON.stringify({ url: u.href, chain: 'BSC', source: 'RND' }))}`; return; }
    if (kind === 'safepal') { location.href = `https://link.safepal.io/open_url?url=${encodeURIComponent(u.href)}`; return; }
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
    try {
      const t = el('textarea'); t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.append(t); t.select(); t.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy'); t.remove(); return ok;
    } catch (_) { return false; }
  }

  async function authorize(provider, kind) {
    if (!provider) throw new Error('Selected wallet provider was not found. Open the website inside that wallet app and try again.');
    const accounts = await provider.request({ method: 'eth_requestAccounts' });
    if (!accounts || !accounts.length) throw new Error('Wallet did not return an account. Please approve the connection.');
    state.provider = provider; state.kind = kind || kindOf(provider, '');
    ls.set(LS_KIND, state.kind); ls.del(LS_OFF);
    window.dispatchEvent(new CustomEvent('rndwallet:connected', { detail: { provider, account: accounts[0] } }));
    return provider;
  }

  function openSelector() {
    const overlay = ensureModal();
    state.lastFocus = document.activeElement;
    const options = overlay.querySelector('#rnd-wallet-options');
    options.innerHTML = '';
    const detected = discover();

    const makeOption = (icon, title, subtitle, action, isDetected) => {
      const btn = el('button', { class: 'rnd-wallet-option' + (isDetected ? ' detected' : ''), type: 'button' });
      const badge = el('span', { class: 'rnd-wallet-icon' });
      if (/^data:image\//.test(icon)) badge.append(el('img', { src: icon, alt: '' })); else badge.textContent = icon;
      const label = el('span');
      label.append(el('span', {}, title), el('small', {}, subtitle));
      btn.append(badge, label);
      btn.addEventListener('click', () => action(label.querySelector('small')));
      options.append(btn);
      return btn;
    };

    const used = new Set();
    let first = null;
    ['metamask', 'trust', 'tokenpocket', 'safepal'].forEach(kind => {
      const d = detected.find(x => x.kind === kind && !used.has(x));
      if (d) used.add(d);
      const b = makeOption(d && d.icon ? d.icon : ICON[kind], LABEL[kind], d ? 'Detected — tap to connect' : (isMobile ? `Open in ${LABEL[kind]} app` : `${LABEL[kind]} extension not detected`), async () => {
        if (d) { try { await authorize(d.provider, kind); finish(null, d.provider); } catch (e) { finish(e); } return; }
        if (isMobile) {
          const err = new Error(`${LABEL[kind]} app khul raha hai…`); err.rndRedirect = true;
          finish(err); openWalletApp(kind);
        } else {
          finish(new Error(`${LABEL[kind]} detect nahi hua. Extension install/unlock karke page refresh karein.`));
        }
      }, !!d);
      if (!first) first = b;
    });
    detected.filter(x => !used.has(x)).forEach(x => {
      makeOption(x.icon || ICON.other, x.name || LABEL.other, 'Detected in this browser — tap to connect', async () => {
        try { await authorize(x.provider, x.kind); finish(null, x.provider); } catch (e) { finish(e); }
      }, true);
    });
    options.append(el('div', { class: 'rnd-wallet-sep' }, 'NO WALLET OPENING?'));
    makeOption('📋', 'Copy website link', 'Wallet ke DApp browser me paste karke kholein', async small => {
      const ok = await copyText(pageUrl().href);
      if (small) small.textContent = ok ? 'Link copied ✔ — ab wallet ke DApp/Browser me paste karein' : 'Copy fail — address bar se link copy karein';
    });
    overlay.classList.add('open');
    if (first && !isMobile) setTimeout(() => first.focus(), 30);
  }

  async function connect() {
    if (state.provider) {
      try {
        const accounts = await state.provider.request({ method: 'eth_accounts' });
        if (accounts && accounts.length) return state.provider;
      } catch (_) {}
      state.provider = null;
    }
    const found = await waitForProviders();
    // Mobile par wallet ke apne DApp browser me sirf ek hi provider hota hai — seedha connect.
    if (isMobile && found.length === 1) return authorize(found[0].provider, found[0].kind);
    return new Promise((resolve, reject) => {
      if (state.reject) state.reject(cancelled());
      state.resolve = resolve;
      state.reject = reject;
      openSelector();
    });
  }

  // Bina popup ke: agar wallet pehle se is site ko allow kar chuka hai to wahi provider lautata hai.
  async function eager() {
    if (ls.get(LS_OFF) === '1') return null;
    const found = await waitForProviders(isMobile ? 12 : 4);
    if (!found.length) return null;
    const lastKind = ls.get(LS_KIND);
    // Pehle wahi wallet jo pichhli baar use hua tha
    const ordered = [...found].sort((a, b) => (b.kind === lastKind) - (a.kind === lastKind));
    for (const x of ordered) {
      if (!isMobile && !lastKind) break; // desktop par jab tak user ne ek baar connect na kiya ho, kuch na karein
      try {
        const accs = await x.provider.request({ method: 'eth_accounts' });
        if (accs && accs.length) { state.provider = x.provider; state.kind = x.kind; return x.provider; }
      } catch (_) {}
    }
    return null;
  }

  function disconnect() {
    const p = state.provider;
    state.provider = null; state.kind = null;
    ls.set(LS_OFF, '1');
    // MetaMask jaise wallets permission hata dete hain; baaki wallets ise ignore karte hain
    if (p && p.request) p.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] }).catch(() => {});
  }

  window.RNDWallet = {
    connect,
    eager,
    disconnect,
    isMobile,
    getProvider: () => state.provider,
    reset: () => { state.provider = null; },
    open: openSelector
  };
})();
