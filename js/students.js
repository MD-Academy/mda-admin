// Students management page logic. Server-side search / course filter / pagination
// so the list stays fast at thousands of students.

let allStudents = [];          // the current page of rows
let selectedIds = new Set();
let courseMap = {};            // course_id -> name
let studentCourses = {};       // student_id -> [{name, access_level}] (current page)
let studentEnrollRows = {};    // student_id -> [{course_id, access_level}] (current page)
let currentPage = 1;
let pageSize = 25;
let totalCount = 0;
let searchQuery = '';
let courseFilter = '';
let searchTimer = null;
let EMAIL_COL = true;          // falls back to false if the profiles.email migration isn't applied yet
let ACCESS_LEVEL_COL = true;   // falls back to false if the course_enrollments.access_level migration isn't applied yet

// A round avatar for a student: their profile photo, or their initials if none.
function studentAvatar(s) {
    const initials = escapeHtml(studentInitials(s.full_name));
    if (s.avatar_url) {
        // If the image fails to load, fall back to initials via the parent's ::after.
        return `<span class="row-avatar has-photo" data-name="${escapeHtml(s.full_name || 'Student')}" data-full="${escapeHtml(s.avatar_url)}"><img src="${escapeHtml(s.avatar_url)}" alt="" loading="lazy" onerror="this.parentNode.classList.add('is-fallback');this.remove();"></span>`;
    }
    return `<span class="row-avatar is-fallback" data-initials="${initials}"></span>`;
}

// Click a student photo to see it enlarged.
document.addEventListener('click', e => {
    const ava = e.target.closest('.row-avatar.has-photo');
    if (ava && ava.dataset.full) openPhotoLightbox(ava.dataset.full, ava.dataset.name);
});
function openPhotoLightbox(src, name) {
    let ov = document.getElementById('photo-lightbox');
    if (!ov) {
        ov = document.createElement('div');
        ov.id = 'photo-lightbox';
        ov.className = 'photo-lightbox';
        ov.innerHTML = `<div class="pl-inner"><img id="pl-img" alt=""><div id="pl-name" class="pl-name"></div></div>`;
        ov.addEventListener('click', () => ov.classList.remove('open'));
        document.body.appendChild(ov);
    }
    document.getElementById('pl-img').src = src;
    document.getElementById('pl-name').textContent = name || '';
    ov.classList.add('open');
}
document.addEventListener('keydown', e => { if (e.key === 'Escape') { const ov = document.getElementById('photo-lightbox'); if (ov) ov.classList.remove('open'); } });

// "More" actions — a native <select> so the popup is never clipped by any
// ancestor's overflow, unlike a custom absolutely-positioned dropdown.
function handleMoreAction(sel, id) {
    const val = sel.value;
    sel.value = '';
    if (val === 'activity') openActivity(id);
    else if (val === 'notices') openNotices(id);
    else if (val === 'accesslevel') toggleAccessLevel(id);
    else if (val === 'toggle') toggleStatus(id);
    else if (val === 'resetmfa') resetMfa(id);
    else if (val === 'delete') deleteStudent(id);
}
function studentInitials(name) {
    return (name || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase() || '?';
}

// Populate the course-filter dropdown once.
async function loadCourseOptions() {
    const { data, error } = await db.from('courses').select('id, name, expires_at').order('name', { ascending: true });
    if (error) { console.error('[students] could not load courses:', error); return; }
    courseMap = {};
    const filterSel = document.getElementById('course-filter');
    const bulkSel = document.getElementById('bulk-course');
    const createBox = document.getElementById('new-courses');
    const courses = data || [];

    // A course is enrollable if it has no expiry, or its expiry is today or later.
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const isActive = c => !c.expires_at || String(c.expires_at) >= todayStr;
    const activeCourses = courses.filter(isActive);

    courses.forEach(c => {
        courseMap[c.id] = c.name;                                          // keep ALL names so roster badges resolve (incl. expired)
        if (filterSel) filterSel.appendChild(new Option(c.name, c.id));    // list filter shows all courses
    });
    // Registration pickers show ONLY active courses (expired ones are hidden).
    activeCourses.forEach(c => {
        if (bulkSel) bulkSel.appendChild(new Option(c.name, c.id));        // enrol whole import (single active course)
    });
    if (createBox) {
        createBox.innerHTML = activeCourses.length
            ? activeCourses.map(c => `<label><input type="checkbox" value="${c.id}"> ${escapeHtml(c.name)}</label>`).join('')
            : `<div class="hint" style="color:var(--red);">No active courses available. Create a course (or extend an expired one) before enrolling students.</div>`;
    }
}

function onSearchInput() {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        searchQuery = (document.getElementById('search-input').value || '').trim();
        currentPage = 1;
        loadStudents();
    }, 300);
}

function onFilterChange() {
    courseFilter = document.getElementById('course-filter').value || '';
    pageSize = parseInt(document.getElementById('page-size').value, 10) || 25;
    currentPage = 1;
    loadStudents();
}

function changePage(delta) {
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    const next = currentPage + delta;
    if (next < 1 || next > totalPages) return;
    currentPage = next;
    loadStudents();
    window.scrollTo({ top: 0, behavior: 'smooth' });
}

async function loadStudents() {
    const tbody = document.getElementById('students-tbody');
    tbody.innerHTML = `<tr><td colspan="7" class="loader">Loading students…</td></tr>`;

    // If filtering by course, get that course's enrolled student IDs first.
    let idFilter = null;
    if (courseFilter) {
        const { data: enr, error: enrErr } = await db
            .from('course_enrollments').select('student_id').eq('course_id', courseFilter);
        if (enrErr) {
            tbody.innerHTML = `<tr><td colspan="7" class="loader" style="color:var(--red)">Couldn't load that course's students: ${escapeHtml(enrErr.message)}</td></tr>`;
            return;
        }
        idFilter = [...new Set((enr || []).map(e => e.student_id))];
        if (idFilter.length === 0) {
            allStudents = []; totalCount = 0;
            renderStudents([]); renderPager();
            return;
        }
    }

    const from = (currentPage - 1) * pageSize;
    const to = from + pageSize - 1;

    const cols = EMAIL_COL
        ? 'id, full_name, email, avatar_url, status, expiry_date, created_at'
        : 'id, full_name, avatar_url, status, expiry_date, created_at';
    let q = db.from('profiles').select(cols, { count: 'exact' }).eq('role', 'student');
    if (idFilter) q = q.in('id', idFilter);
    const term = searchQuery.replace(/[%,()]/g, ' ').trim();   // keep the .or() filter syntax safe
    if (term) q = q.or(EMAIL_COL ? `full_name.ilike.%${term}%,email.ilike.%${term}%` : `full_name.ilike.%${term}%`);
    q = q.order('created_at', { ascending: false }).range(from, to);

    const { data, error, count } = await q;
    if (error) {
        // If the email column isn't there yet, retry name-only so the page still works.
        if (EMAIL_COL && /email/i.test(error.message || '')) { EMAIL_COL = false; return loadStudents(); }
        tbody.innerHTML = `<tr><td colspan="7" class="loader" style="color:var(--red)">Error loading students: ${escapeHtml(error.message)}</td></tr>`;
        return;
    }

    allStudents = data || [];
    totalCount = count || 0;

    // Fetch the enrolled course(s) for just this page of students (<=100 ids, safe).
    studentCourses = {};
    studentEnrollRows = {};
    const ids = allStudents.map(s => s.id);
    if (ids.length) {
        const enrCols = ACCESS_LEVEL_COL ? 'student_id, course_id, access_level' : 'student_id, course_id';
        let { data: enr, error: cErr } = await db.from('course_enrollments').select(enrCols).in('student_id', ids);
        if (cErr && ACCESS_LEVEL_COL && /access_level/i.test(cErr.message || '')) {
            ACCESS_LEVEL_COL = false;
            ({ data: enr, error: cErr } = await db.from('course_enrollments').select('student_id, course_id').in('student_id', ids));
        }
        if (cErr) console.error('[students] could not load enrolments:', cErr);
        (enr || []).forEach(e => {
            const nm = courseMap[e.course_id] || 'Course';
            const lvl = e.access_level || 'full';
            (studentCourses[e.student_id] = studentCourses[e.student_id] || []).push({ name: nm, access_level: lvl });
            (studentEnrollRows[e.student_id] = studentEnrollRows[e.student_id] || []).push({ course_id: e.course_id, access_level: lvl });
        });
    }

    renderStudents(allStudents);
    renderPager();
}

function renderPager() {
    const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
    if (currentPage > totalPages) currentPage = totalPages;
    const info = document.getElementById('pager-info');
    const label = document.getElementById('page-label');
    const prev = document.getElementById('prev-btn');
    const next = document.getElementById('next-btn');
    if (!info) return;
    if (totalCount === 0) {
        info.textContent = 'No students match.';
    } else {
        const start = (currentPage - 1) * pageSize + 1;
        const end = Math.min(currentPage * pageSize, totalCount);
        info.textContent = `Showing ${start}–${end} of ${totalCount} student${totalCount === 1 ? '' : 's'}`;
    }
    label.textContent = `Page ${currentPage} of ${totalPages}`;
    prev.disabled = currentPage <= 1;
    next.disabled = currentPage >= totalPages;
    prev.style.opacity = prev.disabled ? '.4' : '1';
    next.style.opacity = next.disabled ? '.4' : '1';
}

function renderStudents(students) {
    const tbody = document.getElementById('students-tbody');

    if (students.length === 0) {
        const msg = (searchQuery || courseFilter)
            ? 'No students match your search/filter.'
            : 'No students yet. Click "Add Student" or "Bulk Import" to create accounts.';
        tbody.innerHTML = `<tr><td colspan="7" class="loader">${msg}</td></tr>`;
        updateBulkBar();
        return;
    }

    const today = new Date(); today.setHours(0,0,0,0);

    tbody.innerHTML = students.map(s => {
        const levels = studentEnrollRows[s.id] || [];
        const isAllPreview = levels.length > 0 && levels.every(r => r.access_level === 'preview');

        let statusBadge;
        const expired = s.expiry_date && new Date(s.expiry_date) < today;
        if (s.status === 'suspended') {
            statusBadge = `<span class="badge badge-red">Blocked</span>`;
        } else if (expired) {
            statusBadge = `<span class="badge badge-amber">Expired</span>`;
        } else if (isAllPreview) {
            statusBadge = `<span class="badge badge-orange">Preview mode</span>`;
        } else {
            statusBadge = `<span class="badge badge-green">Active</span>`;
        }

        const expiryText = s.expiry_date ? formatDate(s.expiry_date) : 'No expiry';
        const courses = studentCourses[s.id] || [];
        const courseCell = courses.length
            ? courses.map(c => `<span class="badge ${c.access_level === 'preview' ? 'badge-orange' : 'badge-blue'}" style="margin:2px 4px 2px 0;" title="${c.access_level === 'preview' ? 'Preview access' : 'Full access'}">${escapeHtml(c.name)}${c.access_level === 'preview' ? ' · Preview' : ''}</span>`).join('')
            : '<span style="color:var(--text-muted);">— none —</span>';

        return `
            <tr>
                <td><input type="checkbox" class="row-check" ${selectedIds.has(s.id) ? 'checked' : ''} onclick="toggleSelect('${s.id}', this)"></td>
                <td><div style="display:flex;align-items:center;gap:10px;">${studentAvatar(s)}<strong>${escapeHtml(s.full_name || '—')}</strong></div></td>
                <td>${escapeHtml(s.email || '—')}</td>
                <td>${courseCell}</td>
                <td>${statusBadge}</td>
                <td>${expiryText}</td>
                <td>
                    <div class="row-actions" style="overflow:visible;max-width:none;">
                        <button class="btn btn-ghost btn-sm" onclick="openFeedback('${s.id}')" style="color:var(--navy-800);border-color:#c7d2e4;">💬 Messages<span class="msg-badge" id="msgbadge-${s.id}" style="display:none;">0</span></button>
                        <button class="btn btn-ghost btn-sm" onclick="resetPw('${s.id}')">Reset PW</button>
                        <button class="btn btn-ghost btn-sm" onclick="openEdit('${s.id}')">Edit</button>
                        <select class="filter-select btn-sm" style="width:auto;" onchange="handleMoreAction(this,'${s.id}')">
                            <option value="">More ▾</option>
                            <option value="activity">Activity</option>
                            <option value="notices">Notices</option>
                            ${levels.length ? `<option value="accesslevel">${isAllPreview ? 'Switch to full access' : 'Switch to preview'}</option>` : ''}
                            <option value="toggle">${s.status === 'suspended' ? 'Activate' : 'Block'}</option>
                            <option value="resetmfa">Reset 2FA</option>
                            <option value="delete">Delete</option>
                        </select>
                    </div>
                </td>
            </tr>
        `;
    }).join('');
    updateBulkBar();
    updateMessageBadges(students.map(s => s.id));
}

// Unread student → staff items (messages + replies) per student, on the Messages button.
async function updateMessageBadges(studentIds) {
    if (!studentIds || !studentIds.length) return;
    try {
        const { data: { session } } = await db.auth.getSession();
        if (!session) return;
        const uid = session.user.id;

        // All notes for these students (id → student), plus which are student-initiated.
        const { data: notes } = await db.from('student_notes')
            .select('id, student_id, initiated_by').in('student_id', studentIds);
        const noteStudent = {};
        const msgNoteIds = [];
        (notes || []).forEach(n => { noteStudent[n.id] = n.student_id; if (n.initiated_by === 'student') msgNoteIds.push(n.id); });
        const noteIds = (notes || []).map(n => n.id);

        // Student replies in those threads.
        let replies = [];
        if (noteIds.length) {
            const r = await db.from('student_note_replies')
                .select('id, note_id').eq('author_role', 'student').in('note_id', noteIds);
            replies = r.data || [];
        }

        // What this admin has already read.
        const refIds = msgNoteIds.concat(replies.map(r => r.id));
        let readSet = new Set();
        if (refIds.length) {
            const rd = await db.from('notification_reads')
                .select('ref_id').eq('student_id', uid).in('kind', ['feedback', 'reply']).in('ref_id', refIds);
            readSet = new Set((rd.data || []).map(x => x.ref_id));
        }

        // Tally per student.
        const count = {};
        msgNoteIds.forEach(id => { if (!readSet.has(id)) count[noteStudent[id]] = (count[noteStudent[id]] || 0) + 1; });
        replies.forEach(r => { if (!readSet.has(r.id)) { const sid = noteStudent[r.note_id]; if (sid) count[sid] = (count[sid] || 0) + 1; } });

        studentIds.forEach(sid => {
            const el = document.getElementById('msgbadge-' + sid);
            if (!el) return;
            const n = count[sid] || 0;
            el.textContent = n > 9 ? '9+' : String(n);
            el.style.display = n ? 'inline-flex' : 'none';
        });
    } catch (e) { /* badges are non-critical */ }
}

// ── BULK SELECTION ──
function toggleSelect(id, cb) {
    if (cb.checked) selectedIds.add(id); else selectedIds.delete(id);
    updateBulkBar();
}

function toggleSelectAll(cb) {
    // Select/deselect every student on the current page.
    if (cb.checked) allStudents.forEach(s => selectedIds.add(s.id));
    else allStudents.forEach(s => selectedIds.delete(s.id));
    renderStudents(allStudents);
}

function clearSelection() {
    selectedIds.clear();
    const sa = document.getElementById('select-all');
    if (sa) sa.checked = false;
    renderStudents(allStudents);
}

function updateBulkBar() {
    const bar = document.getElementById('bulk-bar');
    const countEl = document.getElementById('bulk-count');
    if (!bar) return;
    bar.style.display = selectedIds.size > 0 ? 'flex' : 'none';
    if (countEl) countEl.textContent = selectedIds.size;
}

function selectedNames() {
    return allStudents.filter(s => selectedIds.has(s.id)).map(s => s.full_name || '—');
}

// Run an async action over each selected student, then refresh.
async function runBulk(actionFn, btnLabelEl) {
    const ids = [...selectedIds];
    let failed = 0;
    const warnings = [];
    const results = await Promise.allSettled(ids.map(id => actionFn(id)));
    results.forEach(r => {
        if (r.status === 'rejected') failed++;
        else if (r.value && r.value.warning) warnings.push(r.value.warning);
    });
    selectedIds.clear();
    const sa = document.getElementById('select-all'); if (sa) sa.checked = false;
    await loadStudents();
    if (failed) alert(`${failed} of ${ids.length} action(s) failed. Please review and try again.`);
    if (warnings.length) alert(warnings.join('\n\n'));
}

async function bulkSuspend() {
    if (selectedIds.size === 0) return;
    const ok = await confirmDialog({
        title: `Suspend ${selectedIds.size} student(s)?`,
        message: `These students will be blocked from logging in immediately:\n\n${selectedNames().slice(0, 8).join(', ')}${selectedIds.size > 8 ? '…' : ''}`,
        confirmText: 'Suspend', danger: true
    });
    if (!ok) return;
    await runBulk(id => apiRequest('PATCH', `/admin/update-student/${id}`, { status: 'suspended' }));
}

async function bulkActivate() {
    if (selectedIds.size === 0) return;
    const ok = await confirmDialog({
        title: `Activate ${selectedIds.size} student(s)?`,
        message: `These students will be able to log in again:\n\n${selectedNames().slice(0, 8).join(', ')}${selectedIds.size > 8 ? '…' : ''}`,
        confirmText: 'Activate'
    });
    if (!ok) return;
    await runBulk(id => apiRequest('PATCH', `/admin/update-student/${id}`, { status: 'active' }));
}

async function bulkDelete() {
    if (selectedIds.size === 0) return;
    const count = selectedIds.size;
    const ok = await confirmDialog({
        title: `Delete ${count} student(s)?`,
        message: `This permanently deletes these accounts AND everything tied to them — grades, attendance, tuition/payment records, diplomas, tickets, feedback, login history. This cannot be undone. If you only want to stop their access, use Suspend instead.\n\n${selectedNames().slice(0, 8).join(', ')}${count > 8 ? '…' : ''}`,
        confirmText: 'Continue', danger: true
    });
    if (!ok) return;
    const typed = prompt(`Last check — type DELETE in capitals to permanently delete ${count} student account(s):`);
    if (typed !== 'DELETE') {
        if (typed !== null) alert("That didn't match — nothing was deleted.");
        return;
    }
    await runBulk(id => apiRequest('DELETE', `/admin/delete-student/${id}`));
}

function openBulkExpiry() {
    if (selectedIds.size === 0) return;
    document.getElementById('bulk-expiry-alert').style.display = 'none';
    document.getElementById('bulk-expiry-date').value = '';
    openModal('bulk-expiry-modal');
}

async function applyBulkExpiry() {
    const btn = document.getElementById('bulk-expiry-btn');
    const expiry_date = document.getElementById('bulk-expiry-date').value || '';
    const count = selectedIds.size;
    const ok = await confirmDialog({
        title: `Set expiry for ${count} student(s)?`,
        message: expiry_date
            ? `All ${count} selected students will expire on ${formatDate(expiry_date)}.`
            : `Expiry will be REMOVED for all ${count} selected students (no expiry).`,
        confirmText: 'Apply'
    });
    if (!ok) return;
    btn.disabled = true; btn.textContent = 'Applying…';
    await runBulk(id => apiRequest('PATCH', `/admin/update-student/${id}`, { expiry_date }));
    btn.disabled = false; btn.textContent = 'Apply to Selected';
    closeModal('bulk-expiry-modal');
}

function escapeHtml(str) {
    if (!str) return '';
    return str.replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}

function formatDate(d) {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

// ── MODALS ──
function openModal(id) { document.getElementById(id).style.display = 'flex'; }
function closeModal(id) { document.getElementById(id).style.display = 'none'; }

// ── CREATE SINGLE ──
async function createSingleStudent(e) {
    e.preventDefault();
    const btn = document.getElementById('create-btn');
    const alert = document.getElementById('create-alert');
    alert.style.display = 'none';

    const full_name = document.getElementById('new-name').value.trim();
    const email = document.getElementById('new-email').value.trim();
    const expiry_date = document.getElementById('new-expiry').value || null;
    const course_ids = Array.from(document.querySelectorAll('#new-courses input[type="checkbox"]:checked')).map(c => c.value);

    if (!full_name || !email) {
        showModalAlert(alert, 'Please enter both name and email.', 'error');
        return;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        showModalAlert(alert, 'Please enter a valid email address — the student will receive their login details here.', 'error');
        return;
    }
    if (course_ids.length === 0) {
        showModalAlert(alert, 'Assign the student to at least one course.', 'error');
        return;
    }
    if (!ensureSafe(alert, [['Full Name', full_name], ['Email', email]])) return;

    btn.disabled = true; btn.textContent = 'Creating…';

    try {
        const res = await apiRequest('POST', '/admin/create-student', { full_name, email, expiry_date, course_ids });
        closeModal('create-modal');
        document.getElementById('single-form').reset();
        showCredentials([{ full_name: res.full_name, email: res.email, password: res.password, email_sent: res.email_sent }]);
        loadStudents();
    } catch (err) {
        showModalAlert(alert, err.message, 'error');
    } finally {
        btn.disabled = false; btn.textContent = 'Create Account';
    }
}

// ── BULK IMPORT ──
let bulkParsed = [];

function handleCsvUpload(e) {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
        const text = evt.target.result;
        bulkParsed = parseCsv(text);
        renderBulkPreview();
    };
    reader.readAsText(file);
}

function parseCsv(text) {
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    const result = [];
    let start = 0;
    if (lines[0] && /name|email/i.test(lines[0])) start = 1;
    for (let i = start; i < lines.length; i++) {
        const parts = lines[i].split(',').map(p => p.trim());
        if (parts.length >= 2 && parts[0] && parts[1]) {
            result.push({ full_name: parts[0], email: parts[1] });
        }
    }
    return result;
}

function renderBulkPreview() {
    const preview = document.getElementById('bulk-preview');
    if (bulkParsed.length === 0) {
        preview.innerHTML = `<div class="loader" style="color:var(--red)">No valid rows found. CSV format: Full Name, Email (one per line).</div>`;
        document.getElementById('bulk-create-btn').disabled = true;
        return;
    }
    preview.innerHTML = `
        <p style="margin-bottom:12px; font-weight:600;">${bulkParsed.length} student(s) ready to import:</p>
        <div class="preview-table-wrap">
            <table class="data-table">
                <thead><tr><th>Full Name</th><th>Email</th></tr></thead>
                <tbody>${bulkParsed.map(s => `<tr><td>${escapeHtml(s.full_name)}</td><td>${escapeHtml(s.email)}</td></tr>`).join('')}</tbody>
            </table>
        </div>
    `;
    document.getElementById('bulk-create-btn').disabled = false;
}

async function runBulkCreate() {
    const btn = document.getElementById('bulk-create-btn');
    const alert = document.getElementById('bulk-alert');
    alert.style.display = 'none';

    if (bulkParsed.length === 0) return;

    const badRow = bulkParsed.find(s => isUnsafeText(s.full_name) || isUnsafeText(s.email));
    if (badRow) {
        showModalAlert(alert, `Invalid format in row "${badRow.full_name || badRow.email}". Scripts or code are not allowed.`, 'error');
        return;
    }

    const expiry_date = document.getElementById('bulk-expiry').value || null;
    const course_id = document.getElementById('bulk-course').value || null;

    if (!course_id) {
        showModalAlert(alert, 'Please choose a course to enrol the imported students into.', 'error');
        return;
    }

    btn.disabled = true; btn.textContent = `Creating ${bulkParsed.length} accounts…`;

    try {
        const res = await apiRequest('POST', '/admin/bulk-create-students', {
            students: bulkParsed,
            expiry_date,
            course_id
        });

        closeModal('bulk-modal');
        bulkParsed = [];
        document.getElementById('bulk-preview').innerHTML = '';
        document.getElementById('csv-file').value = '';

        if (res.created.length > 0) {
            showCredentials(res.created);
        }
        if (res.failed_count > 0) {
            alert(`${res.failed_count} account(s) failed. Check for duplicate emails.`);
        }
        loadStudents();
    } catch (err) {
        showModalAlert(alert, err.message, 'error');
    } finally {
        btn.disabled = false; btn.textContent = 'Create All Accounts';
    }
}

// ── CREDENTIALS DISPLAY ──
function showCredentials(list) {
    const body = document.getElementById('creds-body');
    const showMail = list.some(c => c.email_sent !== undefined);
    const anyUnsent = list.some(c => c.email_sent === false);
    const mailCell = (c) => c.email_sent === undefined ? ''
        : (c.email_sent
            ? '<td><span class="badge badge-green">✅ Sent</span></td>'
            : '<td><span class="badge badge-red">⚠️ Not sent</span></td>');
    body.innerHTML = `
        <p class="creds-warning">⚠️ Save these credentials now — passwords are shown only once.${showMail ? ' A welcome email was sent automatically where shown below; hand over manually for any marked "Not sent."' : ' Hand them to the students.'}</p>
        ${anyUnsent ? '<div class="alert error" style="display:block;margin-bottom:12px;">Some welcome emails could not be sent (check the email address or Resend setup). Those students must be given their details manually.</div>' : ''}
        <div class="preview-table-wrap">
            <table class="data-table">
                <thead><tr><th>Name</th><th>Email</th><th>Password</th>${showMail ? '<th>Welcome email</th>' : ''}</tr></thead>
                <tbody>${list.map(c => `
                    <tr><td>${escapeHtml(c.full_name)}</td><td>${escapeHtml(c.email)}</td><td><code>${escapeHtml(c.password)}</code></td>${showMail ? mailCell(c) : ''}</tr>
                `).join('')}</tbody>
            </table>
        </div>
    `;
    window._lastCreds = list;
    openModal('creds-modal');
}

function downloadCredsCsv() {
    const list = window._lastCreds || [];
    let csv = 'Full Name,Email,Password\n';
    list.forEach(c => { csv += `"${c.full_name}","${c.email}","${c.password}"\n`; });
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mda-credentials-${new Date().toISOString().slice(0,10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
}

// ── EDIT ──
async function openEdit(id) {
    const s = allStudents.find(x => x.id === id);
    if (!s) return;
    document.getElementById('edit-id').value = s.id;
    document.getElementById('edit-name').value = s.full_name || '';
    document.getElementById('edit-status').value = s.status;
    document.getElementById('edit-expiry').value = s.expiry_date || '';
    document.getElementById('edit-alert').style.display = 'none';
    const emailField = document.getElementById('edit-email');
    emailField.value = s.email || '';
    document.getElementById('edit-email-original').value = s.email || '';
    openModal('edit-modal');
    // Confirm the actual sign-in email from auth (source of truth) — the profiles
    // copy can go stale, same check the admin-login editor already does.
    try {
        const r = await apiRequest('GET', `/admin/auth-email/${id}`);
        if (r && r.email) {
            emailField.value = r.email;
            document.getElementById('edit-email-original').value = r.email;
        }
    } catch (err) { /* fall back to the profile copy already shown */ }
}

async function saveEdit(e) {
    e.preventDefault();
    const btn = document.getElementById('edit-save-btn');
    const alert = document.getElementById('edit-alert');
    alert.style.display = 'none';

    const id = document.getElementById('edit-id').value;
    const full_name = document.getElementById('edit-name').value.trim();
    const status = document.getElementById('edit-status').value;
    const expiry_date = document.getElementById('edit-expiry').value || '';
    const email = document.getElementById('edit-email').value.trim();
    const emailChanged = email !== document.getElementById('edit-email-original').value;

    if (!ensureSafe(alert, [['Full Name', full_name]])) return;
    if (!email) { showModalAlert(alert, 'Enter the login email.', 'error'); return; }

    btn.disabled = true; btn.textContent = 'Saving…';

    try {
        if (emailChanged) {
            await apiRequest('POST', `/admin/update-user-email/${id}`, { email, full_name });
        }
        await apiRequest('PATCH', `/admin/update-student/${id}`, { full_name, status, expiry_date });
        closeModal('edit-modal');
        loadStudents();
    } catch (err) {
        showModalAlert(alert, err.message, 'error');
    } finally {
        btn.disabled = false; btn.textContent = 'Save Changes';
    }
}

// ── LOGIN ACTIVITY REPORT ──
function openNotices(id) {
    window.location.href = `warnings.html?id=${encodeURIComponent(id)}`;
}

// Teacher feedback — a running, dated log for this student.
function openFeedback(id) {
    window.location.href = `student-feedback.html?id=${encodeURIComponent(id)}`;
}

// Manually run the weekly attendance summary + grade warning check now.
async function runWarningsNow() {
    const ok = await confirmDialog({
        title: 'Run warnings now?',
        message: 'This sends every student their weekly attendance summary (lessons attended/missed), emails a grade warning to those below the minimum, and records each below-minimum case (viewable via "Notices"). Only sends once per student per week — safe to run more than once. Continue?',
        confirmText: 'Run now'
    });
    if (!ok) return;
    try {
        const res = await apiRequest('POST', '/admin/run-reminders', { force: false });
        const msg = `Checked ${res.active_students ?? '?'} active students. `
            + `Weekly attendance summaries sent: ${res.attendance_sent ?? 0}, grade warnings: ${res.grade_sent ?? 0}. `
            + `Records built: ${res.warnings_built ?? 0}, saved: ${res.warnings_recorded ?? 0}.`
            + (res.warnings_error ? ` ⚠️ INSERT ERROR: ${res.warnings_error}` : '')
            + (res.grade_error ? ` ⚠️ GRADE ERROR: ${res.grade_error}` : '');
        await confirmDialog({ title: 'Warnings run', message: msg, confirmText: 'OK', cancelText: 'Close' });
    } catch (err) {
        await confirmDialog({ title: "Couldn't run", message: err.message, confirmText: 'OK', cancelText: 'Close', danger: true });
    }
}
// One-off/occasional fix: apply the real login-level lock to every account
// already marked blocked. Needed once after the ban-sync feature shipped
// (older blocks predate it and were never locked at the login level, only
// kept out of the app itself) — safe to run again any time afterward.
async function resyncSuspensionBans() {
    const ok = await confirmDialog({
        title: 'Re-lock all blocked accounts?',
        message: 'Goes through every account currently marked Blocked and makes sure sign-in itself is also locked, not just access inside the app. Safe to run any time — accounts that are already locked are left as they are.',
        confirmText: 'Re-lock now'
    });
    if (!ok) return;
    try {
        const res = await apiRequest('POST', '/admin/resync-suspension-bans', {});
        let msg = `Checked ${res.total} blocked account(s). Locked: ${res.synced}.`;
        if (res.failed && res.failed.length) {
            msg += `\n\nCould not lock ${res.failed.length}:\n` + res.failed.map(f => `${f.full_name || f.id}: ${f.error}`).join('\n');
        }
        await confirmDialog({ title: 'Re-lock complete', message: msg, confirmText: 'OK', cancelText: 'Close' });
    } catch (err) {
        await confirmDialog({ title: "Couldn't re-lock accounts", message: err.message, confirmText: 'OK', cancelText: 'Close', danger: true });
    }
}

function openActivity(id) {
    window.location.href = `activity.html?id=${encodeURIComponent(id)}`;
}

// ── RESET 2FA (lockout recovery) ──
async function resetMfa(id) {
    const s = allStudents.find(x => x.id === id);
    const name = s ? (s.full_name || 'this student') : 'this student';
    const ok = await confirmDialog({
        title: `Reset 2FA for ${name}?`,
        message: 'This removes their two-factor authentication so they can log in with just their password (then set 2FA up again). Use this if they lost their authenticator app.',
        confirmText: 'Reset 2FA'
    });
    if (!ok) return;
    try {
        const r = await apiRequest('POST', `/admin/clear-mfa/${id}`);
        alert(r.removed ? '2FA has been reset for this student.' : 'This student had no 2FA set.');
    } catch (err) { alert(`Failed to reset 2FA: ${err.message}`); }
}

// ── BLOCK / ACTIVATE (suspend without deleting) ──
async function toggleStatus(id) {
    const s = allStudents.find(x => x.id === id);
    if (!s) return;
    const suspend = s.status !== 'suspended';
    const ok = await confirmDialog({
        title: suspend ? `Block ${s.full_name || 'this student'}?` : `Activate ${s.full_name || 'this student'}?`,
        message: suspend
            ? 'They will be blocked from logging in immediately. Their account and all data are kept — reactivate anytime (e.g. when payment resumes).'
            : 'They will be able to log in again right away.',
        confirmText: suspend ? 'Block' : 'Activate',
        danger: suspend
    });
    if (!ok) return;
    try {
        const res = await apiRequest('PATCH', `/admin/update-student/${id}`, { status: suspend ? 'suspended' : 'active' });
        if (res && res.warning) alert(res.warning);
        loadStudents();
    } catch (err) {
        alert(`Failed to update status: ${err.message}`);
    }
}

// ── PREVIEW / FULL ACCESS (every enrollment at once — same flip as the
// per-course roster toggle, for when it's quicker to do it from here) ──
async function toggleAccessLevel(id) {
    const rows = studentEnrollRows[id] || [];
    if (!rows.length) { alert('This student is not enrolled in any course yet.'); return; }
    const isAllPreview = rows.every(r => r.access_level === 'preview');
    const newLevel = isAllPreview ? 'full' : 'preview';
    const { error } = await db.from('course_enrollments')
        .update({ access_level: newLevel, attendance_tracked: newLevel === 'full' })
        .eq('student_id', id);
    if (error) { alert(`Failed to update access: ${error.message}`); return; }
    loadStudents();
}

// ── RESET PASSWORD ──
async function resetPw(id) {
    const s = allStudents.find(x => x.id === id);
    const name = s ? (s.full_name || 'this student') : 'this student';
    const ok = await confirmDialog({
        title: 'Reset password?',
        message: `A new password will be generated for ${name} and emailed to them. Their current password will stop working immediately.`,
        confirmText: 'Generate New Password'
    });
    if (!ok) return;
    try {
        const res = await apiRequest('POST', `/admin/reset-password/${id}`);
        showCredentials([{ full_name: name, email: (s && s.email) || '(unchanged)', password: res.new_password, emailed: res.emailed }]);
    } catch (err) {
        alert(`Failed to reset password: ${err.message}`);
    }
}

// ── DELETE ──
async function deleteStudent(id) {
    const s = allStudents.find(x => x.id === id);
    const name = s ? (s.full_name || 'this student') : 'this student';
    const ok = await confirmDialog({
        title: `Delete ${name}?`,
        message: 'This permanently deletes the student account AND everything tied to it — grades, attendance, tuition/payment records, diplomas, tickets, feedback, login history. This cannot be undone and cannot be recovered. If you only want to stop their access, use Block instead — that keeps every record intact.',
        confirmText: 'Continue',
        danger: true
    });
    if (!ok) return;
    const typed = prompt(`Last check — type the student's name exactly to confirm PERMANENT deletion:\n${name}`);
    if (typed !== name) {
        if (typed !== null) alert("That didn't match — nothing was deleted.");
        return;
    }
    try {
        await apiRequest('DELETE', `/admin/delete-student/${id}`);
        loadStudents();
    } catch (err) {
        alert(`Failed to delete: ${err.message}`);
    }
}

function showModalAlert(el, msg, type) {
    el.className = `alert ${type}`;
    el.textContent = msg;
    el.style.display = 'block';
}
