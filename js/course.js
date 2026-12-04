// Course detail — manage which subjects are in the course and who is enrolled.

let COURSE_ID = null;
let course = null;
let allSubjects = [];        // rooms
let courseSubjectIds = new Set();
let enrolledStudents = [];   // full objects of students enrolled in THIS course
let enrolledIds = new Set();
let enrollExpiry = {};       // student_id -> per-enrollment expires_at (date string), only for students who have one set
let enrollExpiryTarget = null;
let attendanceTracked = {};  // student_id -> does THIS enrollment count for attendance/reminders here (default true)
let accessLevel = {};        // student_id -> 'full' | 'preview' (browsing before enrolling; default 'full')
let courseBulkSelected = new Set();   // student ids ticked for bulk attendance-tracked actions
let stuMap = {};             // id -> student object (enrolled + search results)
let allOtherCourses = [];    // [{id, name}] every course except this one — options for "assign also to"
let crossEnroll = {};        // student_id -> [{course_id, name}] OTHER courses they're already enrolled in
let stuSearchTimer = null;
let allExams = [];           // [{id, title, type}]
let courseExamIds = new Set();
let allTeachers = [];        // staff profiles [{id, full_name}]
let courseTeacherIds = new Set();
let courseRecordings = [];   // assigned recordings [{id, title, recorded_date}]
let recPickMap = {};         // id -> recording object (from search results + assigned)
let recPickTimer = null;
let IS_SUPER = false;        // superadmin manages; admins (teachers) view only

function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}

async function initCourse(courseId, profile) {
    COURSE_ID = courseId;
    const { data, error } = await db.from('courses').select('id, name, description').eq('id', courseId).single();
    if (error || !data) {
        renderLayout('courses', 'Course', '', profile);
        document.getElementById('page-content').innerHTML =
            `<div class="empty-state"><h3>Course not found</h3><p>It may have been deleted. <a href="courses.html">Back to all courses</a>.</p></div>`;
        return;
    }
    course = data;
    IS_SUPER = profile.role === 'superadmin';
    renderLayout('courses', escapeHtml(data.name), IS_SUPER ? 'Manage subjects & enrolled students' : 'Subjects in this course', profile);

    const studentsPanel = IS_SUPER ? `
            <div class="panel" style="padding:22px;">
                <div class="section-title">Enrolled students <span class="count-pill" id="enrolled-count">0</span></div>
                <p class="hint" style="margin:-8px 0 12px;">Showing only students enrolled in this course. Search by name or email to find and enrol anyone else. Tick the checkbox on one or more rows to fix attendance-tracking on several at once — handy for a batch of students cross-enrolled here for access only.</p>
                <div class="search-box" style="margin:0 0 14px; min-width:0;">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                    <input type="text" id="student-search" placeholder="Search to find or add a student…" oninput="onStudentSearch()">
                </div>
                <div id="bulk-bar-zone"></div>
                <div id="students-list"><div class="loader">Loading…</div></div>
            </div>
            <div class="modal-overlay" id="enrollexp-modal">
                <div class="modal">
                    <div class="modal-head"><h3>Set enrollment expiry</h3><button class="modal-close" onclick="closeEnrollExpiryModal()">&times;</button></div>
                    <form onsubmit="saveEnrollExpiry(event)">
                        <div class="modal-body">
                            <div class="alert" id="enrollexp-alert" style="display:none;"></div>
                            <p id="enrollexp-context" style="font-size:14px;color:var(--text-muted);margin-bottom:14px;"></p>
                            <div class="form-field">
                                <label>Expiry date</label>
                                <input type="date" id="enrollexp-input">
                                <div class="hint">Optional. Leave empty for no personal expiry — only the course's own expiry (if any) applies. This affects only this one student on this one course.</div>
                            </div>
                        </div>
                        <div class="modal-foot">
                            <button type="button" class="btn btn-ghost" onclick="closeEnrollExpiryModal()">Cancel</button>
                            <button type="submit" class="btn btn-primary" id="enrollexp-save">Save</button>
                        </div>
                    </form>
                </div>
            </div>` : '';

    document.getElementById('page-content').innerHTML = `
        <style>
            .pill-label { font-size: 11px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--text-muted); margin-bottom: 7px; }
            .pill-zone { display: flex; flex-wrap: wrap; gap: 8px; align-content: flex-start; min-height: 46px; max-height: 190px; overflow-y: auto; padding: 11px; border: 1.5px dashed var(--border); border-radius: 12px; }
            .pill-zone-assigned { background: #fbfcfe; border-style: solid; }
            .pill { display: inline-flex; align-items: center; gap: 6px; padding: 7px 13px; border-radius: 999px; font-size: 13px; font-weight: 600; cursor: pointer; user-select: none; transition: transform .06s, background .12s; }
            .pill:active { transform: scale(.96); }
            .pill-assigned { background: #fdecf3; color: #b91c5c; border: 1.5px solid #f3c6d9; }
            .pill-assigned:hover { background: #fbdbe8; }
            .pill-available { background: #f1f5f9; color: var(--text); border: 1.5px solid var(--border); }
            .pill-available:hover { background: #eaf1fb; border-color: #9cc0f0; }
            .pill .x { font-weight: 800; opacity: .55; }
            .pill .plus { font-weight: 800; opacity: .5; font-size: 15px; line-height: 1; }
            .pill-empty { font-size: 13px; color: var(--text-muted); padding: 5px 2px; }
        </style>
        <a class="back-link" href="courses.html">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/></svg>
            All Courses
        </a>
        <div class="card-grid" style="grid-template-columns: ${IS_SUPER ? '1fr 1fr' : '1fr'}; align-items:start;">
            <div style="display:flex; flex-direction:column; gap:18px;">
                <div class="panel" style="padding:22px;">
                    <div class="section-title">Subjects in this course</div>
                    <p class="hint" style="margin:-8px 0 14px;">${IS_SUPER ? 'Toggle which subjects belong to this course. Subjects come from your existing list.' : 'Subjects included in this course.'}</p>
                    <div id="subjects-list"><div class="loader">Loading…</div></div>
                </div>
                <div class="panel" style="padding:22px;">
                    <div class="section-title">Exams in this course</div>
                    <p class="hint" style="margin:-8px 0 12px;">Assign general exams to this course — enrolled students will see them.</p>
                    <div class="search-box" style="margin:0 0 12px; min-width:0;">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                        <input type="text" id="exam-search" placeholder="Search exams by title…" oninput="renderCourseExams()">
                    </div>
                    <div id="course-exams-list"><div class="loader">Loading…</div></div>
                </div>
                <div class="panel" style="padding:22px;">
                    <div class="section-title">Teachers on this course</div>
                    <p class="hint" style="margin:-8px 0 12px;">Assign the staff who teach this course — students will rate &amp; give feedback on each of them.</p>
                    <div id="course-teachers-list"><div class="loader">Loading…</div></div>
                </div>
                <div class="panel" style="padding:22px;">
                    <div class="section-title">Zoom recordings in this course</div>
                    <p class="hint" style="margin:-8px 0 12px;">Assign recordings to this course — enrolled students will see them.</p>
                    <div class="pill-label">In this course</div>
                    <div class="pill-zone pill-zone-assigned" id="course-recs-assigned"><div class="loader">Loading…</div></div>
                    <div class="pill-label" style="margin-top:14px;">Add a recording</div>
                    <div class="search-box" style="margin:0 0 10px; min-width:0;">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                        <input type="text" id="rec-pick-search" placeholder="Search recordings by title…" oninput="onRecPickSearch()">
                    </div>
                    <div class="pill-zone" id="course-recs-results"><span class="pill-empty">Type a title to find recordings to add.</span></div>
                </div>
                <div class="panel" style="padding:22px;">
                    <div class="section-title">Attendance</div>
                    <p class="hint" style="margin:-8px 0 14px;">Open a class to mark who attended — everyone starts present, then flip absentees. The date locks to today. Students see only their own attendance and percentage.</p>
                    <a class="btn btn-primary" href="attendance.html?course=${encodeURIComponent(COURSE_ID)}">Open Attendance Sheet →</a>
                </div>
            </div>
            ${studentsPanel}
        </div>
    `;

    await loadData();
}

async function loadData() {
    const [subRes, csRes, exRes, ecRes] = await Promise.all([
        db.from('rooms').select('id, name').order('order_index', { ascending: true }),
        db.from('course_subjects').select('room_id').eq('course_id', COURSE_ID),
        db.from('exams').select('id, title, type').order('created_at', { ascending: false }),
        db.from('exam_courses').select('exam_id').eq('course_id', COURSE_ID)
    ]);
    allSubjects = subRes.data || [];
    courseSubjectIds = new Set((csRes.data || []).map(r => r.room_id));
    renderSubjects();

    allExams = exRes.data || [];
    courseExamIds = new Set((ecRes.data || []).map(r => r.exam_id));
    renderCourseExams();

    // Teachers (staff) assigned to this course.
    const [staffRes, ctRes] = await Promise.all([
        db.from('profiles').select('id, full_name').in('role', ['admin', 'superadmin']).order('full_name', { ascending: true }),
        db.from('course_teachers').select('teacher_id').eq('course_id', COURSE_ID)
    ]);
    allTeachers = staffRes.data || [];
    courseTeacherIds = new Set((ctRes.data || []).map(r => r.teacher_id));
    renderCourseTeachers();

    // Recordings assigned to this course (search-to-add for the rest, since recordings grow large).
    const recLinks = await db.from('recording_courses').select('recording_id').eq('course_id', COURSE_ID);
    const recIds = [...new Set((recLinks.data || []).map(r => r.recording_id))];
    courseRecordings = [];
    if (recIds.length) {
        const rr = await db.from('recordings').select('id, title, recorded_date').in('id', recIds);
        courseRecordings = rr.data || [];
    }
    courseRecordings.forEach(r => { recPickMap[r.id] = r; });
    renderCourseRecAssigned();
    runRecPickSearch();   // show the most recent recordings to add, by default

    // Enrolment is superadmin-only. Load ONLY the enrolled students (the roster);
    // adding others is search-driven so the panel scales to thousands across schools.
    if (IS_SUPER) {
        let enrRes = await db.from('course_enrollments').select('student_id, expires_at, attendance_tracked, access_level').eq('course_id', COURSE_ID);
        if (enrRes.error) {
            // access_level column doesn't exist yet (migration not applied) — fall back
            // so the roster still loads; access_level just defaults to 'full'.
            enrRes = await db.from('course_enrollments').select('student_id, expires_at, attendance_tracked').eq('course_id', COURSE_ID);
        }
        if (enrRes.error) {
            // attendance_tracked column doesn't exist yet either — fall back further;
            // attendance_tracked just defaults true.
            enrRes = await db.from('course_enrollments').select('student_id, expires_at').eq('course_id', COURSE_ID);
        }
        const ids = [...new Set((enrRes.data || []).map(r => r.student_id))];
        enrolledIds = new Set(ids);
        enrollExpiry = {};
        attendanceTracked = {};
        accessLevel = {};
        (enrRes.data || []).forEach(r => {
            if (r.expires_at) enrollExpiry[r.student_id] = r.expires_at;
            attendanceTracked[r.student_id] = r.attendance_tracked !== false;
            accessLevel[r.student_id] = r.access_level || 'full';
        });
        enrolledStudents = [];

        // Every OTHER course (dropdown options) + where each of these students is
        // already enrolled elsewhere, so cross-course assignment needs no tab-switching.
        const [coursesRes, crossRes] = await Promise.all([
            db.from('courses').select('id, name').neq('id', COURSE_ID).order('name', { ascending: true }),
            ids.length
                ? db.from('course_enrollments').select('student_id, course_id').in('student_id', ids).neq('course_id', COURSE_ID)
                : Promise.resolve({ data: [] })
        ]);
        allOtherCourses = coursesRes.data || [];
        const courseNameById = {};
        allOtherCourses.forEach(c => { courseNameById[c.id] = c.name; });
        crossEnroll = {};
        (crossRes.data || []).forEach(r => {
            (crossEnroll[r.student_id] ||= []).push({ course_id: r.course_id, name: courseNameById[r.course_id] || 'Course' });
        });

        if (ids.length) {
            let res = await db.from('profiles').select('id, full_name, status, email').in('id', ids).order('full_name', { ascending: true });
            if (res.error && /email/i.test(res.error.message || '')) {
                res = await db.from('profiles').select('id, full_name, status').in('id', ids).order('full_name', { ascending: true });
            }
            enrolledStudents = res.data || [];
        }
        enrolledStudents.forEach(s => { stuMap[s.id] = s; });
        renderStudents();
    }
}

// ── EXAMS IN THIS COURSE (two-zone pill picker, click to move) ──
function renderCourseExams() {
    const el = document.getElementById('course-exams-list');
    if (!el) return;
    if (allExams.length === 0) {
        el.innerHTML = `<div class="empty-state" style="padding:18px;"><p>No exams exist yet. Create some in the Exams section first.</p></div>`;
        return;
    }
    const q = (document.getElementById('exam-search')?.value || '').toLowerCase();
    const assigned = allExams.filter(e => courseExamIds.has(e.id));
    const available = allExams.filter(e => !courseExamIds.has(e.id) && (e.title || '').toLowerCase().includes(q));

    const assignedHtml = assigned.length
        ? assigned.map(e => `<span class="pill pill-assigned" onclick="toggleExam('${e.id}')" title="Click to remove from this course">${escapeHtml(e.title)} <span class="x">✕</span></span>`).join('')
        : `<span class="pill-empty">No exams assigned yet — click one below to add it.</span>`;

    const availHtml = available.length
        ? available.map(e => `<span class="pill pill-available" onclick="toggleExam('${e.id}')" title="Click to add to this course">${escapeHtml(e.title)} <span class="plus">+</span></span>`).join('')
        : `<span class="pill-empty">${q ? 'No exams match your search.' : 'All exams are already assigned.'}</span>`;

    el.innerHTML = `
        <div class="pill-label">In this course</div>
        <div class="pill-zone pill-zone-assigned">${assignedHtml}</div>
        <div class="pill-label" style="margin-top:14px;">Available — click to add</div>
        <div class="pill-zone">${availHtml}</div>`;
}

async function toggleExam(examId) {
    if (courseExamIds.has(examId)) {
        const ex = allExams.find(x => x.id === examId);
        const ok = await confirmDialog({
            title: 'Remove exam from this course?',
            message: `"${ex ? ex.title : 'This exam'}" will stop counting toward this course's grade. The exam itself and any scores are kept — you can add it back any time.`,
            confirmText: 'Remove'
        });
        if (!ok) return;
        const { error } = await db.from('exam_courses').delete().eq('course_id', COURSE_ID).eq('exam_id', examId);
        if (error) { alert(`Failed: ${error.message}`); return; }
        courseExamIds.delete(examId);
    } else {
        // Upsert + ignoreDuplicates: if it's already linked (a stale local cache —
        // another tab, a double-click), that's not a real failure, just resync.
        const { error } = await db.from('exam_courses')
            .upsert({ course_id: COURSE_ID, exam_id: examId }, { onConflict: 'course_id,exam_id', ignoreDuplicates: true });
        if (error) { alert(`Failed: ${error.message}`); return; }
        courseExamIds.add(examId);
    }
    renderCourseExams();
}

// ── TEACHERS ON THIS COURSE (two-zone pill picker) ──
function renderCourseTeachers() {
    const el = document.getElementById('course-teachers-list');
    if (!el) return;
    if (allTeachers.length === 0) {
        el.innerHTML = `<div class="empty-state" style="padding:18px;"><p>No staff accounts exist yet. Create teachers in the Admins section first.</p></div>`;
        return;
    }
    const assigned = allTeachers.filter(t => courseTeacherIds.has(t.id));
    const available = allTeachers.filter(t => !courseTeacherIds.has(t.id));
    const nm = t => escapeHtml(t.full_name || '(no name)');
    const assignedHtml = assigned.length
        ? assigned.map(t => `<span class="pill pill-assigned" onclick="toggleTeacher('${t.id}')" title="Click to remove from this course">${nm(t)} <span class="x">✕</span></span>`).join('')
        : `<span class="pill-empty">No teachers assigned yet — click one below to add.</span>`;
    const availHtml = available.length
        ? available.map(t => `<span class="pill pill-available" onclick="toggleTeacher('${t.id}')" title="Click to add to this course">${nm(t)} <span class="plus">+</span></span>`).join('')
        : `<span class="pill-empty">All staff are already assigned.</span>`;
    el.innerHTML = `
        <div class="pill-label">On this course</div>
        <div class="pill-zone pill-zone-assigned">${assignedHtml}</div>
        <div class="pill-label" style="margin-top:14px;">Available — click to add</div>
        <div class="pill-zone">${availHtml}</div>`;
}

async function toggleTeacher(teacherId) {
    if (courseTeacherIds.has(teacherId)) {
        const t = allTeachers.find(x => x.id === teacherId);
        const ok = await confirmDialog({
            title: 'Remove teacher from this course?',
            message: `${t ? (t.full_name || 'This staff member') : 'This staff member'} will no longer be listed as teaching this course. Their account and any feedback already given are kept.`,
            confirmText: 'Remove'
        });
        if (!ok) return;
        const { error } = await db.from('course_teachers').delete().eq('course_id', COURSE_ID).eq('teacher_id', teacherId);
        if (error) { alert(`Failed: ${error.message}`); return; }
        courseTeacherIds.delete(teacherId);
    } else {
        const t = allTeachers.find(x => x.id === teacherId);
        const { error } = await db.from('course_teachers').insert({ course_id: COURSE_ID, teacher_id: teacherId, teacher_name: t ? (t.full_name || null) : null });
        if (error) { alert(`Failed: ${error.message}`); return; }
        courseTeacherIds.add(teacherId);
    }
    renderCourseTeachers();
}

// ── RECORDINGS IN THIS COURSE (assigned pills + search-to-add) ──
function fmtRecDate(d) { return d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : ''; }

function renderCourseRecAssigned() {
    const el = document.getElementById('course-recs-assigned');
    if (!el) return;
    if (courseRecordings.length === 0) {
        el.innerHTML = `<span class="pill-empty">No recordings assigned yet — search below to add.</span>`;
        return;
    }
    const sorted = [...courseRecordings].sort((a, b) => (b.recorded_date || '').localeCompare(a.recorded_date || ''));
    el.innerHTML = sorted.map(r => `
        <span class="pill pill-assigned" onclick="toggleCourseRecording('${r.id}')" title="Click to remove from this course">${escapeHtml(r.title)} <span style="opacity:.6;font-weight:500;">· ${fmtRecDate(r.recorded_date)}</span> <span class="x">✕</span></span>`).join('');
}

function onRecPickSearch() {
    clearTimeout(recPickTimer);
    recPickTimer = setTimeout(runRecPickSearch, 300);
}

async function runRecPickSearch() {
    const el = document.getElementById('course-recs-results');
    if (!el) return;
    const term = (document.getElementById('rec-pick-search').value || '').replace(/[%,()]/g, ' ').trim();
    el.innerHTML = `<span class="pill-empty">Searching…</span>`;
    // Newest first. With no search term we show the most recent few; searching finds older ones.
    let q = db.from('recordings').select('id, title, recorded_date').eq('kind', 'zoom');
    if (term) q = q.ilike('title', `%${term}%`);
    const { data, error } = await q.order('recorded_date', { ascending: false }).limit(term ? 30 : 12);
    if (error) { el.innerHTML = `<span class="pill-empty" style="color:var(--red)">${escapeHtml(error.message)}</span>`; return; }
    const assigned = new Set(courseRecordings.map(r => r.id));
    const avail = (data || []).filter(r => !assigned.has(r.id));
    avail.forEach(r => { recPickMap[r.id] = r; });
    if (avail.length === 0) { el.innerHTML = `<span class="pill-empty">${term ? 'No recordings match.' : 'No more recordings to add.'}</span>`; return; }
    const hint = term ? '' : `<div class="pill-empty" style="width:100%;margin:0 0 2px;">Most recent recordings — type a title to find older ones.</div>`;
    el.innerHTML = hint + avail.map(r => `
        <span class="pill pill-available" onclick="toggleCourseRecording('${r.id}')" title="Click to add to this course">${escapeHtml(r.title)} <span style="opacity:.55;font-weight:500;">· ${fmtRecDate(r.recorded_date)}</span> <span class="plus">+</span></span>`).join('');
}

async function toggleCourseRecording(recId) {
    const isAssigned = courseRecordings.some(r => r.id === recId);
    if (isAssigned) {
        const rec = courseRecordings.find(r => r.id === recId);
        const ok = await confirmDialog({
            title: 'Remove recording from this course?',
            message: `"${rec ? rec.title : 'This recording'}" will no longer be visible to students in this course. The recording itself is kept and can be added back any time.`,
            confirmText: 'Remove'
        });
        if (!ok) return;
        const { error } = await db.from('recording_courses').delete().eq('course_id', COURSE_ID).eq('recording_id', recId);
        if (error) { alert(`Failed: ${error.message}`); return; }
        courseRecordings = courseRecordings.filter(r => r.id !== recId);
    } else {
        const { error } = await db.from('recording_courses').insert({ course_id: COURSE_ID, recording_id: recId });
        if (error) { alert(`Failed: ${error.message}`); return; }
        if (recPickMap[recId]) courseRecordings.push(recPickMap[recId]);
    }
    renderCourseRecAssigned();
    runRecPickSearch();
}

// ── SUBJECTS ──
function renderSubjects() {
    const el = document.getElementById('subjects-list');

    if (allSubjects.length === 0) {
        el.innerHTML = `<div class="empty-state" style="padding:24px;"><p>No subjects exist yet. Create some in the Subjects section first.</p></div>`;
        return;
    }
    el.innerHTML = `<div class="list-rows">${allSubjects.map(s => {
        const inCourse = courseSubjectIds.has(s.id);
        return `
            <div class="list-row">
                <div class="lr-body"><div class="lr-title">${escapeHtml(s.name)}</div></div>
                <div class="lr-actions">
                    ${inCourse ? `<button class="btn btn-ghost btn-sm" onclick="openSubject('${s.id}')">Manage</button>` : ''}
                    <button class="btn btn-sm ${inCourse ? 'btn-danger' : 'btn-primary'}" onclick="toggleSubject('${s.id}')">
                        ${inCourse ? 'Remove' : 'Add'}
                    </button>
                </div>
            </div>`;
    }).join('')}</div>`;
}

function openSubject(id) {
    window.location.href = `subject.html?id=${encodeURIComponent(id)}`;
}

async function toggleSubject(roomId) {
    if (courseSubjectIds.has(roomId)) {
        const room = allSubjects.find(x => x.id === roomId);
        const ok = await confirmDialog({
            title: 'Remove subject from this course?',
            message: `"${room ? room.name : 'This subject'}" and its presentations/lectures/quizzes will no longer be visible to students enrolled in this course. The subject itself and its content are kept and can be added back any time.`,
            confirmText: 'Remove'
        });
        if (!ok) return;
        const { error } = await db.from('course_subjects').delete().eq('course_id', COURSE_ID).eq('room_id', roomId);
        if (error) { alert(`Failed: ${error.message}`); return; }
        courseSubjectIds.delete(roomId);
    } else {
        const { error } = await db.from('course_subjects').insert({ course_id: COURSE_ID, room_id: roomId });
        if (error) { alert(`Failed: ${error.message}`); return; }
        courseSubjectIds.add(roomId);
    }
    renderSubjects();
}

// ── STUDENTS / ENROLLMENT (enrolled roster by default; search to add anyone) ──
function _studentRows(list) {
    return `<div class="list-rows">${list.map(s => {
        const enrolled = enrolledIds.has(s.id);
        const suspended = s.status === 'suspended';
        const exp = enrollExpiry[s.id];
        const others = enrolled ? (crossEnroll[s.id] || []) : [];
        const assignable = enrolled ? allOtherCourses.filter(c => !others.some(o => o.course_id === c.id)) : [];
        const tracked = attendanceTracked[s.id] !== false;
        const preview = enrolled && accessLevel[s.id] === 'preview';
        return `
            <div class="list-row">
                ${enrolled ? `<input type="checkbox" class="bulk-check" style="margin-top:4px;width:16px;height:16px;cursor:pointer;" ${courseBulkSelected.has(s.id) ? 'checked' : ''} onchange="toggleBulkSelect('${s.id}', this.checked)" title="Select for bulk attendance actions">` : ''}
                <div class="lr-body">
                    <div class="lr-title">${escapeHtml(s.full_name || '—')}</div>
                    ${s.email ? `<div class="lr-sub">${escapeHtml(s.email)}</div>` : ''}
                    ${suspended ? '<div class="lr-sub" style="margin-top:3px;"><span class="badge badge-red">Blocked</span></div>' : ''}
                    ${enrolled && !preview ? `<div class="lr-sub">${exp ? `Access to this course expires ${escapeHtml(exp)}` : 'No personal expiry on this course'}</div>` : ''}
                    ${enrolled && !tracked ? `<div class="lr-sub" style="margin-top:3px;"><span class="badge badge-blue">Access only — excluded from attendance &amp; reminders here</span></div>` : ''}
                    ${preview ? `<div class="lr-sub" style="margin-top:3px;"><span class="badge badge-orange">Preview only — browsing before enrolling, can’t open real content</span></div>` : ''}
                    ${others.length ? `<div class="lr-sub" style="margin-top:3px;">Also enrolled in: ${others.map(o => `<span class="badge badge-blue" style="margin:1px 3px 1px 0;">${escapeHtml(o.name)}</span>`).join('')}</div>` : ''}
                </div>
                <div class="lr-actions">
                    ${enrolled && assignable.length ? `<select class="filter-select" style="height:34px;font-size:12.5px;" onchange="assignToAdditionalCourse('${s.id}', this)">
                        <option value="">Assign also to…</option>
                        ${assignable.map(c => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join('')}
                    </select>` : ''}
                    ${enrolled ? `<button class="btn btn-sm ${preview ? 'btn-primary' : 'btn-ghost'}" onclick="setAccessLevel('${s.id}', '${preview ? 'full' : 'preview'}')" title="${preview ? 'She paid — give her normal full access on this same enrollment' : 'Switch this existing enrollment to preview-only — locked content, no new enrollment needed'}">${preview ? 'Upgrade to full access' : 'Switch to Preview'}</button>` : ''}
                    ${enrolled && !preview ? `<button class="btn btn-ghost btn-sm" onclick="toggleAttendanceTracked('${s.id}')" title="Toggle whether this enrollment counts toward THIS course's attendance sheet and attendance reminder emails">${tracked ? 'Exclude from attendance' : 'Include in attendance'}</button>` : ''}
                    ${enrolled && !preview ? `<button class="btn btn-ghost btn-sm" onclick="openEnrollExpiry('${s.id}')">${exp ? 'Change expiry' : 'Set expiry'}</button>` : ''}
                    ${enrolled
                        ? `<button class="btn btn-sm btn-danger" onclick="toggleEnroll('${s.id}')">Remove</button>`
                        : `<button class="btn btn-sm btn-ghost" onclick="enrolPreview('${s.id}')" title="She can see this course's subjects/exams/lectures, faded and locked, before buying">Enrol (Preview)</button>
                           <button class="btn btn-sm btn-primary" onclick="toggleEnroll('${s.id}')">Enrol</button>`}
                </div>
            </div>`;
    }).join('')}</div>`;
}

// Enrol an already-enrolled student into one more course, right from this roster —
// no need to open that other course's page to do it.
async function assignToAdditionalCourse(studentId, selectEl) {
    const courseId = selectEl.value;
    if (!courseId) return;
    selectEl.disabled = true;
    // Cross-enrollment is for access only (e.g. watching another branch's recorded
    // lectures) — it should never count toward THAT course's in-person attendance
    // or attendance reminder emails, so it doesn't inflate/distort that roster.
    const { error } = await db.from('course_enrollments').insert({ course_id: courseId, student_id: studentId, attendance_tracked: false });
    selectEl.disabled = false;
    // A duplicate-key error just means they were already enrolled there (e.g. a
    // stale view) — not a real failure, just resync instead of alerting on it.
    if (error && !/duplicate key/i.test(error.message || '')) { alert(`Failed: ${error.message}`); selectEl.value = ''; return; }
    const course = allOtherCourses.find(c => c.id === courseId);
    if (course && !(crossEnroll[studentId] || []).some(o => o.course_id === courseId)) {
        (crossEnroll[studentId] ||= []).push({ course_id: courseId, name: course.name });
    }
    renderStudents();
}

// Flip whether an existing enrollment on THIS course counts toward its attendance
// sheet / attendance reminder emails — for fixing enrollments that predate this
// flag, or any access-only case that doesn't fit the automatic cross-enroll path.
async function toggleAttendanceTracked(studentId) {
    const next = !(attendanceTracked[studentId] !== false);
    const { error } = await db.from('course_enrollments')
        .update({ attendance_tracked: next }).eq('course_id', COURSE_ID).eq('student_id', studentId);
    if (error) { alert(`Failed: ${error.message}`); return; }
    attendanceTracked[studentId] = next;
    if ((document.getElementById('student-search')?.value || '').trim()) runStudentSearch();
    else renderStudents();
}

// ── BULK ATTENDANCE-TRACKED ACTIONS (fix several cross-enrolled students at once) ──
function toggleBulkSelect(studentId, checked) {
    if (checked) courseBulkSelected.add(studentId); else courseBulkSelected.delete(studentId);
    renderBulkBar();
}

function clearBulkSelect() {
    courseBulkSelected.clear();
    if ((document.getElementById('student-search')?.value || '').trim()) runStudentSearch();
    else renderStudents();
}

function renderBulkBar() {
    const el = document.getElementById('bulk-bar-zone');
    if (!el) return;
    const n = courseBulkSelected.size;
    if (n === 0) { el.innerHTML = ''; return; }
    el.innerHTML = `
        <div class="bulk-bar" style="margin-bottom:14px;">
            <div class="bulk-count"><strong>${n}</strong> student${n === 1 ? '' : 's'} selected</div>
            <div class="bulk-actions">
                <button class="btn btn-ghost btn-sm" onclick="clearBulkSelect()">Clear</button>
                <button class="btn btn-ghost btn-sm" onclick="bulkSetAttendanceTracked(true)">Include in attendance</button>
                <button class="btn btn-danger-solid btn-sm" onclick="bulkSetAttendanceTracked(false)">Exclude from attendance</button>
            </div>
        </div>`;
}

async function bulkSetAttendanceTracked(tracked) {
    const ids = [...courseBulkSelected];
    if (!ids.length) return;
    const names = ids.map(id => (stuMap[id] && stuMap[id].full_name) || 'Unknown').join(', ');
    const ok = await confirmDialog({
        title: tracked ? 'Include selected students in attendance?' : 'Exclude selected students from attendance?',
        message: tracked
            ? `These ${ids.length} student(s) will count again toward this course's attendance sheet and weekly attendance reminder emails:\n${names}`
            : `These ${ids.length} student(s) will stop counting toward this course's attendance sheet and weekly attendance reminder emails — their enrollment itself is unaffected, only attendance tracking:\n${names}`,
        confirmText: tracked ? 'Include in attendance' : 'Exclude from attendance',
        danger: !tracked
    });
    if (!ok) return;

    const { data, error } = await db.from('course_enrollments')
        .update({ attendance_tracked: tracked }).eq('course_id', COURSE_ID).in('student_id', ids)
        .select('student_id');
    if (error) { alert(`Failed: ${error.message}`); return; }
    if (!data || data.length !== ids.length) {
        alert(`Only ${data ? data.length : 0} of ${ids.length} were updated — please check and retry for the rest.`);
    }
    ids.forEach(id => { attendanceTracked[id] = tracked; });
    courseBulkSelected.clear();
    if ((document.getElementById('student-search')?.value || '').trim()) runStudentSearch();
    else renderStudents();
}

// Default view = the enrolled roster (no global list).
function renderStudents() {
    const el = document.getElementById('students-list');
    if (!el) return;
    renderBulkBar();
    document.getElementById('enrolled-count').textContent = enrolledIds.size;
    if ((document.getElementById('student-search')?.value || '').trim()) return;  // a search is showing
    const sorted = [...enrolledStudents].sort((a, b) => (a.full_name || '').localeCompare(b.full_name || ''));
    el.innerHTML = sorted.length
        ? _studentRows(sorted)
        : `<div class="empty-state" style="padding:24px;"><p>No students enrolled yet. Search above to find and enrol students, or enrol a whole intake from <strong>Students → Bulk Import</strong>.</p></div>`;
}

function onStudentSearch() {
    clearTimeout(stuSearchTimer);
    stuSearchTimer = setTimeout(runStudentSearch, 300);
}

async function runStudentSearch() {
    const el = document.getElementById('students-list');
    renderBulkBar();
    const term = (document.getElementById('student-search').value || '').replace(/[%,()]/g, ' ').trim();
    if (!term) { renderStudents(); return; }
    el.innerHTML = `<div class="loader">Searching…</div>`;
    let res = await db.from('profiles').select('id, full_name, status, email').eq('role', 'student')
        .or(`full_name.ilike.%${term}%,email.ilike.%${term}%`).order('full_name', { ascending: true }).limit(30);
    if (res.error && /email/i.test(res.error.message || '')) {
        res = await db.from('profiles').select('id, full_name, status').eq('role', 'student')
            .ilike('full_name', `%${term}%`).order('full_name', { ascending: true }).limit(30);
    }
    if (res.error) { el.innerHTML = `<div class="loader" style="color:var(--red)">${escapeHtml(res.error.message)}</div>`; return; }
    const results = res.data || [];
    results.forEach(s => { stuMap[s.id] = s; });
    el.innerHTML = results.length ? _studentRows(results) : `<div class="loader">No students match "${escapeHtml(term)}".</div>`;
}

async function toggleEnroll(studentId) {
    if (enrolledIds.has(studentId)) {
        // Unenrolling is a hard delete — it permanently erases this enrollment's
        // history (including its original enrollment date) and cannot be undone
        // by re-enrolling, which just starts a brand new record from today. One
        // misclick here was already a real incident, so this now requires two
        // separate, deliberate confirmations before anything is touched.
        const s = stuMap[studentId];
        const name = s ? (s.full_name || 'this student') : 'this student';
        const ok = await confirmDialog({
            title: `Unenroll ${name}?`,
            message: `They lose access to this course immediately. This permanently deletes the enrollment record — including its original enrollment date — it is NOT recoverable, and re-enrolling later creates a brand new record starting from today, not the original date.`,
            confirmText: 'Continue',
            danger: true
        });
        if (!ok) return;
        const typed = prompt(`Last check — type the student's name exactly to confirm permanent removal:\n${name}`);
        if (typed !== name) {
            if (typed !== null) alert("That didn't match — nothing was removed.");
            return;
        }
        const { error } = await db.from('course_enrollments').delete().eq('course_id', COURSE_ID).eq('student_id', studentId);
        if (error) { alert(`Failed: ${error.message}`); return; }
        enrolledIds.delete(studentId);
        delete enrollExpiry[studentId];
        enrolledStudents = enrolledStudents.filter(s => s.id !== studentId);
    } else {
        const { error } = await db.from('course_enrollments').insert({ course_id: COURSE_ID, student_id: studentId });
        if (error) { alert(`Failed: ${error.message}`); return; }
        enrolledIds.add(studentId);
        accessLevel[studentId] = 'full';
        if (stuMap[studentId] && !enrolledStudents.some(s => s.id === studentId)) enrolledStudents.push(stuMap[studentId]);
    }
    document.getElementById('enrolled-count').textContent = enrolledIds.size;
    // Refresh: if a search is active, re-render results (button labels flip); else show roster.
    if ((document.getElementById('student-search')?.value || '').trim()) runStudentSearch();
    else renderStudents();
}

// Enrol someone who's considering this course but hasn't bought it yet. She'll see
// the course's subjects/exams/lectures (faded, locked) but can't open real content —
// same as every other student's enrollment for attendance/grading purposes otherwise,
// except it's never counted toward attendance (same convention as access-only
// cross-enrollments) since she never actually attends.
async function enrolPreview(studentId) {
    const { error } = await db.from('course_enrollments')
        .insert({ course_id: COURSE_ID, student_id: studentId, access_level: 'preview', attendance_tracked: false });
    if (error) { alert(`Failed: ${error.message}`); return; }
    enrolledIds.add(studentId);
    accessLevel[studentId] = 'preview';
    attendanceTracked[studentId] = false;
    if (stuMap[studentId] && !enrolledStudents.some(s => s.id === studentId)) enrolledStudents.push(stuMap[studentId]);
    document.getElementById('enrolled-count').textContent = enrolledIds.size;
    if ((document.getElementById('student-search')?.value || '').trim()) runStudentSearch();
    else renderStudents();
}

// Flip an EXISTING enrollment's access level, either direction, any time — she
// paid (preview → full), or you enrolled her full by mistake / want to pull her
// back to browsing-only (full → preview). Same enrollment row either way, no
// re-enrolling, no unenroll/re-enrol dance. attendance_tracked follows the same
// convention used everywhere else here: preview never counts toward attendance;
// going to full re-enables it.
async function setAccessLevel(studentId, level) {
    const { error } = await db.from('course_enrollments')
        .update({ access_level: level, attendance_tracked: level === 'full' }).eq('course_id', COURSE_ID).eq('student_id', studentId);
    if (error) { alert(`Failed: ${error.message}`); return; }
    accessLevel[studentId] = level;
    attendanceTracked[studentId] = level === 'full';
    if ((document.getElementById('student-search')?.value || '').trim()) runStudentSearch();
    else renderStudents();
}

// ── PER-STUDENT ENROLLMENT EXPIRY (optional, independent of the course's own expiry) ──
function openEnrollExpiry(studentId) {
    enrollExpiryTarget = studentId;
    const s = stuMap[studentId];
    document.getElementById('enrollexp-alert').style.display = 'none';
    document.getElementById('enrollexp-context').textContent =
        `Set a personal access expiry for ${s ? (s.full_name || 'this student') : 'this student'} on this course only — other students enrolled in it are unaffected.`;
    document.getElementById('enrollexp-input').value = enrollExpiry[studentId] || '';
    document.getElementById('enrollexp-modal').style.display = 'flex';
}
function closeEnrollExpiryModal() {
    document.getElementById('enrollexp-modal').style.display = 'none';
}
async function saveEnrollExpiry(e) {
    e.preventDefault();
    const alertEl = document.getElementById('enrollexp-alert');
    const btn = document.getElementById('enrollexp-save');
    alertEl.style.display = 'none';
    const val = document.getElementById('enrollexp-input').value || null;
    btn.disabled = true; const label = btn.textContent; btn.textContent = 'Saving…';
    const { error } = await db.from('course_enrollments')
        .update({ expires_at: val }).eq('course_id', COURSE_ID).eq('student_id', enrollExpiryTarget);
    btn.disabled = false; btn.textContent = label;
    if (error) { alertEl.className = 'alert error'; alertEl.textContent = error.message; alertEl.style.display = 'block'; return; }
    if (val) enrollExpiry[enrollExpiryTarget] = val; else delete enrollExpiry[enrollExpiryTarget];
    closeEnrollExpiryModal();
    renderStudents();
}
