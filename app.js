/* RND Liquidity — app logic (BNB Smart Chain). Requires: ethers v6, config.js, wallet.js (in that order). */
(() => {
  'use strict';
  const C = window.RND_CONFIG || {};
  const $ = id => document.getElementById(id);

  // ---- Purane domain (.in) se aaye users ko .com par bhejna (?ref=... ke saath) ----
  try {
    const host = location.hostname.toLowerCase();
    if (C.siteUrl && (C.legacyHosts || []).some(h => host === String(h).toLowerCase())) {
      const t = new URL(C.siteUrl);
      location.replace(t.origin + t.pathname + location.search + location.hash);
      return;
    }
  } catch (_) {}

  if (!window.ethers) {
    const msg = 'Blockchain library load nahi hui. Internet check karke page refresh karein.';
    const s = $('liquidityStatus'); if (s) s.textContent = msg;
    const t = $('toast'); if (t) { t.textContent = msg; t.classList.add('show', 'error'); }
    return;
  }

  // ---------------------------------------------------------------- helpers
  const setText = (id, t) => { const e = $(id); if (e) e.textContent = t; };
  const on = (id, ev, fn) => { const e = $(id); if (e) e.addEventListener(ev, fn); };
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg || 'Request timed out')), ms))]);
  const fmt = (v, digits = 4) => Number(v).toLocaleString('en-US', { maximumFractionDigits: digits });
  const short = a => a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—';
  const zero = ethers.ZeroAddress;
  const E18 = 10n ** 18n;
  const sameAddr = (a, b) => !!a && !!b && String(a).toLowerCase() === String(b).toLowerCase();
  // Address ko hamesha valid checksum form me badalta hai (mixed-case checksum error se bachata hai)
  const normAddr = a => { try { return ethers.getAddress(String(a || '').trim().toLowerCase()); } catch (e) { return null; } };
  const A = {};
  ['locker', 'rnd', 'usdt', 'lpPair'].forEach(k => { A[k] = normAddr(C[k]); });
  const PAIR_ABI = ['function token0() view returns(address)', 'function totalSupply() view returns(uint256)', 'function getReserves() view returns(uint112,uint112,uint32)'];
  const RPCS = (C.rpcUrls && C.rpcUrls.length) ? C.rpcUrls : ['https://bsc-dataseed.bnbchain.org'];
  const SITE = (() => { try { const u = new URL(C.siteUrl); return u.origin + u.pathname; } catch (_) { return location.origin + location.pathname; } })();
  const IDLE_NOTE = 'Enter USDT amount. RND will be calculated automatically using the live on-chain RND/USDT price.';
  const ls = {
    get: k => { try { return localStorage.getItem(k); } catch (_) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) {} }
  };

  let browserProvider = null, signer = null, account = null, locker = null, readProvider = null, readLocker = null, readPromise = null;
  let injected = null, boundWalletProvider = null;
  let toastTimer, quoteSeq = 0, quoteTimer, accountSeq = 0, referralFromUrl = zero, connecting = false, adding = false;
  let lastPending = 0, lastClaimed = 0, rewardCfg = null, lastPriceWei = 0n;
  const bal = { usdt: null, rnd: null };
  const cache = { info: null, positions: [], refRecs: [], account: null };
  const tokenContracts = {};

  // ---------------------------------------------------------------- toast / status
  const toast = (msg, type) => {
    const el = $('toast'); if (!el) return;
    el.textContent = msg; el.classList.remove('error', 'success');
    if (type) el.classList.add(type);
    el.classList.add('show'); clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), type === 'error' ? 6500 : 4300);
  };
  const linkTo = (href, text) => { const a = make('a', '', text || 'View on BscScan ↗'); a.href = href; a.target = '_blank'; a.rel = 'noopener'; return a; };
  const status = (id, msg, link, type) => {
    const el = $(id); if (!el) return;
    el.textContent = msg;
    el.classList.remove('is-error', 'is-success');
    if (type) el.classList.add(type === 'error' ? 'is-error' : 'is-success');
    if (link) { el.append(' '); el.append(linkTo(link)); }
    if (id === 'liquidityStatus') updateBusy(msg, link);
  };

  // ---------------------------------------------------------------- "please wait" overlay
  let busyEl = null;
  function ensureBusy() {
    if (busyEl) return busyEl;
    busyEl = make('div', 'busy-overlay');
    busyEl.style.cssText = 'position:fixed;inset:0;z-index:99999;display:none;align-items:center;justify-content:center;padding:20px;background:rgba(3,8,20,.85)';
    busyEl.setAttribute('role', 'alertdialog'); busyEl.setAttribute('aria-live', 'assertive');
    const card = make('div', 'busy-card');
    card.append(make('div', 'busy-spinner'), make('div', 'busy-title'), make('ol', 'busy-steps'), make('div', 'busy-msg'), make('div', 'busy-warn', '⚠ Please wait. Page ko band ya refresh na karein.'));
    busyEl.append(card); document.body.append(busyEl);
    return busyEl;
  }
  function showBusy(title, msg, steps) {
    const e = ensureBusy();
    e.querySelector('.busy-title').textContent = title;
    e.querySelector('.busy-msg').textContent = msg || '';
    const ol = e.querySelector('.busy-steps'); ol.innerHTML = '';
    (steps || []).forEach(s => ol.append(make('li', '', s)));
    ol.style.display = steps && steps.length ? '' : 'none';
    e.style.display = 'flex';
  }
  function setBusyStep(i) {
    if (!busyEl) return;
    busyEl.querySelectorAll('.busy-steps li').forEach((li, k) => { li.classList.toggle('done', k < i); li.classList.toggle('active', k === i); });
  }
  function updateBusy(msg, link) {
    if (!busyEl || busyEl.style.display === 'none') return;
    const m = busyEl.querySelector('.busy-msg'); m.textContent = msg || '';
    if (link) { m.append(' '); m.append(linkTo(link)); }
  }
  function hideBusy() { if (busyEl) busyEl.style.display = 'none'; }
  const isBusy = () => !!busyEl && busyEl.style.display !== 'none';

  // ---------------------------------------------------------------- formatting & errors
  const txUrl = hash => `${C.explorer}/tx/${hash}`;
  const addrUrl = address => `${C.explorer}/address/${address}`;
  const parseErr = e => {
    if (!e) return 'Transaction failed or was rejected.';
    const code = e.code || (e.info && e.info.error && e.info.error.code) || (e.error && e.error.code);
    const raw = [e.shortMessage, e.reason, e.info && e.info.error && e.info.error.message, e.error && e.error.message, e.message].filter(Boolean).join(' | ');
    if (code === 4001 || code === 'ACTION_REJECTED' || /user (rejected|denied)|rejected by user|cancell?ed by user/i.test(raw)) return 'Aapne wallet me request cancel kar di.';
    if (code === 'INSUFFICIENT_FUNDS' || /insufficient funds/i.test(raw)) return 'Gas fee ke liye wallet me BNB kam hai. Thoda BNB (BEP-20) wallet me rakhein.';
    if (code === -32002 || /already pending/i.test(raw)) return 'Wallet me ek request pehle se khuli hai. Wallet app kholkar use poora karein.';
    if (code === 'NETWORK_ERROR' || /failed to fetch|network error|timed out|timeout/i.test(raw)) return 'Network/RPC se connection nahi ho paya. Internet check karke dobara try karein.';
    const r = e.revert && e.revert.args && e.revert.args[0];
    const out = (typeof r === 'string' && r) || e.reason || e.shortMessage || (e.info && e.info.error && e.info.error.message) || e.message || 'Transaction failed or was rejected.';
    return String(out).length > 240 ? String(out).slice(0, 240) + '…' : String(out);
  };
  const units = (v, dec = 18) => ethers.parseUnits(String(v), dec);
  const trimDec = (s, d) => { const [i, f = ''] = String(s).split('.'); const t = f.slice(0, d).replace(/0+$/, ''); return t ? `${i}.${t}` : i; };
  const toNum = (v, dec = 18) => Number(ethers.formatUnits(v, dec));
  const human = (v, dec = 18, d = 4) => fmt(toNum(v, dec), d);
  const fmtDate = sec => new Date(Number(sec) * 1000).toLocaleString(undefined, { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const timeLeft = secs => {
    if (secs <= 0) return 'Unlocked';
    const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60);
    if (d > 0) return `${d} day${d === 1 ? '' : 's'} ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${Math.max(1, m)} min`;
  };
  // "1,000.50" / "1000,5" / "1,00,000" sab sahi samajhta hai
  const cleanAmount = raw => {
    raw = String(raw || '').trim().replace(/[\s_]/g, '');
    if (raw.includes('.')) raw = raw.replace(/,/g, '');
    else if (/^\d{1,3}(,\d{2,3})+$/.test(raw) && !/^\d{1,3},\d{1,2}$/.test(raw)) raw = raw.replace(/,/g, '');
    else raw = raw.replace(',', '.');
    if (!/^[0-9]*\.?[0-9]*$/.test(raw) || raw === '' || raw === '.') return null;
    let [i, f = ''] = raw.split('.');
    f = f.slice(0, 18);
    const s = (i.replace(/^0+(?=\d)/, '') || '0') + (f ? '.' + f : '');
    return Number(s) > 0 ? s : null;
  };

  function checkConfig() {
    for (const k of ['locker', 'rnd', 'usdt', 'lpPair']) {
      if (!A[k]) throw new Error(`config.js me "${k}" address galat/adhura hai (0x ke baad poore 40 akshar chahiye). BscScan se poora address paste karein.`);
    }
  }

  // ---------------------------------------------------------------- read-only RPC (sabse tez RPC chunta hai)
  async function ensureRead() {
    if (readLocker) return;
    if (!readPromise) {
      readPromise = (async () => {
        checkConfig();
        const net = ethers.Network.from(56);
        const tryRpc = async rpc => {
          const p = new ethers.JsonRpcProvider(rpc, net, { staticNetwork: net, batchMaxCount: 20 });
          const c = new ethers.Contract(A.locker, C.lockerAbi, p);
          try { await withTimeout(c.totalLPLocked(), 9000); } catch (e) { try { p.destroy(); } catch (_) {} throw e; }
          return { p, c };
        };
        let won;
        try {
          won = Promise.any ? await Promise.any(RPCS.map(tryRpc)) : await RPCS.reduce((acc, rpc) => acc.catch(() => tryRpc(rpc)), Promise.reject(new Error('start')));
        }
        catch (e) { throw new Error('BNB Chain RPC se locker contract read nahi ho paya. Internet check karke "Refresh data" dabayein.'); }
        readProvider = won.p; readLocker = won.c;
        Promise.all([won.c.RND(), won.c.USDT()]).then(([r, u]) => {
          if (!sameAddr(r, A.rnd) || !sameAddr(u, A.usdt)) toast('Warning: config.js ke RND/USDT address contract se match nahi karte.', 'error');
        }).catch(() => {});
      })().finally(() => { readPromise = null; });
    }
    return readPromise;
  }
  const resetRead = () => { readProvider = null; readLocker = null; };
  function connectedLocker() { if (!locker || !account) throw new Error('Pehle wallet connect karein.'); return locker; }

  async function getRewardCfg() {
    if (rewardCfg) return rewardCfg;
    await ensureRead();
    const [step, per, dur] = await Promise.all([readLocker.MIN_REWARD_STEP_USDT(), readLocker.REWARD_PER_STEP(), readLocker.LOCK_DURATION().catch(() => 180n * 86400n)]);
    rewardCfg = { step, per, dur }; return rewardCfg;
  }

  // ---------------------------------------------------------------- dynamic UI pieces (purane index.html ke saath bhi chalte hain)
  function rewardBox() {
    let b = $('rewardPreview');
    if (!b) {
      b = make('div', 'reward-preview'); b.id = 'rewardPreview'; b.hidden = true;
      const note = $('quoteNote');
      if (note) note.insertAdjacentElement('beforebegin', b);
      else if ($('rndAmount')) $('rndAmount').insertAdjacentElement('afterend', b);
    }
    return b;
  }
  const showPreview = (text, warn) => { const b = rewardBox(); b.textContent = text; b.classList.toggle('warn', !!warn); b.hidden = false; b.style.display = ''; };
  const hidePreview = () => { const b = rewardBox(); b.hidden = true; };
  function showRewardBanner(text) {
    let b = $('rewardBanner');
    if (!b) {
      b = make('div', 'reward-banner'); b.id = 'rewardBanner';
      const btn = $('addLiquidityBtn');
      if (btn) btn.insertAdjacentElement('afterend', b);
    }
    b.textContent = text; b.hidden = false; b.style.display = '';
  }
  function ensureMaxBtn() {
    if ($('maxBtn') || !$('usdtAmount')) return;
    const btn = make('button', 'max-btn', 'MAX'); btn.type = 'button'; btn.id = 'maxBtn';
    btn.setAttribute('aria-label', 'Use maximum amount');
    $('usdtAmount').insertAdjacentElement('afterend', btn);
  }
  function ensurePriceSlot() {
    if (document.querySelector('[data-rnd-price]')) return;
    const cap = document.querySelector('.visual-caption');
    if (cap) { const s = make('small', 'price-tag', '1 RND = … USDT'); s.setAttribute('data-rnd-price', ''); cap.append(s); }
  }
  function renderRegisterBox(registered) {
    const input = $('referralLink'); if (!input) return;
    let box = $('registerBox');
    if (!box) { box = make('div', 'register-box'); box.id = 'registerBox'; (input.closest('.copy-row') || input).insertAdjacentElement('afterend', box); }
    box.innerHTML = '';
    if (registered === null || !account) { box.hidden = true; return; }
    box.hidden = false;
    box.classList.toggle('ok', !!registered);
    if (registered) { box.textContent = '✅ Aapka referral link active hai. Ise share karein.'; return; }
    const t = make('div', '', '⚠ Referral link kaam kare iske liye wallet locker me register hona chahiye (ek baar, sirf gas fee). Liquidity add karne par bhi register ho jaata hai.');
    const b = make('button', 'btn btn-outline btn-sm', 'Activate referral link'); b.type = 'button'; b.onclick = registerWallet;
    box.append(t, b);
  }
  function renderPending(pending, claimed) {
    lastPending = pending; lastClaimed = claimed;
    setText('myPending', `${fmt(pending, 3)} RND`);
    const big = $('rewardPendingBig');
    if (big) { big.textContent = `${fmt(pending, 3)} `; big.append(make('small', '', 'RND')); }
    setText('claimedTotal', `${fmt(claimed, 3)} RND`);
  }

  function setConnectedUI() {
    const cb = $('connectBtn');
    if (cb) {
      const lbl = cb.querySelector('.btn-label');
      const text = account ? short(account) : 'Connect Wallet';
      if (lbl) lbl.textContent = text; else cb.textContent = text;
      cb.classList.toggle('is-connected', !!account);
      cb.title = account ? `${account}\n(Click to disconnect)` : 'Connect Wallet';
    }
    const nb = $('networkBadge');
    if (nb) { nb.textContent = account ? '● BNB Chain connected' : '● Not connected'; nb.classList.toggle('good', !!account); nb.classList.remove('bad'); }
    const rl = $('referralLink'); if (rl) rl.value = account ? `${SITE}?ref=${account}` : 'Connect wallet to generate your link';
    const wa = $('shareWhatsApp');
    if (wa) {
      wa.toggleAttribute('aria-disabled', !account);
      wa.href = account ? `https://wa.me/?text=${encodeURIComponent('RND Liquidity — mere referral link se judein:\n' + `${SITE}?ref=${account}`)}` : '#referrals';
    }
    const refNote = referralFromUrl !== zero ? ` Referral applied: ${short(referralFromUrl)}` : '';
    if (!adding) status('liquidityStatus', account ? `Connected: ${short(account)}.${refNote}` : `Connect your wallet to begin.${refNote}`);
    if (!account) renderRegisterBox(null);
  }
  function setWrongNetworkUI() {
    const nb = $('networkBadge'); if (nb) { nb.textContent = '● Wrong network'; nb.classList.remove('good'); nb.classList.add('bad'); }
    const cb = $('connectBtn'); if (cb) { const lbl = cb.querySelector('.btn-label'); if (lbl) lbl.textContent = 'Switch to BNB'; else cb.textContent = 'Switch to BNB'; }
    status('liquidityStatus', 'Wallet BNB Smart Chain par nahi hai. "Switch to BNB" dabayein.', null, 'error');
  }

  // ---------------------------------------------------------------- wallet connect
  const errCode = e => e && (e.code || (e.data && e.data.originalError && e.data.originalError.code) || (e.error && e.error.code));
  async function switchToBsc(p) {
    try { await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: C.chainHex }] }); }
    catch (e) {
      if (errCode(e) === 4902 || /unrecognized chain|not added|unknown chain/i.test(String(e && e.message))) {
        await p.request({ method: 'wallet_addEthereumChain', params: [{ chainId: C.chainHex, chainName: C.chainName, nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 }, rpcUrls: RPCS.slice(0, 3), blockExplorerUrls: [C.explorer] }] });
      } else if (errCode(e) === 4001) throw e;
      else throw new Error('Wallet ko BNB Smart Chain (Chain ID 56) par switch karein.');
    }
  }
  async function setupWallet(p, silent) {
    injected = p;
    bindWalletEvents(p);
    let chain = parseInt(await p.request({ method: 'eth_chainId' }), 16);
    if (chain !== 56) {
      if (silent) { account = null; setWrongNetworkUI(); return; }
      await switchToBsc(p);
      chain = parseInt(await p.request({ method: 'eth_chainId' }), 16);
      if (chain !== 56) throw new Error('Wallet BNB Smart Chain par nahi hai.');
    }
    browserProvider = new ethers.BrowserProvider(p, 'any');
    browserProvider.pollingInterval = 1500; // BSC blocks ~1s: confirmation jaldi dikhe
    signer = await browserProvider.getSigner();
    const addr = await signer.getAddress();
    if (!sameAddr(addr, cache.account)) { cache.info = null; cache.positions = []; cache.refRecs = []; }
    account = addr; cache.account = addr;
    locker = new ethers.Contract(A.locker, C.lockerAbi, signer);
    tokenContracts.usdt = new ethers.Contract(A.usdt, C.erc20Abi, signer);
    tokenContracts.rnd = new ethers.Contract(A.rnd, C.erc20Abi, signer);
    setConnectedUI();
    await loadAll();
    if (!silent) toast('Wallet connected to BNB Smart Chain.', 'success');
    if ($('usdtAmount') && $('usdtAmount').value) quoteRNDFromUSDT();
  }
  async function ensureBsc() {
    checkConfig();
    if (!window.RNDWallet) throw new Error('Wallet connector load nahi hua. index.html me wallet.js ko app.js se pehle load karein.');
    const p = (injected && account === null) ? injected : await window.RNDWallet.connect();
    if (p !== injected || !account) await p.request({ method: 'eth_requestAccounts' });
    await setupWallet(p, false);
  }
  async function connect() {
    if (connecting) return;
    connecting = true;
    try { await ensureBsc(); }
    catch (e) { if (e && e.rndCancelled) return; if (e && e.rndRedirect) toast(e.message); else toast(parseErr(e), 'error'); }
    finally { connecting = false; }
  }
  function onConnectClick() {
    if (!account) return connect();
    if (confirm(`Wallet disconnect karein?\n${account}`)) {
      if (window.RNDWallet && window.RNDWallet.disconnect) window.RNDWallet.disconnect();
      unbindWalletEvents(); injected = null;
      clearWalletSession('Wallet disconnected. Connect again to see your positions.');
      toast('Wallet disconnected.');
    }
  }

  // ---------------------------------------------------------------- stats & price
  async function getPoolShare(lp) {
    const pair = new ethers.Contract(A.lpPair, PAIR_ABI, readProvider);
    const [t0, supply, res] = await Promise.all([pair.token0(), pair.totalSupply(), pair.getReserves()]);
    if (supply === 0n) throw new Error('empty pool');
    const rndIs0 = sameAddr(t0, A.rnd);
    const reserveRnd = BigInt(rndIs0 ? res[0] : res[1]); const reserveUsdt = BigInt(rndIs0 ? res[1] : res[0]);
    return { usdtWei: lp * reserveUsdt / supply, rndWei: lp * reserveRnd / supply, reserveRnd, reserveUsdt, supply };
  }
  async function renderLpBreakdown(lp) {
    const big = $('totalLp'); if (!big) return;
    let box = $('lpBreakdown');
    if (!box) { box = make('div', 'lp-breakdown'); box.id = 'lpBreakdown'; big.insertAdjacentElement('afterend', box); }
    try {
      const s = await getPoolShare(lp);
      const usdtN = toNum(s.usdtWei);
      big.textContent = `$${fmt(usdtN * 2, 2)}`;
      box.innerHTML = '';
      box.append(make('div', '', `${fmt(usdtN, 2)} USDT + ${human(s.rndWei, 18, 2)} RND`), make('div', '', `LP tokens: ${human(lp, 18, 4)}`));
    } catch (e) { big.textContent = human(lp, 18, 4); box.textContent = 'LP tokens (USDT/RND breakdown unavailable)'; }
  }
  async function loadReserve() {
    let t;
    if (C.displayRewardReserve != null && C.displayRewardReserve !== '') t = `${fmt(C.displayRewardReserve, 0)} RND`;
    else { await ensureRead(); t = `${human(await readLocker.rewardReserveBalance(), 18, 2)} RND`; }
    setText('reserve', t); setText('reserveDetail', t);
  }
  async function loadPrice() {
    await ensureRead();
    const p = await readLocker.getSpotPriceRNDInUSDT();
    if (p <= 0n) return;
    lastPriceWei = p;
    const t = `1 RND = ${fmt(toNum(p), 4)} USDT`;
    document.querySelectorAll('[data-rnd-price]').forEach(e => { e.textContent = t; });
    setText('rndPrice', `$${fmt(toNum(p), 4)}`);
  }
  async function loadStats() {
    await ensureRead();
    const [lp, out, users] = await Promise.all([readLocker.totalLPLocked(), readLocker.totalOutstandingRewards(), readLocker.totalRegisteredUsers()]);
    setText('outstanding', `${human(out, 18, 2)} RND`); setText('registered', fmt(Number(users), 0));
    await Promise.all([renderLpBreakdown(lp), loadReserve().catch(() => setText('reserve', '—')), loadPrice().catch(() => {})]);
    document.querySelectorAll('.stat-card.loading').forEach(c => c.classList.remove('loading'));
  }

  // ---------------------------------------------------------------- account data
  async function loadAccount(expectId) {
    if (!account) return [];
    const mySeq = ++accountSeq, acct = account;
    await ensureRead();
    const [info, ids, refCount, refUsers, refRecordsCount] = await Promise.all([readLocker.getUserInfo(acct), readLocker.getUserPositionIds(acct), readLocker.getReferralCount(acct), readLocker.getReferredUsers(acct), readLocker.getReferralRewardCount(acct)]);
    // Nayi position abhi RPC par nahi dikhi to purana data dikhakar UI ko peeche na karein
    if (expectId != null && !ids.some(x => BigInt(x) === BigInt(expectId))) return ids;
    const nRec = Number(refRecordsCount);
    const [recs, items] = await Promise.all([
      Promise.all(Array.from({ length: nRec }, (_, i) => readLocker.getReferralRewardRecord(acct, i).catch(() => null))),
      Promise.all([...ids].reverse().map(id => readLocker.getPosition(id).then(p => ({ id, p })).catch(() => null)))
    ]);
    // Is beech koi naya load shuru ho gaya ya account badal gaya — purana result na dikhayein (duplicate cards ka bug)
    if (mySeq !== accountSeq || !sameAddr(acct, account)) return ids;

    cache.info = info; cache.positions = items.filter(Boolean); cache.refRecs = recs.map((r, i) => r && { r, i }).filter(Boolean);

    setText('positionCount', fmt(ids.length, 0));
    setText('myReferrer', info.registered ? (info.referrer === zero ? 'Direct (no referrer)' : short(info.referrer)) : 'Not registered');
    setText('directCount', fmt(Number(refCount), 0)); setText('refRecordCount', fmt(nRec, 0));
    renderRegisterBox(!!info.registered);

    const refList = $('referredList');
    if (refList) {
      refList.innerHTML = '';
      refList.classList.toggle('empty-state', !refUsers.length);
      if (!refUsers.length) refList.textContent = 'No direct referrals recorded on-chain yet.';
      else refUsers.forEach((a, i) => { const row = make('div', 'list-row'); row.append(make('span', '', `${i + 1}. ${short(a)}`), linkTo(addrUrl(a), 'BscScan ↗')); refList.append(row); });
    }

    let pending = 0, claimed = 0;
    const ledger = $('referralLedger');
    if (ledger) { ledger.innerHTML = ''; ledger.classList.toggle('empty-state', !nRec); }
    [...recs].reverse().forEach(r => {
      if (!r) return;
      const amount = toNum(r.amount);
      if (r.claimed) claimed += amount; else pending += amount;
      if (ledger) {
        const row = make('div', 'list-row');
        const right = make('b', r.claimed ? 'tag-ok' : 'tag-wait', `${fmt(amount, 3)} RND · ${r.claimed ? 'Claimed' : 'Pending'}`);
        row.append(make('span', '', `#${r.positionId} · ${short(r.referredUser)}`), right); ledger.append(row);
      }
    });
    if (ledger && !nRec) ledger.textContent = 'No referral reward records found for this wallet.';
    setText('refPending', `${fmt(pending, 3)} RND`); setText('refClaimed', `${fmt(claimed, 3)} RND`);

    // Positions (newest first)
    let userPending = 0, userClaimed = 0;
    const list = $('positionsList');
    const frag = document.createDocumentFragment();
    const nowSec = Date.now() / 1000;
    for (const { id, p } of cache.positions) {
      const unlock = Number(p.unlockAt), lockedAt = Number(p.lockedAt);
      const mature = nowSec >= unlock, lpWithdrawn = p.lpWithdrawn, rewardsClaimed = p.rewardsClaimed;
      const rw = toNum(p.rewardAmount);
      if (!rewardsClaimed) userPending += rw; else userClaimed += rw;
      const card = make('article', 'position-card');
      const head = make('div', 'position-head');
      const pill = make('span', `status-pill ${lpWithdrawn ? 'done' : mature ? '' : 'locked'}`, lpWithdrawn ? 'LP Withdrawn' : mature ? 'Matured' : 'Locked');
      head.append(make('b', '', `LP Position #${id}`), pill); card.append(head);
      // Lock progress bar
      const total = Math.max(1, unlock - lockedAt), pct = Math.max(0, Math.min(100, ((nowSec - lockedAt) / total) * 100));
      const prog = make('div', 'lock-progress'); prog.setAttribute('role', 'progressbar'); prog.setAttribute('aria-valuenow', String(Math.round(pct))); prog.setAttribute('aria-valuemin', '0'); prog.setAttribute('aria-valuemax', '100');
      const bar = make('span'); bar.style.width = `${pct.toFixed(1)}%`; prog.append(bar);
      const progLbl = make('div', 'lock-progress-label'); progLbl.append(make('span', '', `Locked ${fmtDate(lockedAt)}`), make('span', '', mature ? 'Unlocked ✔' : `${timeLeft(unlock - nowSec)} left`));
      card.append(prog, progLbl);
      const grid = make('div', 'position-grid');
      const vals = [['USDT added', `${human(p.usdtAdded)} USDT`], ['RND added', `${human(p.rndAdded)} RND`], ['LP tokens', human(p.lpAmount, 18, 6)], ['Unlock date', fmtDate(unlock)], ['User reward', `${human(p.rewardAmount)} RND`], ['Referral reward', `${human(p.referralRewardAmount)} RND`], ['Referrer', p.referrer === zero ? 'None' : short(p.referrer)], ['Rewards', rewardsClaimed ? 'Claimed' : 'Pending']];
      vals.forEach(([k, v]) => { const d = make('div'); d.append(make('span', '', k), make('b', '', v)); grid.append(d); });
      card.append(grid);
      const actions = make('div', 'position-actions');
      const claim = make('button', 'btn btn-gold'); claim.type = 'button';
      const noRew = p.rewardAmount === 0n && p.referralRewardAmount === 0n;
      claim.textContent = rewardsClaimed ? 'Rewards claimed' : noRew ? 'No reward' : mature ? 'Claim rewards' : 'Rewards locked';
      claim.disabled = rewardsClaimed || noRew || !mature; claim.onclick = () => claimPosition(id);
      const withdraw = make('button', 'btn btn-outline'); withdraw.type = 'button';
      withdraw.textContent = lpWithdrawn ? 'LP withdrawn' : mature ? 'Withdraw LP' : 'Withdraw locked';
      withdraw.disabled = lpWithdrawn || !mature; withdraw.onclick = () => withdrawPosition(id);
      actions.append(claim, withdraw); card.append(actions); frag.append(card);
    }
    if (list) {
      list.innerHTML = '';
      list.classList.toggle('empty-state', !cache.positions.length);
      if (!cache.positions.length) list.textContent = 'No LP positions have been recorded for this wallet yet.';
      else list.append(frag);
    }
    renderPending(userPending, userClaimed);
    renderTimeline(null);
    return ids;
  }

  async function loadWalletBalances() {
    if (!account || !tokenContracts.usdt) return;
    try {
      const [u, r] = await Promise.all([tokenContracts.usdt.balanceOf(account), tokenContracts.rnd.balanceOf(account)]);
      bal.usdt = u; bal.rnd = r;
      setText('usdtBalance', `Wallet: ${human(u, 18, 4)} USDT`); setText('rndBalance', `Wallet: ${human(r, 18, 4)} RND`);
    } catch (e) { bal.usdt = bal.rnd = null; setText('usdtBalance', 'Wallet balance unavailable'); setText('rndBalance', 'Wallet balance unavailable'); }
  }
  async function loadAll(silent) {
    try {
      await Promise.all([loadStats(), account ? loadAccount() : Promise.resolve(), account ? loadWalletBalances() : Promise.resolve()]);
    } catch (e) { resetRead(); if (!silent) toast(parseErr(e), 'error'); }
  }
  // Transaction ke baad: RPC sync hone tak retry, taaki reward/position turant dikhe
  async function refreshAfterTx(positionId) {
    for (let i = 0; i < 10; i++) {
      try {
        await ensureRead();
        const ids = await loadAccount(positionId);
        if (positionId == null || ids.some(x => BigInt(x) === BigInt(positionId))) break;
      } catch (e) { resetRead(); }
      await sleep(1500);
    }
    await loadStats().catch(() => {});
    await loadWalletBalances();
  }

  // ---------------------------------------------------------------- live quote + reward preview
  async function quoteRNDFromUSDT() {
    const seq = ++quoteSeq;
    const clean = cleanAmount($('usdtAmount') && $('usdtAmount').value);
    if (!clean) { if ($('rndAmount')) $('rndAmount').value = ''; hidePreview(); setText('quoteNote', IDLE_NOTE); return; }
    try {
      await ensureRead();
      const priceWei = await readLocker.getSpotPriceRNDInUSDT();
      if (priceWei <= 0n) throw new Error('Live RND price is unavailable.');
      lastPriceWei = priceWei;
      let usdtWei = units(clean, 18);
      let rndWei = usdtWei * E18 / priceWei;
      let cfg = null, pr = null, bumped = false;
      try {
        cfg = await getRewardCfg();
        pr = await readLocker.previewReward(usdtWei, rndWei);
        // Contract floor() karta hai: rounding se ek step kat sakta hai (50 -> 49.9999). Tab 0.01 USDT badha dete hain.
        if (cfg.step > 0n && usdtWei >= cfg.step && pr.userReward < (usdtWei / cfg.step) * cfg.per) {
          const u2 = usdtWei + 10n ** 16n, r2 = u2 * E18 / priceWei;
          const fits = !account || ((bal.usdt == null || u2 <= bal.usdt) && (bal.rnd == null || r2 <= bal.rnd));
          if (fits) {
            const pr2 = await readLocker.previewReward(u2, r2);
            if (pr2.userReward > pr.userReward) { usdtWei = u2; rndWei = r2; pr = pr2; bumped = true; }
          }
        }
      } catch (e) {}
      if (seq !== quoteSeq) return;
      if (rndWei <= 0n) throw new Error('Amount is too small to quote.');
      if (bumped) $('usdtAmount').value = ethers.formatUnits(usdtWei, 18);
      $('rndAmount').value = trimDec(ethers.formatUnits(rndWei, 18), 8);

      let userReward = null, refReward = 0n;
      if (pr) { userReward = pr.userReward; refReward = pr.referralReward; }
      else if (cfg && cfg.step > 0n) { userReward = ((rndWei * priceWei / E18) / cfg.step) * cfg.per; }

      let note = `Live price: 1 RND = ${fmt(toNum(priceWei), 6)} USDT. Final amounts may adjust slightly to the pool ratio (max 0.5% slippage).`;
      if (bumped) note += ' (Rounding ki wajah se reward na kate, isliye USDT me 0.01 add kiya gaya.)';
      let warn = '';
      if (account && bal.usdt != null && usdtWei > bal.usdt) warn = `USDT balance kam hai (wallet: ${human(bal.usdt, 18, 2)}). `;
      if (account && bal.rnd != null && rndWei > bal.rnd) warn += `RND balance kam hai (wallet: ${human(bal.rnd, 18, 2)}). `;
      let pv = '', pvWarn = false;
      if (userReward !== null && userReward > 0n) {
        pv = `🎁 Aapko milega: ${fmt(toNum(userReward), 4)} RND reward (180 din ke lock ke baad claim)`;
        if (refReward > 0n) note += ` Referral reward (referrer ko): ${fmt(toNum(refReward), 4)} RND.`;
      } else if (userReward !== null) {
        pv = '⚠ Is amount par reward nahi milega.'; pvWarn = true;
        if (cfg) note += ` Reward ke liye kam se kam ${fmt(toNum(cfg.step), 2)} USDT matched value chahiye. Liquidity phir bhi add ho sakti hai, par reward 0 rahega.`;
      }
      if (warn) { pv = (pv ? pv + '\n' : '') + `⚠ ${warn.trim()}`; pvWarn = true; }
      if (pv) showPreview(pv, pvWarn); else hidePreview();
      setText('quoteNote', note);
    } catch (e) {
      if (seq === quoteSeq) {
        if ($('rndAmount')) $('rndAmount').value = '';
        hidePreview(); resetRead();
        setText('quoteNote', /config\.js/.test(parseErr(e)) ? parseErr(e) : 'Live RND price read nahi ho paya. Internet check karke amount dobara likhein.');
      }
    }
  }

  async function setMax() {
    if (!account) { toast('Pehle wallet connect karein.'); return connect(); }
    await loadWalletBalances();
    try { if (!lastPriceWei) await loadPrice(); } catch (_) {}
    if (bal.usdt == null || bal.rnd == null || !lastPriceWei) { toast('Balance ya price abhi read nahi ho paya. Thodi der baad try karein.', 'error'); return; }
    const rndAsUsdt = bal.rnd * lastPriceWei / E18 * 990n / 1000n; // RND side par 1% buffer
    let maxU = bal.usdt < rndAsUsdt ? bal.usdt : rndAsUsdt;
    maxU = maxU / 10n ** 16n * 10n ** 16n; // 2 decimal tak neeche round
    if (maxU <= 0n) { toast('Wallet me USDT aur RND dono chahiye.', 'error'); return; }
    $('usdtAmount').value = ethers.formatUnits(maxU, 18).replace(/\.0$/, '');
    quoteRNDFromUSDT();
  }

  async function calculateMinimums(usdtDesired, rndDesired) {
    const pair = new ethers.Contract(A.lpPair, PAIR_ABI, readProvider || browserProvider);
    const [t0, res] = await Promise.all([pair.token0(), pair.getReserves()]);
    const r0 = BigInt(res[0]), r1 = BigInt(res[1]); if (r0 === 0n || r1 === 0n) return [0n, 0n];
    const rndIs0 = sameAddr(t0, A.rnd); const reserveRnd = rndIs0 ? r0 : r1; const reserveUsdt = rndIs0 ? r1 : r0;
    const usdtOptimal = rndDesired * reserveUsdt / reserveRnd; let useUsdt, useRnd;
    if (usdtOptimal <= usdtDesired) { useUsdt = usdtOptimal; useRnd = rndDesired; } else { useUsdt = usdtDesired; useRnd = usdtDesired * reserveRnd / reserveUsdt; }
    return [useUsdt * 995n / 1000n, useRnd * 995n / 1000n];
  }
  async function ensureTokenApproval(which, needed) {
    const token = which === 'usdt' ? tokenContracts.usdt : tokenContracts.rnd;
    const allowance = await token.allowance(account, A.locker);
    if (allowance >= needed) return false;
    const label = which.toUpperCase();
    status('liquidityStatus', `Wallet me ${label} approve karein (sirf pehli baar; agli baar nahi puchhega).`);
    const tx = await token.approve(A.locker, ethers.MaxUint256);
    status('liquidityStatus', `${label} approval submitted. Confirmation ka wait…`, txUrl(tx.hash));
    await tx.wait();
    return true;
  }

  async function addLiquidity() {
    const btn = $('addLiquidityBtn');
    if (adding) return;
    adding = true;
    const setBtn = t => { if (btn) btn.textContent = t; };
    try {
      if (!account) { await ensureBsc(); }
      const c = connectedLocker();
      await ensureRead();
      if (btn) btn.disabled = true; setBtn('Checking…');
      await quoteRNDFromUSDT(); // RND amount live price se fresh
      const u = cleanAmount($('usdtAmount').value), r = cleanAmount($('rndAmount').value);
      if (!u || !r) throw new Error('USDT amount daalein; RND live price se auto-calculate hoga.');
      const [uDec, rDec] = await Promise.all([tokenContracts.usdt.decimals(), tokenContracts.rnd.decimals()]);
      if (Number(uDec) !== 18 || Number(rDec) !== 18) throw new Error('Unexpected token decimals. This interface expects 18-decimal USDT and RND.');
      const ua = units(u, 18), rq = units(r, 18);
      const [ub, rb, bnb] = await Promise.all([tokenContracts.usdt.balanceOf(account), tokenContracts.rnd.balanceOf(account), browserProvider.getBalance(account).catch(() => null)]);
      if (ub < ua) throw new Error(`USDT balance kam hai. Zaroorat ${fmt(u, 4)} USDT, wallet me ${human(ub)} USDT.`);
      if (rb < rq) throw new Error(`RND balance kam hai. Zaroorat ${fmt(r, 4)} RND, wallet me ${human(rb)} RND.`);
      if (bnb !== null && bnb < 10n ** 14n) throw new Error('Gas fee ke liye wallet me BNB nahi hai. Thoda BNB (BEP-20) wallet me daalein.');
      // 0.5% buffer (kam pade to wallet balance tak); extra RND contract wapas refund kar deta hai
      const raBuf = rq * 1005n / 1000n; const ra = raBuf <= rb ? raBuf : rb;

      // Referral
      const existing = await readLocker.getUserInfo(account);
      let ref = zero;
      if (existing.registered) ref = existing.referrer;
      else if (referralFromUrl !== zero && !sameAddr(referralFromUrl, account)) {
        const refInfo = await readLocker.getUserInfo(referralFromUrl);
        if (refInfo.registered) ref = referralFromUrl;
        else if (!confirm('Is referral link wale wallet ne abhi tak register nahi kiya hai, isliye referral jud nahi paayega.\n\nBina referral ke aage badhein?')) throw new Error('Cancelled: transaction nahi bheji gayi.');
      }

      // Reward preview (0 ho to user se confirm)
      let expectedReward = null;
      try {
        const pr = await readLocker.previewReward(ua, rq);
        expectedReward = pr.userReward;
        if (pr.userReward === 0n && !confirm('Is amount par reward calculate nahi ho raha (minimum value se kam).\n\nLiquidity add ho jayegi lekin reward nahi milega. Phir bhi continue karein?')) throw new Error('Cancelled: transaction nahi bheji gayi.');
      } catch (e) { if (/^Cancelled/.test(e.message)) throw e; }

      showBusy('Processing…', 'Aapke wallet me confirmation maanga ja raha hai. Wallet kholkar Confirm dabayein aur wait karein.', ['Approve USDT', 'Approve RND', 'Add Liquidity & Lock', 'Confirmed on BNB Chain']);
      setBusyStep(0); setBtn('Approving USDT…');
      await ensureTokenApproval('usdt', ua);
      setBusyStep(1); setBtn('Approving RND…');
      await ensureTokenApproval('rnd', ra);
      setBusyStep(2);
      const [uMin, rMin] = await calculateMinimums(ua, ra);
      const deadline = Math.floor(Date.now() / 1000) + 1200;

      // Pehle simulate: agar revert hoga to asli wajah yahin dikh jayegi
      try { await c.addLiquidityAndLock.staticCall(ua, ra, uMin, rMin, ref, deadline); }
      catch (e) { if (errCode(e) === 4001) throw e; throw new Error(`Transaction fail hogi: ${parseErr(e)}`); }

      setBtn('Confirm in wallet…'); status('liquidityStatus', 'Wallet me "Add Liquidity & Lock" confirm karein.');
      const tx = await c.addLiquidityAndLock(ua, ra, uMin, rMin, ref, deadline);
      setBusyStep(3); setBtn('Waiting for confirmation…');
      status('liquidityStatus', 'Transaction submitted. BNB Chain confirmation ka wait…', txUrl(tx.hash));
      const receipt = await tx.wait();
      if (!receipt || receipt.status === 0) throw new Error('Transaction fail ho gayi (reverted).');
      setBusyStep(4);

      // Event se position + reward nikaal kar turant dikhate hain
      let detail = '', positionId = null, rewardNum = null;
      try {
        for (const log of receipt.logs) {
          if (!sameAddr(log.address, A.locker)) continue;
          let parsed = null; try { parsed = c.interface.parseLog(log); } catch (e) {}
          if (parsed && parsed.name === 'LiquidityAddedAndLocked') {
            const a = parsed.args; positionId = a.positionId; rewardNum = toNum(a.userReward);
            detail = ` Position #${a.positionId} · ${human(a.usdtUsed)} USDT + ${human(a.rndUsed)} RND locked · Reward: ${human(a.userReward)} RND.`;
            break;
          }
        }
      } catch (e) {}
      if (rewardNum === null && expectedReward !== null) rewardNum = toNum(expectedReward);
      status('liquidityStatus', 'Liquidity added and 180-day position recorded on-chain.' + detail, txUrl(tx.hash), 'success');
      if (rewardNum !== null && rewardNum > 0) {
        showRewardBanner(`🎉 Liquidity lock ho gayi! Aapko ${fmt(rewardNum, 4)} RND reward mil gaya (Pending Rewards me dikh raha hai). 180 din baad claim kar sakenge.`);
        renderPending(lastPending + rewardNum, lastClaimed); // turant UI update
      } else {
        showRewardBanner('✅ Liquidity lock ho gayi! (Is amount par reward nahi tha.)');
      }
      toast('LP position created successfully.', 'success');
      $('usdtAmount').value = ''; $('rndAmount').value = ''; hidePreview();
      setText('quoteNote', IDLE_NOTE);
      hideBusy();
      adding = false;
      await refreshAfterTx(positionId);
    } catch (e) { const m = parseErr(e); status('liquidityStatus', m, null, 'error'); toast(m, 'error'); }
    finally { adding = false; hideBusy(); if (btn) { btn.disabled = false; btn.textContent = 'Add Liquidity & Lock'; } }
  }

  async function registerWallet() {
    try {
      const c = connectedLocker();
      await ensureRead();
      const info = await readLocker.getUserInfo(account);
      if (info.registered) { toast('Wallet pehle se registered hai.'); await loadAccount(); return; }
      let ref = referralFromUrl;
      if (sameAddr(ref, account)) ref = zero;
      if (ref !== zero) { const ri = await readLocker.getUserInfo(ref); if (!ri.registered) ref = zero; }
      showBusy('Registering…', 'Wallet me confirm karein aur wait karein.');
      const tx = await c.register(ref);
      updateBusy('Registration submitted. Confirmation ka wait…', txUrl(tx.hash));
      await tx.wait();
      toast('Wallet registered. Referral link active.', 'success');
      hideBusy();
      await sleep(1200); await loadAll();
    } catch (e) { toast(parseErr(e), 'error'); } finally { hideBusy(); }
  }

  async function claimPosition(id) {
    try {
      const c = connectedLocker();
      await ensureRead();
      const p = await readLocker.getPosition(id);
      const need = p.rewardAmount + p.referralRewardAmount;
      if (need === 0n) { toast('Is position par reward 0 hai.'); return; }
      const reserve = await readLocker.rewardReserveBalance();
      if (reserve < need) { toast(`Contract ke reward reserve me abhi itna RND nahi hai (zaroorat ${human(need)} RND). Reward funding ke baad claim karein.`, 'error'); return; }
      if (!confirm(`LP position #${id} ka reward claim karein?\nUser + referrer (agar hai) dono ko payment jayega.`)) return;
      showBusy('Claiming rewards…', 'Wallet me confirm karein aur wait karein.');
      const tx = await c.claimRewards(id);
      updateBusy('Claim submitted. Confirmation ka wait…', txUrl(tx.hash));
      await tx.wait(); toast('Reward claim confirmed.', 'success'); hideBusy();
      await sleep(1200); await loadAll();
    } catch (e) { toast(parseErr(e), 'error'); } finally { hideBusy(); }
  }

  async function withdrawPosition(id) {
    try {
      const c = connectedLocker();
      if (!confirm(`LP position #${id} withdraw karein?\nContract liquidity hata kar USDT aur RND aapke wallet me bhej dega.`)) return;
      await ensureRead();
      const p = await readLocker.getPosition(id);
      const s = await getPoolShare(p.lpAmount);
      const minU = s.usdtWei * 98n / 100n, minR = s.rndWei * 98n / 100n; // 2% slippage protection
      const deadline = Math.floor(Date.now() / 1000) + 1200;
      showBusy('Withdrawing LP…', 'Wallet me confirm karein aur wait karein.');
      const tx = await c.withdrawLP(id, minU, minR, deadline);
      updateBusy('Withdrawal submitted. Confirmation ka wait…', txUrl(tx.hash));
      await tx.wait(); toast('LP withdrawal confirmed.', 'success'); hideBusy();
      await sleep(1200); await loadAll();
    } catch (e) { toast(parseErr(e), 'error'); } finally { hideBusy(); }
  }

  // ---------------------------------------------------------------- activity / history
  // Positions + referral records se poori timeline (hamesha complete), aur haal ke blocks se tx links.
  function renderTimeline(txMap) {
    const box = $('historyList'); if (!box || !account) return;
    const now = Date.now() / 1000;
    const dur = rewardCfg ? Number(rewardCfg.dur) : 180 * 86400;
    const tx = txMap || box._txMap || new Map(); box._txMap = tx;
    const rows = [];
    if (cache.info && cache.info.registered && Number(cache.info.registeredAt) > 0) rows.push({ t: Number(cache.info.registeredAt), name: 'Wallet registered', info: cache.info.referrer === zero ? 'No referrer' : `Referrer ${short(cache.info.referrer)}`, key: 'UserRegistered:' });
    for (const { id, p } of cache.positions) {
      rows.push({ t: Number(p.lockedAt), name: `Liquidity locked · #${id}`, info: `${human(p.usdtAdded, 18, 2)} USDT + ${human(p.rndAdded, 18, 2)} RND · reward ${human(p.rewardAmount, 18, 2)} RND`, key: `LiquidityAddedAndLocked:${id}` });
      const unlock = Number(p.unlockAt);
      rows.push({ t: unlock, name: unlock > now ? `Unlocks · #${id}` : `Unlocked · #${id}`, info: unlock > now ? `${timeLeft(unlock - now)} left` : 'Claim / withdraw available', future: unlock > now });
      if (p.rewardsClaimed) rows.push({ t: null, name: `Rewards claimed · #${id}`, info: `${human(p.rewardAmount, 18, 2)} RND`, key: `RewardsClaimed:${id}` });
      if (p.lpWithdrawn) rows.push({ t: null, name: `LP withdrawn · #${id}`, info: `${human(p.lpAmount, 18, 4)} LP`, key: `LPWithdrawn:${id}` });
    }
    for (const { r } of cache.refRecs) {
      rows.push({ t: Number(r.unlockAt) - dur, name: `Referral reward · #${r.positionId}`, info: `${human(r.amount, 18, 2)} RND from ${short(r.referredUser)} · ${r.claimed ? 'Claimed' : 'Pending'}`, key: `ReferralRewardAccrued:${r.positionId}` });
    }
    rows.forEach(x => { const hit = x.key && tx.get(x.key); if (hit) { x.hash = hit.hash; if (!x.t && hit.ts) x.t = hit.ts; } });
    rows.sort((a, b) => (b.t || now) - (a.t || now));
    box.innerHTML = '';
    box.classList.toggle('empty-state', !rows.length);
    if (!rows.length) { box.textContent = 'Is wallet ki koi activity abhi nahi hai.'; return; }
    for (const x of rows) {
      const row = make('div', 'history-row' + (x.future ? ' future' : ''));
      row.append(make('b', '', x.name), make('span', '', x.info), make('span', '', x.t ? fmtDate(x.t) : '—'));
      row.append(x.hash ? linkTo(txUrl(x.hash), 'View tx ↗') : make('span', 'muted', x.future ? 'Upcoming' : ''));
      box.append(row);
    }
  }
  async function loadHistory() {
    const btn = $('historyBtn');
    try {
      if (!account) { await ensureBsc(); if (!account) return; }
      if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }
      await ensureRead(); await getRewardCfg().catch(() => {});
      await loadAccount();
      const end = await readProvider.getBlockNumber();
      const chunk = Math.max(500, Number(C.historyChunk) || 5000), maxChunks = Math.max(1, Number(C.historyMaxChunks) || 24);
      const floor = Number(C.deploymentBlock) > 0 ? Number(C.deploymentBlock) : Math.max(0, end - chunk * maxChunks);
      const ranges = [];
      for (let to = end; to >= floor && ranges.length < maxChunks * 4; to -= chunk) ranges.push([Math.max(floor, to - chunk + 1), to]);
      const iface = readLocker.interface, me = account.toLowerCase();
      const map = new Map(); let ok = 0;
      const blockTs = new Map();
      for (let i = 0; i < ranges.length; i += 4) {
        const part = ranges.slice(i, i + 4);
        const res = await Promise.all(part.map(([f, t]) => readProvider.getLogs({ address: A.locker, fromBlock: f, toBlock: t }).then(l => { ok++; return l; }).catch(() => [])));
        for (const logs of res) for (const log of logs) {
          let ev; try { ev = iface.parseLog(log); } catch (_) { continue; }
          if (!ev) continue;
          const a = ev.args, n = ev.name;
          const mine = [a.user, a.referrer, a.referredUser].some(v => v && String(v).toLowerCase() === me);
          if (!mine) continue;
          const pid = a.positionId != null ? String(a.positionId) : '';
          const key = `${n}:${pid}`;
          if (!map.has(key)) map.set(key, { hash: log.transactionHash, block: log.blockNumber });
        }
        if (btn) btn.textContent = `Scanning… ${Math.min(100, Math.round(((i + 4) / ranges.length) * 100))}%`;
      }
      // Withdraw/claim ke liye block time
      await Promise.all([...map.values()].slice(0, 20).map(async v => {
        if (!blockTs.has(v.block)) { try { const b = await readProvider.getBlock(v.block); blockTs.set(v.block, b && b.timestamp); } catch (_) {} }
        v.ts = blockTs.get(v.block);
      }));
      renderTimeline(map);
      if (!ok) toast('Tx links ke liye RPC logs abhi available nahi. Timeline positions se dikhayi gayi hai.');
      else if (!map.size) toast(`Haal ke ${fmt(end - floor, 0)} blocks me koi tx nahi mila. Purani tx ke liye config.js me deploymentBlock set karein.`);
    } catch (e) { toast(parseErr(e), 'error'); }
    finally { if (btn) { btn.disabled = false; btn.textContent = '↻ Load tx links'; } }
  }

  // ---------------------------------------------------------------- referral
  async function copyText(v) {
    try { await navigator.clipboard.writeText(v); return true; }
    catch (e) {
      try { const t = make('textarea'); t.value = v; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;top:0;opacity:0'; document.body.append(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok; } catch (_) { return false; }
    }
  }
  async function copyReferral() {
    if (!account) { toast('Pehle wallet connect karein.'); return; }
    const ok = await copyText(`${SITE}?ref=${account}`);
    if (!ok) { const inp = $('referralLink'); if (inp) { inp.focus(); inp.select(); } toast('Copy nahi ho paya — link select hai, khud copy karein.', 'error'); return; }
    if (cache.info && !cache.info.registered) toast('Link copy ho gaya. Note: referral reward ke liye pehle "Activate referral link" karein.');
    else toast('Referral link copied.', 'success');
  }
  function initReferral() {
    const q = new URLSearchParams(location.search).get('ref');
    const ref = normAddr(q);
    if (ref && ref !== zero) { referralFromUrl = ref; ls.set('rnd_ref', ref); }
    else { const s = normAddr(ls.get('rnd_ref')); if (s && s !== zero) referralFromUrl = s; }
  }

  async function addTokenToWallet() {
    try {
      if (!account) await ensureBsc();
      if (!injected) return;
      await injected.request({ method: 'wallet_watchAsset', params: { type: 'ERC20', options: { address: A.rnd, symbol: C.rndSymbol || 'RND', decimals: 18, image: C.rndLogo } } });
      toast('RND token wallet me add karne ki request bheji gayi.', 'success');
    } catch (e) { if (e && e.rndCancelled) return; toast(parseErr(e), 'error'); }
  }

  // ---------------------------------------------------------------- wallet events
  function clearWalletSession(message) {
    account = null; signer = null; locker = null; browserProvider = null;
    tokenContracts.usdt = null; tokenContracts.rnd = null; bal.usdt = bal.rnd = null;
    cache.info = null; cache.positions = []; cache.refRecs = []; accountSeq++;
    setConnectedUI();
    setText('usdtBalance', 'Wallet balance: Connect wallet'); setText('rndBalance', 'Wallet balance: Connect wallet');
    const list = $('positionsList'); if (list) { list.classList.add('empty-state'); list.textContent = message || 'Wallet disconnected. Connect again.'; }
    ['positionCount', 'myPending', 'myReferrer', 'directCount', 'refRecordCount', 'refPending', 'refClaimed', 'claimedTotal'].forEach(id => setText(id, '—'));
    const big = $('rewardPendingBig'); if (big) { big.textContent = '— '; big.append(make('small', '', 'RND')); }
    const rl = $('referredList'); if (rl) { rl.classList.add('empty-state'); rl.textContent = 'Connect wallet to view your direct referrals.'; }
    const lg = $('referralLedger'); if (lg) { lg.classList.add('empty-state'); lg.textContent = 'No referral records loaded.'; }
    const h = $('historyList'); if (h) { h.classList.add('empty-state'); h._txMap = null; h.textContent = 'Connect your wallet to see your activity.'; }
    lastPending = 0; lastClaimed = 0;
  }
  const onAccounts = accs => {
    if (!accs || !accs.length) { clearWalletSession(); return; }
    if (sameAddr(accs[0], account)) return;
    clearWalletSession('Wallet account changed. Updating account data…');
    if (boundWalletProvider) setupWallet(boundWalletProvider, true).catch(e => toast(parseErr(e), 'error'));
  };
  const onChain = () => location.reload();
  const onDisconnect = err => { if (err && err.code === 1013) return; clearWalletSession(); };
  function unbindWalletEvents() {
    const p = boundWalletProvider; boundWalletProvider = null;
    if (p && p.removeListener) { try { p.removeListener('accountsChanged', onAccounts); p.removeListener('chainChanged', onChain); p.removeListener('disconnect', onDisconnect); } catch (_) {} }
  }
  function bindWalletEvents(provider) {
    if (!provider || boundWalletProvider === provider) return;
    unbindWalletEvents();
    boundWalletProvider = provider;
    if (!provider.on) return;
    provider.on('accountsChanged', onAccounts);
    provider.on('chainChanged', onChain);
    provider.on('disconnect', onDisconnect);
  }

  // ---------------------------------------------------------------- init
  ensureMaxBtn(); ensurePriceSlot();
  on('connectBtn', 'click', onConnectClick);
  on('heroConnectBtn', 'click', () => account ? document.getElementById('liquidity').scrollIntoView({ behavior: 'smooth' }) : connect());
  on('addLiquidityBtn', 'click', addLiquidity);
  on('copyReferralBtn', 'click', copyReferral);
  on('refreshBtn', 'click', async () => { const b = $('refreshBtn'); if (b) b.disabled = true; resetRead(); await loadAll(); if (b) b.disabled = false; if (!account) toast('Protocol stats refreshed. Apni positions ke liye wallet connect karein.'); });
  on('historyBtn', 'click', loadHistory);
  on('maxBtn', 'click', setMax);
  on('addTokenBtn', 'click', addTokenToWallet);
  on('shareWhatsApp', 'click', e => { if (!account) { e.preventDefault(); toast('Pehle wallet connect karein.'); } });
  on('usdtAmount', 'input', () => { clearTimeout(quoteTimer); quoteTimer = setTimeout(quoteRNDFromUSDT, 350); });
  on('usdtAmount', 'keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addLiquidity(); } });
  setText('year', new Date().getFullYear());
  const nav = $('mainNav'), mt = $('menuToggle');
  on('menuToggle', 'click', () => { const open = nav.classList.toggle('open'); if (mt) mt.setAttribute('aria-expanded', String(open)); });
  document.querySelectorAll('#mainNav a').forEach(a => a.addEventListener('click', () => { nav.classList.remove('open'); if (mt) mt.setAttribute('aria-expanded', 'false'); }));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && nav && nav.classList.contains('open')) { nav.classList.remove('open'); if (mt) mt.setAttribute('aria-expanded', 'false'); } });

  // Scroll par nav me current section highlight
  try {
    const links = [...document.querySelectorAll('#mainNav a[href^="#"]')];
    const secs = links.map(a => document.querySelector(a.getAttribute('href'))).filter(Boolean);
    let raf = 0;
    const spy = () => {
      raf = 0;
      const line = window.innerHeight * 0.4;
      let cur = secs[0];
      for (const s of secs) if (s.getBoundingClientRect().top <= line) cur = s;
      links.forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#' + cur.id));
    };
    if (secs.length) { window.addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(spy); }, { passive: true }); spy(); }
  } catch (_) {}

  initReferral(); setConnectedUI();
  loadStats().catch(e => { resetRead(); setText('totalLp', 'Unavailable'); toast(parseErr(e), 'error'); });

  (async () => {
    let autoConnect = false;
    try {
      const params = new URLSearchParams(location.search);
      if (params.get('rndwc') === '1') {
        params.delete('rndwc');
        const clean = location.pathname + (params.toString() ? '?' + params.toString() : '') + location.hash;
        history.replaceState(null, '', clean);
        autoConnect = true;
      }
    } catch (e) {}
    if (autoConnect) { setTimeout(connect, 700); return; }
    // Pehle se allow kiya hua wallet ho to bina popup ke dobara connect
    try {
      const p = window.RNDWallet && window.RNDWallet.eager ? await window.RNDWallet.eager() : null;
      if (p && !account) await setupWallet(p, true);
    } catch (e) {}
  })();

  // Auto refresh: referrer ko naye referral reward bina reload ke dikhte hain
  let tick = 0;
  setInterval(() => {
    if (document.hidden || isBusy() || adding) return;
    tick++;
    if (account) loadAll(true);
    else if (tick % 2 === 0) loadStats().catch(() => resetRead());
  }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && account && !isBusy() && !adding) loadAll(true); });
})();
