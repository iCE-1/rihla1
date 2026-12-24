/* =====================================================================
   13-notebooks.js — صفحة «دفاتري»  (البادئة nb)
   دفاتر رقمية، لكل دفتر لون واسم ووصف، وصفحات مرقّمة بشكل الدفتر الورقي:
   عمود أيمن للعناوين وعمود أيسر للتلخيصات والفوائد، يفصلهما خط عمودي عند الفاصلة الثالثة من اليمين.
   الجداول: nb_notebooks و nb_pages (انظر supabase/05-notebooks.sql)
   ===================================================================== */

const NB_COLORS = ['#2f6b4a', '#b08d3c', '#b3402f', '#35607a', '#6a4a7a', '#2f7a77', '#7a5a3a', '#4a5a68'];
const NB_MIN_LINES = 23;
const NB = {books:null, cur:null, pages:[], idx:0, dirty:new Set(), t:0, chain:Promise.resolve(), status:'saved',
  undo:[], form:null, warned:false, busy:false};

function nbEsc(s){ const d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; }
function nbAttr(s){ return nbEsc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }
function nbErr(e){ return (e && (e.message || e.details)) || String(e); }
function nbToast(msg, warn, action){
  if(typeof showToast === 'function') showToast(msg, warn ? 'warn' : undefined, action);
}
function nbToday(){
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function nbRoot(){ return document.getElementById('notebooksView'); }
async function nbFetchAll(table, cols, build){
  const out = [];
  for(let from = 0; ; from += 1000){
    let q = sb.from(table).select(cols);
    if(build) q = build(q);
    const {data, error} = await q.order('id').range(from, from + 999);
    if(error) throw error;
    out.push(...(data || []));
    if(!data || data.length < 1000) break;
  }
  return out;
}

function openNotebooks(){
  if(NB.cur && document.getElementById('nbSheet')) { nbFit(); return; }
  if(NB.cur) { nbRenderBook(); return; }
  nbHome();
}

/* ---------- قائمة الدفاتر ---------- */

async function nbHome(){
  const root = nbRoot();
  if(!root) return;
  if(NB.dirty.size) nbFlush();
  NB.cur = null; NB.form = null;
  root.innerHTML = '<div class="empty">جاري التحميل…</div>';
  try{
    let r = await sb.from('nb_notebooks').select('*, nb_pages(count)').order('sort_order').order('created_at');
    if(r.error) r = await sb.from('nb_notebooks').select('*').order('sort_order').order('created_at');
    if(r.error) throw r.error;
    NB.books = r.data || [];
    nbRenderHome();
  }catch(e){
    root.innerHTML = `<div class="empty">تعذّر التحميل: ${nbEsc(nbErr(e))}<br><br>إن لم تشغّل ملف SQL الخاص بالدفاتر (supabase/05-notebooks.sql) في Supabase فشغّله أولاً.<br><br><button class="primary" onclick="nbHome()">إعادة المحاولة</button></div>`;
  }
}

function nbRenderHome(){
  const books = NB.books || [];
  const cards = books.map(b => {
    const n = Array.isArray(b.nb_pages) && b.nb_pages[0] ? b.nb_pages[0].count : null;
    return `<div class="nb-cover" style="--nb:${nbAttr(b.color)}" onclick="nbOpen('${b.id}')">
      <div class="nb-label"><b>${nbEsc(b.name)}</b><span>${nbEsc(b.description) || '&nbsp;'}</span></div>
      <div class="nb-cfoot"><span>${n != null ? n + ' صفحة' : ''}</span>
        <span class="nb-cact"><button class="nb-mini" onclick="event.stopPropagation();nbEditBook('${b.id}')">تعديل</button><button class="nb-mini" onclick="event.stopPropagation();nbDeleteBook('${b.id}')">حذف</button></span></div></div>`;
  }).join('');
  nbRoot().innerHTML = `
    <div class="nb-head2"><h2>دفاتري</h2><button class="primary" onclick="nbNewBook()">＋ دفتر جديد</button></div>
    <p class="nb-hint">لكل دفتر لون واسم ووصف يحدد تخصصه، وداخله صفحات مرقّمة: العناوين في العمود الأيمن، والتلخيصات والفوائد في العمود الأيسر.</p>
    ${nbFormHtml()}
    ${books.length ? `<div class="nb-grid">${cards}</div>` : (NB.form ? '' : '<div class="empty">لا توجد دفاتر بعد. أنشئ دفترك الأول، مثل «الصرف» أو «البلاغة» أو «النحو».</div>')}`;
}

function nbFormHtml(){
  const f = NB.form;
  if(!f) return '';
  const sw = NB_COLORS.map(c => `<button type="button" class="nb-sw ${c.toLowerCase() === f.color.toLowerCase() ? 'on' : ''}" style="--c:${c}" data-c="${c}" onclick="nbPickColor('${c}')" title="${c}"></button>`).join('');
  return `<div class="nb-form" id="nbForm">
    <b>${f.id ? 'تعديل الدفتر' : 'دفتر جديد'}</b>
    <label for="nbFName">اسم الدفتر</label>
    <input class="nb-in" id="nbFName" maxlength="60" value="${nbAttr(f.name)}" placeholder="مثل: الصرف">
    <label for="nbFDesc">وصف مختصر يحدد تخصصه</label>
    <input class="nb-in" id="nbFDesc" maxlength="120" value="${nbAttr(f.description)}" placeholder="مثل: قواعد التصريف والميزان الصرفي">
    <label>اللون</label>
    <div class="nb-swatches">${sw}<input type="color" id="nbFColor" value="${nbAttr(f.color)}" oninput="nbPickColor(this.value)" title="لون آخر"></div>
    <div class="nb-fbar"><button class="primary" onclick="nbSaveBook()">حفظ</button><button class="ghost" onclick="nbCancelForm()">إلغاء</button></div>
  </div>`;
}
function nbNewBook(){ NB.form = {id:null, name:'', description:'', color:NB_COLORS[(NB.books || []).length % NB_COLORS.length]}; nbRenderHome(); const i = document.getElementById('nbFName'); if(i) i.focus(); }
function nbEditBook(id){
  const b = (NB.books || []).find(x => x.id === id); if(!b) return;
  NB.form = {id, name:b.name, description:b.description || '', color:b.color}; nbRenderHome();
  const i = document.getElementById('nbFName'); if(i){ i.focus(); i.scrollIntoView({block:'center'}); }
}
function nbCancelForm(){ NB.form = null; nbRenderHome(); }
function nbPickColor(c){
  if(!NB.form) return;
  NB.form.color = c;
  document.querySelectorAll('#nbForm .nb-sw').forEach(b => b.classList.toggle('on', b.dataset.c.toLowerCase() === c.toLowerCase()));
  const inp = document.getElementById('nbFColor'); if(inp && inp.value.toLowerCase() !== c.toLowerCase()) inp.value = c;
}
async function nbSaveBook(){
  const f = NB.form; if(!f || NB.busy) return;
  const name = document.getElementById('nbFName').value.trim(), description = document.getElementById('nbFDesc').value.trim();
  if(!name){ nbToast('اكتب اسم الدفتر', true); return; }
  if(!/^#[0-9a-fA-F]{6}$/.test(f.color)){ nbToast('اللون غير صالح', true); return; }
  NB.busy = true;
  try{
    if(f.id){
      const {error} = await sb.from('nb_notebooks').update({name, description, color:f.color, updated_at:new Date().toISOString()}).eq('id', f.id);
      if(error) throw error;
    } else {
      const so = (NB.books || []).reduce((m, b) => Math.max(m, b.sort_order || 0), 0) + 1;
      const {data, error} = await sb.from('nb_notebooks').insert({name, description, color:f.color, sort_order:so}).select().single();
      if(error) throw error;
      const r = await sb.from('nb_pages').insert({notebook_id:data.id, sort_order:1, page_date:nbToday()});   // صفحة أولى جاهزة للكتابة
      if(r.error) throw r.error;
    }
    NB.form = null; NB.busy = false;
    await nbHome();
  }catch(e){ nbToast('تعذّر حفظ الدفتر: ' + nbErr(e), true); NB.busy = false; }
}
async function nbDeleteBook(id){
  const b = (NB.books || []).find(x => x.id === id); if(!b) return;
  if(!confirm(`حذف دفتر «${b.name}» بكل صفحاته نهائياً؟`)) return;
  const {error} = await sb.from('nb_notebooks').delete().eq('id', id);
  if(error){ nbToast('تعذّر الحذف: ' + nbErr(error), true); return; }
  try{ localStorage.removeItem('rihla_nb_last_' + id); }catch(e){}
  nbHome();
}

/* ---------- فتح دفتر ---------- */

async function nbOpen(id){
  const root = nbRoot();
  root.innerHTML = '<div class="empty">جاري فتح الدفتر…</div>';
  try{
    let book = (NB.books || []).find(b => b.id === id);
    if(!book){
      const r = await sb.from('nb_notebooks').select('*').eq('id', id).single();
      if(r.error) throw r.error;
      book = r.data;
    }
    const pages = await nbFetchAll('nb_pages', '*', q => q.eq('notebook_id', id));
    pages.sort((a, b) => ((a.sort_order | 0) - (b.sort_order | 0)) || String(a.created_at).localeCompare(String(b.created_at)));
    NB.cur = book; NB.pages = pages; NB.undo = []; NB.dirty.clear(); NB.warned = false; NB.status = 'saved';
    let last = null; try{ last = localStorage.getItem('rihla_nb_last_' + id); }catch(e){}
    const i = pages.findIndex(p => p.id === last);
    NB.idx = i >= 0 ? i : 0;
    nbRenderBook();
  }catch(e){
    root.innerHTML = `<div class="empty">تعذّر فتح الدفتر: ${nbEsc(nbErr(e))}<br><br><button class="ghost" onclick="nbHome()">رجوع</button></div>`;
  }
}

function nbRenderBook(){
  const b = NB.cur, n = NB.pages.length, p = NB.pages[NB.idx];
  const chips = NB.pages.map((x, i) => `<button class="nb-pg ${i === NB.idx ? 'cur' : ''}" onclick="nbGo(${i})" title="صفحة ${i + 1}">${i + 1}</button>`).join('');
  const sheet = p ? `
    <div class="nb-sheet" id="nbSheet" style="--nb:${nbAttr(b.color)}">
      <div class="nb-rings"></div>
      <div class="nb-paper">
        <div class="nb-top"><span>صفحة <b>${NB.idx + 1}</b></span><label>التاريخ <input type="date" value="${nbAttr(p.page_date || '')}" onchange="nbDate(this.value)"></label></div>
        <div class="nb-dline"></div><div class="nb-ticks"></div>
        <div class="nb-body" id="nbBody">
          <textarea class="nb-col nb-titles" id="nbTitles" dir="rtl" spellcheck="false" placeholder="العناوين" oninput="nbType()">
${nbEsc(p.titles)}</textarea>
          <textarea class="nb-col nb-notes" id="nbNotes" dir="rtl" spellcheck="false" placeholder="التلخيصات والفوائد" oninput="nbType()">
${nbEsc(p.notes)}</textarea>
        </div>
        <div class="nb-ticks up"></div><div class="nb-bline"></div>
      </div>
    </div>` : `<div class="nb-empty"><p>لا توجد صفحات في هذا الدفتر.</p><button class="primary" onclick="nbAdd()">＋ إضافة صفحة</button></div>`;
  nbRoot().innerHTML = `
    <div class="nb-top2" style="--nb:${nbAttr(b.color)}"><button class="ghost" onclick="nbHome()">← دفاتري</button><span class="nb-dot"></span><h2>${nbEsc(b.name)}</h2>
      <span class="nb-sub">${nbEsc(b.description)}</span></div>
    <div class="nb-nav">
      <button class="ghost" onclick="nbGo(NB.idx-1)" ${NB.idx <= 0 ? 'disabled' : ''}>→ السابقة</button>
      <span class="nb-pos">صفحة <input type="number" min="1" max="${Math.max(n, 1)}" value="${n ? NB.idx + 1 : 0}" onchange="nbJump(this.value)" ${n ? '' : 'disabled'}> من ${n}</span>
      <button class="ghost" onclick="nbGo(NB.idx+1)" ${NB.idx >= n - 1 ? 'disabled' : ''}>التالية ←</button>
      <span class="nb-sp"></span>
      ${NB.undo.length ? '<button class="ghost" onclick="nbUndo()" title="Ctrl+Z">↶ تراجع</button>' : ''}
      <button class="primary" onclick="nbAdd()">＋ صفحة جديدة</button>
      <button class="ghost" onclick="nbDelPage()" ${p ? '' : 'disabled'}>حذف الصفحة</button>
      <span class="nb-save" id="nbSave"></span>
    </div>
    ${n > 1 ? `<div class="nb-pages" style="--nb:${nbAttr(b.color)}">${chips}</div>` : ''}
    ${sheet}`;
  nbStatus(NB.status);
  nbFit();
}

/* ---------- ملاءمة ارتفاع الصفحة للنص (مضاعفات ارتفاع السطر ليبقى النص على الخطوط) ---------- */

function nbFit(){
  const t = document.getElementById('nbTitles'), n = document.getElementById('nbNotes'), body = document.getElementById('nbBody');
  if(!t || !n || !body) return;
  const paper = body.parentElement;
  const lh = parseFloat(getComputedStyle(paper).getPropertyValue('--lh')) || 34;
  t.style.height = 'auto'; n.style.height = 'auto';
  const need = Math.max(t.scrollHeight, n.scrollHeight) + lh;               // سطر فارغ إضافي دائماً
  const h = Math.max(NB_MIN_LINES * lh, Math.ceil(need / lh) * lh);
  t.style.height = n.style.height = h + 'px';
}
window.addEventListener('resize', () => { clearTimeout(nbFit.rt); nbFit.rt = setTimeout(nbFit, 120); });

/* ---------- الكتابة والحفظ التلقائي ---------- */

function nbStatus(s){
  NB.status = s;
  const el = document.getElementById('nbSave');
  if(!el) return;
  el.textContent = {saved:'محفوظ ✓', pending:'تعديلات قيد الحفظ…', saving:'جارٍ الحفظ…', error:'تعذّر الحفظ — سنعيد المحاولة'}[s] || '';
  el.className = 'nb-save ' + s;
}
function nbMark(id){
  NB.dirty.add(id);
  nbStatus('pending');
  clearTimeout(NB.t);
  NB.t = setTimeout(nbFlush, 900);
}
function nbType(){
  const p = NB.pages[NB.idx]; if(!p) return;
  p.titles = document.getElementById('nbTitles').value;
  p.notes = document.getElementById('nbNotes').value;
  nbFit();
  nbMark(p.id);
}
function nbDate(v){
  const p = NB.pages[NB.idx]; if(!p) return;
  p.page_date = v || null;
  nbMark(p.id);
}
function nbFlush(){
  clearTimeout(NB.t);
  NB.chain = NB.chain.then(nbFlushNow).catch(() => {});
  return NB.chain;
}
async function nbFlushNow(){
  const ids = [...NB.dirty];
  NB.dirty.clear();
  if(!ids.length) return;
  nbStatus('saving');
  try{
    for(const id of ids){
      const p = NB.pages.find(x => x.id === id); if(!p) continue;          // حُذفت أثناء الانتظار
      const {error} = await sb.from('nb_pages').update({titles:p.titles, notes:p.notes, page_date:p.page_date || null, updated_at:new Date().toISOString()}).eq('id', id);
      if(error) throw error;
    }
    NB.warned = false;
    nbStatus(NB.dirty.size ? 'pending' : 'saved');
  }catch(e){
    ids.forEach(id => { if(NB.pages.some(p => p.id === id)) NB.dirty.add(id); });
    nbStatus('error');
    if(!NB.warned){ NB.warned = true; nbToast('تعذّر حفظ الصفحة: ' + nbErr(e), true); }
    clearTimeout(NB.t); NB.t = setTimeout(nbFlush, 5000);
  }
}
window.addEventListener('beforeunload', e => { if(NB.cur && (NB.dirty.size || NB.status === 'error')){ e.preventDefault(); e.returnValue = ''; } });
document.addEventListener('visibilitychange', () => { if(document.hidden && NB.dirty.size) nbFlush(); });

/* ---------- التنقل والإضافة والحذف ---------- */

function nbGo(i){
  if(i < 0 || i >= NB.pages.length) return;
  if(NB.dirty.size) nbFlush();
  NB.idx = i;
  try{ localStorage.setItem('rihla_nb_last_' + NB.cur.id, NB.pages[i].id); }catch(e){}
  nbRenderBook();
  const s = document.getElementById('nbSheet'); if(s) s.scrollIntoView({block:'start'});
}
function nbJump(v){ const i = parseInt(v, 10); if(i >= 1 && i <= NB.pages.length) nbGo(i - 1); else nbRenderBook(); }

async function nbAdd(){
  if(NB.busy) return;
  NB.busy = true;
  try{
    const last = NB.pages[NB.pages.length - 1];
    const {data, error} = await sb.from('nb_pages').insert({notebook_id:NB.cur.id, sort_order:last ? (last.sort_order | 0) + 1 : 1, page_date:nbToday()}).select().single();
    if(error) throw error;
    NB.pages.push(data);
    nbGo(NB.pages.length - 1);
    const t = document.getElementById('nbTitles'); if(t) t.focus();
  }catch(e){ nbToast('تعذّرت إضافة الصفحة: ' + nbErr(e), true); }
  finally{ NB.busy = false; }
}

function nbSortPages(){ NB.pages.sort((a, b) => ((a.sort_order | 0) - (b.sort_order | 0)) || String(a.created_at).localeCompare(String(b.created_at))); }

async function nbDelPage(){
  const p = NB.pages[NB.idx];
  if(!p || NB.busy) return;
  NB.busy = true;
  try{
    const {error} = await sb.from('nb_pages').delete().eq('id', p.id);
    if(error) throw error;
    NB.dirty.delete(p.id);
    const row = Object.assign({}, p), at = NB.idx;
    NB.pages.splice(at, 1);
    NB.idx = Math.max(0, Math.min(at, NB.pages.length - 1));
    NB.undo.push(async () => {
      const r = await sb.from('nb_pages').insert(row).select().single();
      if(r.error) throw r.error;
      NB.pages.push(r.data); nbSortPages();
      NB.idx = NB.pages.findIndex(x => x.id === r.data.id);
    });
    nbToast('حُذفت الصفحة', false, {label:'تراجع', onClick: nbUndo});
  }catch(e){ nbToast('تعذّر حذف الصفحة: ' + nbErr(e), true); }
  finally{ NB.busy = false; }
  nbRenderBook();
}
async function nbUndo(){
  const run = NB.undo.pop();
  if(!run){ nbToast('لا يوجد ما يُتراجع عنه'); return; }
  try{ await run(); nbToast('تم التراجع'); }catch(e){ nbToast('تعذّر التراجع: ' + nbErr(e), true); }
  if(NB.cur) nbRenderBook();
}

function nbKey(e){
  const v = nbRoot();
  if(!NB.cur || !v || v.offsetParent === null) return;                  // الصفحة غير ظاهرة
  const t = e.target;
  if(t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
  if((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.shiftKey){
    if(NB.undo.length){ e.preventDefault(); nbUndo(); }
    return;
  }
  if(e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
  if(e.key === 'ArrowRight'){ e.preventDefault(); nbGo(NB.idx - 1); }      // الصفحة السابقة على اليمين في الدفتر العربي
  else if(e.key === 'ArrowLeft'){ e.preventDefault(); nbGo(NB.idx + 1); }
}
document.addEventListener('keydown', nbKey);
