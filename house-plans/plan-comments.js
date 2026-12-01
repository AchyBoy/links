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
.pc-err{color:#b00020;font-size:14px;margin:0 0 8px}`;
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
  ALL = (await r.json()).comments || []; return ALL;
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

function msgHtml(c){
  return `<div class="pc-msg"><b>${esc(c.author)}</b><span class="pc-t">${when(c.created_at)}${c.rev && !c.parent_id ? ' · ' + esc(c.rev) : ''}</span>
    ${c.body ? `<p>${esc(c.body)}</p>` : ''}${c.photo_url ? `<a href="${esc(c.photo_url)}" target="_blank" rel="noopener"><img src="${esc(c.photo_url)}" alt="photo"></a>` : ''}</div>`;
}
function openThread(id, opts = {}){
  const c = ALL.find(x => x.id === id); if (!c) return;
  const d = modal(`<h3>#${num(id)} · ${esc(whereText(c))}</h3><p class="pc-sub">${statusHtml(c)}</p>
    ${msgHtml(c)}${replies(id).map(msgHtml).join('')}
    <div class="pc-msg"><b>Reply</b></div>${nameField()}
    <textarea class="pc-body" maxlength="2000" placeholder="Reply"></textarea>
    <div class="pc-row"><label class="pc-btn">Add photo<input type="file" accept="image/*" class="pc-file" hidden></label><span class="pc-fn" style="font-size:13px;color:#666"></span></div>
    <div class="pc-err"></div>
    <div class="pc-row"><button class="pc-btn pc-go pc-save">Send reply</button><button class="pc-btn pc-cancel">Close</button>
    ${opts.goto ? `<button class="pc-btn pc-goto">${esc(opts.goto.label)}</button>` : ''}</div>`);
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

window.PC = {load, openForm, openThread, pins, replies, num, statusHtml, whereText, when, esc, get all(){ return ALL; }};
})();
