/* Plan comment pins: shared by the sheets page (plan-004-comments.html) and the walk-through.
   window.PC_CFG = {api, key, rev, walk, sheets}. Talks to JobHub's public /api/plan-comments/<key>.
   Andrew sees every new comment as a push; he marks them Fixed / Won't change. */
(function(){
const CFG = window.PC_CFG || {};
const API = CFG.api + '/api/plan-comments/' + CFG.key;
const qs = new URLSearchParams(location.search);
const TEST = qs.get('test');                       // ?test=1 (no push) / ?test=push (one push, marked TEST): review only
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const when = t => { const d = new Date(t); return d.toLocaleDateString(undefined, {month:'short', day:'numeric'}) + ' ' +
  d.toLocaleTimeString(undefined, {hour:'numeric', minute:'2-digit'}); };
const css = `
.pc-dim{position:fixed;inset:0;background:rgba(20,25,30,.45);z-index:50;display:flex;align-items:flex-end;justify-content:center}
.pc-box{background:#fff;width:100%;max-width:560px;max-height:86vh;overflow:auto;border-radius:16px 16px 0 0;padding:16px 16px calc(16px + env(safe-area-inset-bottom));
  box-shadow:0 -4px 20px rgba(0,0,0,.2);font:15px -apple-system,system-ui,sans-serif;color:#1d1d1f;-webkit-user-select:text;user-select:text}
.pc-box h3{margin:0 0 8px;font-size:17px}.pc-box .pc-sub{color:#666;font-size:13px;margin:0 0 10px}
.pc-box input[type=text],.pc-box textarea{width:100%;box-sizing:border-box;font:16px -apple-system,system-ui,sans-serif;padding:10px;border:1px solid #bbb;border-radius:10px;margin:0 0 8px}
.pc-box textarea{min-height:90px}
.pc-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:0 0 8px}
.pc-btn{font:15px -apple-system,system-ui,sans-serif;padding:10px 14px;border-radius:10px;border:1px solid #9aa;background:#fff;color:#222}
.pc-btn.pc-go{background:#0b5cad;border-color:#0b5cad;color:#fff;font-weight:600}
.pc-btn.pc-chip{padding:6px 12px;border-radius:16px}.pc-btn.pc-on{background:#e3eefa;border-color:#0b5cad}
.pc-msg{border-top:1px solid #eee;padding:10px 0}.pc-msg b{font-size:14px}.pc-msg .pc-t{color:#888;font-size:12px;margin-left:6px}
.pc-msg p{margin:4px 0 0;white-space:pre-wrap;word-wrap:break-word}.pc-msg img{max-width:100%;border-radius:8px;margin-top:6px}
.pc-st{display:inline-block;font-size:12px;font-weight:600;padding:2px 8px;border-radius:10px;background:#fde9c8;color:#8a5200}
.pc-st.fixed{background:#d6f0dc;color:#1d6b33}.pc-st.wont{background:#e6e6e6;color:#444}
.pc-err{color:#b00020;font-size:14px;margin:0 0 8px}
.pc-new{display:inline-block;margin-left:8px;font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#1f3a5f;
  background:#e8eef6;border-radius:6px;padding:2px 6px;vertical-align:1px}
.pc-note{position:fixed;left:50%;top:calc(12px + env(safe-area-inset-top));z-index:45;width:calc(100% - 24px);max-width:440px;box-sizing:border-box;
  display:flex;align-items:center;gap:12px;padding:12px 12px 12px 14px;border-radius:16px;cursor:pointer;
  background:rgba(255,255,255,.94);-webkit-backdrop-filter:saturate(1.6) blur(18px);backdrop-filter:saturate(1.6) blur(18px);
  border:1px solid rgba(31,58,95,.10);box-shadow:0 12px 34px rgba(16,30,50,.18),0 2px 6px rgba(16,30,50,.08);
  font:15px -apple-system,system-ui,sans-serif;color:#1d1d1f;transform:translate(-50%,-140%);opacity:0;
  transition:transform .45s cubic-bezier(.2,.9,.25,1.1),opacity .3s ease}
.pc-note.on{transform:translate(-50%,0);opacity:1}
.pc-av{flex:none;width:38px;height:38px;border-radius:50%;background:linear-gradient(145deg,#2b4c7a,#16304f);color:#fff;
  font:600 16px/38px -apple-system,system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #fff,0 0 0 3.5px #c8a45a}
.pc-nt{flex:1;min-width:0}.pc-nh{font-weight:600;font-size:15px;letter-spacing:-.01em}.pc-nh span{font-weight:400;color:#7a8594;font-size:13px}
.pc-np{color:#55606e;font-size:13.5px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pc-nv{flex:none;font:600 14px -apple-system,system-ui,sans-serif;color:#fff;background:#1f3a5f;border:0;border-radius:10px;padding:8px 14px}
.pc-nx{flex:none;font:20px/1 -apple-system,system-ui,sans-serif;color:#9aa3ae;background:none;border:0;padding:4px 4px 6px;margin-left:-4px}`;
const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

let ALL = [];
const pins = () => ALL.filter(c => !c.parent_id);
const num = id => pins().findIndex(c => c.id === id) + 1;
const replies = id => ALL.filter(c => c.parent_id === id);
const statusHtml = c => c.status === 'fixed' ? `<span class="pc-st fixed">Fixed in ${esc(c.status_rev)}</span>`
  : c.status === 'wont' ? `<span class="pc-st wont">Won't change: ${esc(c.status_reason)}</span>` : '<span class="pc-st">Open</span>';
const whereText = c => c.kind === 'walk' ? 'Walk-through' + (c.room ? ', ' + c.room : '') : 'Sheet ' + c.sheet;

async function load(){
  const r = await fetch(API, {cache:'no-store'}); if (!r.ok) throw new Error('Could not load comments');
  ALL = (await r.json()).comments || []; note(); return ALL;
}

// "New reply" alert: anything someone else wrote that this phone hasn't opened yet.
// Seen ids live in localStorage per plan. First visit: everything counts as seen except
// other people's replies newer than this person's own last word in that thread.
const ME = () => (localStorage.getItem('pc_name') || '').trim().toLowerCase();
const SEENK = 'pc_seen_' + CFG.key;
const mine = c => (c.author || '').trim().toLowerCase() === ME();
const root = c => c.parent_id || c.id;
function seen(){
  let ids = null; try { ids = JSON.parse(localStorage.getItem(SEENK) || 'null'); } catch (e) {}
  if (!ids || !ME()){
    const last = {}; ALL.filter(mine).forEach(c => { const r = root(c); if (!last[r] || c.created_at > last[r]) last[r] = c.created_at; });
    ids = ALL.filter(c => !ME() || mine(c) || !last[root(c)] || c.created_at <= last[root(c)]).map(c => c.id);
    if (ME()) localStorage.setItem(SEENK, JSON.stringify(ids));
  }
  return new Set(ids);
}
function markSeen(list){ const s = seen(); list.forEach(c => s.add(c.id)); localStorage.setItem(SEENK, JSON.stringify([...s])); }
function unread(){ if (!ME()) return []; const s = seen(); return ALL.filter(c => !mine(c) && !s.has(c.id) && ALL.some(x => x.id === root(c))); }
const unreadOn = id => unread().some(c => root(c) === id);
const T0 = document.title;
let noteEl = null;
function note(){
  const u = unread(); document.title = (u.length ? '(' + u.length + ') ' : '') + T0;
  if (!u.length){ if (noteEl){ const n = noteEl; noteEl = null; n.classList.remove('on'); setTimeout(() => n.remove(), 450); } return; }
  const latest = u[0], who = [...new Set(u.map(c => (c.author || '').trim()))];
  const head = (who.length === 1 ? esc(who[0]) : 'New') + (u.every(c => c.parent_id) ? ' replied' : who.length === 1 ? ' commented' : ' comments');
  const html = `<div class="pc-av">${esc((who.length === 1 ? who[0] : '•').charAt(0).toUpperCase())}</div>
    <div class="pc-nt"><div class="pc-nh">${head}${u.length > 1 ? ` <span>· ${u.length} new</span>` : ''}</div>
    <div class="pc-np">${esc(latest.body || 'Sent a photo')}</div></div>
    <button class="pc-nv">View</button><button class="pc-nx" aria-label="Dismiss">×</button>`;
  if (!noteEl){
    noteEl = document.createElement('div'); noteEl.className = 'pc-note'; noteEl.setAttribute('role', 'status');
    ['pointerdown','pointerup','touchstart','wheel'].forEach(t => noteEl.addEventListener(t, e => e.stopPropagation()));
    noteEl.addEventListener('click', e => {
      const v = unread(); if (!v.length) return note();
      if (e.target.closest('.pc-nx')){ markSeen(v); return note(); }
      const id = root(v[0]); if (window.PC.onView) window.PC.onView(id); else openThread(id);
    });
    document.body.appendChild(noteEl); noteEl.innerHTML = html; requestAnimationFrame(() => requestAnimationFrame(() => noteEl && noteEl.classList.add('on')));
  } else noteEl.innerHTML = html;
}
// keep it current while the page sits open: every minute, and the moment the phone comes back to it
async function tick(){ if (document.hidden) return; try { await load(); if (window.PC.onChange) window.PC.onChange(); } catch (e) {} }
setInterval(tick, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden){ fresh(); tick(); } });
// never show an old build: if the site has a newer deploy than this page, hop to it (not while typing)
function fresh(){
  if (!window.SITE_BUILD || location.protocol === 'file:' || document.querySelector('.pc-dim')) return;
  fetch('/version.json?t=' + Date.now(), {cache:'no-store'}).then(r => r.json()).then(j => {
    if (!j || !j.build || j.build === window.SITE_BUILD) return;
    const k = 'pc-fresh-' + j.build; try { if (sessionStorage.getItem(k)) return; sessionStorage.setItem(k, '1'); } catch (e) {}
    const u = new URL(location.href); u.searchParams.set('v', j.build); location.replace(u.toString());
  }).catch(() => {});
}

function modal(html){
  const d = document.createElement('div'); d.className = 'pc-dim'; d.innerHTML = `<div class="pc-box">${html}</div>`;
  d.addEventListener('click', e => { if (e.target === d) d.remove(); });
  ['pointerdown','pointermove','pointerup','touchstart','touchmove','wheel'].forEach(t => d.addEventListener(t, e => e.stopPropagation()));
  document.body.appendChild(d); return d;
}

function nameField(){
  const saved = localStorage.getItem('pc_name') || '';
  return `<div class="pc-row">${['Mat','Madi'].map(n => `<button type="button" class="pc-btn pc-chip${saved === n ? ' pc-on' : ''}" data-n="${n}">${n}</button>`).join('')}
    <input type="text" class="pc-name" placeholder="Your name" maxlength="40" value="${esc(saved)}" style="flex:1;min-width:120px;margin:0"></div>`;
}
function wireName(d){
  const inp = d.querySelector('.pc-name');
  d.querySelectorAll('[data-n]').forEach(b => b.onclick = () => { inp.value = b.dataset.n;
    d.querySelectorAll('[data-n]').forEach(x => x.classList.toggle('pc-on', x === b)); });
  return inp;
}
async function post(fields, file){
  const fd = new FormData(); for (const [k, v] of Object.entries(fields)) if (v != null) fd.append(k, v);
  if (TEST) fd.append('test', TEST);
  if (file) fd.append('photo', file);
  const r = await fetch(API, {method:'POST', body:fd}); const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Could not save'); return j.comment;
}

// new pin: where = {kind:'sheet', sheet, x, y} or {kind:'walk', room, level, wx, wy, wz}; label = "Sheet A-1" etc.
function openForm(where, label, done, cancel){
  const d = modal(`<h3>Add a comment</h3><p class="pc-sub">${esc(label)}</p>${nameField()}
    <textarea class="pc-body" maxlength="2000" placeholder="What should change here?"></textarea>
    <div class="pc-row"><label class="pc-btn">Add photo<input type="file" accept="image/*" class="pc-file" hidden></label><span class="pc-fn" style="font-size:13px;color:#666"></span></div>
    <div class="pc-err"></div>
    <div class="pc-row"><button class="pc-btn pc-go pc-save">Save comment</button><button class="pc-btn pc-cancel">Cancel</button></div>`);
  const inp = wireName(d), file = d.querySelector('.pc-file');
  file.onchange = () => { d.querySelector('.pc-fn').textContent = file.files[0] ? file.files[0].name : ''; };
  const close = () => { d.remove(); if (cancel) cancel(); };
  d.querySelector('.pc-cancel').onclick = close;
  d.querySelector('.pc-save').onclick = async e => {
    const b = e.target, author = inp.value.trim(), body = d.querySelector('.pc-body').value.trim();
    if (!author){ d.querySelector('.pc-err').textContent = 'Add your name'; return; }
    if (!body && !file.files[0]){ d.querySelector('.pc-err').textContent = 'Type a comment'; return; }
    b.disabled = true; b.textContent = 'Saving...';
    try { localStorage.setItem('pc_name', author);
      const c = await post({...where, rev:CFG.rev, author, body}, file.files[0]); await load(); d.remove(); if (done) done(c); }
    catch (err){ d.querySelector('.pc-err').textContent = err.message; b.disabled = false; b.textContent = 'Save comment'; }
  };
  setTimeout(() => d.querySelector('.pc-body').focus(), 50);
}

function msgHtml(c, isNew){
  return `<div class="pc-msg"><b>${esc(c.author)}</b><span class="pc-t">${when(c.created_at)}${c.rev && !c.parent_id ? ' · ' + esc(c.rev) : ''}</span>${isNew ? '<span class="pc-new">New</span>' : ''}
    ${c.body ? `<p>${esc(c.body)}</p>` : ''}${c.photo_url ? `<a href="${esc(c.photo_url)}" target="_blank" rel="noopener"><img src="${esc(c.photo_url)}" alt="photo"></a>` : ''}</div>`;
}
function openThread(id, opts = {}){
  const c = ALL.find(x => x.id === id); if (!c) return;
  const isNew = new Set(unread().filter(x => root(x) === id).map(x => x.id));
  const d = modal(`<h3>#${num(id)} · ${esc(whereText(c))}</h3><p class="pc-sub">${statusHtml(c)}</p>
    ${msgHtml(c, isNew.has(c.id))}${replies(id).map(r => msgHtml(r, isNew.has(r.id))).join('')}
    <div class="pc-msg"><b>Reply</b></div>${nameField()}
    <textarea class="pc-body" maxlength="2000" placeholder="Reply"></textarea>
    <div class="pc-row"><label class="pc-btn">Add photo<input type="file" accept="image/*" class="pc-file" hidden></label><span class="pc-fn" style="font-size:13px;color:#666"></span></div>
    <div class="pc-err"></div>
    <div class="pc-row"><button class="pc-btn pc-go pc-save">Send reply</button><button class="pc-btn pc-cancel">Close</button>
    ${opts.goto ? `<button class="pc-btn pc-goto">${esc(opts.goto.label)}</button>` : ''}</div>`);
  if (isNew.size){ markSeen([c, ...replies(id)]); note(); if (window.PC.onChange) window.PC.onChange(); }
  const inp = wireName(d), file = d.querySelector('.pc-file');
  file.onchange = () => { d.querySelector('.pc-fn').textContent = file.files[0] ? file.files[0].name : ''; };
  d.querySelector('.pc-cancel').onclick = () => d.remove();
  if (opts.goto) d.querySelector('.pc-goto').onclick = () => { d.remove(); opts.goto.fn(); };
  d.querySelector('.pc-save').onclick = async e => {
    const b = e.target, author = inp.value.trim(), body = d.querySelector('.pc-body').value.trim();
    if (!author){ d.querySelector('.pc-err').textContent = 'Add your name'; return; }
    if (!body && !file.files[0]){ d.querySelector('.pc-err').textContent = 'Type a reply'; return; }
    b.disabled = true; b.textContent = 'Sending...';
    try { localStorage.setItem('pc_name', author); await post({parent_id:id, author, body}, file.files[0]); await load();
      d.remove(); openThread(id, opts); if (opts.changed) opts.changed(); }
    catch (err){ d.querySelector('.pc-err').textContent = err.message; b.disabled = false; b.textContent = 'Send reply'; }
  };
}

window.PC = {load, openForm, openThread, pins, replies, num, statusHtml, whereText, when, esc, unreadOn, get all(){ return ALL; }};
})();
