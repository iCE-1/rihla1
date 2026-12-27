/* 12-review.js — «المراجعة والتكرار»: جدولة التكرار المتباعد للوحدات العلمية، التقييم، التقويم، الإحصائيات */

const RV_SCHED_KEY = 'rihla_review_schedule';
const RV_DEFAULT = [1, 3, 7, 14, 30, 60, 90];
const RV_RES = {strong:'متقن', medium:'متوسط', weak:'ضعيف', postponed:'تأجيل'};
const RV = {items:[], units:[], logs:[], loaded:false, missing:false, err:'', tab:'units', cal:null, calDay:null, view:null, more:null, snooze:null, draft:null};
RV.undo = []; RV.allLogs = null;   // سجل التراجع عن تعديلات المراجعات + العنصر المعروض سجله كاملاً

const RV_SQL = `-- 04-review.sql: شغّله في Supabase ← SQL Editor (آمن لإعادة التشغيل)
create table if not exists review_units (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users not null default auth.uid(),
  name text not null,
  lessons jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create table if not exists review_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users not null default auth.uid(),
  kind text not null check (kind in ('lesson','unit')),
  book_id text,
  lesson_number int,
  unit_id uuid references review_units(id) on delete cascade,
  base_date date not null,
  schedule jsonb not null default '[1,3,7,14,30,60,90]'::jsonb,
  step int not null default 0,
  next_due date,
  status text not null default 'active' check (status in ('active','paused','done')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists review_items_lesson_uq on review_items (user_id, book_id, lesson_number) where kind = 'lesson';
create unique index if not exists review_items_unit_uq on review_items (unit_id) where kind = 'unit';
create table if not exists review_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users not null default auth.uid(),
  item_id uuid references review_items(id) on delete cascade,
  reviewed_on date not null,
  due_on date,
  step int,
  result text not null check (result in ('strong','medium','weak','postponed')),
  next_due date,
  created_at timestamptz not null default now()
);
alter table review_units enable row level security;
alter table review_items enable row level security;
alter table review_logs enable row level security;
drop policy if exists "own review_units" on review_units;
create policy "own review_units" on review_units for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "own review_items" on review_items;
create policy "own review_items" on review_items for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
drop policy if exists "own review_logs" on review_logs;
create policy "own review_logs" on review_logs for all using (auth.uid() = user_id) with check (auth.uid() = user_id);
grant select, insert, update, delete on review_units, review_items, review_logs to authenticated;

notify pgrst, 'reload schema';`;

/* ---------- أدوات التاريخ والجدول ---------- */
function rvEsc(s){ return escapeHtml(String(s == null ? '' : s)); }
function rvToday(){ return toDateStr(new Date()); }
function rvDate(ds){ const p = ds.split('-').map(Number); return new Date(p[0], p[1]-1, p[2]); }
function rvAdd(ds, n){ const p = ds.split('-').map(Number); return toDateStr(new Date(p[0], p[1]-1, p[2] + n)); }
function rvDiff(a, b){
  const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
  return Math.round((Date.UTC(pb[0], pb[1]-1, pb[2]) - Date.UTC(pa[0], pa[1]-1, pa[2])) / 864e5);
}
function rvCleanSched(a){
  return [...new Set(a.map(Number).filter(n => Number.isFinite(n) && n >= 1 && n <= 3650).map(Math.round))].sort((x, y) => x - y);
}
function rvParseSched(str){ return rvCleanSched(normalizeDigits(str || '').split(/[\s,،;؛]+/).filter(Boolean)); }
function rvDefaultSchedule(){
  try{ const a = JSON.parse(localStorage.getItem(RV_SCHED_KEY) || 'null'); if(Array.isArray(a) && a.length) return rvCleanSched(a); }catch(e){}
  return RV_DEFAULT.slice();
}
function rvSame(a, b){ return String(a) === String(b); }
function rvBookName(id){ const b = booksCache.find(x => rvSame(x.id, id)); return b ? b.name : 'كتاب محذوف'; }
function rvLessonTitle(bid, n){
  const b = booksCache.find(x => rvSame(x.id, bid));
  return `${rvBookName(bid)} — ${b ? lessonUnit(b) : 'درس'} ${arabicNumeral(n)}`;
}
function rvToast(msg, warn){ showToast(msg, warn ? 'warn' : undefined); }
function rvFail(e){ console.error(e); rvToast('تعذّر الحفظ: ' + ((e && e.message) || e), true); }

/* ---------- الدروس المدروسة (من سجل القيود) ---------- */
function rvEntryKey(e, byName){
  if(e.book_id && e.lesson_number) return e.book_id + ':' + e.lesson_number;
  const tags = splitTags(e.tags);
  for(const tag of tags){
    const m = tag.match(/^درس\s*:\s*(.+?)\s*[—–-]\s*الدرس\s*(\d+)\s*$/);
    if(!m) continue;
    const bid = byName.get(normalizeLessonKey(m[1]));
    if(bid) return bid + ':' + parseInt(m[2]);
  }
  return null;
}
function rvByName(){ return new Map(booksCache.map(b => [normalizeLessonKey(b.name), b.id])); }
function rvStudied(){
  const m = new Map(), byName = rvByName();
  const pageBooks = new Set(booksCache.filter(b => (b.kind || 'matn') === 'book').map(b => String(b.id)));
  entriesCache.forEach(e => {
    if(!e.entry_date || isReviewEntry(e)) return;
    const k = rvEntryKey(e, byName);
    if(!k) return;
    const i = k.lastIndexOf(':'), bid = k.slice(0, i), n = Number(k.slice(i + 1));
    if(pageBooks.has(String(bid))) return;
    let s = m.get(k);
    if(!s){ s = {key:k, bookId:bid, n, first:e.entry_date, last:e.entry_date, count:0}; m.set(k, s); }
    if(e.entry_date < s.first) s.first = e.entry_date;
    if(e.entry_date > s.last) s.last = e.entry_date;
    s.count++;
  });
  return m;
}

/* ---------- بناء عناصر المراجعة ---------- */
function rvItems(){
  const out = [];
  RV.items.forEach(r => {
    if(r.kind !== 'unit') return;   // المراجعة للوحدات فقط
    const sched = Array.isArray(r.schedule) && r.schedule.length ? r.schedule : rvDefaultSchedule();
    const u = RV.units.find(x => x.id === r.unit_id);
    if(!u) return;
    out.push({id:r.id, kind:'unit', unit:u, unitId:u.id, base:r.base_date, schedule:sched,
      step:r.step, due:r.next_due, status:r.status, title:u.name});
  });
  return out;
}
function rvState(it, today){
  if(it.status === 'paused') return 'paused';
  if(it.status === 'done' || !it.due) return 'done';
  const d = rvDiff(today, it.due);
  return d < 0 ? 'overdue' : d === 0 ? 'today' : 'upcoming';
}

/* ---------- خوارزمية التقييم ---------- */
function rvNext(it, res, today){
  // الأرقام في الجدول فواصل بالأيام: كل فاصل يُحسب من يوم إتمام المراجعة الحالية فعليًا
  const off = it.schedule, last = off.length - 1, cur = Math.min(it.step, last);
  if(res === 'strong'){
    const ns = cur + 1;
    if(ns > last) return {step:off.length, due:null, status:'done'};
    return {step:ns, due:rvAdd(today, off[ns]), status:'active'};
  }
  if(res === 'medium'){
    const ns = Math.min(cur + 1, last);
    return {step:ns, due:rvAdd(today, Math.max(2, Math.round(off[ns] / 2))), status:'active'};
  }
  return {step:Math.max(0, cur - 1), due:rvAdd(today, 1), status:'active'};
}

// تاريخ آخر مراجعة أُتمّت فعليًا (دون التأجيل)، وإلا تاريخ إنشاء الوحدة
function rvLastDone(it){
  let d = it.base;
  RV.logs.forEach(l => { if(l.item_id === it.id && l.result !== 'postponed' && l.reviewed_on > d) d = l.reviewed_on; });
  return d;
}

/* ---------- الحفظ ---------- */
async function rvPersist(it, patch){
  patch.updated_at = new Date().toISOString();
  const {data, error} = await sb.from('review_items').update(patch).eq('id', it.id).select().single();
  if(error) throw error;
  const i = RV.items.findIndex(r => r.id === it.id);
  if(i >= 0) RV.items[i] = data;
  return data;
}
async function rvLog(itemId, obj){
  const {data, error} = await sb.from('review_logs').insert(Object.assign({item_id:itemId}, obj)).select().single();
  if(error) throw error;
  RV.logs.unshift(data);
}
function rvFind(id){ return rvItems().find(x => x.id === id); }

async function rvRate(id, res){
  const it = rvFind(id); if(!it) return;
  const today = rvToday(), r = rvNext(it, res, today);
  try{
    const row = await rvPersist(it, {step:r.step, next_due:r.due, status:r.status});
    await rvLog(row.id, {reviewed_on:today, due_on:it.due, step:it.step, result:res, next_due:r.due});
    rvToast(r.status === 'done' ? 'أتممت جدول التكرار لهذا العنصر ✓' : `سُجّل «${RV_RES[res]}» — المراجعة القادمة ${pfDate(r.due)}`);
  }catch(e){ rvFail(e); }
  RV.snooze = null; RV.more = null;
  rvRender();
}
function rvToggleSnooze(id){ RV.snooze = RV.snooze === id ? null : id; rvRender(); }
async function rvPostpone(id, days){
  const it = rvFind(id); if(!it) return;
  const today = rvToday(), due = rvAdd(today, days);
  try{
    const row = await rvPersist(it, {next_due:due});
    await rvLog(row.id, {reviewed_on:today, due_on:it.due, step:it.step, result:'postponed', next_due:due});
    rvToast(`أُجّلت إلى ${pfDate(due)}`);
  }catch(e){ rvFail(e); }
  RV.snooze = null;
  rvRender();
}
async function rvSetStatus(id, status){
  const it = rvFind(id); if(!it) return;
  if(status === 'done' && !confirm('إنهاء التكرار لهذا العنصر؟ يمكنك استئنافه لاحقًا من «المزيد».')) return;
  const patch = {status};
  if(status === 'active'){
    const last = it.schedule.length - 1;
    if(it.step > last) patch.step = last;
    if(!it.due || it.due < rvToday()) patch.next_due = rvToday();
  }
  try{ await rvPersist(it, patch); }catch(e){ rvFail(e); }
  rvRender();
}
async function rvSaveEdit(id){
  const it = rvFind(id); if(!it) return;
  const sched = rvParseSched(document.getElementById('rvSch-' + id).value);
  if(!sched.length){ rvToast('اكتب أيامًا صحيحة مفصولة بفواصل، مثل: 1، 3، 7', true); return; }
  const dateIn = document.getElementById('rvDue-' + id).value;
  const schedChanged = JSON.stringify(sched) !== JSON.stringify(it.schedule);
  const step = Math.min(it.step, sched.length - 1);
  let due = it.due;
  if(dateIn && dateIn !== it.due) due = dateIn;
  else if(schedChanged) due = rvAdd(rvLastDone(it), sched[step]);
  const patch = {schedule:sched, step, next_due:due};
  if(it.status === 'done' && due) patch.status = 'active';
  try{ await rvPersist(Object.assign({}, it, {schedule:sched, step}), patch); rvToast('حُفظت المواعيد'); }catch(e){ rvFail(e); }
  rvRender();
}
/* ---------- التحكم بسجل المراجعات: حذف / تعديل / إضافة بتاريخ محدد / تراجع ---------- */

// ترتيب السجل زمنياً: بتاريخ المراجعة ثم بوقت التسجيل
function rvLogAsc(a, b){
  if(a.reviewed_on !== b.reviewed_on) return a.reviewed_on < b.reviewed_on ? -1 : 1;
  return String(a.created_at || '').localeCompare(String(b.created_at || ''));
}
function rvItemLogs(id){ return RV.logs.filter(l => l.item_id === id).sort((a, b) => rvLogAsc(b, a)); }

// يعيد بناء حالة العنصر (الخطوة والموعد القادم) بتطبيق المراجعات من البداية بالترتيب الزمني
function rvReplay(it, logs){
  const sch = it.schedule;
  let step = 0, due = rvAdd(it.base, sch[0]), status = 'active';
  const out = [];
  logs.slice().sort(rvLogAsc).forEach(l => {
    if(l.result === 'postponed'){
      out.push({id:l.id, due_on:due, step, next_due:l.next_due});
      if(l.next_due) due = l.next_due;
      return;
    }
    const r = rvNext({schedule:sch, step}, l.result, l.reviewed_on);
    out.push({id:l.id, due_on:due, step, next_due:r.due});
    step = r.step; due = r.due; status = r.status;
  });
  return {step, due, status, out};
}

// يحفظ الحالة المعاد حسابها، ويُحدّث حقول المراجعات التي تغيّرت بسبب إعادة الترتيب
async function rvResync(itemId){
  const it = rvFind(itemId); if(!it) return;
  const r = rvReplay(it, RV.logs.filter(l => l.item_id === itemId));
  let status = r.status;
  if(it.status === 'paused') status = 'paused';                       // الإيقاف اليدوي يبقى
  else if(it.status === 'done' && it.due) status = 'done';            // الإنهاء اليدوي (له موعد محفوظ) يبقى
  await rvPersist(it, {step:r.step, next_due:r.due, status});
  for(const o of r.out){
    const l = RV.logs.find(x => x.id === o.id); if(!l) continue;
    if(l.due_on === o.due_on && l.step === o.step && l.next_due === o.next_due) continue;
    const {data, error} = await sb.from('review_logs').update({due_on:o.due_on, step:o.step, next_due:o.next_due}).eq('id', o.id).select().single();
    if(error) throw error;
    Object.assign(l, data);
  }
}

function rvLogsHtml(it){
  const all = rvItemLogs(it.id), today = rvToday();
  const show = RV.allLogs === it.id ? all : all.slice(0, 8);
  const opts = sel => ['strong', 'medium', 'weak'].map(r => `<option value="${r}" ${sel === r ? 'selected' : ''}>${RV_RES[r]}</option>`).join('');
  const rows = show.map(l => l.result === 'postponed'
    ? `<div class="rv-logrow"><span class="rv-logdate">${pfDate(l.reviewed_on)}</span><span class="rv-res rv-res-postponed">تأجيل</span><button class="rv-x" title="حذف" onclick="rvLogDel('${l.id}')">✕</button></div>`
    : `<div class="rv-logrow"><input type="date" class="rv-mini" value="${l.reviewed_on}" min="${it.base}" max="${today}" onchange="rvLogEdit('${l.id}',{reviewed_on:this.value})"><select class="rv-mini" onchange="rvLogEdit('${l.id}',{result:this.value})">${opts(l.result)}</select><button class="rv-x" title="حذف" onclick="rvLogDel('${l.id}')">✕</button></div>`).join('');
  const more = all.length > 8 ? `<button class="ghost" onclick="rvToggleAllLogs('${it.id}')">${RV.allLogs === it.id ? 'عرض الأحدث فقط' : `عرض الكل (${arabicNumeral(all.length)})`}</button>` : '';
  const undo = RV.undo.length ? `<button class="ghost" onclick="rvUndo()" title="Ctrl+Z">↶ تراجع عن آخر تعديل</button>` : '';
  return `<div class="rv-ptitle">آخر المراجعات</div>
    ${rows || '<div class="hint">لا مراجعات مسجّلة بعد.</div>'}
    ${(more || undo) ? `<div class="rv-actions">${undo}${more}</div>` : ''}
    <div class="rv-ptitle">إضافة مراجعة بتاريخ محدد</div>
    <div class="rv-logrow"><input type="date" class="rv-mini" id="rvAddD-${it.id}" value="${today}" min="${it.base}" max="${today}"><select class="rv-mini" id="rvAddR-${it.id}">${opts('medium')}</select><button class="primary" onclick="rvLogAdd('${it.id}')">إضافة</button></div>
    <div class="hint" style="margin-top:6px">حذف أي مراجعة أو تعديلها أو إضافة مراجعة يعيد حساب «موعد المراجعة القادمة» من السجل تلقائياً. التراجع بـ Ctrl+Z.</div>`;
}
function rvToggleAllLogs(id){ RV.allLogs = RV.allLogs === id ? null : id; rvRender(); }

function rvValidDate(it, d){
  if(!d){ rvToast('اختر تاريخاً', true); return false; }
  if(d > rvToday()){ rvToast('لا يمكن تسجيل مراجعة بتاريخ مستقبلي', true); return false; }
  if(d < it.base){ rvToast('التاريخ قبل إنشاء الوحدة (' + pfDate(it.base) + ')', true); return false; }
  return true;
}
function rvAfterEdit(it, msg, canUndo){
  const nxt = rvFind(it.id);
  const text = msg + (nxt && nxt.due ? ` — المراجعة القادمة ${pfDate(nxt.due)}` : '');
  if(canUndo) showToast(text, undefined, {label:'تراجع', onClick: rvUndo}); else rvToast(text);
}

async function rvLogAdd(itemId){
  const it = rvFind(itemId); if(!it) return;
  const d = document.getElementById('rvAddD-' + itemId).value, res = document.getElementById('rvAddR-' + itemId).value;
  if(!rvValidDate(it, d)) return;
  if(!['strong', 'medium', 'weak'].includes(res)) return;
  try{
    const {data, error} = await sb.from('review_logs').insert({item_id:itemId, reviewed_on:d, result:res}).select().single();
    if(error) throw error;
    RV.logs.push(data);
    RV.undo.push({itemId, run: async () => {
      const r = await sb.from('review_logs').delete().eq('id', data.id);
      if(r.error) throw r.error;
      RV.logs = RV.logs.filter(x => x.id !== data.id);
    }});
    await rvResync(itemId);
    rvAfterEdit(it, 'أُضيفت المراجعة', true);
  }catch(e){ rvFail(e); }
  rvRender();
}

async function rvLogDel(logId){
  const l = RV.logs.find(x => x.id === logId); if(!l) return;
  const it = rvFind(l.item_id);
  try{
    const {error} = await sb.from('review_logs').delete().eq('id', logId);
    if(error) throw error;
    RV.logs = RV.logs.filter(x => x.id !== logId);
    const row = Object.assign({}, l);
    RV.undo.push({itemId:l.item_id, run: async () => {
      const r = await sb.from('review_logs').insert(row).select().single();
      if(r.error) throw r.error;
      RV.logs.push(r.data);
    }});
    await rvResync(l.item_id);
    if(it) rvAfterEdit(it, 'حُذفت المراجعة', true);
  }catch(e){ rvFail(e); }
  rvRender();
}

async function rvLogEdit(logId, patch){
  const l = RV.logs.find(x => x.id === logId); if(!l) return;
  const it = rvFind(l.item_id); if(!it) return;
  if(patch.reviewed_on !== undefined && !rvValidDate(it, patch.reviewed_on)){ rvRender(); return; }
  if(patch.result !== undefined && !['strong', 'medium', 'weak'].includes(patch.result)) return;
  const before = {reviewed_on:l.reviewed_on, result:l.result};
  if((patch.reviewed_on === undefined || patch.reviewed_on === before.reviewed_on) && (patch.result === undefined || patch.result === before.result)) return;
  try{
    const {data, error} = await sb.from('review_logs').update(patch).eq('id', logId).select().single();
    if(error) throw error;
    Object.assign(l, data);
    RV.undo.push({itemId:l.item_id, run: async () => {
      const r = await sb.from('review_logs').update(before).eq('id', logId).select().single();
      if(r.error) throw r.error;
      Object.assign(l, r.data);
    }});
    await rvResync(l.item_id);
    rvAfterEdit(it, 'عُدّلت المراجعة', true);
  }catch(e){ rvFail(e); }
  rvRender();
}

async function rvUndo(){
  const op = RV.undo.pop();
  if(!op){ rvToast('لا يوجد ما يُتراجع عنه'); return; }
  try{
    await op.run();
    await rvResync(op.itemId);
    const it = rvFind(op.itemId);
    if(it) rvAfterEdit(it, 'تم التراجع', false);
  }catch(e){ rvFail(e); }
  rvRender();
}
function rvKey(e){
  if(!(e.ctrlKey || e.metaKey) || e.code !== 'KeyZ' || e.shiftKey || !RV.undo.length) return;
  const v = document.getElementById('reviewView');
  if(!v || v.offsetParent === null) return;                       // الصفحة غير ظاهرة
  const t = e.target;
  if(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  e.preventDefault(); rvUndo();
}
document.addEventListener('keydown', rvKey);

function rvToggleView(id){ RV.view = RV.view === id ? null : id; rvRender(); }
function rvToggleMore(id){ RV.more = RV.more === id ? null : id; rvRender(); }

/* ---------- الانتقال إلى الدرس أو الكتاب ---------- */
function rvGoBook(bookId){
  const b = booksCache.find(x => rvSame(x.id, bookId));
  switchTab('path');
  if(!b || !b.subject_id) return;
  let tries = 0;
  const t = setInterval(() => {
    tries++;
    try{
      if(typeof trSubs !== 'undefined' && trSubs.find(s => rvSame(s.id, b.subject_id))){
        clearInterval(t);
        if(!rvSame(trOpen, b.subject_id)) trToggle(b.subject_id);
      }
    }catch(e){ clearInterval(t); }
    if(tries > 20) clearInterval(t);
  }, 300);
}

/* ---------- الوحدات ---------- */
async function rvEnsureUnitItems(){
  const have = new Set(RV.items.filter(r => r.kind === 'unit').map(r => r.unit_id));
  const sched = rvDefaultSchedule();
  for(const u of RV.units){
    if(have.has(u.id)) continue;
    const base = u.created_at ? toDateStr(new Date(u.created_at)) : rvToday();
    const {data, error} = await sb.from('review_items').insert({kind:'unit', unit_id:u.id, base_date:base, schedule:sched, step:0, next_due:rvAdd(base, sched[0]), status:'active'}).select().single();
    if(!error && data) RV.items.push(data);
  }
}
function rvDraftOpen(id){
  const u = id ? RV.units.find(x => x.id === id) : null;
  RV.draft = {id:id || null, name:u ? u.name : '', keys:new Set(u ? u.lessons.map(l => l.b + ':' + l.n) : []), book:null};
  RV.tab = 'units';
  rvRender();
  document.getElementById('rvEditor')?.scrollIntoView({behavior:'smooth', block:'start'});
}
function rvDraftClose(){ RV.draft = null; rvRender(); }
function rvDraftRefresh(){ const el = document.getElementById('rvEditor'); if(el) el.innerHTML = rvEditorHtml(); }
function rvDraftBook(v){ RV.draft.book = v; rvDraftRefresh(); }
function rvDraftToggle(key, on){
  if(on) RV.draft.keys.add(key); else RV.draft.keys.delete(key);   // المجموعة تمنع تكرار الدرس نفسه
  rvDraftRefresh();
}
function rvDraftAll(on){
  const sel = RV.draft.book;
  [...rvStudied().values()].filter(s => rvSame(s.bookId, sel)).forEach(s => { if(on) RV.draft.keys.add(s.key); else RV.draft.keys.delete(s.key); });
  rvDraftRefresh();
}
async function rvSaveUnit(){
  const d = RV.draft, name = (d.name || '').trim();
  if(!name){ rvToast('اكتب اسم الوحدة', true); return; }
  if(!d.keys.size){ rvToast('اختر درسًا واحدًا على الأقل', true); return; }
  const order = new Map(booksCache.map((b, i) => [String(b.id), i]));
  const lessons = [...d.keys].map(k => { const i = k.lastIndexOf(':'); return {b:k.slice(0, i), n:Number(k.slice(i + 1))}; })
    .sort((x, y) => (order.get(String(x.b)) ?? 999) - (order.get(String(y.b)) ?? 999) || x.n - y.n);
  try{
    if(d.id){
      const {data, error} = await sb.from('review_units').update({name, lessons}).eq('id', d.id).select().single();
      if(error) throw error;
      const i = RV.units.findIndex(u => u.id === d.id); if(i >= 0) RV.units[i] = data;
      rvToast('حُدّثت الوحدة');
    }else{
      const {data, error} = await sb.from('review_units').insert({name, lessons}).select().single();
      if(error) throw error;
      RV.units.push(data);
      await rvEnsureUnitItems();
      rvToast('أُنشئت الوحدة، وأول مراجعة لها غدًا');
    }
    RV.draft = null;
  }catch(e){ rvFail(e); }
  rvRender();
}
async function rvDeleteUnit(id){
  const u = RV.units.find(x => x.id === id); if(!u) return;
  if(!confirm(`حذف الوحدة «${u.name}» وسجل مراجعاتها؟ الدروس نفسها لا تتأثر.`)) return;
  try{
    const {error} = await sb.from('review_units').delete().eq('id', id);
    if(error) throw error;
    RV.units = RV.units.filter(x => x.id !== id);
    const gone = RV.items.filter(r => r.unit_id === id).map(r => r.id);
    RV.items = RV.items.filter(r => r.unit_id !== id);
    RV.logs = RV.logs.filter(l => !gone.includes(l.item_id));
    rvToast('حُذفت الوحدة');
  }catch(e){ rvFail(e); }
  rvRender();
}

/* ---------- الإعدادات ---------- */
function rvSaveSettings(){
  const sched = rvParseSched(document.getElementById('rvSchedIn').value);
  if(!sched.length){ rvToast('اكتب أيامًا صحيحة مفصولة بفواصل', true); return; }
  try{ localStorage.setItem(RV_SCHED_KEY, JSON.stringify(sched)); }catch(e){}
  rvToast('حُفظ الجدول الافتراضي');
  rvRender();
}
function rvResetSettings(){
  try{ localStorage.removeItem(RV_SCHED_KEY); }catch(e){}
  rvToast('عاد الجدول الافتراضي'); rvRender();
}
function rvCopySql(){
  try{ navigator.clipboard.writeText(RV_SQL).then(() => rvToast('نُسخ الكود ✓')); }
  catch(e){ const t = document.getElementById('rvSqlBox'); if(t){ const r = document.createRange(); r.selectNodeContents(t); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } }
}

/* ---------- العرض ---------- */
function rvSetTab(t){ RV.tab = t; RV.view = null; RV.more = null; RV.snooze = null; rvRender(); }
function rvPickDay(ds){ RV.calDay = RV.calDay === ds ? null : ds; rvRender(); }
function rvCalMove(d){
  const cur = RV.cal || rvToday().slice(0, 7), p = cur.split('-').map(Number);
  const dt = new Date(p[0], p[1] - 1 + d, 1);
  RV.cal = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0');
  RV.calDay = null; rvRender();
}

function rvRateBtns(id){
  return ['strong', 'medium', 'weak'].map(r => `<button class="rv-rate ${r}" onclick="rvRate('${id}','${r}')">${RV_RES[r]}</button>`).join('');
}
function rvCardHtml(it, opt){
  opt = opt || {};
  const today = rvToday(), st = rvState(it, today), len = it.schedule.length;
  const diff = it.due ? rvDiff(today, it.due) : 0;
  let due;
  if(st === 'overdue') due = `متأخرة ${humanDays(-diff)}`;
  else if(st === 'today') due = 'مستحقة اليوم';
  else if(st === 'upcoming') due = `بعد ${humanDays(diff)} — ${weekdayName(rvDate(it.due))} ${pfDate(it.due)}`;
  else if(st === 'paused') due = 'التكرار متوقف' + (it.due ? ` (الموعد المحفوظ ${pfDate(it.due)})` : '');
  else due = 'انتهى التكرار';
  const stepTxt = st === 'done' ? `أتممت ${arabicNumeral(len)} مراجعات` : `المراجعة ${arabicNumeral(Math.min(it.step, len - 1) + 1)} من ${arabicNumeral(len)}`;
  const meta = `وحدة من ${arabicNumeral(it.unit.lessons.length)} ${it.unit.lessons.length === 1 ? 'درس' : 'دروس'} · أُنشئت ${pfDate(it.base)}`;
  const due_actions = (st === 'overdue' || st === 'today') && !opt.compact
    ? `<div class="rv-actions">${rvRateBtns(it.id)}<button class="ghost" onclick="rvToggleSnooze('${it.id}')">تأجيل</button></div>` : '';
  const snooze = RV.snooze === it.id
    ? `<div class="rv-actions rv-snooze"><span class="hint">أجّل إلى:</span><button class="ghost" onclick="rvPostpone('${it.id}',1)">غدًا</button><button class="ghost" onclick="rvPostpone('${it.id}',3)">بعد ٣ أيام</button><button class="ghost" onclick="rvPostpone('${it.id}',7)">بعد أسبوع</button></div>` : '';
  const tools = opt.compact ? '' : `<div class="rv-actions rv-tools"><button class="ghost" onclick="rvToggleView('${it.id}')">عرض الدروس</button><button class="ghost" onclick="rvToggleMore('${it.id}')">المزيد</button>${opt.extra || ''}</div>`;
  return `<div class="book-stat rv-card rv-${st}">
    <div class="cb-row"><div class="sj-name" style="margin-bottom:0">${rvEsc(it.title)}</div><div class="cb-pct" style="font-size:1rem">${arabicNumeral(Math.min(it.step, len - 1) + (st === 'done' ? 0 : 1))}/${arabicNumeral(len)}</div></div>
    <div class="cb-sub">${meta} · ${stepTxt}</div>
    <div class="rv-due rv-due-${st}">${due}</div>
    ${due_actions}${snooze}${tools}
    ${RV.view === it.id ? rvViewHtml(it) : ''}${RV.more === it.id ? rvMoreHtml(it) : ''}
  </div>`;
}
function rvViewHtml(it){
  const rows = it.unit.lessons.map(l => `<div class="rv-line"><span>${rvEsc(rvLessonTitle(l.b, l.n))}</span><button class="ghost" onclick="rvGoBook('${rvEsc(l.b)}')">فتح الكتاب</button></div>`).join('');
  return `<div class="rv-panel"><div class="rv-ptitle">دروس الوحدة</div>${rows || '<div class="hint">لا دروس.</div>'}</div>`;
}
function rvMoreHtml(it){
  const resume = it.status !== 'active';
  return `<div class="rv-panel">
    <div class="rv-ptitle">تسجيل مراجعة الآن</div>
    <div class="rv-actions">${rvRateBtns(it.id)}</div>
    <div class="rv-ptitle">تعديل المواعيد</div>
    <div class="field"><label>الفواصل بالأيام: الأولى بعد إنشاء الوحدة (${pfDate(it.base)}) وكل واحدة بعد إتمام المراجعة التي قبلها، مفصولة بفواصل</label><input id="rvSch-${it.id}" value="${it.schedule.join('، ')}"></div>
    <div class="field"><label>موعد المراجعة القادمة</label><input type="date" id="rvDue-${it.id}" value="${it.due || ''}"></div>
    <div class="rv-actions"><button class="primary" onclick="rvSaveEdit('${it.id}')">حفظ التعديل</button>
      ${resume ? `<button class="ghost" onclick="rvSetStatus('${it.id}','active')">استئناف التكرار</button>` : `<button class="ghost" onclick="rvSetStatus('${it.id}','paused')">إيقاف مؤقت</button>`}
      ${it.status !== 'done' ? `<button class="ghost" onclick="rvSetStatus('${it.id}','done')">إنهاء التكرار</button>` : ''}</div>
    ${rvLogsHtml(it)}
  </div>`;
}

function rvTodayHtml(items){
  const today = rvToday();
  const over = items.filter(i => rvState(i, today) === 'overdue').sort((a, b) => a.due < b.due ? -1 : 1);
  const now = items.filter(i => rvState(i, today) === 'today');
  const doneToday = RV.logs.filter(l => l.reviewed_on === today && l.result !== 'postponed').length;
  const soon = items.filter(i => { const s = rvState(i, today); return s === 'upcoming' && rvDiff(today, i.due) <= 7; }).length;
  const stat = (n, l) => `<div class="stat"><span class="num">${arabicNumeral(n)}</span><span class="lbl">${l}</span></div>`;
  let h = `<div class="stats-row" style="margin-bottom:14px">${stat(now.length, 'مستحقة اليوم')}${stat(over.length, 'متأخرة')}${stat(soon, 'خلال ٧ أيام')}${stat(doneToday, 'أُنجزت اليوم')}</div>
    <div class="hint" style="margin:0 0 14px">متقن: الفاصل التالي من اليوم · متوسط: موعد أقرب (نصف الفترة) · ضعيف: مراجعة غدًا وتراجع خطوة.</div>`;
  if(over.length) h += `<div class="timeline-head"><h2>متأخرة</h2></div>` + over.map(i => rvCardHtml(i)).join('');
  if(now.length) h += `<div class="timeline-head" style="margin-top:18px"><h2>اليوم</h2></div>` + now.map(i => rvCardHtml(i)).join('');
  if(!over.length && !now.length) h += `<div class="empty">لا مراجعات مستحقة اليوم. ${doneToday ? 'أحسنت، أنجزت مراجعات اليوم.' : 'أنشئ وحدة علمية وستظهر مراجعاتها هنا.'}${RV.units.length ? '' : '<br><br><button class="primary" onclick="rvDraftOpen()">+ وحدة جديدة</button>'}</div>`;
  return h;
}
function rvUpcomingHtml(items){
  const today = rvToday();
  const up = items.filter(i => rvState(i, today) === 'upcoming').sort((a, b) => a.due < b.due ? -1 : 1);
  const groups = new Map();
  up.forEach(i => { if(!groups.has(i.due)) groups.set(i.due, []); groups.get(i.due).push(i); });
  let h = '';
  groups.forEach((list, ds) => {
    const diff = rvDiff(today, ds);
    h += `<div class="timeline-head" style="margin-top:14px"><h2>${weekdayName(rvDate(ds))} ${pfDate(ds)}</h2><span class="hint">بعد ${humanDays(diff)}</span></div>` + list.map(i => rvCardHtml(i)).join('');
  });
  if(!up.length) h += '<div class="empty">لا مراجعات قادمة.</div>';
  const inactive = items.filter(i => ['paused', 'done'].includes(rvState(i, today)));
  if(inactive.length) h += `<details class="rv-set"><summary>متوقفة أو منتهية (${arabicNumeral(inactive.length)})</summary>${inactive.map(i => rvCardHtml(i)).join('')}</details>`;
  h += rvSettingsHtml();
  return h;
}
function rvSettingsHtml(){
  return `<details class="rv-set"><summary>جدول التكرار الافتراضي</summary>
    <div class="field"><label>الفواصل بالأيام: الأولى بعد إنشاء الوحدة وكل واحدة بعد إتمام المراجعة التي قبلها، مفصولة بفواصل</label><input id="rvSchedIn" value="${rvDefaultSchedule().join('، ')}"></div>
    <div class="rv-actions"><button class="primary" onclick="rvSaveSettings()">حفظ</button><button class="ghost" onclick="rvResetSettings()">الجدول الافتراضي</button></div>
    <div class="hint">يسري على الوحدات الجديدة وعلى الوحدات التي لم تُراجَع بعد. أما ما سُجّل له تقدّم فيحتفظ بجدوله ويُعدَّل من «المزيد» في بطاقته.</div></details>`;
}

function rvEditorHtml(){
  const d = RV.draft; if(!d) return '';
  const st = rvStudied(), vals = [...st.values()];
  const bookIds = [...new Set(vals.map(s => String(s.bookId)))];
  const sel = d.book || bookIds[0] || '';
  const lessons = vals.filter(s => rvSame(s.bookId, sel)).sort((a, b) => a.n - b.n);
  const other = new Map();
  RV.units.filter(u => u.id !== d.id).forEach(u => u.lessons.forEach(l => { if(!other.has(l.b + ':' + l.n)) other.set(l.b + ':' + l.n, u.name); }));
  const chips = [...d.keys].map(k => { const i = k.lastIndexOf(':'); return {k, bid:k.slice(0, i), n:Number(k.slice(i + 1))}; })
    .sort((a, b) => rvBookName(a.bid).localeCompare(rvBookName(b.bid), 'ar') || a.n - b.n)
    .map(c => `<span class="rv-chip">${rvEsc(rvLessonTitle(c.bid, c.n))}<button onclick="rvDraftToggle('${rvEsc(c.k)}',false)" aria-label="إزالة">×</button></span>`).join('');
  const rows = lessons.map(s => `<label class="rv-check"><input type="checkbox" ${d.keys.has(s.key) ? 'checked' : ''} onchange="rvDraftToggle('${rvEsc(s.key)}',this.checked)"> <span>الدرس ${arabicNumeral(s.n)} <small>(${pfDate(s.first)})${other.has(s.key) ? ` · في وحدة «${rvEsc(other.get(s.key))}»` : ''}</small></span></label>`).join('');
  return `<div class="book-stat rv-editor">
    <div class="sj-name">${d.id ? 'تعديل الوحدة' : 'وحدة جديدة'}</div>
    <div class="field"><label>اسم الوحدة (باب أو فصل)</label><input value="${rvEsc(d.name)}" oninput="RV.draft.name=this.value" placeholder="مثال: باب الطهارة"></div>
    <div class="rv-ptitle">دروس الوحدة (${arabicNumeral(d.keys.size)})</div>
    <div class="rv-chips">${chips || '<span class="hint">لم تختر دروسًا بعد.</span>'}</div>
    ${bookIds.length ? `<div class="field"><label>اختر من دروس الكتاب</label><select onchange="rvDraftBook(this.value)">${bookIds.map(b => `<option value="${rvEsc(b)}" ${rvSame(b, sel) ? 'selected' : ''}>${rvEsc(rvBookName(b))}</option>`).join('')}</select></div>
    <div class="rv-actions"><button class="ghost" onclick="rvDraftAll(true)">تحديد الكل</button><button class="ghost" onclick="rvDraftAll(false)">إلغاء الكل</button></div>
    <div class="rv-checks">${rows}</div>` : '<div class="empty">لا دروس مسجلة بعد. سجّل دروسك من السجل اليومي أولًا.</div>'}
    <div class="rv-actions" style="margin-top:12px"><button class="primary" onclick="rvSaveUnit()">${d.id ? 'حفظ التعديل' : 'إنشاء الوحدة'}</button><button class="ghost" onclick="rvDraftClose()">إلغاء</button></div>
  </div>`;
}
/* ---------- الوحدات مرتّبة حسب الكتب ---------- */
const rvOpenBooks = new Set();
function rvUnitBook(u){
  const ids = [...new Set(u.unit.lessons.map(l => String(l.b)))];
  return ids.length === 1 ? ids[0] : '';          // '' = وحدة من أكثر من كتاب (أو بلا دروس)
}
function rvBookToggle(id, open){ if(open) rvOpenBooks.add(id); else rvOpenBooks.delete(id); }
function rvByBookHtml(units){
  const groups = new Map();
  units.forEach(u => { const k = rvUnitBook(u); if(!groups.has(k)) groups.set(k, []); groups.get(k).push(u); });
  const order = new Map(booksCache.map((b, i) => [String(b.id), i]));
  const rank = k => k === '' ? 1e9 : (order.has(k) ? order.get(k) : 1e8);
  const today = rvToday();
  const card = u => rvCardHtml(u, {extra:`<button class="ghost" onclick="rvDraftOpen('${u.unitId}')">تعديل الوحدة</button><button class="ghost" onclick="rvDeleteUnit('${u.unitId}')">حذف</button>`});
  return [...groups.keys()].sort((a, b) => rank(a) - rank(b)).map(k => {
    const list = groups.get(k);
    const due = list.filter(u => ['overdue', 'today'].includes(rvState(u, today))).length;
    const open = rvOpenBooks.has(k) || groups.size === 1;
    return `<details class="rv-book" ${open ? 'open' : ''} ontoggle="rvBookToggle('${rvEsc(k)}', this.open)">
      <summary><span class="rv-book-name">${k ? rvEsc(rvBookName(k)) : 'وحدات مشتركة'}</span>
        <span class="rv-book-count">الوحدات: ${arabicNumeral(list.length)}</span>
        ${due ? `<span class="rv-pill due">المستحقة: ${arabicNumeral(due)}</span>` : ''}</summary>
      ${list.map(card).join('')}</details>`;
  }).join('');
}

function rvUnitsHtml(items){
  const units = items.filter(i => i.kind === 'unit');
  let h = `<div class="timeline-head"><h2>الوحدات العلمية</h2><button class="primary" onclick="rvDraftOpen()">+ وحدة جديدة</button></div>
    <div class="hint" style="margin:-6px 0 12px">اجمع عدة دروس سبقت دراستها في باب أو فصل، لتتكرر مراجعتها كوحدة واحدة.</div>
    <div id="rvEditor">${rvEditorHtml()}</div>`;
  h += rvByBookHtml(units);
  if(!units.length && !RV.draft) h += '<div class="empty">لا وحدات بعد.</div>';
  return h;
}
function rvCalendarHtml(items){
  const today = rvToday(), cur = RV.cal || today.slice(0, 7), p = cur.split('-').map(Number);
  const first = new Date(p[0], p[1] - 1, 1).getDay(), dim = new Date(p[0], p[1], 0).getDate();
  const map = new Map(), get = ds => { if(!map.has(ds)) map.set(ds, {due:[], done:[]}); return map.get(ds); };
  items.forEach(i => { if(i.status === 'active' && i.due) get(i.due).due.push(i); });
  RV.logs.forEach(l => { if(l.result !== 'postponed') get(l.reviewed_on).done.push(l); });
  const labels = ['أحد', 'اثن', 'ثلا', 'أرب', 'خمي', 'جمع', 'سبت'];
  const cells = [];
  for(let i = 0; i < first; i++) cells.push('<div></div>');
  for(let d = 1; d <= dim; d++){
    const ds = cur + '-' + String(d).padStart(2, '0'), v = map.get(ds) || {due:[], done:[]};
    const od = v.due.length && ds < today;
    cells.push(`<button class="rv-day${ds === today ? ' today' : ''}${od ? ' od' : ''}${v.due.length ? ' has' : ''}${RV.calDay === ds ? ' sel' : ''}" onclick="rvPickDay('${ds}')"><span>${arabicNumeral(d)}</span>${v.due.length ? `<i class="rv-pill due">${arabicNumeral(v.due.length)}</i>` : ''}${v.done.length ? `<i class="rv-pill done">${arabicNumeral(v.done.length)}</i>` : ''}</button>`);
  }
  const title = new Date(p[0], p[1] - 1, 1).toLocaleDateString('ar-u-ca-gregory', {month:'long', year:'numeric'});
  let h = `<div class="rv-calhead"><button class="ghost" onclick="rvCalMove(-1)">‹ السابق</button><h2>${title}</h2><button class="ghost" onclick="rvCalMove(1)">التالي ›</button></div>
    <div class="calendar-grid">${labels.map(l => `<div class="calendar-weekday" style="text-align:center">${l}</div>`).join('')}${cells.join('')}</div>
    <div class="hint" style="margin:8px 0 14px"><i class="rv-pill due">٠</i> مراجعات مستحقة · <i class="rv-pill done">٠</i> مراجعات أُنجزت · الإطار الأحمر: متأخرة</div>`;
  if(RV.calDay){
    const v = map.get(RV.calDay) || {due:[], done:[]};
    h += `<div class="timeline-head"><h2>${weekdayName(rvDate(RV.calDay))} ${pfDate(RV.calDay)}</h2></div>`;
    h += v.due.map(i => rvCardHtml(i, {compact:true})).join('');
    h += v.done.map(l => { const it = items.find(i => i.id === l.item_id); return `<div class="rv-line rv-logline"><span>${rvEsc(it ? it.title : 'عنصر محذوف')}</span><span class="rv-res rv-res-${l.result}">${RV_RES[l.result]}</span></div>`; }).join('');
    if(!v.due.length && !v.done.length) h += '<div class="empty">لا مراجعات في هذا اليوم.</div>';
  }
  return h;
}
function rvStatsHtml(items){
  const today = rvToday();
  const logs = RV.logs.filter(l => l.result !== 'postponed'), total = logs.length;
  const by = {strong:0, medium:0, weak:0};
  logs.forEach(l => { if(by[l.result] !== undefined) by[l.result]++; });
  const pct = n => total ? Math.round(n * 100 / total) : 0;
  const onTime = logs.filter(l => l.due_on && l.reviewed_on <= l.due_on).length;
  const week = logs.filter(l => l.reviewed_on >= rvAdd(today, -6)).length;
  const days = new Set(logs.map(l => l.reviewed_on));
  let streak = 0, sd = days.has(today) ? today : rvAdd(today, -1);
  while(days.has(sd)){ streak++; sd = rvAdd(sd, -1); }
  const cnt = {active:0, paused:0, done:0};
  items.forEach(i => cnt[i.status]++);
  const stat = (n, l) => `<div class="stat"><span class="num">${n}</span><span class="lbl">${l}</span></div>`;
  const series = []; for(let i = 13; i >= 0; i--){ const ds = rvAdd(today, -i); series.push({ds, n:logs.filter(l => l.reviewed_on === ds).length}); }
  const mx = Math.max(1, ...series.map(s => s.n));
  const bars = series.map(s => `<div class="rv-bar" title="${pfDate(s.ds)}: ${s.n}"><b style="height:${Math.round(s.n * 100 / mx)}%"></b><span>${arabicNumeral(Number(s.ds.slice(8)))}</span></div>`).join('');
  const dist = ['strong', 'medium', 'weak'].map(r => `<div class="rv-dist"><span>${RV_RES[r]}</span><div class="sj-progress-bar"><div class="sj-progress-fill rv-fill-${r}" style="width:${pct(by[r])}%"></div></div><span>${arabicNumeral(pct(by[r]))}٪</span></div>`).join('');
  const recent = RV.logs.slice(0, 30).map(l => { const it = items.find(i => i.id === l.item_id); return `<div class="rv-line rv-logline"><span>${pfDate(l.reviewed_on)} — ${rvEsc(it ? it.title : 'عنصر محذوف')}</span><span class="rv-res rv-res-${l.result}">${RV_RES[l.result]}</span></div>`; }).join('');
  return `<div class="stats-row" style="margin-bottom:18px">${stat(arabicNumeral(total), 'مراجعة منجزة')}${stat(arabicNumeral(week), 'آخر ٧ أيام')}${stat(arabicNumeral(pct(by.strong)) + '٪', 'نسبة الإتقان')}${stat(arabicNumeral(total ? Math.round(onTime * 100 / total) : 0) + '٪', 'في الموعد')}${stat(arabicNumeral(streak), 'أيام متتالية')}${stat(arabicNumeral(cnt.active) + ' / ' + arabicNumeral(cnt.paused + cnt.done), 'نشطة / متوقفة ومنتهية')}</div>
    <div class="timeline-head"><h2>توزيع التقييمات</h2></div>${total ? dist : '<div class="empty">لا مراجعات مسجلة بعد.</div>'}
    <div class="timeline-head" style="margin-top:22px"><h2>آخر ١٤ يومًا</h2></div><div class="rv-bars">${bars}</div>
    <div class="timeline-head" style="margin-top:22px"><h2>سجل المراجعات</h2></div>${recent || '<div class="empty">السجل فارغ.</div>'}`;
}

function rvMissingHtml(){
  return `<div class="timeline-head"><h2>المراجعة والتكرار</h2></div>
    <div class="book-stat"><div class="sj-name">خطوة واحدة قبل البدء</div>
    <div class="cb-sub" style="line-height:1.9">تحتاج هذه الصفحة إلى ثلاثة جداول في قاعدة بياناتك. انسخ الكود ثم الصقه في Supabase ← SQL Editor وشغّله مرة واحدة، ثم ارجع واضغط «تحققت».</div>
    <pre class="rv-sql" id="rvSqlBox">${rvEsc(RV_SQL)}</pre>
    <div class="rv-actions"><button class="primary" onclick="rvCopySql()">نسخ الكود</button><button class="ghost" onclick="openReview()">تحققت، أعد المحاولة</button></div></div>`;
}

function rvRender(){
  const el = document.getElementById('reviewView'); if(!el) return;
  if(RV.missing){ el.innerHTML = rvMissingHtml(); return; }
  if(RV.err && !RV.loaded){ el.innerHTML = `<div class="timeline-head"><h2>المراجعة والتكرار</h2></div><div class="empty">تعذّر التحميل: ${rvEsc(RV.err)}<br><br><button class="ghost" onclick="openReview()">أعد المحاولة</button></div>`; return; }
  const items = rvItems(), today = rvToday();
  const dueN = items.filter(i => ['overdue', 'today'].includes(rvState(i, today))).length;
  const tabs = [['units', 'الكتب'], ['today', 'اليوم' + (dueN ? ` (${arabicNumeral(dueN)})` : '')], ['upcoming', 'القادمة'], ['cal', 'التقويم'], ['stats', 'الإحصائيات']];
  const body = RV.tab === 'upcoming' ? rvUpcomingHtml(items) : RV.tab === 'units' ? rvUnitsHtml(items) : RV.tab === 'cal' ? rvCalendarHtml(items) : RV.tab === 'stats' ? rvStatsHtml(items) : rvTodayHtml(items);
  el.innerHTML = `<div class="timeline-head"><h2>المراجعة والتكرار</h2></div>
    <div class="tag-choices rv-subnav">${tabs.map(([k, l]) => `<button class="${RV.tab === k ? 'active' : ''}" onclick="rvSetTab('${k}')">${l}</button>`).join('')}</div>
    ${body}`;
}

async function openReview(){
  const el = document.getElementById('reviewView'); if(!el) return;
  if(!RV.loaded) el.innerHTML = '<div class="empty">جاري التحميل...</div>';
  try{
    await Promise.all([refreshBooksCache(), loadEntries()]);
    RV.missing = false; RV.err = '';
    const [units, items, logs] = await Promise.all([
      fetchAllRows('review_units', q => q.order('created_at')),
      fetchAllRows('review_items'),
      fetchAllRows('review_logs', q => q.order('created_at', {ascending:false}))
    ]);
    RV.units = units; RV.items = items; RV.logs = logs; RV.loaded = true;
    await rvEnsureUnitItems();
  }catch(e){
    const msg = ((e && e.message) || '') + ' ' + ((e && e.code) || '');
    if(/review_|42P01|schema cache|does not exist/i.test(msg)) RV.missing = true; else RV.err = msg;
  }
  rvRender();
}
