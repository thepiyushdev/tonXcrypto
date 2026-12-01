const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

const { SUPABASE_URL, SUPABASE_KEY, ADMIN_PASS, BOT_TOKEN } = process.env;
if (!SUPABASE_URL || !SUPABASE_KEY) console.warn('[tonXcrypto] SUPABASE_URL / SUPABASE_KEY are not set');
const db = createClient(SUPABASE_URL || 'https://placeholder.supabase.co', SUPABASE_KEY || 'missing', {
  auth: { persistSession: false },
});

const DAY = 864e5;
const CARD_DAYS = 30;
const CARDS = {
  copper:   { name: 'Copper',            price: 5,   daily: 2.5, pct: 50 },
  ruby:     { name: 'Ruby',              price: 10,  daily: 4,   pct: 40 },
  sapphire: { name: 'Sapphire',          price: 25,  daily: 8,   pct: 32 },
  platinum: { name: 'Platinum Limited',  price: 50,  daily: 17,  pct: 34 },
  gold:     { name: 'Gold',              price: 100, daily: 35,  pct: 35 },
  obsidian: { name: 'Obsidian',          price: 250, daily: 80,  pct: 32 },
  diamond:  { name: 'Diamond',           price: 500, daily: 130, pct: 26 },
};
const DEFAULTS = {
  id: 1, monetag_zone_id: '', ad_reward: 0.005, daily_ad_limit: 20, min_deposit: 5, min_withdraw: 30,
  withdraw_fee: 5, referral_bonus: 0.05, referral_commission: 15, bot_username: 'Tonxcryptoo_bot',
  ton_address: '', ton_qr_url: '', usdt_address: '', usdt_qr_url: '',
};
const NUM_KEYS = ['ad_reward', 'daily_ad_limit', 'min_deposit', 'min_withdraw', 'withdraw_fee', 'referral_bonus', 'referral_commission'];
const TXT_KEYS = ['monetag_zone_id', 'bot_username', 'ton_address', 'ton_qr_url', 'usdt_address', 'usdt_qr_url'];

const num = (v) => Number(v) || 0;
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const err = (status, message) => Object.assign(new Error(message), { status });
const clean = (v, n) => String(v ?? '').trim().slice(0, n);

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

const h = (fn) => async (req, res) => {
  try {
    res.json(await fn(req, res));
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    if (e.code === '23514') return res.status(400).json({ error: 'Insufficient balance' });
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
};

function verifyInitData(initData) {
  if (!initData) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  p.delete('hash');
  const str = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const key = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest();
  if (crypto.createHmac('sha256', key).update(str).digest('hex') !== hash) return null;
  try { return JSON.parse(p.get('user')); } catch { return null; }
}

function who(req) {
  const b = req.body || {};
  if (BOT_TOKEN) {
    const u = verifyInitData(b.initData);
    if (!u) throw err(401, 'Invalid Telegram session');
    return { id: String(u.id), username: u.username || null, first_name: u.first_name || null };
  }
  const id = String(b.tgId || '').replace(/[^\w-]/g, '').slice(0, 32);
  if (!id) throw err(400, 'Missing user');
  return { id, username: clean(b.username, 64) || null, first_name: clean(b.first_name, 64) || null };
}

async function getSettings() {
  const { data } = await db.from('settings').select('*').eq('id', 1).maybeSingle();
  return { ...DEFAULTS, ...(data || {}) };
}
async function getUser(id) {
  const { data, error } = await db.from('users').select('*').eq('tg_id', id).maybeSingle();
  if (error) throw error;
  return data;
}
async function saveUser(u, patch) {
  const { data, error } = await db.from('users').update({ ...patch, ver: u.ver + 1 })
    .eq('tg_id', u.tg_id).eq('ver', u.ver).select().maybeSingle();
  if (error) throw error;
  if (!data) throw err(409, 'Busy, please try again');
  return data;
}
async function adj(id, o) {
  const { data, error } = await db.rpc('adjust_user', {
    p_tg: id, p_balance: o.b || 0, p_deposit: o.d || 0, p_total_deposited: o.td || 0,
    p_total_withdrawn: o.tw || 0, p_ref_count: o.rc || 0, p_ref_earned: o.re || 0,
  });
  if (error) throw error;
  return data;
}
const act = (u, text, amt) => [{ t: Date.now(), text, amt: amt ?? null }, ...(u.activity || [])].slice(0, 20);
const pending = (c, now) => Math.max(0, Math.min(now, c.expires) - c.last) / DAY * c.daily;
const today = () => new Date().toISOString().slice(0, 10);

async function view(id, extra = {}) {
  const [u, s, t, wds] = await Promise.all([
    getUser(id), getSettings(), db.from('tasks').select('*').eq('active', true).order('id'),
    db.from('withdrawals').select('*').eq('tg_id', id).order('id', { ascending: false }).limit(20),
  ]);
  const now = Date.now();
  const cards = (u.cards || []).filter((c) => c.last < c.expires);
  return {
    user: {
      tg_id: u.tg_id, username: u.username, first_name: u.first_name,
      balance: r6(num(u.balance)), deposit_balance: r6(num(u.deposit_balance)),
      total_deposited: r6(num(u.total_deposited)), total_withdrawn: r6(num(u.total_withdrawn)),
      referral_count: u.referral_count, referral_earned: r6(num(u.referral_earned)),
      bronze_claimed: u.bronze_claimed, ads_today: u.ads_date === today() ? u.ads_today : 0,
      activity: u.activity || [],
    },
    cards,
    daily: r6(cards.filter((c) => c.expires > now).reduce((a, c) => a + c.daily, 0)),
    pending: r6(cards.reduce((a, c) => a + pending(c, now), 0)),
    serverTime: now,
    settings: s,
    tasks: (t.data || []).map((x) => ({ ...x, done: (u.done_tasks || []).includes(x.id) })),
    withdrawals: wds.data || [],
    catalog: CARDS,
    ...extra,
  };
}

app.post('/api/init', h(async (req) => {
  const w = who(req);
  let u = await getUser(w.id);
  if (!u) {
    const s = await getSettings();
    const refId = clean(req.body.ref, 40).replace(/^ref_/, '').replace(/[^\w-]/g, '');
    const by = refId && refId !== w.id && (await getUser(refId)) ? refId : null;
    const { data, error } = await db.from('users')
      .insert({ tg_id: w.id, username: w.username, first_name: w.first_name, referred_by: by }).select().single();
    if (error && error.code !== '23505') throw error;
    if (data && by) {
      const bonus = num(s.referral_bonus);
      await adj(by, { b: bonus, rc: 1, re: bonus });
    }
  }
  return view(w.id);
}));

app.post('/api/claim-bronze', h(async (req) => {
  const w = who(req);
  const u = await getUser(w.id);
  if (!u) throw err(404, 'User not found');
  if (u.bronze_claimed) throw err(400, 'Bronze card already claimed');
  const name = clean(req.body.name, 20).replace(/[^\p{L}\p{N} ._-]/gu, '') || w.first_name || 'Miner';
  const now = Date.now();
  const card = { uid: crypto.randomUUID(), type: 'bronze', name, price: 0, daily: 0.05, started: now, last: now, expires: now + CARD_DAYS * DAY };
  await saveUser(u, { bronze_claimed: true, cards: [...(u.cards || []), card], activity: act(u, 'Claimed free Bronze card') });
  return view(w.id);
}));

app.post('/api/collect', h(async (req) => {
  const w = who(req);
  const u = await getUser(w.id);
  if (!u) throw err(404, 'User not found');
  const now = Date.now();
  const total = r6((u.cards || []).reduce((a, c) => a + pending(c, now), 0));
  if (total < 0.0001) throw err(400, 'Nothing to collect yet');
  const cards = (u.cards || []).map((c) => ({ ...c, last: Math.min(now, c.expires) })).filter((c) => c.last < c.expires);
  await saveUser(u, { cards, activity: act(u, 'Mining collected', total) });
  await adj(w.id, { b: total });
  return view(w.id, { collected: total });
}));

app.post('/api/buy-card', h(async (req) => {
  const w = who(req);
  const card = CARDS[req.body.type];
  if (!card) throw err(400, 'Unknown card');
  const u = await getUser(w.id);
  if (!u) throw err(404, 'User not found');
  const dep = num(u.deposit_balance);
  const fromDep = Math.min(dep, card.price);
  const fromBal = r6(card.price - fromDep);
  if (fromDep + num(u.balance) < card.price) throw err(400, 'Insufficient balance. Please deposit first.');
  await adj(w.id, { d: -fromDep, b: -fromBal });
  const now = Date.now();
  const name = clean(req.body.name, 20).replace(/[^\p{L}\p{N} ._-]/gu, '') || card.name;
  const item = { uid: crypto.randomUUID(), type: req.body.type, name, price: card.price, daily: card.daily, started: now, last: now, expires: now + CARD_DAYS * DAY };
  try {
    await saveUser(u, { cards: [...(u.cards || []), item], activity: act(u, `Bought ${card.name} card`, -card.price) });
  } catch (e) {
    await adj(w.id, { d: fromDep, b: fromBal });
    throw e;
  }
  if (u.referred_by) {
    const s = await getSettings();
    const com = r6(card.price * num(s.referral_commission) / 100);
    if (com > 0) await adj(u.referred_by, { b: com, re: com }).catch(() => {});
  }
  return view(w.id);
}));

app.post('/api/task-complete', h(async (req) => {
  const w = who(req);
  const u = await getUser(w.id);
  if (!u) throw err(404, 'User not found');
  const id = Number(req.body.taskId);
  const { data: t } = await db.from('tasks').select('*').eq('id', id).eq('active', true).maybeSingle();
  if (!t) throw err(404, 'Task not found');
  if ((u.done_tasks || []).includes(id)) throw err(400, 'Task already completed');
  const reward = num(t.reward);
  await saveUser(u, { done_tasks: [...(u.done_tasks || []), id], activity: act(u, `Task: ${t.title}`, reward) });
  await adj(w.id, { b: reward });
  return view(w.id, { reward });
}));

app.post('/api/watch-ad', h(async (req) => {
  const w = who(req);
  const [u, s] = await Promise.all([getUser(w.id), getSettings()]);
  if (!u) throw err(404, 'User not found');
  if (!s.monetag_zone_id) throw err(400, 'Ads are not available right now');
  const count = u.ads_date === today() ? u.ads_today : 0;
  if (count >= s.daily_ad_limit) throw err(400, 'Daily ad limit reached');
  if (Date.now() - num(u.last_ad) < 15000) throw err(429, 'Please wait a few seconds');
  const reward = num(s.ad_reward);
  await saveUser(u, { ads_today: count + 1, ads_date: today(), last_ad: Date.now(), activity: act(u, 'Watched an ad', reward) });
  await adj(w.id, { b: reward });
  return view(w.id, { reward });
}));

app.post('/api/deposit-request', h(async (req) => {
  const w = who(req);
  const [u, s] = await Promise.all([getUser(w.id), getSettings()]);
  if (!u) throw err(404, 'User not found');
  const amount = r6(num(req.body.amount));
  const method = ['TON', 'USDT_BEP20'].includes(req.body.method) ? req.body.method : null;
  const tx = clean(req.body.txHash, 200);
  if (!method) throw err(400, 'Invalid method');
  if (amount < num(s.min_deposit)) throw err(400, `Minimum deposit is $${s.min_deposit}`);
  if (!tx) throw err(400, 'Tx Hash / Memo is required');
  const { count } = await db.from('deposits').select('id', { count: 'exact', head: true }).eq('tg_id', w.id).eq('status', 'pending');
  if (count >= 5) throw err(400, 'Too many pending deposits');
  const { error } = await db.from('deposits').insert({ tg_id: w.id, amount, method, tx_hash: tx });
  if (error) throw error;
  await saveUser(u, { activity: act(u, 'Deposit submitted', amount) }).catch(() => {});
  return view(w.id, { message: 'Deposit submitted. It will be credited after review.' });
}));

app.post('/api/withdraw-request', h(async (req) => {
  const w = who(req);
  const [u, s] = await Promise.all([getUser(w.id), getSettings()]);
  if (!u) throw err(404, 'User not found');
  const amount = r6(num(req.body.amount));
  const method = ['USDT_BEP20', 'USDT_TON'].includes(req.body.method) ? req.body.method : null;
  const address = clean(req.body.address, 120);
  if (!method) throw err(400, 'Invalid method');
  if (address.length < 10) throw err(400, 'Enter a valid wallet address');
  if (num(u.total_deposited) < num(s.min_deposit)) throw err(400, `Withdrawals require a confirmed deposit of at least $${s.min_deposit}`);
  if (amount < num(s.min_withdraw)) throw err(400, `Minimum withdrawal is $${s.min_withdraw}`);
  if (amount > num(u.balance)) throw err(400, 'Insufficient balance');
  const fee = r6(amount * num(s.withdraw_fee) / 100);
  await adj(w.id, { b: -amount });
  const { error } = await db.from('withdrawals').insert({ tg_id: w.id, amount, fee, method, address });
  if (error) { await adj(w.id, { b: amount }); throw error; }
  await saveUser(await getUser(w.id), { activity: act(u, 'Withdrawal requested', -amount) }).catch(() => {});
  return view(w.id, { message: 'Withdrawal requested.' });
}));

app.post('/api/support', h(async (req) => {
  const w = who(req);
  const u = await getUser(w.id);
  if (!u) throw err(404, 'User not found');
  const txHash = clean(req.body.txHash, 200);
  const note = clean(req.body.note, 500);
  const shot = typeof req.body.screenshot === 'string' ? req.body.screenshot : '';
  if (!txHash) throw err(400, 'Transaction ID / Hash is required');
  if (!/^data:image\/(jpeg|jpg|png|webp|gif);base64,/i.test(shot)) throw err(400, 'A screenshot image is required');
  if (shot.length > 1.5 * 1024 * 1024) throw err(400, 'Screenshot is too large');
  const { count } = await db.from('support_tickets').select('id', { count: 'exact', head: true }).eq('tg_id', w.id).eq('status', 'open');
  if (count >= 5) throw err(400, 'You already have several open requests. Please wait for support to reply.');
  const { error } = await db.from('support_tickets').insert({
    tg_id: w.id, username: w.username || u.username || null, tx_hash: txHash, note, screenshot: shot, status: 'open',
  });
  if (error) throw error;
  return { ok: true, message: 'Payment proof sent to support!' };
}));

const admin = (req, res, next) => {
  if (!ADMIN_PASS) return res.status(503).json({ error: 'ADMIN_PASS is not configured' });
  const a = Buffer.from(String(req.get('x-admin-pass') || ''));
  const b = Buffer.from(ADMIN_PASS);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Wrong password' });
  next();
};

app.get('/api/admin/data', admin, h(async () => {
  const [settings, tasks, deps, wds, users, tix] = await Promise.all([
    getSettings(),
    db.from('tasks').select('*').order('id', { ascending: false }),
    db.from('deposits').select('*').eq('status', 'pending').order('id'),
    db.from('withdrawals').select('*').eq('status', 'pending').order('id'),
    db.from('users').select('tg_id', { count: 'exact', head: true }),
    db.from('support_tickets').select('*').eq('status', 'open').order('id', { ascending: false }).limit(50),
  ]);
  return { settings, tasks: tasks.data || [], deposits: deps.data || [], withdrawals: wds.data || [], users: users.count || 0, tickets: tix.data || [] };
}));

app.post('/api/admin/settings', admin, h(async (req) => {
  const patch = { id: 1 };
  for (const k of NUM_KEYS) if (k in req.body) patch[k] = Math.max(0, num(req.body[k]));
  for (const k of TXT_KEYS) if (k in req.body) patch[k] = clean(req.body[k], 300);
  const { error } = await db.from('settings').upsert(patch);
  if (error) throw error;
  return { settings: await getSettings() };
}));

app.post('/api/admin/tasks', admin, h(async (req) => {
  const title = clean(req.body.title, 100);
  const url = clean(req.body.url, 500);
  if (!title || !/^https?:\/\//i.test(url)) throw err(400, 'Title and a valid http(s) URL are required');
  const { error } = await db.from('tasks').insert({ title, url, reward: Math.max(0, num(req.body.reward)) });
  if (error) throw error;
  return { ok: true };
}));

app.delete('/api/admin/tasks', admin, h(async (req) => {
  const id = Number(req.query.id || req.body?.id);
  if (!id) throw err(400, 'Missing id');
  const { error } = await db.from('tasks').delete().eq('id', id);
  if (error) throw error;
  return { ok: true };
}));

async function claim(table, id, action) {
  const { data, error } = await db.from(table).update({ status: action === 'approve' ? 'approved' : 'rejected' })
    .eq('id', Number(id)).eq('status', 'pending').select().maybeSingle();
  if (error) throw error;
  if (!data) throw err(409, 'Request not found or already processed');
  return data;
}

app.post('/api/admin/deposit-action', admin, h(async (req) => {
  const { id, action } = req.body;
  if (!['approve', 'reject'].includes(action)) throw err(400, 'Invalid action');
  const d = await claim('deposits', id, action);
  if (action === 'approve') await adj(d.tg_id, { d: num(d.amount), td: num(d.amount) });
  return { ok: true };
}));

app.post('/api/admin/withdraw-action', admin, h(async (req) => {
  const { id, action } = req.body;
  if (!['approve', 'reject'].includes(action)) throw err(400, 'Invalid action');
  const w = await claim('withdrawals', id, action);
  if (action === 'approve') {
    await adj(w.tg_id, { tw: num(w.amount) });
    if (BOT_TOKEN) {
      const amt = num(w.amount), fee = num(w.fee), net = Math.max(0, amt - fee);
      const method = String(w.method || '').replace('_', ' ');
      await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: w.tg_id,
          text: `✅ Withdrawal Successful!\n\nAmount: ${amt.toFixed(2)}\nFee: ${fee.toFixed(2)}\nYou received: ${net.toFixed(2)}\nMethod: ${method}\n\nThank you for using TonXCrypto! 🚀`,
        }),
      }).catch(() => {});
    }
  } else {
    await adj(w.tg_id, { b: num(w.amount) });
  }
  return { ok: true };
}));

app.post('/api/admin/support-resolve', admin, h(async (req) => {
  const id = Number(req.body.id);
  if (!id) throw err(400, 'Missing id');
  const { error } = await db.from('support_tickets').update({ status: 'resolved' }).eq('id', id);
  if (error) throw error;
  return { ok: true };
}));

const WEBAPP_URL = process.env.WEBAPP_URL || 'https://ton-xcrypto.vercel.app';
app.post('/api/webhook', async (req, res) => {
  try {
    const m = req.body && req.body.message;
    const text = m && typeof m.text === 'string' ? m.text.trim() : '';
    if (BOT_TOKEN && m && m.chat && /^\/start(@\w+)?(\s|$)/.test(text)) {
      const ref = (text.split(/\s+/)[1] || '').replace(/[^\w-]/g, '').slice(0, 40);
      const url = ref.startsWith('ref_') ? `${WEBAPP_URL}?ref=${ref}` : WEBAPP_URL;
      if (m.from && m.from.id) {
        const uid = String(m.from.id);
        const existing = await getUser(uid);
        if (!existing) {
          const s = await getSettings();
          const refId = ref.replace(/^ref_/, '');
          const by = refId && refId !== uid && (await getUser(refId)) ? refId : null;
          const { data } = await db.from('users').insert({
            tg_id: uid, username: m.from.username || null, first_name: m.from.first_name || null, referred_by: by
          }).select().maybeSingle();
          if (data && by) {
            const bonus = num(s.referral_bonus);
            await adj(by, { b: bonus, rc: 1, re: bonus }).catch(() => {});
          }
        }
      }
      const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: m.chat.id,
          text: '⚡ Welcome to TonXCrypto!\n\nClaim your FREE Bronze Mining Card ($0.05/day), complete tasks, and earn daily rewards.',
          reply_markup: { inline_keyboard: [[{ text: '🚀 Open TonXCrypto', web_app: { url } }]] },
        }),
      });
      if (!r.ok) console.error('[webhook] sendMessage failed', r.status);
    }
  } catch (e) {
    console.error('[webhook]', e.message);
  }
  res.sendStatus(200);
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));
app.use(express.static(path.join(__dirname, 'public')));

module.exports = app;

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => console.log(`tonXcrypto running on http://localhost:${PORT}`));
}
