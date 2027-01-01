/* ================================================================
   MOBILE MARKDOWN — local-first markdown reader/writer
   Storage: IndexedDB. No network, no accounts, no server.
   ================================================================ */

const DB_NAME = 'md-mobile';
const DB_VERSION = 1;
const STORE = 'docs';

const state = {
  docs: [],
  filter: '',
  currentId: null,
  mode: 'preview',
  showFrontmatter: true,
  saveTimer: null,
};

/* ---------------- element refs ---------------- */
const $ = id => document.getElementById(id);
const viewLibrary = $('viewLibrary');
const viewDoc = $('viewDoc');
const docList = $('docList');
const emptyState = $('emptyState');
const searchInput = $('searchInput');
const preview = $('preview');
const editor = $('editor');
const docTitle = $('docTitle');
const toolbar = $('toolbar');
const btnYaml = $('btnYaml');
const sheet = $('sheet');
const sheetScrim = $('sheetScrim');
const fileInput = $('fileInput');

/* ================================================================
   UTILITIES
   ================================================================ */
function escapeHtml(s){
  return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}
function escapeAttr(s){
  return escapeHtml(s).replace(/"/g,'&quot;');
}
function toast(message, type){
  const el = document.createElement('div');
  el.className = 'toast toast-' + (type || 'info');
  el.textContent = message;
  $('toasts').appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 250);
  }, 2600);
}
function relTime(ts){
  const diff = Date.now() - ts;
  const min = Math.round(diff / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return min + 'm ago';
  const hr = Math.round(min / 60);
  if (hr < 24) return hr + 'h ago';
  const day = Math.round(hr / 24);
  if (day < 7) return day + 'd ago';
  return new Date(ts).toLocaleDateString();
}
function uid(){
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}
function stripExt(name){
  return String(name).replace(/\.(md|markdown|txt)$/i, '');
}
function safeFileName(name){
  const base = stripExt(name).replace(/[\\/:*?"<>|]/g, '-').trim() || 'Untitled';
  return base + '.md';
}

/* ================================================================
   STORAGE
   ================================================================ */
let dbPromise = null;
function db(){
  if (!dbPromise){
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains(STORE)){
          const store = d.createObjectStore(STORE, { keyPath: 'id' });
          store.createIndex('updatedAt', 'updatedAt');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function dbAll(){
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}
async function dbGet(id){
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = d.transaction(STORE, 'readonly').objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}
async function dbPut(doc){
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(doc);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
async function dbDelete(id){
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* ================================================================
   MARKDOWN RENDERING
   ================================================================ */
const FRONTMATTER_RE = /^---\r?\n(?=\S)([\s\S]*?)\r?\n---\r?\n?/;
const EMPTY_FRONTMATTER_RE = /^---\r?\n---\r?\n?/;
const PURIFY_CONFIG = { ADD_ATTR: ['style','class','target'] };

function setupMarked(){
  const renderer = new marked.Renderer();
  const defaultCode = renderer.code.bind(renderer);
  renderer.code = function(code, infostring, escaped){
    const lang = (infostring || '').trim().split(/\s+/)[0].toLowerCase();
    if (lang === 'mermaid') return '<pre class="mermaid">' + escapeHtml(code) + '</pre>';
    return defaultCode(code, infostring, escaped);
  };
  marked.setOptions({ renderer, gfm: true, breaks: false });
  DOMPurify.addHook('afterSanitizeAttributes', node => {
    if (node.tagName === 'A' && node.hasAttribute('href')){
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
}

function splitFrontmatter(content){
  const m = content.match(FRONTMATTER_RE);
  if (m) return { yamlText: m[1], body: content.slice(m[0].length) };
  const empty = content.match(EMPTY_FRONTMATTER_RE);
  if (empty) return { yamlText: '', body: content.slice(empty[0].length) };
  return { yamlText: null, body: content };
}

function buildFrontmatterHtml(yamlText){
  try{
    const data = jsyaml.load(yamlText);
    if (data && typeof data === 'object' && !Array.isArray(data)){
      const rows = Object.entries(data).map(([k, v]) => {
        const val = (v === null || v === undefined) ? ''
          : (typeof v === 'object' ? JSON.stringify(v) : String(v));
        return '<tr><th>' + escapeHtml(k) + '</th><td>' + escapeHtml(val) + '</td></tr>';
      }).join('');
      return '<table class="frontmatter-table">' + rows + '</table>';
    }
    return '<pre class="frontmatter-raw">' + escapeHtml(yamlText) + '</pre>';
  }catch(err){
    return '<div class="frontmatter-error">Could not parse YAML — showing raw block</div>' +
           '<pre class="frontmatter-raw">' + escapeHtml(yamlText) + '</pre>';
  }
}

function renderPreview(content){
  try{
    const { yamlText, body } = splitFrontmatter(content);
    let html = '';
    if (yamlText !== null && state.showFrontmatter) html += buildFrontmatterHtml(yamlText);
    html += DOMPurify.sanitize(marked.parse(body), PURIFY_CONFIG);
    preview.innerHTML = html;
    const nodes = preview.querySelectorAll('.mermaid');
    if (nodes.length && typeof mermaid !== 'undefined'){
      mermaid.run({ nodes }).catch(err => console.warn('mermaid', err));
    }
  }catch(err){
    preview.innerHTML = '<div class="preview-error">Could not render: ' +
      escapeHtml(err.message) + '</div>';
  }
}

/* ================================================================
   LIBRARY
   ================================================================ */
async function loadDocs(){
  state.docs = (await dbAll()).sort((a, b) => b.updatedAt - a.updatedAt);
  renderLibrary();
}

function snippet(content){
  const { body } = splitFrontmatter(content || '');
  const flat = body
    .replace(/\\n/g, ' ')
    .replace(/[#>*_`\-\[\]()|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.slice(0, 90);
}

function renderLibrary(){
  const q = state.filter.trim().toLowerCase();
  const rows = q
    ? state.docs.filter(d =>
        d.name.toLowerCase().includes(q) || (d.content || '').toLowerCase().includes(q))
    : state.docs;

  docList.innerHTML = '';
  emptyState.hidden = rows.length > 0;
  // The empty state carries its own New button — don't stack a FAB on top of it.
  $('btnNew').hidden = rows.length === 0;
  // Nothing to search until there's at least one document.
  $('searchWrap').hidden = state.docs.length === 0;
  // The empty state already offers Import — don't duplicate it in the header.
  $('btnImport').hidden = state.docs.length === 0;

  if (!rows.length && q){
    emptyState.querySelector('.empty-title').textContent = 'No matches';
    emptyState.querySelector('.empty-sub').textContent = 'Try a different search.';
  } else if (!rows.length){
    emptyState.querySelector('.empty-title').textContent = 'No documents yet';
    emptyState.querySelector('.empty-sub').textContent =
      'Create a document, or import one from Files.';
  }

  for (const doc of rows){
    const row = document.createElement('div');
    row.className = 'doc-row';
    row.dataset.id = doc.id;
    row.innerHTML =
      '<div class="doc-row-main">' +
        '<div class="doc-row-name">' + escapeHtml(stripExt(doc.name)) + '</div>' +
        '<div class="doc-row-meta">' + escapeHtml(relTime(doc.updatedAt)) + '</div>' +
        '<div class="doc-row-snip">' + escapeHtml(snippet(doc.content)) + '</div>' +
      '</div>';
    row.addEventListener('click', () => openDoc(doc.id));
    docList.appendChild(row);
  }
}

/* ================================================================
   DOCUMENT VIEW
   ================================================================ */
async function openDoc(id){
  const doc = await dbGet(id);
  if (!doc){ toast('Document not found', 'error'); return; }
  state.currentId = id;
  docTitle.textContent = stripExt(doc.name);
  editor.value = doc.content || '';
  setMode('preview');
  renderPreview(doc.content || '');
  viewLibrary.hidden = true;
  viewDoc.hidden = false;
  $('docScroll').scrollTop = 0;
}

function closeDoc(){
  flushSave();
  state.currentId = null;
  viewDoc.hidden = true;
  viewLibrary.hidden = false;
  loadDocs();
}

function setMode(mode){
  state.mode = mode;
  const editing = mode === 'edit';
  preview.hidden = editing;
  editor.hidden = !editing;
  toolbar.hidden = !editing;
  btnYaml.hidden = !editing;
  document.querySelectorAll('.seg').forEach(b =>
    b.classList.toggle('active', b.dataset.mode === mode));
  if (editing){
    renderPreview(editor.value);
  } else {
    renderPreview(editor.value);
    preview.hidden = false;
  }
}

async function createDoc(){
  const doc = {
    id: uid(),
    name: 'Untitled.md',
    content: '',
    updatedAt: Date.now(),
  };
  await dbPut(doc);
  await loadDocs();
  await openDoc(doc.id);
  setMode('edit');
  editor.focus();
}

/* ---------------- autosave ---------------- */
function scheduleSave(){
  clearTimeout(state.saveTimer);
  state.saveTimer = setTimeout(flushSave, 450);
}

async function flushSave(){
  clearTimeout(state.saveTimer);
  state.saveTimer = null;
  if (!state.currentId) return;
  const doc = await dbGet(state.currentId);
  if (!doc) return;
  doc.content = editor.value;
  doc.updatedAt = Date.now();
  await dbPut(doc);
}

/* ================================================================
   EDITOR INSERTIONS
   ================================================================ */
function wrapSelection(before, after, placeholder){
  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  const selected = editor.value.slice(start, end) || placeholder || '';
  editor.value =
    editor.value.slice(0, start) + before + selected + after + editor.value.slice(end);
  const caret = start + before.length + selected.length;
  editor.setSelectionRange(caret, caret);
  editor.focus();
  scheduleSave();
}

function prefixLines(prefix){
  const start = editor.selectionStart;
  const lineStart = editor.value.lastIndexOf('\n', start - 1) + 1;
  editor.value = editor.value.slice(0, lineStart) + prefix + editor.value.slice(lineStart);
  const caret = start + prefix.length;
  editor.setSelectionRange(caret, caret);
  editor.focus();
  scheduleSave();
}

function insertBlock(text){
  const start = editor.selectionStart;
  const needsNl = start > 0 && editor.value[start - 1] !== '\n';
  const payload = (needsNl ? '\n' : '') + text;
  editor.value = editor.value.slice(0, start) + payload + editor.value.slice(start);
  const caret = start + payload.length;
  editor.setSelectionRange(caret, caret);
  editor.focus();
  scheduleSave();
}

const INSERTERS = {
  h1: () => prefixLines('# '),
  h2: () => prefixLines('## '),
  bold: () => wrapSelection('**', '**', 'bold text'),
  italic: () => wrapSelection('*', '*', 'italic text'),
  bullet: () => prefixLines('- '),
  number: () => prefixLines('1. '),
  check: () => prefixLines('- [ ] '),
  quote: () => prefixLines('> '),
  code: () => wrapSelection('\n```\n', '\n```\n', 'code'),
  link: () => wrapSelection('[', '](https://)', 'link text'),
  table: () => insertBlock('\n| Column | Column |\n| --- | --- |\n| Cell | Cell |\n'),
  hr: () => insertBlock('\n---\n'),
};

/* ================================================================
   IMPORT / EXPORT
   ================================================================ */
async function importFiles(fileList){
  const files = Array.from(fileList).filter(f => /\.(md|markdown|txt)$/i.test(f.name));
  if (!files.length){ toast('No .md files in that selection', 'error'); return; }
  let added = 0;
  for (const file of files){
    const content = await file.text();
    await dbPut({
      id: uid(),
      name: safeFileName(file.name),
      content,
      updatedAt: Date.now(),
    });
    added++;
  }
  await loadDocs();
  toast('Imported ' + added + ' file' + (added === 1 ? '' : 's'), 'success');
}

async function exportDoc(){
  const doc = await dbGet(state.currentId);
  if (!doc) return;
  const name = safeFileName(doc.name);
  const file = new File([doc.content], name, { type: 'text/markdown' });

  if (navigator.canShare && navigator.canShare({ files: [file] })){
    try{
      await navigator.share({ files: [file], title: name });
      return;
    }catch(err){
      if (err && err.name === 'AbortError') return;
    }
  }
  // Fallback: download to the browser's Downloads / Files
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('Saved to Downloads', 'success');
}

/* ================================================================
   SHEET
   ================================================================ */
function openSheet(){
  sheet.hidden = false;
  sheetScrim.hidden = false;
  $('sheetActions').hidden = false;
  $('sheetRename').hidden = true;
}
function closeSheet(){ sheet.hidden = true; sheetScrim.hidden = true; }

function openRename(){
  const doc = state.docs.find(d => d.id === state.currentId);
  $('sheetActions').hidden = true;
  $('sheetRename').hidden = false;
  const input = $('renameInput');
  input.value = doc ? stripExt(doc.name) : '';
  setTimeout(() => { input.focus(); input.select(); }, 60);
}

async function commitRename(){
  const trimmed = $('renameInput').value.trim();
  if (!trimmed){ closeSheet(); return; }
  const doc = await dbGet(state.currentId);
  if (!doc){ closeSheet(); return; }
  doc.name = safeFileName(trimmed);
  doc.updatedAt = Date.now();
  await dbPut(doc);
  docTitle.textContent = stripExt(doc.name);
  closeSheet();
  toast('Renamed', 'success');
}

async function deleteDoc(){
  if (!state.currentId) return;
  const doc = await dbGet(state.currentId);
  if (!doc) return;
  if (!confirm('Delete "' + stripExt(doc.name) + '"? This cannot be undone.')) return;
  await dbDelete(state.currentId);
  state.currentId = null;
  viewDoc.hidden = true;
  viewLibrary.hidden = false;
  await loadDocs();
  toast('Deleted', 'success');
}

/* ================================================================
   EVENTS
   ================================================================ */
$('btnNew').addEventListener('click', createDoc);
$('btnEmptyNew').addEventListener('click', createDoc);
$('btnEmptyImport').addEventListener('click', () => fileInput.click());
$('btnImport').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', e => {
  importFiles(e.target.files);
  e.target.value = '';
});
$('btnBack').addEventListener('click', closeDoc);

searchInput.addEventListener('input', e => {
  state.filter = e.target.value;
  renderLibrary();
});

$('modeToggle').addEventListener('click', e => {
  const btn = e.target.closest('.seg');
  if (!btn) return;
  setMode(btn.dataset.mode);
});

btnYaml.addEventListener('click', () => {
  state.showFrontmatter = !state.showFrontmatter;
  btnYaml.classList.toggle('on', state.showFrontmatter);
  renderPreview(editor.value);
});

editor.addEventListener('input', () => {
  scheduleSave();
  if (state.mode === 'edit') renderPreview(editor.value);
});
editor.addEventListener('blur', flushSave);

toolbar.addEventListener('click', e => {
  const btn = e.target.closest('.tbtn');
  if (!btn) return;
  const fn = INSERTERS[btn.dataset.insert];
  if (fn) fn();
});

$('btnMenu').addEventListener('click', openSheet);
sheetScrim.addEventListener('click', closeSheet);
sheet.addEventListener('click', async e => {
  const btn = e.target.closest('.sheet-item');
  if (!btn) return;
  if (btn.dataset.sheet === 'rename'){ openRename(); return; }
  closeSheet();
  switch (btn.dataset.sheet){
    case 'export': await exportDoc(); break;
    case 'delete': await deleteDoc(); break;
  }
});
$('renameSave').addEventListener('click', commitRename);
$('renameCancel').addEventListener('click', closeSheet);
$('renameInput').addEventListener('keydown', e => {
  if (e.key === 'Enter'){ e.preventDefault(); commitRename(); }
});

// Keep the current doc saved when the app is backgrounded.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') flushSave();
});

/* ================================================================
   INSTALL HINT — iOS never shows an install button, so say where it is
   ================================================================ */
const HINT_KEY = 'md-install-hint-dismissed';

function isStandalone(){
  return window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
}

function isIosSafari(){
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return ios && !/CriOS|FxiOS|EdgiOS/.test(ua);
}

function initInstallHint(){
  const hint = $('installHint');
  if (isStandalone() || localStorage.getItem(HINT_KEY) === '1'){
    hint.hidden = true;
    return;
  }
  // On iOS Safari this is the only way in; elsewhere it is still accurate advice.
  hint.hidden = !isIosSafari();
  $('installHintClose').addEventListener('click', () => {
    hint.hidden = true;
    localStorage.setItem(HINT_KEY, '1');
  });
}

/* ================================================================
   INIT
   ================================================================ */
async function init(){
  setupMarked();
  // Mermaid is optional — never let it block the library from loading.
  try{
    if (typeof mermaid !== 'undefined'){
      mermaid.initialize({ startOnLoad: false, theme: 'dark', securityLevel: 'strict' });
    }
  }catch(err){
    console.warn('mermaid init failed', err);
  }
  btnYaml.classList.toggle('on', state.showFrontmatter);
  initInstallHint();
  await loadDocs();

  if ('serviceWorker' in navigator){
    try{ await navigator.serviceWorker.register('sw.js'); }catch(err){ console.warn('sw', err); }
  }
}

init();
