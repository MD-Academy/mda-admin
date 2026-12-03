// Room content hub — zoom recordings, video lectures, materials, quizzes.
// Everything here is scoped to a single room (no room pickers).

const MATERIALS_BUCKET = 'materials';
const MAX_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

// Whitelisted file extensions per category. Anything not in the list
// (e.g. .exe, .zip, .js, .html, .bat) is rejected with a clear error.
const ALLOWED_EXT = {
    material: ['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp'],
    note: ['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp']
};
const ALLOWED_HINT = {
    material: 'PDF or images (PNG, JPG, WEBP, GIF) — export slides/Word to PDF or use a link — up to 50 MB',
    note: 'PDF or images (PNG, JPG, WEBP, GIF) — up to 50 MB'
};
const ACCEPT_ATTR = {
    material: '.pdf,.png,.jpg,.jpeg,.gif,.webp',
    note: '.pdf,.png,.jpg,.jpeg,.gif,.webp'
};

let ROOM_ID = null;
let currentRoom = null;
let recordings = [];   // both kinds
let materials = [];
let pickedFile = null;

// Quizzes — attach directly to the subject (room); each has its own title,
// required question count and pass threshold (configurable per quiz; these
// are the defaults for a quiz that hasn't set its own).
const DEFAULT_REQUIRED_QUESTIONS = 10;
const DEFAULT_PASS_THRESHOLD = 100;
function quizRequired(q) { return (q && q.required_question_count) || DEFAULT_REQUIRED_QUESTIONS; }
let quizzes = [];               // [{id, room_id, title, time_limit_minutes, cooldown_minutes, is_visible, required_question_count, pass_threshold}]
let quizQuestionCounts = {};    // quiz_id -> count
let currentQuiz = null;         // quiz open in the builder
let currentQuizQuestions = [];  // its questions

// ── HELPERS ──
function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}
function openModal(id) { document.getElementById(id).style.display = 'flex'; }
function closeModal(id) { document.getElementById(id).style.display = 'none'; }
function showModalAlert(el, msg, type) {
    el.className = `alert ${type}`;
    el.textContent = msg;
    el.style.display = 'block';
}
function formatDate(d) {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
function formatDuration(seconds) {
    if (!seconds) return '—';
    const m = Math.round(seconds / 60);
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    const rem = m % 60;
    return rem ? `${h}h ${rem}m` : `${h}h`;
}
function fileExt(name) {
    const parts = name.split('.');
    return parts.length > 1 ? parts.pop().toLowerCase() : 'file';
}
function sanitizeName(name) { return name.replace(/[^a-zA-Z0-9._-]/g, '_'); }

// ── VISIBILITY TOGGLE ──
const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

function visToggleHtml(fnName, id, isVisible) {
    return `<button class="vis-toggle ${isVisible ? 'visible' : 'hidden'}" onclick="${fnName}('${id}')" title="${isVisible ? 'Visible to students — click to hide' : 'Hidden from students — click to show'}">${isVisible ? EYE : EYE_OFF}${isVisible ? 'Visible' : 'Hidden'}</button>`;
}

async function _setVisible(table, id, current) {
    const { error } = await db.from(table).update({ is_visible: !current }).eq('id', id);
    if (error) { alert(`Failed to update visibility: ${error.message}`); return; }
    await loadAll();
}
function toggleRecVis(id)      { const x = recordings.find(r => r.id === id);  if (x) _setVisible('recordings', id, x.is_visible); }
function sampleToggleHtml(id, isSample, fnName) {
    return `<button class="vis-toggle ${isSample ? 'visible' : 'hidden'}" onclick="${fnName}('${id}')" title="${isSample ? 'Free preview sample — stays open for a preview-access student. Click to turn off.' : 'Not a sample — locked for a preview-access student. Click to make it a free sample.'}">${isSample ? '★ Sample' : '☆ Sample'}</button>`;
}
async function _setSample(table, list, id) {
    const x = list.find(r => r.id === id);
    if (!x) return;
    const { error } = await db.from(table).update({ is_sample: !x.is_sample }).eq('id', id);
    if (error) { alert(`Failed to update: ${error.message}`); return; }
    await loadAll();
}
async function toggleRecSample(id)      { await _setSample('recordings', recordings, id); }
async function toggleMaterialSample(id) { await _setSample('materials', materials, id); }
function toggleMaterialVis(id) { const x = materials.find(m => m.id === id);   if (x) _setVisible('materials', id, x.is_visible); }
function toggleQuizVis(id)     { const x = quizzes.find(q => q.id === id);     if (x) _setVisible('quizzes', id, x.is_visible); }

// ── INIT ──
async function initRoom(roomId, profile) {
    ROOM_ID = roomId;

    const { data, error } = await db.from('rooms').select('id, name, description').eq('id', roomId).single();
    if (error || !data) {
        renderLayout('subjects', 'Subject', '', profile);
        document.getElementById('page-content').innerHTML =
            `<div class="empty-state"><h3>Subject not found</h3><p>It may have been deleted. <a href="subjects.html">Back to all subjects</a>.</p></div>`;
        return;
    }
    currentRoom = data;

    renderLayout('subjects', escapeHtml(data.name), 'Manage this subject\'s content', profile);

    document.getElementById('page-content').innerHTML = `
        <a class="back-link" href="subjects.html">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
            All Subjects
        </a>
        <div class="tabs">
            <button class="tab active" data-tab="lecture" onclick="switchTab('lecture')">Video Lectures <span class="count-pill" id="count-lecture">0</span></button>
            <button class="tab" data-tab="materials" onclick="switchTab('materials')">Presentations <span class="count-pill" id="count-materials">0</span></button>
            <button class="tab" data-tab="quizzes" onclick="switchTab('quizzes')">Quizzes <span class="count-pill" id="count-quizzes">0</span></button>
            <button class="tab" data-tab="notes" onclick="switchTab('notes')">Additional Notes <span class="count-pill" id="count-notes">0</span></button>
            <button class="tab" data-tab="anki" onclick="switchTab('anki')">Anki Cards</button>
        </div>

        <div class="tab-panel active" id="panel-lecture">
            <div class="subtoolbar">
                <div class="st-title">Video Lectures</div>
                <button class="btn btn-primary btn-sm" onclick="openRecModal('lecture')">+ Add Video Lecture</button>
            </div>
            <div class="panel"><table class="data-table">
                <thead><tr><th>Title</th><th>Lecturer</th><th>Date</th><th>Duration</th><th>Visible</th><th>Free sample</th><th>Actions</th></tr></thead>
                <tbody id="lecture-tbody"></tbody>
            </table></div>
        </div>

        <div class="tab-panel" id="panel-materials">
            <div class="subtoolbar">
                <div class="st-title">Presentations</div>
                <div style="display:flex;gap:8px;">
                    <button class="btn btn-ghost btn-sm" onclick="openBulkModal()"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin-right:4px;"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>Bulk upload</button>
                    <button class="btn btn-primary btn-sm" onclick="openUploadModal()">+ Upload Presentation</button>
                </div>
            </div>
            <div class="panel"><table class="data-table">
                <thead><tr><th>Title</th><th>Type</th><th>Uploaded</th><th>Visible</th><th>Free sample</th><th>Actions</th></tr></thead>
                <tbody id="materials-tbody"></tbody>
            </table></div>
        </div>

        <div class="tab-panel" id="panel-notes">
            <div class="subtoolbar">
                <div class="st-title">Additional Notes</div>
                <button class="btn btn-primary btn-sm" onclick="openUploadModal('note')">+ Add Note</button>
            </div>
            <p class="hint" style="margin:-6px 0 16px;">Extra summaries, study plans or recommendations. Accepts PDF, TXT, JPG, PNG.</p>
            <div class="panel"><table class="data-table">
                <thead><tr><th>Title</th><th>Type</th><th>Uploaded</th><th>Visible</th><th>Free sample</th><th>Actions</th></tr></thead>
                <tbody id="notes-tbody"></tbody>
            </table></div>
        </div>

        <div class="tab-panel" id="panel-anki">
            <div class="empty-state"><h3>Anki Cards — coming soon</h3><p>Anki flashcard decks will live here once the format is decided.</p></div>
        </div>

        <div class="tab-panel" id="panel-quizzes">
            <div class="subtoolbar">
                <div class="st-title">Quizzes</div>
                <button class="btn btn-primary btn-sm" onclick="createQuiz()">+ Create Quiz</button>
            </div>
            <p class="hint" style="margin:-6px 0 16px;">A subject can have several quizzes. By default each needs exactly 10 questions, all correct to pass — both are configurable per quiz in its settings.</p>
            <div id="quizzes-list"><div class="loader">Loading…</div></div>
        </div>
    `;

    document.getElementById('quiz-title').addEventListener('input', debounce(autosaveQuizTitle, 500));
    document.getElementById('quiz-title').addEventListener('blur', autosaveQuizTitle);

    setupLectureDragReorder();
    setupMaterialDragReorder('materials-tbody');
    setupMaterialDragReorder('notes-tbody');
    setupQuizQuestionDragReorder();

    await loadAll();
}

function debounce(fn, ms) {
    let t;
    return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

async function autosaveQuizTitle() {
    if (!currentQuiz) return;
    const title = document.getElementById('quiz-title').value.trim();
    if (!title || title === currentQuiz.title) return;
    const res = await db.from('quizzes').update({ title }).eq('id', currentQuiz.id);
    if (res.error) return;
    currentQuiz.title = title;
    const q = quizzes.find(x => x.id === currentQuiz.id);
    if (q) q.title = title;
    renderQuizzes();
}

function switchTab(name) {
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.toggle('active', p.id === `panel-${name}`));
}

async function loadAll() {
    let [rRes, mRes] = await Promise.all([
        db.from('recordings').select('id, title, professor, recorded_date, aws_url, duration_seconds, kind, is_visible, is_sample, order_index, created_at').eq('room_id', ROOM_ID).eq('kind', 'lecture').order('order_index', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true }),
        db.from('materials').select('id, title, type, storage_path, external_url, created_at, category, is_visible, is_sample, order_index').eq('room_id', ROOM_ID).order('order_index', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true })
    ]);
    // is_sample is a brand new column — if the migration hasn't been run in this
    // DB yet, the select above errors out entirely and would otherwise silently
    // render as "nothing here" instead of what's actually there. Fall back to the
    // query without it rather than losing the whole list.
    if (rRes.error) rRes = await db.from('recordings').select('id, title, professor, recorded_date, aws_url, duration_seconds, kind, is_visible, order_index, created_at').eq('room_id', ROOM_ID).eq('kind', 'lecture').order('order_index', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true });
    if (mRes.error) mRes = await db.from('materials').select('id, title, type, storage_path, external_url, created_at, category, is_visible, order_index').eq('room_id', ROOM_ID).order('order_index', { ascending: true, nullsFirst: false }).order('created_at', { ascending: true });
    if (rRes.error) console.error('[subject] recordings failed to load:', rRes.error);
    if (mRes.error) console.error('[subject] materials failed to load:', mRes.error);

    recordings = rRes.data || [];
    materials = mRes.data || [];

    // Quizzes belong to the subject; load them + their question counts.
    quizzes = [];
    quizQuestionCounts = {};
    const qRes = await db.from('quizzes').select('id, room_id, title, time_limit_minutes, cooldown_minutes, is_visible, required_question_count, pass_threshold').eq('room_id', ROOM_ID).order('created_at', { ascending: false });
    quizzes = qRes.data || [];
    const quizIds = quizzes.map(q => q.id);
    if (quizIds.length) {
        const qqRows = await fetchAllRows('quiz_questions', 'id, quiz_id', q => q.in('quiz_id', quizIds));
        qqRows.forEach(q => { quizQuestionCounts[q.quiz_id] = (quizQuestionCounts[q.quiz_id] || 0) + 1; });
    }

    renderRecordings('lecture');
    renderMaterials();
    renderNotes();
    renderQuizzes();
    updateCounts();
}

// Treat any row without an explicit category as a 'material' (older rows).
function matCategory(m) { return m.category === 'note' ? 'note' : 'material'; }

function updateCounts() {
    document.getElementById('count-lecture').textContent = recordings.filter(r => r.kind === 'lecture').length;
    document.getElementById('count-materials').textContent = materials.filter(m => matCategory(m) === 'material').length;
    document.getElementById('count-notes').textContent = materials.filter(m => matCategory(m) === 'note').length;
    document.getElementById('count-quizzes').textContent = quizzes.length;
}

// Visual feedback after a reorder: highlight the moved row and smooth-scroll to it.
function flashMovedRow(id) {
    requestAnimationFrame(() => {
        const el = document.querySelector(`[data-id="${id}"]`);
        if (!el) return;
        el.classList.add('row-just-moved');
        try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
        setTimeout(() => el.classList.remove('row-just-moved'), 950);
    });
}

// ════════════ RECORDINGS & LECTURES (shared) ════════════
function renderRecordings(kind) {
    const tbody = document.getElementById(`${kind}-tbody`);
    const list = recordings.filter(r => r.kind === kind);
    const colspan = 7;
    if (list.length === 0) {
        const label = kind === 'zoom' ? 'recordings' : 'video lectures';
        tbody.innerHTML = `<tr><td colspan="${colspan}" class="loader">No ${label} yet.</td></tr>`;
        return;
    }
    const reorder = kind === 'lecture';   // lectures are manually orderable; zoom is by date
    tbody.innerHTML = list.map((r, i) => `
        <tr data-id="${r.id}">
            <td>${reorder ? `<span class="drag-handle" draggable="true" title="Drag to reorder">⠿</span> ` : ''}<strong>${escapeHtml(r.title)}</strong></td>
            <td>${escapeHtml(r.professor)}</td>
            <td>${formatDate(r.recorded_date)}</td>
            <td>${formatDuration(r.duration_seconds)}</td>
            <td>${visToggleHtml('toggleRecVis', r.id, r.is_visible)}</td>
            <td>${sampleToggleHtml(r.id, r.is_sample, 'toggleRecSample')}</td>
            <td class="row-actions">
                <a class="btn btn-ghost btn-sm" href="${escapeHtml(r.aws_url)}" target="_blank" rel="noopener">Preview</a>
                <button class="btn btn-ghost btn-sm" onclick="openRecModal('${kind}', '${r.id}')">Edit</button>
                <button class="btn btn-danger btn-sm" onclick="deleteRecording('${r.id}')">Delete</button>
            </td>
        </tr>`).join('');
}

// Drag-to-reorder lecture videos (zoom recordings are ordered by date, not draggable here).
let _dragLectureId = null;
function setupLectureDragReorder() {
    const tbody = document.getElementById('lecture-tbody');
    if (!tbody) return;
    tbody.addEventListener('dragstart', e => {
        const handle = e.target.closest('.drag-handle');
        if (!handle) return;
        const tr = handle.closest('tr[data-id]');
        if (!tr) return;
        _dragLectureId = tr.dataset.id;
        e.dataTransfer.effectAllowed = 'move';
    });
    tbody.addEventListener('dragover', e => {
        if (!_dragLectureId) return;
        const tr = e.target.closest('tr[data-id]');
        if (!tr || tr.dataset.id === _dragLectureId) return;
        e.preventDefault();
        tr.classList.add('drag-over');
    });
    tbody.addEventListener('dragleave', e => {
        const tr = e.target.closest('tr[data-id]');
        if (tr) tr.classList.remove('drag-over');
    });
    tbody.addEventListener('drop', async e => {
        const draggedId = _dragLectureId;
        _dragLectureId = null;
        tbody.querySelectorAll('.drag-over').forEach(x => x.classList.remove('drag-over'));
        const tr = e.target.closest('tr[data-id]');
        if (!tr || !draggedId || tr.dataset.id === draggedId) return;
        e.preventDefault();
        await reorderLecture(draggedId, tr.dataset.id);
    });
}

async function reorderLecture(draggedId, targetId) {
    const list = recordings.filter(r => r.kind === 'lecture');
    const from = list.findIndex(r => r.id === draggedId);
    const to = list.findIndex(r => r.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    list.forEach((r, i) => { r.order_index = i; });
    const results = await Promise.all(list.map(r => db.from('recordings').update({ order_index: r.order_index }).eq('id', r.id)));
    const failed = results.find(res => res.error);
    if (failed) { alert(`Failed to reorder: ${failed.error.message}`); return; }
    await loadAll();
    flashMovedRow(draggedId);
}

function openRecModal(kind, id = null) {
    const alert = document.getElementById('rec-alert');
    alert.style.display = 'none';
    document.getElementById('rec-kind').value = kind;
    const isLecture = kind === 'lecture';

    document.getElementById('rec-prof-label').textContent = isLecture ? 'Lecturer' : 'Professor';

    if (id) {
        const r = recordings.find(x => x.id === id);
        if (!r) return;
        document.getElementById('rec-modal-title').textContent = isLecture ? 'Edit Video Lecture' : 'Edit Recording';
        document.getElementById('rec-id').value = r.id;
        document.getElementById('rec-title').value = r.title || '';
        document.getElementById('rec-professor').value = r.professor || '';
        document.getElementById('rec-date').value = r.recorded_date || '';
        document.getElementById('rec-url').value = r.aws_url || '';
        document.getElementById('rec-duration').value = r.duration_seconds ? Math.round(r.duration_seconds / 60) : '';
        document.getElementById('rec-sample').checked = !!r.is_sample;
    } else {
        document.getElementById('rec-modal-title').textContent = isLecture ? 'Add Video Lecture' : 'Add Recording';
        document.getElementById('rec-id').value = '';
        document.getElementById('rec-title').value = '';
        document.getElementById('rec-professor').value = '';
        document.getElementById('rec-date').value = '';
        document.getElementById('rec-url').value = '';
        document.getElementById('rec-duration').value = '';
        document.getElementById('rec-sample').checked = false;
    }
    openModal('rec-modal');
}

async function saveRecording(e) {
    e.preventDefault();
    const btn = document.getElementById('rec-save-btn');
    const alert = document.getElementById('rec-alert');
    alert.style.display = 'none';

    const id = document.getElementById('rec-id').value;
    const kind = document.getElementById('rec-kind').value;
    const durationMin = document.getElementById('rec-duration').value;

    const payload = {
        room_id: ROOM_ID,
        kind,
        title: document.getElementById('rec-title').value.trim(),
        professor: document.getElementById('rec-professor').value.trim(),
        recorded_date: document.getElementById('rec-date').value,
        aws_url: document.getElementById('rec-url').value.trim(),
        duration_seconds: durationMin ? parseInt(durationMin, 10) * 60 : null,
        is_sample: document.getElementById('rec-sample').checked
    };

    if (!payload.title || !payload.professor || !payload.recorded_date || !payload.aws_url) {
        showModalAlert(alert, 'Please fill in all required fields.', 'error');
        return;
    }
    if (!ensureSafe(alert, [['Title', payload.title], ['Lecturer', payload.professor], ['Video URL', payload.aws_url]])) return;

    btn.disabled = true; btn.textContent = 'Saving…';
    try {
        let res;
        if (id) {
            res = await db.from('recordings').update(payload).eq('id', id);
        } else {
            const lectures = recordings.filter(r => r.kind === 'lecture');
            payload.order_index = lectures.length ? Math.max(...lectures.map(r => r.order_index || 0)) + 1 : 1;
            res = await db.from('recordings').insert(payload);
        }
        if (res.error) throw new Error(res.error.message);
        closeModal('rec-modal');
        await loadAll();
    } catch (err) {
        showModalAlert(alert, err.message, 'error');
    } finally {
        btn.disabled = false; btn.textContent = 'Save';
    }
}

async function deleteRecording(id) {
    const r = recordings.find(x => x.id === id);
    const ok = await confirmDialog({
        title: 'Delete this video?',
        message: `"${r ? r.title : ''}" will be removed. This cannot be undone.`,
        confirmText: 'Delete',
        danger: true
    });
    if (!ok) return;
    const { error } = await db.from('recordings').delete().eq('id', id);
    if (error) { alert(`Failed to delete: ${error.message}`); return; }
    await loadAll();
}

// ════════════ MATERIALS ════════════
function materialRowHtml(m) {
    return `
        <tr data-id="${m.id}">
            <td><span class="drag-handle" draggable="true" title="Drag to reorder">⠿</span> <strong>${escapeHtml(m.title)}</strong>${m.external_url ? ' <span title="External link">🔗</span>' : ''}</td>
            <td><span class="badge badge-blue">${escapeHtml((m.type || 'file').toUpperCase())}</span></td>
            <td>${formatDate(m.created_at)}</td>
            <td>${visToggleHtml('toggleMaterialVis', m.id, m.is_visible)}</td>
            <td>${sampleToggleHtml(m.id, m.is_sample, 'toggleMaterialSample')}</td>
            <td class="row-actions">
                <button class="btn btn-ghost btn-sm" onclick="previewMaterial('${m.id}', this)">Preview</button>
                <button class="btn btn-ghost btn-sm" onclick="openMaterialEdit('${m.id}')">Edit</button>
                <button class="btn btn-danger btn-sm" onclick="deleteMaterial('${m.id}')">Delete</button>
            </td>
        </tr>`;
}

function renderMaterials() {
    const tbody = document.getElementById('materials-tbody');
    const list = materials.filter(m => matCategory(m) === 'material');
    tbody.innerHTML = list.length
        ? list.map(m => materialRowHtml(m)).join('')
        : `<tr><td colspan="6" class="loader">No presentations yet.</td></tr>`;
}

function renderNotes() {
    const tbody = document.getElementById('notes-tbody');
    const list = materials.filter(m => matCategory(m) === 'note');
    tbody.innerHTML = list.length
        ? list.map(m => materialRowHtml(m)).join('')
        : `<tr><td colspan="6" class="loader">No notes yet.</td></tr>`;
}

// Drag-to-reorder materials/notes — one listener setup reused for both tables
// (each row's own category, via matCategory, scopes the reorder correctly).
let _dragMaterialId = null;
function setupMaterialDragReorder(tbodyId) {
    const tbody = document.getElementById(tbodyId);
    if (!tbody) return;
    tbody.addEventListener('dragstart', e => {
        const handle = e.target.closest('.drag-handle');
        if (!handle) return;
        const tr = handle.closest('tr[data-id]');
        if (!tr) return;
        _dragMaterialId = tr.dataset.id;
        e.dataTransfer.effectAllowed = 'move';
    });
    tbody.addEventListener('dragover', e => {
        if (!_dragMaterialId) return;
        const tr = e.target.closest('tr[data-id]');
        if (!tr || tr.dataset.id === _dragMaterialId) return;
        e.preventDefault();
        tr.classList.add('drag-over');
    });
    tbody.addEventListener('dragleave', e => {
        const tr = e.target.closest('tr[data-id]');
        if (tr) tr.classList.remove('drag-over');
    });
    tbody.addEventListener('drop', async e => {
        const draggedId = _dragMaterialId;
        _dragMaterialId = null;
        tbody.querySelectorAll('.drag-over').forEach(x => x.classList.remove('drag-over'));
        const tr = e.target.closest('tr[data-id]');
        if (!tr || !draggedId || tr.dataset.id === draggedId) return;
        e.preventDefault();
        await reorderMaterial(draggedId, tr.dataset.id);
    });
}

async function reorderMaterial(draggedId, targetId) {
    const dragged = materials.find(x => x.id === draggedId);
    const target = materials.find(x => x.id === targetId);
    if (!dragged || !target || matCategory(dragged) !== matCategory(target)) return;
    const list = materials.filter(x => matCategory(x) === matCategory(dragged));
    const from = list.findIndex(x => x.id === draggedId);
    const to = list.findIndex(x => x.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = list.splice(from, 1);
    list.splice(to, 0, moved);
    list.forEach((x, i) => { x.order_index = i; });
    const results = await Promise.all(list.map(x => db.from('materials').update({ order_index: x.order_index }).eq('id', x.id)));
    const failed = results.find(res => res.error);
    if (failed) { alert(`Failed to reorder: ${failed.error.message}`); return; }
    await loadAll();
    flashMovedRow(draggedId);
}

// Next order_index for a new material within this room+category (so it lands at the bottom).
function nextMaterialOrder(category) {
    const list = materials.filter(m => matCategory(m) === (category === 'note' ? 'note' : 'material'));
    return list.length ? Math.max(...list.map(m => m.order_index || 0)) + 1 : 1;
}

function openUploadModal(category = 'material') {
    pickedFile = null;
    document.getElementById('upload-category').value = category;
    document.getElementById('upload-modal-title').textContent = category === 'note' ? 'Add Note' : 'Upload Presentation';
    document.getElementById('upload-allowed-hint').textContent = ALLOWED_HINT[category];
    const fileInput = document.getElementById('material-file');
    fileInput.setAttribute('accept', ACCEPT_ATTR[category]);
    fileInput.value = '';
    document.getElementById('upload-alert').style.display = 'none';
    document.getElementById('upload-zone-text').textContent = 'Click to choose a file';
    document.getElementById('material-title').value = '';
    document.getElementById('material-url').value = '';
    setUploadSource('file');
    openModal('upload-modal');
}

// Toggle the Upload Material modal between a file upload and an external AWS link.
function setUploadSource(src) {
    const isLink = src === 'link';
    document.getElementById('upload-source').value = isLink ? 'link' : 'file';
    document.getElementById('src-file').style.display = isLink ? 'none' : '';
    document.getElementById('src-link').style.display = isLink ? '' : 'none';
    document.getElementById('src-btn-file').className = `btn btn-sm ${isLink ? 'btn-ghost' : 'btn-primary'}`;
    document.getElementById('src-btn-link').className = `btn btn-sm ${isLink ? 'btn-primary' : 'btn-ghost'}`;
    document.getElementById('upload-btn').textContent = isLink ? 'Save Link' : 'Upload';
}

function isHttpUrl(u) {
    try { const x = new URL(u); return x.protocol === 'http:' || x.protocol === 'https:'; }
    catch (e) { return false; }
}

function onFilePicked(e) {
    const file = e.target.files[0];
    if (!file) return;
    pickedFile = file;
    document.getElementById('upload-zone-text').textContent = file.name;
    const titleField = document.getElementById('material-title');
    if (!titleField.value.trim()) titleField.value = file.name.replace(/\.[^.]+$/, '');
}

async function saveUpload(e) {
    e.preventDefault();
    const btn = document.getElementById('upload-btn');
    const alert = document.getElementById('upload-alert');
    alert.style.display = 'none';

    const category = document.getElementById('upload-category').value || 'material';
    const title = document.getElementById('material-title').value.trim();
    const source = document.getElementById('upload-source').value || 'file';

    // ── AWS link path (no file upload) ──
    if (source === 'link') {
        const url = document.getElementById('material-url').value.trim();
        if (!title) { showModalAlert(alert, 'Please enter a title.', 'error'); return; }
        if (!isHttpUrl(url)) { showModalAlert(alert, 'Please paste a valid link starting with https://', 'error'); return; }
        if (!ensureSafe(alert, [['Title', title], ['Link', url]])) return;
        const extMatch = url.split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i);
        const linkType = extMatch ? extMatch[1].toLowerCase() : 'link';
        btn.disabled = true; btn.textContent = 'Saving…';
        try {
            const ins = await db.from('materials').insert({
                room_id: ROOM_ID, title, type: linkType, storage_path: null, external_url: url, category,
                order_index: nextMaterialOrder(category)
            });
            if (ins.error) throw new Error(`Saving record failed: ${ins.error.message}`);
            closeModal('upload-modal');
            await loadAll();
        } catch (err) {
            showModalAlert(alert, err.message, 'error');
        } finally {
            btn.disabled = false; btn.textContent = 'Save Link';
        }
        return;
    }

    if (!pickedFile) { showModalAlert(alert, 'Please choose a file to upload.', 'error'); return; }
    if (!title) { showModalAlert(alert, 'Please enter a title.', 'error'); return; }
    if (pickedFile.size > MAX_FILE_BYTES) {
        showModalAlert(alert, `File is too large (${(pickedFile.size / 1024 / 1024).toFixed(1)} MB). Maximum is 50 MB.`, 'error');
        return;
    }

    // Reject anything outside the whitelist (e.g. .exe, .zip, .js, .html).
    const ext = fileExt(pickedFile.name);
    const allowed = ALLOWED_EXT[category] || ALLOWED_EXT.material;
    if (!allowed.includes(ext)) {
        showModalAlert(alert, `Invalid file type ".${ext}". Allowed types: ${allowed.join(', ').toUpperCase()}.`, 'error');
        return;
    }
    if (!ensureSafe(alert, [['Title', title]])) return;

    const path = `${ROOM_ID}/${Date.now()}-${sanitizeName(pickedFile.name)}`;

    btn.disabled = true; btn.textContent = 'Uploading…';
    try {
        const up = await db.storage.from(MATERIALS_BUCKET).upload(path, pickedFile, {
            contentType: pickedFile.type || undefined, upsert: false
        });
        if (up.error) throw new Error(`Upload failed: ${up.error.message}`);

        const ins = await db.from('materials').insert({
            room_id: ROOM_ID, title, type: ext, storage_path: path, category,
            order_index: nextMaterialOrder(category)
        });
        if (ins.error) {
            await db.storage.from(MATERIALS_BUCKET).remove([path]);
            throw new Error(`Saving record failed: ${ins.error.message}`);
        }
        closeModal('upload-modal');
        await loadAll();
    } catch (err) {
        showModalAlert(alert, err.message, 'error');
    } finally {
        btn.disabled = false; btn.textContent = 'Upload';
    }
}

function previewMaterial(id, btnEl) {
    const m = materials.find(x => x.id === id);
    if (!m) return;

    // External AWS links open directly — no signed URL needed.
    if (m.external_url) { window.open(m.external_url, '_blank', 'noopener'); return; }

    // Open the tab synchronously (inside the click) so the browser does not
    // block it as a popup. We redirect it once the signed URL is ready.
    const win = window.open('', '_blank');
    if (win) {
        win.document.write('<!DOCTYPE html><title>Loading…</title><body style="font-family:sans-serif;padding:40px;color:#334">Loading material…</body>');
    }

    const original = btnEl.textContent;
    btnEl.disabled = true; btnEl.textContent = 'Opening…';

    apiRequest('POST', '/materials/signed-url', { storage_path: m.storage_path })
        .then(res => {
            if (win) win.location.href = res.signed_url;
            else window.open(res.signed_url, '_blank', 'noopener'); // popup was blocked; try anyway
        })
        .catch(err => {
            if (win) win.close();
            alert(`Could not open file: ${err.message}`);
        })
        .finally(() => {
            btnEl.disabled = false; btnEl.textContent = original;
        });
}

function openMaterialEdit(id) {
    const m = materials.find(x => x.id === id);
    if (!m) return;
    document.getElementById('medit-alert').style.display = 'none';
    document.getElementById('medit-id').value = m.id;
    document.getElementById('medit-title').value = m.title || '';
    document.getElementById('medit-sample').checked = !!m.is_sample;
    openModal('medit-modal');
}

async function saveMaterialEdit(e) {
    e.preventDefault();
    const btn = document.getElementById('medit-save-btn');
    const alert = document.getElementById('medit-alert');
    alert.style.display = 'none';

    const id = document.getElementById('medit-id').value;
    const payload = {
        title: document.getElementById('medit-title').value.trim(),
        is_sample: document.getElementById('medit-sample').checked
    };
    if (!payload.title) { showModalAlert(alert, 'Title is required.', 'error'); return; }
    if (!ensureSafe(alert, [['Title', payload.title]])) return;

    btn.disabled = true; btn.textContent = 'Saving…';
    try {
        const res = await db.from('materials').update(payload).eq('id', id);
        if (res.error) throw new Error(res.error.message);
        closeModal('medit-modal');
        await loadAll();
    } catch (err) {
        showModalAlert(alert, err.message, 'error');
    } finally {
        btn.disabled = false; btn.textContent = 'Save Changes';
    }
}

async function deleteMaterial(id) {
    const m = materials.find(x => x.id === id);
    if (!m) return;
    const ok = await confirmDialog({
        title: 'Delete presentation?',
        message: m.external_url
            ? `"${m.title}" (external link) will be permanently removed. The original file is not affected. This cannot be undone.`
            : `"${m.title}" and its file will be permanently removed. This cannot be undone.`,
        confirmText: 'Delete',
        danger: true
    });
    if (!ok) return;
    // Link-only materials have no stored file to remove.
    if (m.storage_path) {
        const rm = await db.storage.from(MATERIALS_BUCKET).remove([m.storage_path]);
        if (rm.error) { alert(`Failed to remove file: ${rm.error.message}`); return; }
    }
    const del = await db.from('materials').delete().eq('id', id);
    if (del.error) { alert(`File removed but record delete failed: ${del.error.message}`); return; }
    await loadAll();
}

// ════════════ BULK PRESENTATION UPLOAD ════════════
let bulkItems = [];   // [{ file, title }]

// Title from a file name: drop the extension and any leading order number ("01 - ", "02_", "3) ").
function cleanBulkTitle(name) {
    let t = name.replace(/\.[^.]+$/, '');
    t = t.replace(/^\s*\d+\s*[-._)\]]\s*/, '');
    t = t.replace(/[_]+/g, ' ').trim();
    return t || name;
}

function openBulkModal() {
    bulkItems = [];
    document.getElementById('bulk-alert').style.display = 'none';
    document.getElementById('bulk-files').value = '';
    renderBulkList();
    openModal('bulk-modal');
}

function onBulkPicked(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = '';   // let them pick more later
    if (!files.length) return;
    const alert = document.getElementById('bulk-alert');
    alert.style.display = 'none';

    const rejects = [];
    const accepted = files.filter(f => {
        const ext = fileExt(f.name);
        if (!ALLOWED_EXT.material.includes(ext)) { rejects.push(`${f.name} (.${ext})`); return false; }
        if (f.size > MAX_FILE_BYTES) { rejects.push(`${f.name} (too large)`); return false; }
        return true;
    });
    // Natural sort so 1,2,…,10 order correctly.
    accepted.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    accepted.forEach(f => {
        if (bulkItems.some(it => it.file.name === f.name && it.file.size === f.size)) return; // dedupe
        bulkItems.push({ file: f, title: cleanBulkTitle(f.name) });
    });

    if (rejects.length) showModalAlert(alert, `Skipped ${rejects.length} file(s): ${rejects.join(', ')}. Allowed: PDF, PNG, JPG, WEBP, GIF up to 50 MB.`, 'error');
    renderBulkList();
}

function renderBulkList() {
    const box = document.getElementById('bulk-list');
    const btn = document.getElementById('bulk-upload-btn');
    if (!bulkItems.length) {
        box.innerHTML = `<div class="empty-state" style="padding:22px;"><p>No files chosen yet.</p></div>`;
        btn.disabled = true; btn.textContent = 'Upload all';
        return;
    }
    box.innerHTML = `
        <div class="hint" style="margin:14px 0 8px;">${bulkItems.length} file(s) — this is the order students will see.</div>
        <div class="list-rows">${bulkItems.map((it, i) => `
            <div class="list-row" data-id="b${i}">
                <div class="lr-index">${i + 1}</div>
                <div class="lr-body">
                    <input type="text" value="${escapeHtml(it.title)}" oninput="setBulkTitle(${i}, this.value)" style="width:100%;font-weight:600;padding:7px 9px;">
                    <div class="lr-sub" style="margin-top:4px;">${escapeHtml(it.file.name)} · ${(it.file.size / 1024 / 1024).toFixed(1)} MB <span class="bulk-status" id="bulk-status-${i}" style="margin-left:8px;font-weight:600;"></span></div>
                </div>
                <div class="lr-actions">
                    <button class="btn btn-ghost btn-sm" onclick="moveBulk(${i}, -1)" ${i === 0 ? 'disabled style="opacity:.4;cursor:default;"' : ''} title="Move up">↑</button>
                    <button class="btn btn-ghost btn-sm" onclick="moveBulk(${i}, 1)" ${i === bulkItems.length - 1 ? 'disabled style="opacity:.4;cursor:default;"' : ''} title="Move down">↓</button>
                    <button class="btn btn-danger btn-sm" onclick="removeBulk(${i})">Remove</button>
                </div>
            </div>`).join('')}</div>`;
    btn.disabled = false; btn.textContent = `Upload all (${bulkItems.length})`;
}

function setBulkTitle(i, v) { if (bulkItems[i]) bulkItems[i].title = v; }   // no re-render → keep input focus
function removeBulk(i) { bulkItems.splice(i, 1); renderBulkList(); }
function moveBulk(i, dir) {
    const t = i + dir;
    if (t < 0 || t >= bulkItems.length) return;
    [bulkItems[i], bulkItems[t]] = [bulkItems[t], bulkItems[i]];
    renderBulkList();
}

async function runBulkUpload() {
    const alert = document.getElementById('bulk-alert');
    alert.style.display = 'none';
    if (!bulkItems.length) return;

    for (let i = 0; i < bulkItems.length; i++) {
        if (!bulkItems[i].title.trim()) { showModalAlert(alert, `Item ${i + 1} needs a title.`, 'error'); return; }
    }
    if (!ensureSafe(alert, bulkItems.map((it, i) => [`Title ${i + 1}`, it.title]))) return;

    const btn = document.getElementById('bulk-upload-btn');
    btn.disabled = true;
    const start = nextMaterialOrder('material');   // append after existing presentations
    const remaining = [];
    let ok = 0;

    for (let i = 0; i < bulkItems.length; i++) {
        const it = bulkItems[i];
        const status = document.getElementById('bulk-status-' + i);
        if (status) { status.textContent = 'Uploading…'; status.style.color = 'var(--text-muted)'; }
        btn.textContent = `Uploading ${i + 1}/${bulkItems.length}…`;

        const ext = fileExt(it.file.name);
        const path = `${ROOM_ID}/${Date.now()}-${sanitizeName(it.file.name)}`;
        try {
            const up = await db.storage.from(MATERIALS_BUCKET).upload(path, it.file, { contentType: it.file.type || undefined, upsert: false });
            if (up.error) throw new Error(up.error.message);
            const ins = await db.from('materials').insert({
                room_id: ROOM_ID, title: it.title.trim(), type: ext, storage_path: path, category: 'material', order_index: start + ok
            });
            if (ins.error) { await db.storage.from(MATERIALS_BUCKET).remove([path]); throw new Error(ins.error.message); }
            ok++;
            if (status) { status.textContent = '✓ done'; status.style.color = 'var(--green)'; }
        } catch (err) {
            if (status) { status.textContent = '✕ ' + err.message; status.style.color = 'var(--red)'; }
            remaining.push(it);   // keep failures so they can retry
        }
    }

    await loadAll();
    if (!remaining.length) {
        closeModal('bulk-modal');
    } else {
        bulkItems = remaining;
        renderBulkList();
        showModalAlert(alert, `${ok} uploaded. ${remaining.length} failed and are still listed — fix and click Upload all again.`, 'error');
        btn.disabled = false;
    }
}

// ════════════ QUIZZES ════════════
function renderQuizzes() {
    const list = document.getElementById('quizzes-list');
    if (!list) return;
    if (quizzes.length === 0) {
        list.innerHTML = `<div class="empty-state" style="padding:36px 24px;"><h3>No quizzes yet</h3><p>Click "Create Quiz" to add one to this subject.</p></div>`;
        return;
    }
    list.innerHTML = `<div class="list-rows">${quizzes.map(q => {
        const count = quizQuestionCounts[q.id] || 0;
        const required = quizRequired(q);
        const ready = count === required;
        const statusHtml = ready
            ? `<span class="quiz-status ready">✓ ${count}/${required} questions — ready</span>`
            : `<span class="quiz-status partial">${count}/${required} questions — incomplete</span>`;
        return `
            <div class="list-row">
                <div class="lr-body">
                    <div class="lr-title">${escapeHtml(q.title || 'Quiz')}</div>
                    <div class="lr-sub">${statusHtml}</div>
                </div>
                <div class="lr-actions">
                    ${visToggleHtml('toggleQuizVis', q.id, q.is_visible)}
                    <button class="btn btn-ghost btn-sm" ${count === 0 ? 'disabled style="opacity:.5;cursor:default;" title="Add questions first"' : `onclick="window.open('quiz-preview.html?id=${q.id}', '_blank')"`}>Preview</button>
                    <button class="btn btn-ghost btn-sm" onclick="window.open('quiz-results.html?id=${q.id}', '_blank')">Results</button>
                    <button class="btn btn-primary btn-sm" onclick="openQuizBuilder('${q.id}')">Manage Quiz</button>
                    <button class="btn btn-danger btn-sm" onclick="deleteQuiz('${q.id}')">Delete</button>
                </div>
            </div>`;
    }).join('')}</div>`;
}

function createQuiz() {
    document.getElementById('create-quiz-alert').style.display = 'none';
    document.getElementById('new-quiz-title').value = '';
    document.getElementById('new-quiz-required-count').value = DEFAULT_REQUIRED_QUESTIONS;
    document.getElementById('new-quiz-pass-threshold').value = DEFAULT_PASS_THRESHOLD;
    openModal('create-quiz-modal');
    setTimeout(() => document.getElementById('new-quiz-title').focus(), 50);
}

async function saveNewQuiz(ev) {
    ev.preventDefault();
    const alertEl = document.getElementById('create-quiz-alert');
    const btn = document.getElementById('create-quiz-save-btn');
    alertEl.style.display = 'none';

    const title = document.getElementById('new-quiz-title').value.trim();
    const required = parseInt(document.getElementById('new-quiz-required-count').value, 10);
    const threshold = parseInt(document.getElementById('new-quiz-pass-threshold').value, 10);
    if (!title) { showModalAlert(alertEl, 'Please enter a quiz title.', 'error'); return; }
    if (!ensureSafe(alertEl, [['Quiz title', title]])) return;
    if (!required || required < 1) { showModalAlert(alertEl, 'Required questions must be at least 1.', 'error'); return; }
    if (!threshold || threshold < 1 || threshold > 100) { showModalAlert(alertEl, 'Pass threshold must be between 1 and 100.', 'error'); return; }

    btn.disabled = true; btn.textContent = 'Creating…';
    try {
        const { data, error } = await db.from('quizzes')
            .insert({ room_id: ROOM_ID, title, is_visible: false, required_question_count: required, pass_threshold: threshold })
            .select('id, room_id, title, time_limit_minutes, cooldown_minutes, is_visible, required_question_count, pass_threshold')
            .single();
        if (error) throw new Error(error.message);
        quizzes.push(data);
        quizQuestionCounts[data.id] = 0;
        closeModal('create-quiz-modal');
        renderQuizzes();
        updateCounts();
        openQuizBuilder(data.id);
    } catch (err) {
        showModalAlert(alertEl, err.message || 'Could not create quiz.', 'error');
    } finally {
        btn.disabled = false; btn.textContent = 'Create Quiz';
    }
}

async function openQuizBuilder(quizId) {
    currentQuiz = quizzes.find(q => q.id === quizId);
    if (!currentQuiz) return;
    document.getElementById('quiz-modal-title').textContent = 'Manage Quiz';
    document.getElementById('quiz-title').value = currentQuiz.title || '';
    document.getElementById('quiz-time').value = currentQuiz.time_limit_minutes ?? 60;
    document.getElementById('quiz-cooldown').value = currentQuiz.cooldown_minutes ?? 5;
    document.getElementById('quiz-required-count').value = quizRequired(currentQuiz);
    document.getElementById('quiz-pass-threshold').value = currentQuiz.pass_threshold || DEFAULT_PASS_THRESHOLD;
    document.getElementById('quiz-alert').style.display = 'none';
    document.getElementById('quiz-questions-list').innerHTML = `<div class="loader">Loading…</div>`;
    openModal('quiz-modal');
    await refreshQuizQuestions();
}

async function refreshQuizQuestions() {
    const el = document.getElementById('quiz-questions-list');
    let data;
    try {
        data = await fetchAllRows('quiz_questions', 'id, question_text, options_json, correct_answer_index, order_index, explanation, images',
            q => q.eq('quiz_id', currentQuiz.id).order('order_index', { ascending: true }));
    } catch (error) {
        el.innerHTML = `<div class="loader" style="color:var(--red)">Error: ${escapeHtml(error.message)}</div>`;
        return;
    }
    currentQuizQuestions = data || [];
    quizQuestionCounts[currentQuiz.id] = currentQuizQuestions.length;
    renderQuizQuestions();
    updateQuizCountLabel();
    renderQuizzes(); // keep quiz-list status in sync
    updateCounts();
}

// ════════════ FIX SQUISHED EXPONENTS/POWERS/CHEMICAL SUBSCRIPTS ════════════
// Same bug as the exam question bank: a past Moodle XML import stripped <sup>/<sub>
// tags without preserving them, e.g. "10<sup>-8</sup>" -> "10-8" and
// "Ca(ClO)<sub>2</sub>" -> "Ca(ClO)2" (regular-size 2 instead of a chemistry subscript).
const QUIZ_SUBSCRIPT_DIGITS = { '0':'₀','1':'₁','2':'₂','3':'₃','4':'₄','5':'₅','6':'₆','7':'₇','8':'₈','9':'₉' };

function proposeQuizFormatFix(text) {
    if (!text) return null;
    let fixed = text;
    fixed = fixed.replace(/(?<![A-Za-z])([×xX*]\s?)10(-?\d{1,3})\b/g, (m, p1, exp) => `${p1}10^${exp}`);
    fixed = fixed.replace(/(?<![A-Za-z])(km|cm|dm|mm|ml|kg|mg)([23])\b/g, '$1^$2');
    fixed = fixed.replace(/(?<![A-Za-z])(m|l|g)([23])\b/g, '$1^$2');
    fixed = fixed.replace(/(?<=[A-Za-z)])(\d)(?!\d)/g, d => QUIZ_SUBSCRIPT_DIGITS[d]);
    return fixed !== text ? fixed : null;
}

async function scanQuizFormattingIssues() {
    const candidates = [];
    currentQuizQuestions.forEach((q, qi) => {
        const qFix = proposeQuizFormatFix(q.question_text);
        if (qFix) candidates.push({ qId: q.id, qi, field: 'question_text', original: q.question_text, fixed: qFix });
        const opts = Array.isArray(q.options_json) ? q.options_json : [];
        opts.forEach((o, oi) => {
            const oFix = proposeQuizFormatFix(o);
            if (oFix) candidates.push({ qId: q.id, qi, field: 'option', optIdx: oi, original: o, fixed: oFix });
        });
    });
    if (!candidates.length) { alert('No squished exponents/powers/chemical subscripts found in this quiz\'s questions.'); return; }

    const ok = await confirmDialog({
        title: `Auto-fix ${candidates.length} formatting issue${candidates.length > 1 ? 's' : ''}?`,
        message: `This rewrites every squished exponent/unit-power/chemical subscript found in this quiz automatically, with no per-question review. Example: "${candidates[0].original}" → "${candidates[0].fixed}". You can still correct any single question by hand afterward via Edit.`,
        confirmText: 'Fix all now',
    });
    if (!ok) return;

    const byQuestion = {};
    candidates.forEach(c => { (byQuestion[c.qId] = byQuestion[c.qId] || []).push(c); });

    let failed = 0;
    for (const qId of Object.keys(byQuestion)) {
        const q = currentQuizQuestions.find(x => x.id === qId);
        if (!q) continue;
        let newText = q.question_text;
        const newOpts = Array.isArray(q.options_json) ? [...q.options_json] : [];
        byQuestion[qId].forEach(c => {
            if (c.field === 'question_text') newText = c.fixed;
            else newOpts[c.optIdx] = c.fixed;
        });
        const res = await db.from('quiz_questions').update({ question_text: newText, options_json: newOpts }).eq('id', qId).select('id');
        if (res.error || !res.data || !res.data.length) failed++;
    }

    await refreshQuizQuestions();
    alert(failed ? `${failed} question(s) failed to save — please check and retry.` : `Fixed and saved ${candidates.length} item(s).`);
}

function renderQuizQuestions() {
    const el = document.getElementById('quiz-questions-list');
    if (currentQuizQuestions.length === 0) {
        el.innerHTML = `<div class="empty-state" style="padding:30px 20px;"><p>No questions yet. Click "Add Question".</p></div>`;
    } else {
        el.innerHTML = `<div class="list-rows">${currentQuizQuestions.map((q, i) => {
            const opts = Array.isArray(q.options_json) ? q.options_json : [];
            const correct = opts[q.correct_answer_index] || '—';
            return `
                <div class="list-row" data-id="${q.id}">
                    <span class="drag-handle" draggable="true" title="Drag to reorder">⠿</span>
                    <div class="lr-index">${i + 1}</div>
                    <div class="lr-body">
                        <div class="lr-title">${escapeHtml(q.question_text)}</div>
                        <div class="lr-sub"><span style="color:var(--green);font-weight:600;">Correct: ${escapeHtml(correct)}</span></div>
                    </div>
                    <div class="lr-actions">
                        <button class="btn btn-ghost btn-sm" onclick="openQuestionForm('${q.id}')">Edit</button>
                        <button class="btn btn-danger btn-sm" onclick="deleteQuestion('${q.id}')">Delete</button>
                    </div>
                </div>`;
        }).join('')}</div>`;
    }
    const required = quizRequired(currentQuiz);
    const addBtn = document.getElementById('add-question-btn');
    if (currentQuizQuestions.length >= required) {
        addBtn.disabled = true; addBtn.style.opacity = '0.5'; addBtn.style.cursor = 'default';
        addBtn.textContent = `${required} question${required === 1 ? '' : 's'} reached`;
    } else {
        addBtn.disabled = false; addBtn.style.opacity = ''; addBtn.style.cursor = '';
        addBtn.textContent = '+ Add Question';
    }
}

function updateQuizCountLabel() {
    const c = currentQuizQuestions.length;
    const required = quizRequired(currentQuiz);
    const threshold = (currentQuiz && currentQuiz.pass_threshold) || DEFAULT_PASS_THRESHOLD;
    const el = document.getElementById('quiz-qcount');
    el.textContent = `${c} / ${required}`;
    el.style.color = c === required ? 'var(--green)' : (c > required ? 'var(--red)' : 'var(--text-muted)');
    const note = document.getElementById('quiz-note');
    if (note) {
        note.innerHTML = threshold >= 100
            ? `A quiz needs exactly <strong>${required}</strong> question${required === 1 ? '' : 's'}. Students must answer all ${required} correctly to pass.`
            : `A quiz needs exactly <strong>${required}</strong> question${required === 1 ? '' : 's'}. Students must score at least <strong>${threshold}%</strong> to pass.`;
    }
}

async function saveQuizSettings() {
    const alert = document.getElementById('quiz-alert');
    alert.style.display = 'none';
    const title = document.getElementById('quiz-title').value.trim();
    const time = parseInt(document.getElementById('quiz-time').value, 10);
    const cd = parseInt(document.getElementById('quiz-cooldown').value, 10);
    const required = parseInt(document.getElementById('quiz-required-count').value, 10);
    const threshold = parseInt(document.getElementById('quiz-pass-threshold').value, 10);
    if (!title) { showModalAlert(alert, 'Please enter a quiz title.', 'error'); return; }
    if (!ensureSafe(alert, [['Quiz title', title]])) return;
    if (!time || time < 1) { showModalAlert(alert, 'Time limit must be at least 1 minute.', 'error'); return; }
    if (!required || required < 1) { showModalAlert(alert, 'Required questions must be at least 1.', 'error'); return; }
    if (!threshold || threshold < 1 || threshold > 100) { showModalAlert(alert, 'Pass threshold must be between 1 and 100.', 'error'); return; }
    const payload = {
        title, time_limit_minutes: time, cooldown_minutes: isNaN(cd) ? 0 : cd,
        required_question_count: required, pass_threshold: threshold
    };
    const res = await db.from('quizzes').update(payload).eq('id', currentQuiz.id);
    if (res.error) { showModalAlert(alert, res.error.message, 'error'); return; }
    Object.assign(currentQuiz, payload);
    const q = quizzes.find(x => x.id === currentQuiz.id);
    if (q) Object.assign(q, payload);
    document.getElementById('quiz-modal-title').textContent = 'Manage Quiz';
    renderQuizzes();
    renderQuizQuestions();
    updateQuizCountLabel();
    showModalAlert(alert, 'Settings saved.', 'success');
}

async function closeQuizModal() {
    const title = document.getElementById('quiz-title').value.trim();
    if (currentQuiz && title && title !== currentQuiz.title) {
        const time = parseInt(document.getElementById('quiz-time').value, 10);
        const cd = parseInt(document.getElementById('quiz-cooldown').value, 10);
        const payload = {
            title,
            time_limit_minutes: (time && time >= 1) ? time : currentQuiz.time_limit_minutes,
            cooldown_minutes: isNaN(cd) ? currentQuiz.cooldown_minutes : cd
        };
        const res = await db.from('quizzes').update(payload).eq('id', currentQuiz.id);
        if (!res.error) {
            Object.assign(currentQuiz, payload);
            const q = quizzes.find(x => x.id === currentQuiz.id);
            if (q) Object.assign(q, payload);
            renderQuizzes();
        }
    }
    closeModal('quiz-modal');
}

async function deleteQuiz(quizId) {
    const quiz = quizzes.find(q => q.id === quizId);
    const ok = await confirmDialog({
        title: 'Delete quiz?',
        message: `"${quiz ? (quiz.title || 'Quiz') : 'This quiz'}" and all its questions will be permanently removed. This cannot be undone.`,
        confirmText: 'Delete Quiz',
        danger: true
    });
    if (!ok) return;
    const { error } = await db.from('quizzes').delete().eq('id', quizId);
    if (error) { alert(`Failed to delete quiz: ${error.message}`); return; }
    await loadAll();
}

// ── QUESTION EDITOR ──
function openQuestionForm(id = null) {
    document.getElementById('question-alert').style.display = 'none';
    const optionsList = document.getElementById('options-list');
    optionsList.innerHTML = '';

    if (id) {
        const q = currentQuizQuestions.find(x => x.id === id);
        if (!q) return;
        document.getElementById('question-modal-title').textContent = 'Edit Question';
        document.getElementById('question-id').value = q.id;
        document.getElementById('question-text').value = q.question_text || '';
        const opts = Array.isArray(q.options_json) ? q.options_json : [];
        if (opts.length) opts.forEach((opt, i) => addOptionRow(opt, i === q.correct_answer_index));
        else { addOptionRow(); addOptionRow(); }
    } else {
        if (currentQuizQuestions.length >= quizRequired(currentQuiz)) return;
        document.getElementById('question-modal-title').textContent = 'Add Question';
        document.getElementById('question-id').value = '';
        document.getElementById('question-text').value = '';
        addOptionRow(); addOptionRow(); addOptionRow(); addOptionRow(); // 4 blank options
    }
    openModal('question-modal');
}

function addOptionRow(value = '', checked = false) {
    const list = document.getElementById('options-list');
    if (list.querySelectorAll('.option-row').length >= 6) return; // max 6
    const row = document.createElement('div');
    row.className = 'option-row';
    row.innerHTML = `
        <input type="radio" name="correct-option" ${checked ? 'checked' : ''}>
        <input type="text" placeholder="Option text" value="${escapeHtml(value)}">
        <button type="button" class="opt-remove" onclick="removeOptionRow(this)" title="Remove">&times;</button>`;
    list.appendChild(row);
}

function removeOptionRow(btn) {
    const list = document.getElementById('options-list');
    if (list.querySelectorAll('.option-row').length <= 2) return; // keep at least 2
    btn.closest('.option-row').remove();
}

async function saveQuestion(e) {
    e.preventDefault();
    const btn = document.getElementById('question-save-btn');
    const alert = document.getElementById('question-alert');
    alert.style.display = 'none';

    const id = document.getElementById('question-id').value;
    const text = document.getElementById('question-text').value.trim();
    const rows = Array.from(document.querySelectorAll('#options-list .option-row'));
    const options = rows.map(r => r.querySelector('input[type="text"]').value.trim());
    const correctIdx = rows.findIndex(r => r.querySelector('input[type="radio"]').checked);

    if (!text) { showModalAlert(alert, 'Please enter the question.', 'error'); return; }
    if (options.length < 2) { showModalAlert(alert, 'Add at least two options.', 'error'); return; }
    if (options.some(o => !o)) { showModalAlert(alert, 'Please fill in every option, or remove the empty ones.', 'error'); return; }
    if (correctIdx < 0) { showModalAlert(alert, 'Please mark which option is the correct answer.', 'error'); return; }
    if (!ensureSafe(alert, [['Question', text], ...options.map((o, i) => [`Option ${i + 1}`, o])])) return;

    btn.disabled = true; btn.textContent = 'Saving…';
    try {
        let res;
        if (id) {
            res = await db.from('quiz_questions').update({
                question_text: text, options_json: options, correct_answer_index: correctIdx
            }).eq('id', id);
        } else {
            const nextOrder = currentQuizQuestions.length ? Math.max(...currentQuizQuestions.map(q => q.order_index || 0)) + 1 : 1;
            res = await db.from('quiz_questions').insert({
                quiz_id: currentQuiz.id, question_text: text, options_json: options,
                correct_answer_index: correctIdx, order_index: nextOrder
            });
        }
        if (res.error) throw new Error(res.error.message);
        closeModal('question-modal');
        await refreshQuizQuestions();
    } catch (err) {
        showModalAlert(alert, err.message, 'error');
    } finally {
        btn.disabled = false; btn.textContent = 'Save Question';
    }
}

async function deleteQuestion(id) {
    const ok = await confirmDialog({
        title: 'Delete question?',
        message: 'This question will be removed from the quiz. This cannot be undone.',
        confirmText: 'Delete',
        danger: true
    });
    if (!ok) return;
    const { error } = await db.from('quiz_questions').delete().eq('id', id);
    if (error) { alert(`Failed to delete: ${error.message}`); return; }
    await refreshQuizQuestions();
}

let _dragQuestionId = null;
function setupQuizQuestionDragReorder() {
    const list = document.getElementById('quiz-questions-list');
    if (!list) return;
    list.addEventListener('dragstart', e => {
        const handle = e.target.closest('.drag-handle');
        if (!handle) return;
        const row = handle.closest('.list-row[data-id]');
        if (!row) return;
        _dragQuestionId = row.dataset.id;
        e.dataTransfer.effectAllowed = 'move';
    });
    list.addEventListener('dragover', e => {
        if (!_dragQuestionId) return;
        const row = e.target.closest('.list-row[data-id]');
        if (!row || row.dataset.id === _dragQuestionId) return;
        e.preventDefault();
        row.classList.add('drag-over');
    });
    list.addEventListener('dragleave', e => {
        const row = e.target.closest('.list-row[data-id]');
        if (row) row.classList.remove('drag-over');
    });
    list.addEventListener('drop', async e => {
        const draggedId = _dragQuestionId;
        _dragQuestionId = null;
        list.querySelectorAll('.drag-over').forEach(x => x.classList.remove('drag-over'));
        const row = e.target.closest('.list-row[data-id]');
        if (!row || !draggedId || row.dataset.id === draggedId) return;
        e.preventDefault();
        await reorderQuestion(draggedId, row.dataset.id);
    });
}

async function reorderQuestion(draggedId, targetId) {
    const from = currentQuizQuestions.findIndex(q => q.id === draggedId);
    const to = currentQuizQuestions.findIndex(q => q.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = currentQuizQuestions.splice(from, 1);
    currentQuizQuestions.splice(to, 0, moved);
    currentQuizQuestions.forEach((q, i) => { q.order_index = i; });
    const results = await Promise.all(currentQuizQuestions.map(q => db.from('quiz_questions').update({ order_index: q.order_index }).eq('id', q.id)));
    const failed = results.find(res => res.error);
    if (failed) { alert(`Failed to reorder: ${failed.error.message}`); return; }
    await refreshQuizQuestions();
    flashMovedRow(draggedId);
}
