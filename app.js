(() => {
  'use strict';

  const STORAGE_KEY = 'suPlannerPro.v3';
  const SYNC_CONFIG_KEY = 'suPlannerPro.sync.v1';
  const UNLOCK_LOCAL_KEY = 'suPlannerPro.unlocked.v1';
  const UNLOCK_SESSION_KEY = 'suPlannerPro.unlocked.session.v1';
  const GIST_FILENAME = 'suplannerpro-data.enc.json';
  const BACKUP_PREFIX = '我的日程Pro备份';
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  const themes = [
    { id:'sakura', name:'樱花漫游', desc:'动漫 · 柔和紫粉', preview:"url('assets/themes/sakura.svg')" },
    { id:'anime-night', name:'星夜动漫', desc:'动漫 · 深色星空', preview:"url('assets/themes/anime-night.svg')" },
    { id:'lake', name:'雪山湖泊', desc:'自然 · 清透蓝绿', preview:"url('assets/themes/lake.svg')" },
    { id:'forest', name:'森林晨雾', desc:'自然 · 沉静绿色', preview:"url('assets/themes/forest.svg')" },
    { id:'cream', name:'奶油极简', desc:'简约 · 温暖米色', preview:"url('assets/themes/cream.svg')" },
    { id:'mono', name:'黑白灰', desc:'极简 · 高级灰', preview:"url('assets/themes/mono.svg')" },
    { id:'graphite', name:'石墨暗黑', desc:'黑灰 · 深色商务', preview:"url('assets/themes/graphite.svg')" }
  ];

  const CATEGORY_SCHEMA_VERSION = 2;
  const defaultCategories = [
    { id:'health',  name:'健康/备孕', color:'#2D9C7A' },
    { id:'career',  name:'转型/求职', color:'#4B63D6' },
    { id:'work',    name:'工作/日常', color:'#2E8B9E' },
    { id:'learn',   name:'学习/AI',   color:'#8E5CD9' },
    { id:'sidebiz', name:'副业/探索', color:'#E08E36' },
    { id:'family',  name:'家庭/搬家', color:'#D96B78' },
    { id:'other',   name:'其他',      color:'#7E8791' }
  ];
  const LEGACY_V1_CATEGORY_IDS = ['work', 'product', 'amazon', 'personal', 'other'];
  const COLOR_PRESETS = ['#5C7CFA', '#2D9C7A', '#8E5CD9', '#E08E36', '#D96B78', '#2E8B9E', '#E67E22', '#3B82F6'];

  const state = loadState();
  let syncConfig = loadSyncConfig();
  let selectedDate = state.ui.selectedDate || dateKey(new Date());
  let cursorDate = parseDateKey(state.ui.cursorDate || selectedDate);
  let currentView = state.ui.view || 'month';
  let taskFilter = 'all';
  let editContext = null;
  const remindedThisSession = new Set();
  let noteSaveTimer = null;
  let saveIndicatorTimer = null;
  let syncDebounceTimer = null;
  let syncInFlight = false;
  let lastAutoPullAt = 0;

  function loadState() {
    const fallback = {
      version: 3,
      categorySchemaVersion: CATEGORY_SCHEMA_VERSION,
      settings: { theme:'sakura', weekStart:1, notifications:false },
      categories: structuredCloneSafe(defaultCategories),
      days: {},
      meta: { categoriesUpdatedAt: 0, settingsUpdatedAt: 0, deletedTasks: {} },
      ui: { view:'month', selectedDate:dateKey(new Date()), cursorDate:dateKey(new Date()) }
    };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return normalizeState(parsed, fallback);
    } catch (err) {
      console.warn('Unable to load state', err);
      return fallback;
    }
  }

  function loadSyncConfig() {
    const fallback = {
      token: '',
      gistId: '',
      passphrase: '',
      apiBase: 'https://api.github.com',
      lockEnabled: false,
      passHash: '',
      passSalt: '',
      rememberUnlock: true,
      lastSyncAt: 0,
      lastSyncError: '',
      pendingSync: false
    };
    try {
      const raw = localStorage.getItem(SYNC_CONFIG_KEY);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return { ...fallback, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    } catch (err) {
      return fallback;
    }
  }

  function saveSyncConfig() {
    try {
      localStorage.setItem(SYNC_CONFIG_KEY, JSON.stringify(syncConfig));
    } catch (err) {
      console.warn('Unable to save sync config', err);
    }
  }

  function sanitizeCategory(c, idx) {
    const id = typeof c?.id === 'string' && c.id.trim() ? c.id.trim() : `cat_${idx}`;
    const name = String(c?.name || '未命名').trim().slice(0, 12) || '未命名';
    const color = typeof c?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.color.trim()) ? c.color.trim() : COLOR_PRESETS[idx % COLOR_PRESETS.length];
    return { id, name, color };
  }

  function isLegacyV1Categories(cats) {
    if (!Array.isArray(cats) || cats.length !== LEGACY_V1_CATEGORY_IDS.length) return false;
    return cats.every((c, i) => c && c.id === LEGACY_V1_CATEGORY_IDS[i]);
  }

  function normalizeState(parsed, fallback) {
    const out = { ...fallback, ...parsed };
    out.settings = { ...fallback.settings, ...(parsed.settings || {}) };
    out.ui = { ...fallback.ui, ...(parsed.ui || {}) };
    const parsedMeta = parsed.meta && typeof parsed.meta === 'object' ? parsed.meta : {};
    out.meta = {
      categoriesUpdatedAt: Number(parsedMeta.categoriesUpdatedAt) || 0,
      settingsUpdatedAt: Number(parsedMeta.settingsUpdatedAt) || 0,
      deletedTasks: parsedMeta.deletedTasks && typeof parsedMeta.deletedTasks === 'object' ? { ...parsedMeta.deletedTasks } : {}
    };
    const rawCats = Array.isArray(parsed.categories) && parsed.categories.length ? parsed.categories : null;
    out.categories = rawCats ? rawCats.map(sanitizeCategory) : structuredCloneSafe(defaultCategories);
    out.days = parsed.days && typeof parsed.days === 'object' ? parsed.days : {};
    Object.keys(out.days).forEach(k => {
      const d = out.days[k] || {};
      d.note = typeof d.note === 'string' ? d.note : '';
      d.noteUpdatedAt = typeof d.noteUpdatedAt === 'number' ? d.noteUpdatedAt : 0;
      d.tasks = Array.isArray(d.tasks) ? d.tasks.map(normalizeTask) : [];
      out.days[k] = d;
    });
    if ((parsed.categorySchemaVersion || 1) < CATEGORY_SCHEMA_VERSION) {
      if (!rawCats || isLegacyV1Categories(rawCats)) {
        const legacyMap = { product:'work', amazon:'work', personal:'family' };
        out.categories = structuredCloneSafe(defaultCategories);
        Object.values(out.days).forEach(d => {
          (d.tasks || []).forEach(t => {
            if (legacyMap[t.category]) t.category = legacyMap[t.category];
          });
        });
      }
      out.categorySchemaVersion = CATEGORY_SCHEMA_VERSION;
    }
    out.version = 3;
    return out;
  }

  function normalizeTask(t) {
    return {
      id: t.id || uid(),
      title: String(t.title || '未命名事项').slice(0,80),
      time: typeof t.time === 'string' ? t.time : '',
      category: t.category || 'work',
      important: !!t.important,
      completed: !!t.completed,
      reminder: t.reminder == null ? 'none' : String(t.reminder),
      createdAt: t.createdAt || Date.now(),
      updatedAt: t.updatedAt || Date.now()
    };
  }

  function structuredCloneSafe(v) { return JSON.parse(JSON.stringify(v)); }
  function uid() { return 't_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2,8); }
  function pad(n) { return String(n).padStart(2,'0'); }
  function dateKey(d) { return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
  function parseDateKey(k) {
    const [y,m,d] = String(k).split('-').map(Number);
    return new Date(y, (m || 1)-1, d || 1, 12, 0, 0, 0);
  }
  function sameDay(a,b) { return dateKey(a) === dateKey(b); }
  function startOfWeek(d, weekStart) {
    const c = new Date(d); c.setHours(12,0,0,0);
    const diff = (c.getDay() - weekStart + 7) % 7;
    c.setDate(c.getDate() - diff);
    return c;
  }
  function addDays(d, n) { const c = new Date(d); c.setDate(c.getDate()+n); return c; }
  function monthName(d) { return `${d.getFullYear()}年 ${d.getMonth()+1}月`; }
  function weekdayCN(d) { return ['星期日','星期一','星期二','星期三','星期四','星期五','星期六'][d.getDay()]; }
  function formatMD(d) { return `${d.getMonth()+1}月${d.getDate()}日`; }
  function escapeHTML(s) { return String(s).replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }
  function getDay(key, create=true) {
    if (!state.days[key] && create) state.days[key] = { note:'', noteUpdatedAt:0, tasks:[] };
    return state.days[key] || { note:'', noteUpdatedAt:0, tasks:[] };
  }
  function getCategory(id) { return state.categories.find(c => c.id === id) || state.categories[0] || defaultCategories[0]; }
  function sortTasks(tasks) {
    return [...tasks].sort((a,b) => {
      if (a.completed !== b.completed) return a.completed ? 1 : -1;
      if (a.important !== b.important) return a.important ? -1 : 1;
      if (a.time && b.time) return a.time.localeCompare(b.time);
      if (a.time) return -1;
      if (b.time) return 1;
      return a.createdAt - b.createdAt;
    });
  }

  function saveState(message='已自动保存', syncTrigger=true) {
    state.ui = { view:currentView, selectedDate, cursorDate:dateKey(cursorDate) };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    setSaveStatus(message);
    if (syncTrigger && syncConfig.token) {
      syncConfig.pendingSync = true;
      saveSyncConfig();
      renderSyncUI('pending');
      scheduleAutoSync();
    }
  }
  function setSaveStatus(text) {
    $('#saveStatus').textContent = text;
    clearTimeout(saveIndicatorTimer);
    saveIndicatorTimer = setTimeout(() => $('#saveStatus').textContent = '数据已保存在本地', 1400);
  }

  function applyTheme(themeId, persist=true) {
    if (!themes.some(t => t.id === themeId)) themeId = 'sakura';
    document.body.dataset.theme = themeId;
    state.settings.theme = themeId;
    const theme = themes.find(t => t.id === themeId);
    $('#themeName').textContent = `皮肤：${theme.name}`;
    $$('.theme-card').forEach(el => el.classList.toggle('active', el.dataset.theme === themeId));
    if (persist) {
      state.meta.settingsUpdatedAt = Date.now();
      saveState('皮肤已保存');
    }
  }

  function renderAll() {
    renderHeader();
    renderViewSwitcher();
    if (currentView === 'month') renderMonth();
    if (currentView === 'week') renderWeek();
    if (currentView === 'overview') renderOverview();
    renderDetail();
    renderFooter();
  }

  function renderHeader() {
    const today = new Date();
    $('#todaySubtitle').textContent = `${today.getFullYear()}年${today.getMonth()+1}月${today.getDate()}日 · ${weekdayCN(today)}`;
    if (currentView === 'week') {
      const s = startOfWeek(cursorDate, Number(state.settings.weekStart));
      const e = addDays(s,6);
      $('#periodBtn').textContent = s.getMonth() === e.getMonth()
        ? `${s.getFullYear()}年 ${s.getMonth()+1}月 ${s.getDate()}–${e.getDate()}日`
        : `${s.getMonth()+1}月${s.getDate()}日 – ${e.getMonth()+1}月${e.getDate()}日`;
    } else {
      $('#periodBtn').textContent = monthName(cursorDate);
    }
  }

  function renderViewSwitcher() {
    $$('.rail-btn[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === currentView));
    $$('.view-panel').forEach(p => p.classList.remove('active'));
    $(`#${currentView}View`).classList.add('active');
  }

  function weekdayOrder() {
    const base = ['日','一','二','三','四','五','六'];
    const s = Number(state.settings.weekStart);
    return [...base.slice(s), ...base.slice(0,s)];
  }

  function renderMonth() {
    const order = weekdayOrder();
    $('#weekdayRow').innerHTML = order.map((w,idx) => {
      const actual = (Number(state.settings.weekStart)+idx)%7;
      return `<div class="weekday ${actual===0||actual===6?'weekend':''}">${w}</div>`;
    }).join('');

    const first = new Date(cursorDate.getFullYear(), cursorDate.getMonth(), 1, 12);
    const gridStart = startOfWeek(first, Number(state.settings.weekStart));
    const todayKey = dateKey(new Date());
    let html = '';
    for (let i=0; i<42; i++) {
      const d = addDays(gridStart,i);
      const key = dateKey(d);
      const day = getDay(key,false);
      const tasks = sortTasks(day.tasks || []);
      const outside = d.getMonth() !== cursorDate.getMonth();
      const weekend = d.getDay()===0 || d.getDay()===6;
      const shown = tasks.slice(0,3);
      html += `<div class="day-cell ${outside?'outside':''} ${weekend?'weekend':''} ${key===todayKey?'today':''} ${key===selectedDate?'selected':''}" data-date="${key}">
        <div class="day-top"><span class="day-number">${d.getDate()}</span><span class="day-count">${tasks.length ? tasks.filter(t=>!t.completed).length+' 待办' : ''}</span></div>
        <div class="day-tasks">
          ${shown.map(t => {
            const cat = getCategory(t.category);
            return `<div class="day-chip ${t.completed?'done':''} ${t.important?'important':''}" data-task-id="${t.id}" style="--chip-color:${cat.color}"><span>${escapeHTML(t.title)}</span></div>`;
          }).join('')}
          ${tasks.length>3 ? `<div class="more-chip">+${tasks.length-3} 项</div>` : ''}
        </div>
      </div>`;
    }
    $('#calendarGrid').innerHTML = html;
  }

  function renderWeek() {
    const start = startOfWeek(cursorDate, Number(state.settings.weekStart));
    const todayKey = dateKey(new Date());
    let html='';
    for (let i=0;i<7;i++) {
      const d=addDays(start,i), key=dateKey(d), day=getDay(key,false), tasks=sortTasks(day.tasks||[]);
      html += `<div class="week-day ${key===selectedDate?'selected':''} ${key===todayKey?'today':''}" data-date="${key}">
        <div class="week-day-head" data-date="${key}"><div class="week-day-name">${weekdayCN(d)}</div><div class="week-day-num">${d.getDate()}</div><div class="week-day-name">${d.getMonth()+1}月</div></div>
        ${tasks.length ? tasks.map(t=>{
          const cat=getCategory(t.category);
          return `<div class="week-task ${t.important?'important':''} ${t.completed?'done':''}" data-date="${key}" data-task-id="${t.id}" style="--task-color:${cat.color}">
            <div class="week-task-title">${escapeHTML(t.title)}</div><div class="week-task-time">${t.time||'全天'} · ${escapeHTML(cat.name)}</div>
          </div>`;
        }).join('') : `<div class="week-empty">暂无安排</div>`}
      </div>`;
    }
    $('#weekGrid').innerHTML=html;
  }

  function monthEntries() {
    const y=cursorDate.getFullYear(), m=cursorDate.getMonth();
    const entries=[];
    Object.entries(state.days).forEach(([key,day])=>{
      const d=parseDateKey(key);
      if (d.getFullYear()===y && d.getMonth()===m) (day.tasks||[]).forEach(task=>entries.push({key,date:d,task}));
    });
    return entries.sort((a,b)=> a.key.localeCompare(b.key) || (a.task.time||'99:99').localeCompare(b.task.time||'99:99'));
  }

  function renderOverview() {
    const entries=monthEntries();
    const total=entries.length;
    const done=entries.filter(e=>e.task.completed).length;
    const pending=total-done;
    const important=entries.filter(e=>e.task.important && !e.task.completed).length;
    const activeDays=new Set(entries.map(e=>e.key)).size;
    const rate=total ? Math.round(done/total*100) : 0;
    const stats=[
      ['本月事项',total,`${activeDays} 个有安排的日期`],
      ['待完成',pending,pending?'仍需处理':'已经清空'],
      ['重要事项',important,important?'优先处理':'暂无重要事项'],
      ['完成率',`${rate}%`,`${done}/${total||0} 已完成`]
    ];
    $('#statGrid').innerHTML=stats.map(s=>`<div class="stat-card"><div class="stat-label">${s[0]}</div><div class="stat-value">${s[1]}</div><div class="stat-sub">${s[2]}</div></div>`).join('');
    $('#overviewTaskCount').textContent=`共 ${total} 项`;

    const groups=new Map();
    entries.forEach(e=>{ if(!groups.has(e.key))groups.set(e.key,[]); groups.get(e.key).push(e.task); });
    $('#overviewList').innerHTML = groups.size ? [...groups.entries()].map(([key,tasks])=>{
      const d=parseDateKey(key);
      return `<div class="overview-day-group"><div class="overview-date"><span>${formatMD(d)} · ${weekdayCN(d)}</span><span>${tasks.length} 项</span></div>
        ${tasks.map(t=>{ const cat=getCategory(t.category); return `<div class="overview-task-row" data-date="${key}" data-task-id="${t.id}"><span class="overview-task-dot" style="--task-color:${t.important?'var(--danger)':cat.color}"></span><span class="overview-task-title">${t.completed?'✓ ':''}${escapeHTML(t.title)}</span><span class="overview-task-time">${t.time||'全天'}</span></div>`; }).join('')}
      </div>`;
    }).join('') : emptyOverview('这个月还没有安排事项。');

    const counts={};
    state.categories.forEach(c=>counts[c.id]=0);
    entries.forEach(e=>counts[e.task.category]=(counts[e.task.category]||0)+1);
    const max=Math.max(1,...Object.values(counts));
    $('#categoryBreakdown').innerHTML=state.categories.map(c=>`<div class="cat-bar-row"><div class="cat-name">${escapeHTML(c.name)}</div><div class="cat-track"><div class="cat-fill" style="width:${Math.round((counts[c.id]||0)/max*100)}%;--cat-color:${c.color}"></div></div><div class="cat-count">${counts[c.id]||0}</div></div>`).join('');
  }
  function emptyOverview(text){ return `<div class="empty-state"><div><div class="empty-icon">≡</div><strong>暂无内容</strong><span>${text}</span></div></div>`; }

  function renderDetail() {
    const d=parseDateKey(selectedDate), day=getDay(selectedDate,true), tasks=sortTasks(day.tasks);
    $('#selectedDateTitle').textContent=`${formatMD(d)} ${weekdayCN(d)}`;
    $('#selectedDateMeta').textContent=`${d.getFullYear()}年 · ${tasks.length} 项安排`;
    if (document.activeElement !== $('#dayNote')) $('#dayNote').value=day.note||'';
    $('#noteCounter').textContent=`${(day.note||'').length}/300`;

    const filtered=tasks.filter(t=>taskFilter==='all'||(taskFilter==='pending'?!t.completed:t.completed));
    $('#taskList').innerHTML=filtered.length ? filtered.map(t=>taskItemHTML(t)).join('') : `<div class="empty-state"><div><div class="empty-icon">✓</div><strong>${tasks.length?'这个筛选下没有事项':'今天还没有安排'}</strong><span>${tasks.length?'切换筛选查看其他任务。':'点击“新增事项”开始安排。'}</span></div></div>`;

    const done=tasks.filter(t=>t.completed).length, pct=tasks.length?Math.round(done/tasks.length*100):0;
    $('#dayProgressText').textContent=tasks.length?`完成 ${done}/${tasks.length} · ${pct}%`:'今天暂无待办';
    $('#dayProgressBar').style.width=`${pct}%`;
  }

  function taskItemHTML(t) {
    const cat=getCategory(t.category);
    const reminder=t.reminder!=='none' && t.time ? reminderLabel(t.reminder) : '';
    return `<div class="task-item ${t.completed?'completed':''}" data-task-id="${t.id}">
      <button class="task-check" data-check="${t.id}" title="${t.completed?'标记未完成':'标记完成'}">${t.completed?'✓':''}</button>
      <div class="task-main">
        <div class="task-title-row">${t.important?'<span class="priority-dot" title="重要"></span>':''}<span class="task-title">${escapeHTML(t.title)}</span></div>
        <div class="task-meta"><span class="category-pill" style="--cat-color:${cat.color}">${escapeHTML(cat.name)}</span>${reminder?`<span>提醒：${reminder}</span>`:''}</div>
      </div>
      <div class="task-time">${t.time||'全天'}</div>
    </div>`;
  }
  function reminderLabel(v) {
    const map={'0':'到点','10':'提前10分钟','30':'提前30分钟','60':'提前1小时','1440':'提前1天'};
    return map[String(v)] || '已设置';
  }

  function renderFooter() {
    const entries=monthEntries();
    const pending=entries.filter(e=>!e.task.completed).length;
    $('#monthSummary').textContent=`${cursorDate.getMonth()+1}月：${entries.length} 项 · ${pending} 项待完成`;
  }

  function selectDate(key, navigate=true) {
    selectedDate=key;
    const d=parseDateKey(key);
    if(navigate && (d.getFullYear()!==cursorDate.getFullYear() || d.getMonth()!==cursorDate.getMonth())) cursorDate=new Date(d);
    renderAll();
    saveState('已切换日期', false);
  }

  function openTaskModal(task=null, date=selectedDate) {
    editContext = task ? { date, taskId:task.id } : null;
    $('#taskModalEyebrow').textContent=task?'编辑事项':'新增事项';
    $('#taskModalTitle').textContent=task?'修改日程':'安排新日程';
    $('#taskId').value=task?.id||'';
    $('#taskTitle').value=task?.title||'';
    $('#taskDate').value=date;
    $('#taskTime').value=task?.time||'';
    const catId = task?.category && state.categories.some(c => c.id === task.category) ? task.category : state.categories[0].id;
    $('#taskCategory').value=catId;
    $('#taskReminder').value=task?.reminder||'none';
    $('#taskImportant').checked=!!task?.important;
    $('#deleteTaskBtn').classList.toggle('hidden',!task);
    showModal('task');
    setTimeout(()=>$('#taskTitle').focus(),50);
  }

  function showModal(name) { $(`#${name}ModalBackdrop`).classList.remove('hidden'); }
  function closeModal(name) { $(`#${name}ModalBackdrop`).classList.add('hidden'); }

  function findTask(date, taskId) { return getDay(date,true).tasks.find(t=>t.id===taskId); }
  function removeTask(date, taskId) {
    const day=getDay(date,true);
    day.tasks=day.tasks.filter(t=>t.id!==taskId);
    state.meta.deletedTasks[taskId] = Date.now();
    saveState('事项已删除'); renderAll();
  }

  function renderThemePicker() {
    $('#themeGrid').innerHTML=themes.map(t=>`<button class="theme-card ${state.settings.theme===t.id?'active':''}" data-theme="${t.id}" style="--preview:${t.preview}"><div class="theme-card-label"><strong>${t.name}</strong><span>${t.desc}</span></div></button>`).join('');
  }

  function renderCategoryOptions() {
    $('#taskCategory').innerHTML=state.categories.map(c=>`<option value="${c.id}">${escapeHTML(c.name)}</option>`).join('');
  }

  function navigatePeriod(dir) {
    if (currentView==='week') cursorDate=addDays(cursorDate,dir*7);
    else cursorDate=new Date(cursorDate.getFullYear(),cursorDate.getMonth()+dir,1,12);
    renderAll(); saveState('已切换视图', false);
  }

  function jumpToday() {
    const t=new Date(); cursorDate=new Date(t); selectedDate=dateKey(t); renderAll(); saveState('已回到今天', false);
  }

  function switchView(view) {
    if (!['month','week','overview'].includes(view)) return;
    currentView=view; renderAll(); saveState('已切换视图', false);
  }

  function toast(title,text,kind='normal',timeout=4200) {
    const el=document.createElement('div'); el.className='toast';
    const color=kind==='danger'?'var(--danger)':kind==='success'?'var(--success)':'var(--accent)';
    el.innerHTML=`<div class="toast-mark" style="background:${color}"></div><div><div class="toast-title">${escapeHTML(title)}</div><div class="toast-text">${escapeHTML(text)}</div></div><button class="toast-close">×</button>`;
    $('.toast-stack').appendChild(el);
    const close=()=>{el.style.opacity='0';el.style.transform='translateY(7px)';setTimeout(()=>el.remove(),180)};
    el.querySelector('.toast-close').onclick=close;
    if(timeout) setTimeout(close,timeout);
  }

  function doSearch(q) {
    const box=$('#searchResults');
    q=q.trim().toLowerCase();
    if(!q){box.classList.add('hidden');box.innerHTML='';return;}
    const hits=[];
    Object.entries(state.days).forEach(([key,day])=>{
      (day.tasks||[]).forEach(t=>{ if(t.title.toLowerCase().includes(q)) hits.push({key,task:t}); });
      if((day.note||'').toLowerCase().includes(q)) hits.push({key,note:day.note});
    });
    hits.sort((a,b)=>a.key.localeCompare(b.key));
    box.classList.remove('hidden');
    box.innerHTML=hits.length ? hits.slice(0,30).map(h=>{
      const d=parseDateKey(h.key);
      const title=h.task?h.task.title:'当天备注';
      const meta=h.task?`${h.task.time||'全天'} · ${getCategory(h.task.category).name}`:h.note.slice(0,45);
      return `<div class="search-hit" data-date="${h.key}" ${h.task?`data-task-id="${h.task.id}"`:''}><div class="search-hit-date">${d.getMonth()+1}/${d.getDate()}</div><div class="search-hit-main"><div class="search-hit-title">${escapeHTML(title)}</div><div class="search-hit-meta">${escapeHTML(meta)}</div></div></div>`;
    }).join('') : `<div class="empty-state" style="min-height:120px"><div><strong>没有找到结果</strong><span>换个关键词试试。</span></div></div>`;
  }

  function exportBackup(silent=false) {
    const data=JSON.stringify(state,null,2);
    const blob=new Blob([data],{type:'application/json;charset=utf-8'});
    const a=document.createElement('a');
    const now=new Date(); a.download=`${BACKUP_PREFIX}_${dateKey(now)}_${pad(now.getHours())}${pad(now.getMinutes())}.json`;
    a.href=URL.createObjectURL(blob); document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(a.href);
    if(!silent) toast('备份已导出','JSON 文件已经保存到你的下载目录。','success');
  }

  function importBackup(file) {
    const reader=new FileReader();
    reader.onload=()=>{
      try {
        const parsed=JSON.parse(reader.result);
        if(!parsed || typeof parsed!=='object' || !parsed.days) throw new Error('格式不正确');
        exportBackup(true);
        const normalized=normalizeState(parsed,loadState());
        Object.keys(state).forEach(k=>delete state[k]); Object.assign(state,normalized);
        selectedDate=state.ui.selectedDate||dateKey(new Date()); cursorDate=parseDateKey(state.ui.cursorDate||selectedDate); currentView=state.ui.view||'month';
        applyTheme(state.settings.theme,false); renderCategoryOptions(); renderThemePicker(); renderSettings(); renderAll(); saveState('备份已恢复'); closeModal('settings');
        toast('恢复成功','日程数据已经从备份文件恢复。','success');
      } catch(e) { toast('无法导入','这个文件不是有效的“我的日程 Pro”备份。','danger',6000); }
    };
    reader.readAsText(file,'utf-8');
  }

  function renderSettings() {
    $('#notificationToggle').checked=!!state.settings.notifications;
    $('#weekStartSelect').value=String(state.settings.weekStart);
    renderCategoryManager();
    renderSyncSettings();
  }

  function renderCategoryManager() {
    const list = $('#categoryManagerList');
    if (!list) return;
    const onlyOne = state.categories.length <= 1;
    list.innerHTML = state.categories.map(c => `
      <div class="cat-mgr-row" data-cat-id="${escapeHTML(c.id)}">
        <input type="color" class="cat-color-input" data-cat-color="${escapeHTML(c.id)}" value="${escapeHTML(c.color)}" title="修改颜色" />
        <input type="text" class="cat-name-input" data-cat-name="${escapeHTML(c.id)}" value="${escapeHTML(c.name)}" maxlength="12" aria-label="分类名称" />
        <button type="button" class="cat-del-btn" data-cat-del="${escapeHTML(c.id)}" title="${onlyOne ? '至少保留一个分类' : '删除分类'}" ${onlyOne ? 'disabled' : ''}>×</button>
      </div>
    `).join('');
  }

  function updateCategory(id, patch) {
    const cat = state.categories.find(c => c.id === id);
    if (!cat) return;
    if (typeof patch.name === 'string') {
      const nextName = patch.name.trim().slice(0, 12);
      if (!nextName) return false;
      if (state.categories.some(c => c.id !== id && c.name === nextName)) {
        toast('分类名已存在', `“${nextName}”已经在列表里了。`, 'danger', 3200);
        return false;
      }
      cat.name = nextName;
    }
    if (typeof patch.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(patch.color)) {
      cat.color = patch.color;
    }
    state.meta.categoriesUpdatedAt = Date.now();
    saveState('分类已更新');
    renderCategoryOptions();
    renderAll();
    return true;
  }

  function addCategory() {
    const nameInput = $('#newCatName');
    const colorInput = $('#newCatColor');
    const name = nameInput.value.trim().slice(0, 12);
    if (!name) {
      nameInput.focus();
      toast('请输入分类名称', '例如：长远规划、出行、财务等。', 'normal', 2600);
      return;
    }
    if (state.categories.some(c => c.name === name)) {
      nameInput.focus();
      toast('分类名已存在', `“${name}”已经在列表里了。`, 'danger', 3200);
      return;
    }
    const color = colorInput.value || COLOR_PRESETS[state.categories.length % COLOR_PRESETS.length];
    const id = 'cat_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 5);
    state.categories.push({ id, name, color });
    nameInput.value = '';
    const nextColor = COLOR_PRESETS[(COLOR_PRESETS.indexOf(color) + 1) % COLOR_PRESETS.length] || COLOR_PRESETS[state.categories.length % COLOR_PRESETS.length];
    colorInput.value = nextColor;
    state.meta.categoriesUpdatedAt = Date.now();
    saveState('已新增分类');
    renderCategoryOptions();
    renderCategoryManager();
    renderAll();
    toast('已新增分类', `“${name}”已添加到分类列表。`, 'success', 2400);
  }

  function deleteCategory(id) {
    if (state.categories.length <= 1) {
      toast('无法删除', '至少保留一个分类。', 'danger', 2600);
      return;
    }
    const cat = state.categories.find(c => c.id === id);
    if (!cat) return;
    let taskCount = 0;
    Object.values(state.days).forEach(d => {
      (d.tasks || []).forEach(t => { if (t.category === id) taskCount += 1; });
    });
    const fallbackCat = state.categories.find(c => c.id === 'other' && c.id !== id) || state.categories.find(c => c.id !== id);
    const msg = taskCount > 0
      ? `确定删除分类“${cat.name}”吗？该分类下有 ${taskCount} 项日程，删除后将归入“${fallbackCat.name}”。`
      : `确定删除分类“${cat.name}”吗？`;
    if (!confirm(msg)) return;
    if (taskCount > 0) {
      Object.values(state.days).forEach(d => {
        (d.tasks || []).forEach(t => { if (t.category === id) t.category = fallbackCat.id; });
      });
    }
    state.categories = state.categories.filter(c => c.id !== id);
    state.meta.categoriesUpdatedAt = Date.now();
    saveState('分类已删除');
    renderCategoryOptions();
    renderCategoryManager();
    renderAll();
    toast('分类已删除', taskCount > 0 ? `已将 ${taskCount} 项日程归入“${fallbackCat.name}”。` : `已移除“${cat.name}”。`, 'normal', 2600);
  }

  function resetDefaultCategories() {
    if (!confirm('确定恢复为默认 7 个分类吗？非默认分类下的事项将归入“其他”。')) return;
    const validIds = new Set(defaultCategories.map(c => c.id));
    state.categories = structuredCloneSafe(defaultCategories);
    state.categorySchemaVersion = CATEGORY_SCHEMA_VERSION;
    Object.values(state.days).forEach(d => {
      (d.tasks || []).forEach(t => { if (!validIds.has(t.category)) t.category = 'other'; });
    });
    state.meta.categoriesUpdatedAt = Date.now();
    saveState('已恢复默认分类');
    renderCategoryOptions();
    renderCategoryManager();
    renderAll();
    toast('已恢复默认分类', '已切换为 7 个推荐分类。', 'success', 2600);
  }

  async function toggleNotifications(enabled) {
    state.meta.settingsUpdatedAt = Date.now();
    if(!enabled){ state.settings.notifications=false; saveState('提醒已关闭'); return; }
    if(!('Notification' in window)) {
      state.settings.notifications=true; saveState('已开启应用内提醒');
      toast('系统通知不可用','仍会在 APP 内弹出提醒。'); return;
    }
    try {
      const permission=await Notification.requestPermission();
      state.settings.notifications=true; saveState(permission==='granted'?'桌面提醒已开启':'已开启应用内提醒');
      toast(permission==='granted'?'桌面提醒已开启':'浏览器未允许系统通知', permission==='granted'?'到期事项会显示桌面通知。':'仍会在 APP 内弹出提醒。', permission==='granted'?'success':'normal',6000);
    } catch(e) { state.settings.notifications=true; saveState('已开启应用内提醒'); }
  }

  function checkReminders() {
    if(!state.settings.notifications) return;
    const now=new Date();
    Object.entries(state.days).forEach(([key,day])=>{
      (day.tasks||[]).forEach(t=>{
        if(t.completed || !t.time || t.reminder==='none') return;
        const [hh,mm]=t.time.split(':').map(Number);
        const due=parseDateKey(key); due.setHours(hh,mm,0,0);
        const remindAt=new Date(due.getTime()-Number(t.reminder)*60000);
        const delta=now-remindAt;
        const reminderId=`${key}|${t.id}|${t.reminder}`;
        if(delta>=0 && delta<65000 && !remindedThisSession.has(reminderId)) {
          remindedThisSession.add(reminderId);
          const msg=`${formatMD(due)} ${t.time} · ${getCategory(t.category).name}`;
          toast(t.important?'重要事项提醒': '日程提醒',`${t.title} · ${msg}`,t.important?'danger':'normal',9000);
          if('Notification' in window && Notification.permission==='granted') {
            try { new Notification(t.important?'重要事项提醒':'我的日程提醒',{body:`${t.title}\n${msg}`,tag:reminderId,renotify:false}); } catch(e){}
          }
        }
      });
    });
  }

  function bindEvents() {
    $('#prevBtn').addEventListener('click',()=>navigatePeriod(-1));
    $('#nextBtn').addEventListener('click',()=>navigatePeriod(1));
    $('#todayBtn').addEventListener('click',jumpToday);
    $('#periodBtn').addEventListener('click',()=>{ if(currentView!=='week'){cursorDate=parseDateKey(selectedDate); renderAll(); saveState('已定位当月', false);} });
    $$('.rail-btn[data-view]').forEach(btn=>btn.addEventListener('click',()=>switchView(btn.dataset.view)));
    $('#quickAddBtn').addEventListener('click',()=>openTaskModal());
    $('#addTaskBtn').addEventListener('click',()=>openTaskModal());

    $('#calendarGrid').addEventListener('click',e=>{
      const taskChip=e.target.closest('.day-chip[data-task-id]');
      const cell=e.target.closest('.day-cell[data-date]');
      if(!cell)return;
      const key=cell.dataset.date; selectedDate=key;
      if(taskChip){ const t=findTask(key,taskChip.dataset.taskId); if(t) openTaskModal(t,key); renderAll(); return; }
      selectDate(key,true);
    });
    $('#calendarGrid').addEventListener('dblclick',e=>{ const cell=e.target.closest('.day-cell[data-date]'); if(cell){selectDate(cell.dataset.date,true);openTaskModal(null,cell.dataset.date);} });

    $('#weekGrid').addEventListener('click',e=>{
      const wt=e.target.closest('.week-task[data-task-id]');
      if(wt){ const t=findTask(wt.dataset.date,wt.dataset.taskId); selectedDate=wt.dataset.date; renderAll(); if(t)openTaskModal(t,wt.dataset.date); return; }
      const hd=e.target.closest('[data-date]'); if(hd)selectDate(hd.dataset.date,false);
    });
    $('#overviewList').addEventListener('click',e=>{
      const row=e.target.closest('.overview-task-row'); if(!row)return;
      selectedDate=row.dataset.date; const t=findTask(row.dataset.date,row.dataset.taskId); renderAll(); if(t)openTaskModal(t,row.dataset.date);
    });

    $('#taskList').addEventListener('click',e=>{
      const check=e.target.closest('[data-check]');
      if(check){ e.stopPropagation(); const t=findTask(selectedDate,check.dataset.check); if(t){t.completed=!t.completed;t.updatedAt=Date.now();saveState(t.completed?'已标记完成':'已恢复为未完成');renderAll();}return; }
      const item=e.target.closest('.task-item[data-task-id]'); if(item){const t=findTask(selectedDate,item.dataset.taskId);if(t)openTaskModal(t,selectedDate);}
    });

    $('#taskFilterTabs').addEventListener('click',e=>{ const b=e.target.closest('.filter-tab'); if(!b)return; taskFilter=b.dataset.filter; $$('.filter-tab').forEach(x=>x.classList.toggle('active',x===b)); renderDetail(); });

    $('#dayNote').addEventListener('input',e=>{
      const v=e.target.value; const d=getDay(selectedDate,true); d.note=v; d.noteUpdatedAt=Date.now(); $('#noteCounter').textContent=`${v.length}/300`;
      clearTimeout(noteSaveTimer); noteSaveTimer=setTimeout(()=>{saveState('备注已保存');renderFooter();},450);
    });

    $('#taskForm').addEventListener('submit',e=>{
      e.preventDefault();
      const title=$('#taskTitle').value.trim(); if(!title)return;
      const newDate=$('#taskDate').value;
      const data={ title, time:$('#taskTime').value, category:$('#taskCategory').value, reminder:$('#taskReminder').value, important:$('#taskImportant').checked };
      if(editContext){
        const oldDay=getDay(editContext.date,true); const idx=oldDay.tasks.findIndex(t=>t.id===editContext.taskId); if(idx<0)return;
        const existing=oldDay.tasks[idx];
        if(newDate!==editContext.date){ oldDay.tasks.splice(idx,1); Object.assign(existing,data,{updatedAt:Date.now()}); getDay(newDate,true).tasks.push(existing); }
        else Object.assign(existing,data,{updatedAt:Date.now()});
      } else {
        getDay(newDate,true).tasks.push(normalizeTask({id:uid(),...data,completed:false,createdAt:Date.now(),updatedAt:Date.now()}));
      }
      selectedDate=newDate; cursorDate=parseDateKey(newDate); saveState('事项已保存'); closeModal('task'); renderAll(); toast('已保存',title,'success',2500);
    });

    $('#deleteTaskBtn').addEventListener('click',()=>{ if(!editContext)return; const t=findTask(editContext.date,editContext.taskId); if(!t)return; if(confirm(`确定删除“${t.title}”吗？`)){removeTask(editContext.date,editContext.taskId);closeModal('task');} });

    $$('[data-close]').forEach(b=>b.addEventListener('click',()=>closeModal(b.dataset.close)));
    $$('.modal-backdrop').forEach(b=>b.addEventListener('mousedown',e=>{ if(e.target===b) b.classList.add('hidden'); }));
    document.addEventListener('keydown',e=>{ if(e.key==='Escape') $$('.modal-backdrop:not(.hidden)').forEach(m=>m.classList.add('hidden')); if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){e.preventDefault();saveState('已手动保存');toast('已保存','当前日程已经写入本地。','success',2200);} });

    $('#themeBtn').addEventListener('click',()=>{renderThemePicker();showModal('theme');});
    $('#themeGrid').addEventListener('click',e=>{const c=e.target.closest('.theme-card');if(c){applyTheme(c.dataset.theme,true);renderThemePicker();renderAll();}});
    $('#settingsBtn').addEventListener('click',()=>{renderSettings();showModal('settings');});
    $('#notificationToggle').addEventListener('change',e=>toggleNotifications(e.target.checked));
    $('#weekStartSelect').addEventListener('change',e=>{state.settings.weekStart=Number(e.target.value);state.meta.settingsUpdatedAt=Date.now();saveState('周起始日已保存');renderAll();});
    $('#syncBtn').addEventListener('click',()=>{
      if(!syncConfig.token){ renderSettings(); showModal('settings'); return; }
      syncNow({ silent:false });
    });
    $('#saveAndSyncBtn').addEventListener('click',saveSyncSettingsAndSync);
    $('#copySetupCodeBtn').addEventListener('click',copySetupCode);
    $('#importSetupCodeBtn').addEventListener('click',()=>importSetupCode());
    $('#importConfigFromLockBtn').addEventListener('click',()=>importSetupCode(true));
    $('#clearSyncConfigBtn').addEventListener('click',clearSyncConfig);
    $('#lockNowBtn').addEventListener('click',lockNow);
    $('#lockForm').addEventListener('submit',handleUnlockSubmit);
    $('#categoryManagerList').addEventListener('input',e=>{
      const colorEl = e.target.closest('[data-cat-color]');
      if(colorEl) updateCategory(colorEl.dataset.catColor, { color: colorEl.value });
    });
    $('#categoryManagerList').addEventListener('change',e=>{
      const nameEl = e.target.closest('[data-cat-name]');
      if(nameEl){
        const id = nameEl.dataset.catName;
        const ok = updateCategory(id, { name: nameEl.value });
        if(!ok){
          const cat = state.categories.find(c=>c.id===id);
          if(cat) nameEl.value = cat.name;
        }
      }
    });
    $('#categoryManagerList').addEventListener('click',e=>{
      const delBtn = e.target.closest('[data-cat-del]');
      if(delBtn) deleteCategory(delBtn.dataset.catDel);
    });
    $('#addCategoryBtn').addEventListener('click',addCategory);
    $('#newCatName').addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); addCategory(); } });
    $('#resetCategoriesBtn').addEventListener('click',resetDefaultCategories);
    $('#exportBtn').addEventListener('click',()=>exportBackup(false));
    $('#importBtn').addEventListener('click',()=>$('#importFile').click());
    $('#importFile').addEventListener('change',e=>{const f=e.target.files?.[0];if(f)importBackup(f);e.target.value='';});

    $('#searchInput').addEventListener('input',e=>doSearch(e.target.value));
    $('#searchInput').addEventListener('keydown',e=>{ if(e.key==='Escape'){e.target.value='';doSearch('');e.target.blur();} });
    $('#searchResults').addEventListener('click',e=>{
      const h=e.target.closest('.search-hit'); if(!h)return;
      selectedDate=h.dataset.date; cursorDate=parseDateKey(h.dataset.date); currentView='month'; $('#searchResults').classList.add('hidden'); $('#searchInput').value=''; renderAll();
      if(h.dataset.taskId){const t=findTask(h.dataset.date,h.dataset.taskId);if(t)openTaskModal(t,h.dataset.date);}
    });
    document.addEventListener('click',e=>{ if(!e.target.closest('.search-wrap')) $('#searchResults').classList.add('hidden'); });
  }

  function bytesToB64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin);
  }
  function b64ToBytes(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function utf8ToBase64(str) { return bytesToB64(new TextEncoder().encode(str)); }
  function base64ToUtf8(b64) { return new TextDecoder().decode(b64ToBytes(b64)); }

  function requireSubtleCrypto() {
    if (!globalThis.crypto || !globalThis.crypto.subtle) {
      throw new Error('当前环境不支持 Web Crypto 加密，请通过 HTTPS 或 Chrome 打开');
    }
    return globalThis.crypto;
  }

  async function sha256Hex(str) {
    const c = requireSubtleCrypto();
    const buf = await c.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  async function deriveAesKey(passphrase, saltBytes, iterations = 120000) {
    const c = requireSubtleCrypto();
    const keyMat = await c.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
    return c.subtle.deriveKey(
      { name:'PBKDF2', salt:saltBytes, iterations, hash:'SHA-256' },
      keyMat,
      { name:'AES-GCM', length:256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptPayload(plainObj, passphrase) {
    const c = requireSubtleCrypto();
    const salt = c.getRandomValues(new Uint8Array(16));
    const iv = c.getRandomValues(new Uint8Array(12));
    const iterations = 120000;
    const key = await deriveAesKey(passphrase, salt, iterations);
    const plainBytes = new TextEncoder().encode(JSON.stringify(plainObj));
    const cipherBuf = await c.subtle.encrypt({ name:'AES-GCM', iv }, key, plainBytes);
    return {
      format: 'suPlannerPro-encrypted-v1',
      kdf: 'PBKDF2-SHA256',
      iterations,
      salt: bytesToB64(salt),
      iv: bytesToB64(iv),
      ciphertext: bytesToB64(new Uint8Array(cipherBuf)),
      updatedAt: Date.now()
    };
  }

  async function decryptPayload(envelope, passphrase) {
    if (!envelope || envelope.format !== 'suPlannerPro-encrypted-v1') {
      throw new Error('云端数据格式无效');
    }
    if (!passphrase) {
      throw new Error('云端数据已加密，请先填写访问口令/加密密码');
    }
    const c = requireSubtleCrypto();
    const salt = b64ToBytes(envelope.salt);
    const iv = b64ToBytes(envelope.iv);
    const cipherBytes = b64ToBytes(envelope.ciphertext);
    const key = await deriveAesKey(passphrase, salt, envelope.iterations || 120000);
    try {
      const plainBuf = await c.subtle.decrypt({ name:'AES-GCM', iv }, key, cipherBytes);
      return JSON.parse(new TextDecoder().decode(plainBuf));
    } catch (err) {
      throw new Error('解密失败：访问口令/加密密码不正确');
    }
  }

  function mergeStates(localState, remoteState) {
    const localNorm = normalizeState(structuredCloneSafe(localState), loadState());
    const remoteNorm = normalizeState(structuredCloneSafe(remoteState), loadState());
    const cutoff = Date.now() - 90 * 86400000;
    const mergedDeleted = {};
    [localNorm.meta?.deletedTasks || {}, remoteNorm.meta?.deletedTasks || {}].forEach(map => {
      Object.entries(map).forEach(([id, ts]) => {
        const n = Number(ts) || 0;
        if (n >= cutoff && n > (mergedDeleted[id] || 0)) mergedDeleted[id] = n;
      });
    });

    const taskMap = new Map();
    const collectTasks = (st, preferRemote) => {
      Object.entries(st.days || {}).forEach(([date, day]) => {
        (day.tasks || []).forEach(t => {
          const prev = taskMap.get(t.id);
          const ts = Number(t.updatedAt) || 0;
          if (!prev) {
            taskMap.set(t.id, { date, task: structuredCloneSafe(t) });
          } else {
            const prevTs = Number(prev.task.updatedAt) || 0;
            if (preferRemote ? ts > prevTs : ts >= prevTs) {
              taskMap.set(t.id, { date, task: structuredCloneSafe(t) });
            }
          }
        });
      });
    };
    collectTasks(localNorm, false);
    collectTasks(remoteNorm, true);

    const allDates = new Set([
      ...Object.keys(localNorm.days || {}),
      ...Object.keys(remoteNorm.days || {})
    ]);
    const tasksByDate = {};
    taskMap.forEach(({ date, task }, id) => {
      const delTs = mergedDeleted[id] || 0;
      const updTs = Number(task.updatedAt) || 0;
      if (delTs >= updTs && delTs > 0) return;
      allDates.add(date);
      if (!tasksByDate[date]) tasksByDate[date] = [];
      tasksByDate[date].push(task);
    });

    const mergedDays = {};
    allDates.forEach(date => {
      const ld = localNorm.days[date] || { note:'', noteUpdatedAt:0 };
      const rd = remoteNorm.days[date] || { note:'', noteUpdatedAt:0 };
      const lAt = Number(ld.noteUpdatedAt) || 0;
      const rAt = Number(rd.noteUpdatedAt) || 0;
      let note = ld.note || '';
      let noteUpdatedAt = lAt;
      if (rAt > lAt || (rAt === lAt && !note && rd.note)) {
        note = rd.note || '';
        noteUpdatedAt = rAt;
      }
      const tasks = tasksByDate[date] || [];
      if (note || noteUpdatedAt || tasks.length) {
        mergedDays[date] = { note, noteUpdatedAt, tasks };
      }
    });

    const lCatAt = Number(localNorm.meta?.categoriesUpdatedAt) || 0;
    const rCatAt = Number(remoteNorm.meta?.categoriesUpdatedAt) || 0;
    const useRemoteCats = rCatAt > lCatAt;

    const lSetAt = Number(localNorm.meta?.settingsUpdatedAt) || 0;
    const rSetAt = Number(remoteNorm.meta?.settingsUpdatedAt) || 0;
    const useRemoteSet = rSetAt > lSetAt;

    return {
      version: 3,
      categorySchemaVersion: Math.max(localNorm.categorySchemaVersion || 2, remoteNorm.categorySchemaVersion || 2),
      settings: structuredCloneSafe(useRemoteSet ? remoteNorm.settings : localNorm.settings),
      categories: structuredCloneSafe(useRemoteCats ? remoteNorm.categories : localNorm.categories),
      days: mergedDays,
      meta: {
        categoriesUpdatedAt: Math.max(lCatAt, rCatAt),
        settingsUpdatedAt: Math.max(lSetAt, rSetAt),
        deletedTasks: mergedDeleted
      },
      ui: structuredCloneSafe(localNorm.ui)
    };
  }

  function formatSyncTime(ts) {
    if (!ts) return '尚未同步';
    const d = new Date(ts);
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function renderSyncUI(overrideState = null) {
    const btn = $('#syncBtn');
    const label = $('#syncLabel');
    const statusEl = $('#cloudSyncStatus');
    if (!btn || !label) return;
    btn.classList.remove('synced', 'pending', 'syncing', 'error');

    let visual = overrideState;
    if (!visual) {
      if (syncInFlight) visual = 'syncing';
      else if (!syncConfig.token) visual = 'idle';
      else if (syncConfig.lastSyncError) visual = 'error';
      else if (syncConfig.pendingSync) visual = 'pending';
      else if (syncConfig.lastSyncAt) visual = 'synced';
      else visual = 'idle';
    }

    if (statusEl) statusEl.style.color = visual === 'error' ? 'var(--danger)' : '';

    if (visual === 'syncing') {
      btn.classList.add('syncing');
      label.textContent = '同步中...';
      if (statusEl) statusEl.textContent = '正在与 GitHub 私有 Gist 加密同步...';
    } else if (visual === 'synced') {
      btn.classList.add('synced');
      label.textContent = '已同步';
      if (statusEl) statusEl.textContent = `已连接私有 Gist · 上次同步 ${formatSyncTime(syncConfig.lastSyncAt)}`;
    } else if (visual === 'pending') {
      btn.classList.add('pending');
      label.textContent = '待同步';
      if (statusEl) statusEl.textContent = `有本地更改待上传 · 上次同步 ${formatSyncTime(syncConfig.lastSyncAt)}`;
    } else if (visual === 'error') {
      btn.classList.add('error');
      label.textContent = '同步失败';
      if (statusEl) statusEl.textContent = `同步失败：${syncConfig.lastSyncError || '请检查网络或 Token 配置（本地数据已保存）'}`;
    } else {
      label.textContent = '云同步';
      if (statusEl) statusEl.textContent = '未配置云同步（当前仅本地保存）';
    }
  }

  function renderSyncSettings() {
    if ($('#syncTokenInput')) $('#syncTokenInput').value = syncConfig.token || '';
    if ($('#syncGistIdInput')) $('#syncGistIdInput').value = syncConfig.gistId || '';
    if ($('#syncPassInput')) $('#syncPassInput').value = syncConfig.passphrase || '';
    if ($('#syncApiBaseInput')) $('#syncApiBaseInput').value = syncConfig.apiBase === 'https://api.github.com' ? '' : (syncConfig.apiBase || '');
    if ($('#lockEnabledToggle')) $('#lockEnabledToggle').checked = !!syncConfig.lockEnabled;
    if ($('#lockNowBtn')) $('#lockNowBtn').classList.toggle('hidden', !(syncConfig.lockEnabled && syncConfig.passHash));
    renderSyncUI();
  }

  async function hashPassphrase(passphrase, salt) {
    const useSalt = salt || bytesToB64(requireSubtleCrypto().getRandomValues(new Uint8Array(8)));
    const hash = await sha256Hex(`${useSalt}:${passphrase}`);
    return { salt: useSalt, hash };
  }

  function isSessionUnlocked() {
    if (syncConfig.rememberUnlock && localStorage.getItem(UNLOCK_LOCAL_KEY) === '1') return true;
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(UNLOCK_SESSION_KEY) === '1') return true;
    return false;
  }

  function isAppLocked() {
    return !!(syncConfig.lockEnabled && syncConfig.passHash && !isSessionUnlocked());
  }

  function showLockScreen() {
    document.body.classList.add('locked');
    $('#lockError')?.classList.add('hidden');
    if ($('#unlockPassInput')) $('#unlockPassInput').value = '';
    if ($('#rememberUnlockCheck')) $('#rememberUnlockCheck').checked = syncConfig.rememberUnlock !== false;
    $('#lockScreen')?.classList.remove('hidden');
    setTimeout(() => $('#unlockPassInput')?.focus(), 50);
  }

  function hideLockScreen() {
    document.body.classList.remove('locked');
    $('#lockScreen')?.classList.add('hidden');
  }

  function lockNow() {
    localStorage.removeItem(UNLOCK_LOCAL_KEY);
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(UNLOCK_SESSION_KEY);
    closeModal('settings');
    showLockScreen();
  }

  async function handleUnlockSubmit(e) {
    e.preventDefault();
    const pass = $('#unlockPassInput').value;
    const errEl = $('#lockError');
    if (!pass) return;
    try {
      const { hash } = await hashPassphrase(pass, syncConfig.passSalt);
      if (hash !== syncConfig.passHash) {
        errEl.textContent = '访问口令不正确，请重试。';
        errEl.classList.remove('hidden');
        $('#unlockPassInput').select();
        return;
      }
      syncConfig.passphrase = pass;
      syncConfig.rememberUnlock = !!$('#rememberUnlockCheck').checked;
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(UNLOCK_SESSION_KEY, '1');
      if (syncConfig.rememberUnlock) localStorage.setItem(UNLOCK_LOCAL_KEY, '1');
      else localStorage.removeItem(UNLOCK_LOCAL_KEY);
      saveSyncConfig();
      hideLockScreen();
      renderSyncSettings();
      if (syncConfig.token) syncNow({ silent: true });
    } catch (err) {
      errEl.textContent = err.message || '解锁失败';
      errEl.classList.remove('hidden');
    }
  }

  function normalizeToken(raw) {
    const cleaned = String(raw || '').trim().replace(/^['"`“”‘’]+|['"`“”‘’]+$/g, '').replace(/\s+/g, '');
    if (cleaned && /[^\x21-\x7E]/.test(cleaned)) {
      throw new Error('GitHub Token 包含非法字符或中文空格，请重新复制完整的 ghp_... / github_pat_...');
    }
    return cleaned;
  }

  function normalizeGistId(raw) {
    let cleaned = String(raw || '').trim().replace(/^['"`“”‘’]+|['"`“”‘’]+$/g, '');
    if (!cleaned) return '';
    cleaned = cleaned.split('#')[0].split('?')[0].replace(/\/+$/, '');
    if (/^https?:\/\//i.test(cleaned)) {
      const parts = cleaned.split('/').filter(Boolean);
      const hexSeg = parts.find(p => /^[0-9a-f]{20,64}$/i.test(p));
      return hexSeg || parts[parts.length - 1] || '';
    }
    return cleaned.replace(/\s+/g, '');
  }

  function normalizedApiBase(rawBase) {
    return (rawBase || syncConfig.apiBase || 'https://api.github.com').trim().replace(/\/+$/, '') || 'https://api.github.com';
  }

  async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
    if (typeof AbortController === 'undefined') return fetch(url, options);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('连接云端超时（15秒），请检查网络/代理或配置国内反代地址');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function diagnoseGitHubError(res, action, base) {
    const bodyText = await res.text().catch(() => '');
    let msg = '';
    try {
      const parsed = JSON.parse(bodyText);
      if (parsed && parsed.message) msg = parsed.message;
    } catch (e) {}
    const scopes = res.headers?.get?.('x-oauth-scopes') || '';
    const hasScopesHeader = !!scopes;
    const hasGistScope = scopes.split(',').map(s => s.trim()).includes('gist');

    if (res.status === 401) {
      return 'HTTP 401：Token 无效、已过期或复制不完整，请重新生成勾选 gist 权限的 Token。';
    }
    if (res.status === 403) {
      if (hasScopesHeader && !hasGistScope) {
        return 'HTTP 403：当前 Token 缺少 gist 权限，请重新生成并勾选 gist。';
      }
      return `HTTP 403：无权限或请求被拒绝${msg ? '（' + msg + '）' : ''}。`;
    }
    if (res.status === 404) {
      if (action === 'create') {
        return 'HTTP 404：当前 Token 可能未勾选 gist 权限（Fine-grained PAT 请确认已开启 Account -> Gists 读写权限）。';
      }
      if (hasScopesHeader && !hasGistScope) {
        return 'HTTP 404：当前 Token 未勾选 gist 权限，请重新生成并勾选 gist。';
      }
      return 'HTTP 404：找不到该 Gist 或无权访问（常见原因：1. Token 未勾选 gist；2. 浏览器登录的 GitHub 账号与该 Gist 所属账号不同——请把“私有 Gist ID”留空再点保存，即可自动为你当前账号新建一个私有 Gist）。';
    }
    return `云同步请求失败（HTTP ${res.status}）${msg ? '：' + msg : ''}`;
  }

  async function encodeRemotePayload(plainObj) {
    if (syncConfig.passphrase) return encryptPayload(plainObj, syncConfig.passphrase);
    return { format:'suPlannerPro-plain-v1', data:plainObj, updatedAt:Date.now() };
  }

  async function decodeRemotePayload(rawText) {
    const trimmed = (rawText || '').trim();
    if (!trimmed) return null;
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.initialized === true && !parsed.days && !parsed.format) return null;
    if (parsed.format === 'suPlannerPro-encrypted-v1') return decryptPayload(parsed, syncConfig.passphrase);
    if (parsed.format === 'suPlannerPro-plain-v1' && parsed.data) return parsed.data;
    if (parsed.days) return parsed;
    return null;
  }

  function scheduleAutoSync() {
    clearTimeout(syncDebounceTimer);
    if (!syncConfig.token) return;
    syncDebounceTimer = setTimeout(() => {
      syncNow({ silent: true });
    }, 2500);
  }

  async function syncNow({ silent = false } = {}) {
    if (!syncConfig.token) {
      if (!silent) { renderSettings(); showModal('settings'); }
      return;
    }
    if (syncInFlight) return;
    syncInFlight = true;
    renderSyncUI('syncing');

    const base = normalizedApiBase();
    try {
      const token = normalizeToken(syncConfig.token);
      syncConfig.token = token;
      syncConfig.gistId = normalizeGistId(syncConfig.gistId);
      if ($('#syncGistIdInput')) $('#syncGistIdInput').value = syncConfig.gistId;

      const readHeaders = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`
      };
      const writeHeaders = {
        ...readHeaders,
        'Content-Type': 'application/json'
      };

      if (!syncConfig.gistId) {
        const envelope = await encodeRemotePayload(state);
        const createRes = await fetchWithTimeout(`${base}/gists`, {
          method: 'POST',
          headers: writeHeaders,
          body: JSON.stringify({
            description: 'SuPlannerPro Encrypted Sync Data',
            public: false,
            files: { [GIST_FILENAME]: { content: JSON.stringify(envelope) } }
          })
        });
        if (!createRes.ok) {
          throw new Error(await diagnoseGitHubError(createRes, 'create', base));
        }
        const created = await createRes.json();
        syncConfig.gistId = created.id;
        if ($('#syncGistIdInput')) $('#syncGistIdInput').value = created.id;
      } else {
        const getRes = await fetchWithTimeout(`${base}/gists/${encodeURIComponent(syncConfig.gistId)}?_t=${Date.now()}`, {
          method: 'GET',
          headers: readHeaders
        });
        if (!getRes.ok) {
          throw new Error(await diagnoseGitHubError(getRes, 'get', base));
        }
        const gist = await getRes.json();
        const fileObj = gist.files && gist.files[GIST_FILENAME];
        let remoteRaw = fileObj ? fileObj.content : '';
        if (fileObj && fileObj.truncated && fileObj.raw_url) {
          const rawRes = await fetchWithTimeout(fileObj.raw_url, { headers: { Authorization: `Bearer ${token}` } });
          if (rawRes.ok) remoteRaw = await rawRes.text();
        }

        const remoteState = await decodeRemotePayload(remoteRaw);
        let nextState = state;
        if (remoteState && typeof remoteState === 'object' && remoteState.days) {
          nextState = mergeStates(state, remoteState);
          Object.keys(state).forEach(k => delete state[k]);
          Object.assign(state, nextState);
          applyTheme(state.settings.theme, false);
          renderCategoryOptions();
          renderThemePicker();
          renderCategoryManager();
          renderAll();
          saveState('云端已合并保存', false);
        }

        const envelope = await encodeRemotePayload(state);
        const patchRes = await fetchWithTimeout(`${base}/gists/${encodeURIComponent(syncConfig.gistId)}`, {
          method: 'PATCH',
          headers: writeHeaders,
          body: JSON.stringify({
            files: { [GIST_FILENAME]: { content: JSON.stringify(envelope) } }
          })
        });
        if (!patchRes.ok) {
          throw new Error(await diagnoseGitHubError(patchRes, 'patch', base));
        }
      }

      syncConfig.lastSyncAt = Date.now();
      syncConfig.lastSyncError = '';
      syncConfig.pendingSync = false;
      lastAutoPullAt = Date.now();
      saveSyncConfig();
      renderSyncUI('synced');
      if (!silent) toast('同步成功', '本地与云端私有 Gist 已双向合并完成。', 'success', 2800);
    } catch (err) {
      let friendlyMsg = err && err.message ? err.message : '请检查网络或 Token 配置（本地数据不受影响）。';
      if (err && err.name === 'TypeError' && /fetch|network/i.test(friendlyMsg)) {
        friendlyMsg = `无法连接 ${base}（网络被拦截、断网或代理未开启；本地数据已安全保存）。`;
      }
      syncConfig.pendingSync = true;
      syncConfig.lastSyncError = friendlyMsg;
      saveSyncConfig();
      renderSyncUI('error');
      if (!silent) toast('云同步失败', friendlyMsg, 'danger', 7000);
    } finally {
      syncInFlight = false;
    }
  }

  async function saveSyncSettingsAndSync() {
    try {
      const token = normalizeToken($('#syncTokenInput').value);
      const gistId = normalizeGistId($('#syncGistIdInput').value);
      const passphrase = $('#syncPassInput').value;
      const apiBase = normalizedApiBase($('#syncApiBaseInput').value);
      const lockEnabled = $('#lockEnabledToggle').checked;

      $('#syncTokenInput').value = token;
      $('#syncGistIdInput').value = gistId;

      if (lockEnabled && !passphrase) {
        toast('请先设置访问口令', '启用页面口令锁前，请先填写“访问口令 / 加密密码”。', 'danger', 3500);
        $('#syncPassInput').focus();
        return;
      }
      if (token && !passphrase) {
        toast('建议填写加密口令', '未填口令时将以明文存入私有 Gist；可随时补填加密。', 'normal', 3800);
      }

      syncConfig.token = token;
      syncConfig.gistId = gistId;
      syncConfig.passphrase = passphrase;
      syncConfig.apiBase = apiBase;
      syncConfig.lockEnabled = lockEnabled;
      syncConfig.lastSyncError = '';

      if (passphrase) {
        const { salt, hash } = await hashPassphrase(passphrase, syncConfig.passSalt || '');
        syncConfig.passSalt = salt;
        syncConfig.passHash = hash;
        if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(UNLOCK_SESSION_KEY, '1');
        if (syncConfig.rememberUnlock) localStorage.setItem(UNLOCK_LOCAL_KEY, '1');
      } else {
        syncConfig.passSalt = '';
        syncConfig.passHash = '';
      }

      saveSyncConfig();
      renderSyncSettings();
      if (token) {
        await syncNow({ silent: false });
        renderSyncSettings();
      } else {
        toast('设置已保存', '已更新本地口令锁设置（尚未填写 GitHub Token）。', 'success', 2800);
      }
    } catch (err) {
      const msg = err && err.message ? err.message : '保存配置失败';
      syncConfig.lastSyncError = msg;
      saveSyncConfig();
      renderSyncUI('error');
      toast('配置有误', msg, 'danger', 6000);
    }
  }

  async function copySetupCode() {
    const token = ($('#syncTokenInput')?.value || syncConfig.token || '').trim();
    const gistId = ($('#syncGistIdInput')?.value || syncConfig.gistId || '').trim();
    const passphrase = ($('#syncPassInput')?.value ?? syncConfig.passphrase) || '';
    const apiBase = ($('#syncApiBaseInput')?.value || syncConfig.apiBase || 'https://api.github.com').trim();
    const lockEnabled = $('#lockEnabledToggle') ? $('#lockEnabledToggle').checked : !!syncConfig.lockEnabled;

    if (!token || !gistId) {
      toast('请先完成配置并同步一次', '至少需要 Token 和 Gist ID 才能生成手机配置码。', 'danger', 3500);
      return;
    }
    const payload = { token, gistId, passphrase, apiBase, lockEnabled };
    const code = 'SUPRO_CFG:' + utf8ToBase64(JSON.stringify(payload));
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(code);
        toast('已复制手机配置码', '发到手机粘贴导入即可。导入后建议删掉聊天记录中的配置码以保安全。', 'success', 5000);
      } else {
        prompt('请复制下方配置码到手机端粘贴导入（导入后请删除临时记录）：', code);
      }
    } catch (e) {
      prompt('请复制下方配置码到手机端粘贴导入（导入后请删除临时记录）：', code);
    }
  }

  async function importSetupCode(fromLockScreen = false) {
    const raw = prompt('请粘贴从电脑端复制的“手机配置码”（以 SUPRO_CFG: 开头）：');
    if (!raw) return;
    try {
      const cleaned = raw.trim();
      const b64 = cleaned.startsWith('SUPRO_CFG:') ? cleaned.slice('SUPRO_CFG:'.length) : cleaned;
      const cfg = JSON.parse(base64ToUtf8(b64));
      if (!cfg || !cfg.token || !cfg.gistId) throw new Error('缺少 Token 或 Gist ID');

      syncConfig.token = normalizeToken(cfg.token);
      syncConfig.gistId = normalizeGistId(cfg.gistId);
      syncConfig.passphrase = String(cfg.passphrase || '');
      syncConfig.apiBase = normalizedApiBase(cfg.apiBase);
      syncConfig.lockEnabled = !!cfg.lockEnabled;
      syncConfig.lastSyncError = '';
      syncConfig.rememberUnlock = true;

      if (syncConfig.passphrase) {
        const { salt, hash } = await hashPassphrase(syncConfig.passphrase, '');
        syncConfig.passSalt = salt;
        syncConfig.passHash = hash;
        localStorage.setItem(UNLOCK_LOCAL_KEY, '1');
        if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(UNLOCK_SESSION_KEY, '1');
      }

      saveSyncConfig();
      if (fromLockScreen) hideLockScreen();
      renderSyncSettings();
      await syncNow({ silent: false });
      renderSyncSettings();
    } catch (err) {
      toast('配置码无效', err.message || '请确认复制了完整的配置码。', 'danger', 4500);
    }
  }

  function clearSyncConfig() {
    if (!confirm('确定断开云同步并清除本地保存的 Token 吗？（本地日程数据会保留）')) return;
    syncConfig = {
      token: '',
      gistId: '',
      passphrase: '',
      apiBase: 'https://api.github.com',
      lockEnabled: false,
      passHash: '',
      passSalt: '',
      rememberUnlock: true,
      lastSyncAt: 0,
      lastSyncError: '',
      pendingSync: false
    };
    localStorage.removeItem(UNLOCK_LOCAL_KEY);
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(UNLOCK_SESSION_KEY);
    saveSyncConfig();
    hideLockScreen();
    renderSyncSettings();
    toast('已断开云同步', '本地日程数据仍安全保留在当前设备。', 'normal', 2800);
  }

  function seedDemoIfEmpty() {
    // Keep first launch clean; add only one gentle welcome note on today.
    if(Object.keys(state.days).length===0) {
      const k=dateKey(new Date());
      state.days[k]={note:'',noteUpdatedAt:0,tasks:[]};
    }
  }

  function init() {
    seedDemoIfEmpty();
    renderCategoryOptions();
    renderThemePicker();
    renderSettings();
    applyTheme(state.settings.theme,false);
    bindEvents();
    renderAll();
    saveState('数据已保存在本地', false);
    if (isAppLocked()) {
      showLockScreen();
    } else if (syncConfig.token) {
      syncNow({ silent: true });
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        if (syncConfig.token && (syncConfig.pendingSync || Date.now() - lastAutoPullAt > 30000)) {
          syncNow({ silent: true });
        }
      });
    }
    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && !isAppLocked() && syncConfig.token) {
          if (syncConfig.pendingSync || Date.now() - lastAutoPullAt > 30000) {
            syncNow({ silent: true });
          }
        }
      });
    }
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof location !== 'undefined' && (location.protocol === 'https:' || location.hostname === 'localhost')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
    setInterval(checkReminders,30000);
    setTimeout(checkReminders,1500);
  }

  init();
})();
