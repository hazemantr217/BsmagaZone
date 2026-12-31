// ============================================
// UTILITY FUNCTIONS — بصمجة زون (BsmagaZone)
// ============================================
function shuffleArray(array) {
    const shuffled = [...array];
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function createConfetti() {
    const container = document.getElementById('confetti-container');
    if (!container) return;
    const colors = ['#e67e22', '#f1c40f', '#2ecc71', '#3498db', '#9b59b6', '#e74c3c'];
    for (let i = 0; i < 90; i++) {
        setTimeout(() => {
            const confetti = document.createElement('div');
            confetti.classList.add('confetti');
            confetti.style.left = Math.random() * 100 + 'vw';
            confetti.style.background = colors[Math.floor(Math.random() * colors.length)];
            confetti.style.animationDuration = (Math.random() * 2 + 2) + 's';
            if (Math.random() > 0.5) confetti.style.borderRadius = '50%';
            container.appendChild(confetti);
            setTimeout(() => confetti.remove(), 4000);
        }, i * 15);
    }
}

// ============================================
// THEME MANAGEMENT
// ============================================
const THEME_KEY = 'exam_theme';
function setTheme(name) {
    document.body.classList.remove('light-mode', 'pro-mode', 'contrast-mode');
    if (name) document.body.classList.add(name);
    localStorage.setItem(THEME_KEY, name);
    const dropdown = document.querySelector('.theme-dropdown');
    if (dropdown) dropdown.classList.remove('active');
}
function loadTheme() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved) setTheme(saved);
}

function toggleThemeDropdown(event) {
    if (event) event.stopPropagation();
    const dropdown = document.querySelector('.theme-dropdown');
    if (dropdown) dropdown.classList.toggle('active');
}

function closeThemeDropdown() {
    const dropdown = document.querySelector('.theme-dropdown');
    if (dropdown) dropdown.classList.remove('active');
}

document.addEventListener('click', function (e) {
    const dropdown = document.querySelector('.theme-dropdown');
    if (dropdown && !dropdown.contains(e.target)) {
        dropdown.classList.remove('active');
    }
});

// ============================================
// MIND MAP
// ============================================
function openMindMap() {
    document.getElementById('landing-page').style.display = 'none';
    document.getElementById('mindmap-page').style.display = 'block';
}

function closeMindMap() {
    document.getElementById('mindmap-page').style.display = 'none';
    document.getElementById('landing-page').style.display = 'flex';
}

function toggleNode(node) {
    node.classList.toggle('collapsed');
}

// ============================================
// GLOBAL STATE
// ============================================
let shuffledQuestions = [];
let currentPage = 1;
const questionsPerPage = 70;
let totalPages = 1;
let timerInterval = null;
let userAnswers = {};
let score = 0;
let currentMode = 'practice';
let mistakesOnlyMode = false;

// ============================================
// LOCAL STORAGE
// ============================================
const STORAGE_KEY = 'exam_v5';
const TIME_KEY = 'exam_time_v5';

function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ userAnswers, score, currentMode }));
}
function loadState() {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
        const data = JSON.parse(saved);
        userAnswers = data.userAnswers || {};
        score = data.score || 0;
        currentMode = data.currentMode || 'practice';
        return true;
    }
    return false;
}
function saveTime(t) { localStorage.setItem(TIME_KEY, t); }
function loadTime() { const t = localStorage.getItem(TIME_KEY); return t ? parseInt(t) : null; }
function clearState() { localStorage.removeItem(STORAGE_KEY); localStorage.removeItem(TIME_KEY); }

// ============================================
// MODE SWITCHING
// ============================================
function startExam() {
    currentMode = 'practice';
    document.getElementById('landing-page').style.display = 'none';
    document.getElementById('exam-interface').style.display = 'block';

    const liveScore = document.getElementById('score-live-container');
    if (liveScore) liveScore.style.display = 'block';

    initExam();
}

function backToMenu() {
    if (Object.keys(userAnswers).length > 0 && !confirm('سيتم فقدان إجاباتك. متأكد؟')) return;
    stopTimer();
    clearState();
    userAnswers = {};
    score = 0;
    shuffledQuestions = [];
    window.location.href = 'index.html';
}

// ============================================
// PROGRESS & SCORE
// ============================================
function getWrongQuestions() {
    return shuffledQuestions.filter((q) => {
        const ans = userAnswers[q.id];
        return ans && ans.isCorrect === false;
    });
}

function updateMistakesButton() {
    const btn = document.getElementById('bz-mistakes-btn');
    if (!btn) return;
    const count = getWrongQuestions().length;
    if (mistakesOnlyMode) {
        btn.innerHTML = `<i class="fas fa-arrow-right"></i> الرجوع لكل الأسئلة`;
        btn.disabled = false;
        btn.classList.add('active');
    } else {
        btn.innerHTML = `<i class="fas fa-redo-alt"></i> ذاكر غلطاتك فقط (${count})`;
        btn.disabled = count === 0;
        btn.classList.remove('active');
    }
}

function updateProgress() {
    const answered = Object.keys(userAnswers).length;
    const total = shuffledQuestions.length || 1;
    const bar = document.getElementById('progress-bar');
    const txt = document.getElementById('progress-text');
    if (bar) bar.style.width = (answered / total * 100) + '%';
    if (txt) txt.textContent = `${answered} / ${shuffledQuestions.length}`;
    const headerScore = document.getElementById('header-score');
    const headerTotal = document.getElementById('header-total');
    if (headerScore) headerScore.textContent = answered;
    if (headerTotal) headerTotal.textContent = shuffledQuestions.length;
    updateMistakesButton();
}

function updateLiveScore() {
    const total = shuffledQuestions.length;
    const ls = document.getElementById('live-score');
    const lt = document.getElementById('live-total');
    const lp = document.getElementById('live-percentage');
    if (ls) ls.textContent = score;
    if (lt) lt.textContent = total;
    if (lp) lp.textContent = total > 0 ? Math.round(score / total * 100) : 0;
    const headerScore = document.getElementById('header-score');
    if (headerScore) headerScore.textContent = score;
    updateMistakesButton();
}

// ============================================
// NAVIGATOR
// ============================================
function updateNavigator() {
    const container = document.getElementById('nav-buttons');
    if (!container) return;
    container.innerHTML = '';

    shuffledQuestions.forEach((q, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.classList.add('nav-btn');
        btn.textContent = idx + 1;

        if (userAnswers[q.id]) {
            btn.classList.add(currentMode === 'practice'
                ? (userAnswers[q.id].isCorrect ? 'correct' : 'wrong')
                : 'answered');
        }

        btn.onclick = () => {
            const card = document.querySelector(`.question-card[data-id="${q.id}"]`);
            if (card) {
                card.scrollIntoView({ behavior: 'smooth', block: 'center' });
                closeMobileNavigator();
            }
        };
        container.appendChild(btn);
    });
}

function toggleMobileNavigator() {
    const navigator = document.getElementById('question-navigator');
    if (navigator) navigator.classList.toggle('active');
}

function closeMobileNavigator() {
    const navigator = document.getElementById('question-navigator');
    if (navigator) navigator.classList.remove('active');
}

// ============================================
// ANSWER HANDLING
// ============================================
function checkAnswer(qId, ans) {
    const q = questions.find(x => x.id === qId);
    if (!q) return false;
    return q.type === 'tf' ? ans === q.correctAnswer : parseInt(ans) === q.correctAnswer;
}

function showFeedback(qId, correct) {
    const q = questions.find(x => x.id === qId);
    const card = document.querySelector(`.question-card[data-id="${qId}"]`);
    const exp = document.getElementById(`exp-${qId}`);
    const status = card?.querySelector('.question-status');
    if (!q || !card || !exp) return;

    card.querySelectorAll('input').forEach(i => { i.disabled = true; i.parentElement.classList.add('disabled'); });

    const correctText = q.type === 'tf'
        ? (q.correctAnswer === 'true' ? 'صح' : 'خطأ')
        : q.options[q.correctAnswer];
    const correctSpan = exp.querySelector('.correct-text-answer');
    if (correctSpan) correctSpan.textContent = correctText;

    if (correct) {
        card.classList.add('correct');
        if (status) {
            status.textContent = '✓';
            status.style.color = 'var(--success-color)';
        }
        exp.classList.add('correct-exp');
    } else {
        card.classList.add('wrong');
        if (status) {
            status.textContent = '✗';
            status.style.color = 'var(--error-color)';
        }
        exp.classList.add('wrong-exp');
        card.querySelectorAll('.option-label').forEach(lbl => {
            const inp = lbl.querySelector('input');
            const isCorrect = q.type === 'tf'
                ? inp.value === q.correctAnswer
                : parseInt(inp.value) === q.correctAnswer;
            if (isCorrect) lbl.classList.add('correct-answer');
        });
    }
    exp.style.display = 'block';
}

// ============================================
// STUDY ACCELERATOR BAR (WEAK-POINT LOOP + FLASHCARDS)
// ============================================
async function ensureStudyBar() {
    if (document.getElementById('bz-study-bar')) return;
    const container = document.getElementById('questions-container');
    if (!container || !container.parentElement) return;

    const bar = document.createElement('div');
    bar.id = 'bz-study-bar';
    bar.className = 'bz-study-bar';
    bar.style.gridTemplateColumns = '1fr';
    bar.innerHTML = `
        <button type="button" class="bz-study-btn bz-btn-mistakes" id="bz-mistakes-btn" onclick="window.toggleMistakesMode()" disabled>
            <i class="fas fa-redo-alt"></i> ذاكر غلطاتك فقط (0)
        </button>
    `;
    container.parentElement.insertBefore(bar, container);

    // Flashcards disabled by default; only shown when enabled from Admin Dashboard
    try {
        const res = await fetch('/api/catalog');
        if (!res.ok) return;
        const data = await res.json();
        if (data?.examFeatures?.flashcards_enabled === true) {
            const fcBtn = document.createElement('button');
            fcBtn.type = 'button';
            fcBtn.className = 'bz-study-btn bz-btn-flashcards';
            fcBtn.onclick = () => window.openFlashcards();
            fcBtn.innerHTML = '<i class="fas fa-bolt"></i> بطاقات مراجعة سريعة';
            bar.insertBefore(fcBtn, bar.firstChild);
            bar.style.gridTemplateColumns = '';
        }
    } catch {}
}

window.toggleMistakesMode = function () {
    const cards = document.querySelectorAll('.question-card');
    const headers = document.querySelectorAll('.section-header');

    if (mistakesOnlyMode) {
        mistakesOnlyMode = false;
        cards.forEach((c) => c.classList.add('visible'));
        headers.forEach((h) => (h.style.display = ''));
        updateMistakesButton();
        return;
    }

    const wrong = getWrongQuestions();
    if (!wrong.length) return;

    mistakesOnlyMode = true;
    const wrongIds = new Set(wrong.map((q) => String(q.id)));

    headers.forEach((h) => (h.style.display = 'none'));
    cards.forEach((card) => {
        const id = card.dataset.id;
        if (!wrongIds.has(id)) {
            card.classList.remove('visible');
            return;
        }
        card.classList.add('visible');
        // Allow retrying the wrong question directly
        card.classList.remove('correct', 'wrong');
        const status = card.querySelector('.question-status');
        if (status) status.textContent = '';
        const exp = card.querySelector('.explanation');
        if (exp) {
            exp.style.display = 'none';
            exp.classList.remove('correct-exp', 'wrong-exp');
        }
        card.querySelectorAll('input[type="radio"]').forEach((inp) => {
            inp.disabled = false;
            inp.checked = false;
            inp.parentElement.classList.remove('disabled', 'correct-answer', 'wrong-answer', 'selected');
        });
        delete userAnswers[id];
    });

    updateMistakesButton();
    window.scrollTo({ top: 0, behavior: 'smooth' });
};

// ============================================
// QUICK FLASHCARDS (SWIPE/FLIP FOR EXAM NIGHT)
// ============================================
let fcQueue = [];
let fcFlipped = false;
let fcMastered = 0;
let fcTotal = 0;

function ensureFlashcardModal() {
    if (document.getElementById('bz-fc-modal')) return;
    const modal = document.createElement('div');
    modal.id = 'bz-fc-modal';
    modal.className = 'bz-fc-modal';
    modal.innerHTML = `
        <div class="bz-fc-box" role="dialog" aria-modal="true" aria-label="بطاقات المراجعة السريعة">
            <div class="bz-fc-top">
                <span class="bz-fc-meta" id="bz-fc-meta">بطاقة 1 من 1</span>
                <button type="button" class="bz-fc-close" onclick="window.closeFlashcards()" aria-label="إغلاق">
                    <i class="fas fa-times"></i>
                </button>
            </div>
            <div class="bz-fc-card" id="bz-fc-card" onclick="window.flipFlashcard()">
                <div class="bz-fc-label" id="bz-fc-label">السؤال</div>
                <div class="bz-fc-text" id="bz-fc-text"></div>
                <div class="bz-fc-hint" id="bz-fc-hint">اضغط لعرض الإجابة</div>
            </div>
            <div class="bz-fc-actions" id="bz-fc-actions">
                <button type="button" class="bz-fc-btn bz-fc-btn-flip" onclick="window.flipFlashcard()">
                    <i class="fas fa-sync-alt"></i> اعرض الإجابة
                </button>
            </div>
        </div>
    `;
    modal.addEventListener('click', (e) => {
        if (e.target === modal) window.closeFlashcards();
    });
    document.body.appendChild(modal);
}

function renderFlashcard() {
    const meta = document.getElementById('bz-fc-meta');
    const card = document.getElementById('bz-fc-card');
    const label = document.getElementById('bz-fc-label');
    const text = document.getElementById('bz-fc-text');
    const hint = document.getElementById('bz-fc-hint');
    const actions = document.getElementById('bz-fc-actions');

    if (!fcQueue.length) {
        meta.textContent = `أنهيت ${fcTotal} / ${fcTotal}`;
        card.classList.add('flipped');
        label.textContent = 'ألف مبروك يا بصمجي!';
        text.textContent = 'راجعت كل البطاقات وحفظتها كلها 🎉 جاهز تدخل تحل الامتحان؟';
        hint.textContent = '';
        actions.innerHTML = `<button type="button" class="bz-fc-btn bz-fc-btn-flip" onclick="window.closeFlashcards()">تم، ارجع للامتحان</button>`;
        createConfetti();
        return;
    }

    const q = fcQueue[0];
    meta.textContent = `المحفوظ: ${fcMastered} / ${fcTotal} · متبقي: ${fcQueue.length}`;
    card.classList.toggle('flipped', fcFlipped);

    if (!fcFlipped) {
        label.textContent = q.type === 'tf' ? 'صح أم خطأ؟' : (q.type === 'essay' ? 'سؤال مقالي' : 'اختر الإجابة الصحيحة');
        text.textContent = q.text;
        hint.textContent = 'اضغط على البطاقة لإظهار الإجابة';
        actions.innerHTML = `<button type="button" class="bz-fc-btn bz-fc-btn-flip" onclick="window.flipFlashcard()"><i class="fas fa-eye"></i> اعرض الإجابة</button>`;
    } else {
        label.textContent = 'الإجابة والتعليل';
        let ans = '';
        if (q.type === 'tf') ans = q.correctAnswer === 'true' ? '✓ صح' : '✗ خطأ';
        else if (q.type === 'mcq' && Array.isArray(q.options)) ans = `✓ ${q.options[q.correctAnswer] || ''}`;
        const cleanExp = String(q.explanation || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        text.innerHTML = `${ans ? `<div style="margin-bottom:8px;color:var(--success-color);">${escapeHtml(ans)}</div>` : ''}<div style="font-size:0.92rem;font-weight:600;opacity:0.92;">${escapeHtml(cleanExp || 'راجع الشرح في السؤال.')}</div>`;
        hint.textContent = 'حفظتها ولا نعيدها لك تاني؟';
        actions.innerHTML = `
            <button type="button" class="bz-fc-btn bz-fc-btn-gotit" onclick="window.rateFlashcard(true)"><i class="fas fa-check"></i> حفظتها</button>
            <button type="button" class="bz-fc-btn bz-fc-btn-repeat" onclick="window.rateFlashcard(false)"><i class="fas fa-redo"></i> كررها لي</button>
        `;
    }
}

window.openFlashcards = function () {
    ensureFlashcardModal();
    const wrong = getWrongQuestions();
    const source = wrong.length > 0 ? wrong : shuffledQuestions;
    fcQueue = shuffleArray(source).slice(0, 30);
    fcTotal = fcQueue.length;
    fcMastered = 0;
    fcFlipped = false;
    renderFlashcard();
    document.getElementById('bz-fc-modal').classList.add('open');
};

window.closeFlashcards = function () {
    const modal = document.getElementById('bz-fc-modal');
    if (modal) modal.classList.remove('open');
};

window.flipFlashcard = function () {
    if (!fcQueue.length) return;
    fcFlipped = !fcFlipped;
    renderFlashcard();
};

window.rateFlashcard = function (mastered) {
    if (!fcQueue.length) return;
    const current = fcQueue.shift();
    if (mastered) {
        fcMastered++;
    } else {
        // Put back 2 cards later so the student sees it again quickly
        const insertAt = Math.min(fcQueue.length, 2);
        fcQueue.splice(insertAt, 0, current);
    }
    fcFlipped = false;
    renderFlashcard();
};

// ============================================
// RENDER QUESTIONS
// ============================================
function renderQuestions() {
    ensureStudyBar();
    const container = document.getElementById('questions-container');
    container.innerHTML = '';

    let currentType = null;

    shuffledQuestions.forEach((q, idx) => {
        if (q.type !== currentType) {
            currentType = q.type;
            const header = document.createElement('div');
            header.className = 'section-header';
            if (currentType === 'tf') {
                header.innerHTML = '<h3><i class="fas fa-check-circle"></i> أسئلة الصواب والخطأ</h3>';
            } else if (currentType === 'mcq') {
                header.innerHTML = '<h3><i class="fas fa-list-ul"></i> أسئلة الاختيار من متعدد</h3>';
            } else if (currentType === 'essay') {
                header.innerHTML = '<h3><i class="fas fa-pen-nib"></i> الأسئلة المقالية</h3>';
            }
            container.appendChild(header);
        }

        const card = document.createElement('div');
        card.classList.add('question-card', 'visible');
        card.dataset.id = q.id;

        let opts = '<div class="options-group">';
        if (q.type === 'tf') {
            opts += `<label class="option-label"><input type="radio" name="q${q.id}" value="true"><span>صح</span></label>`;
            opts += `<label class="option-label"><input type="radio" name="q${q.id}" value="false"><span>خطأ</span></label>`;
        } else if (q.type === 'mcq') {
            q.options.forEach((o, i) => {
                opts += `<label class="option-label"><input type="radio" name="q${q.id}" value="${i}"><span>${o}</span></label>`;
            });
        } else if (q.type === 'essay') {
            opts += `<textarea class="essay-textarea" id="essay-input-${q.id}" name="q${q.id}" rows="4" placeholder="اكتب إجابتك هنا (ولو بأسلوبك)، وبعدها اضغط تقييم بالذكاء الاصطناعي..." style="width: 100%; padding: 12px; border-radius: 10px; border: 1px solid var(--border-color); background: rgba(0,0,0,0.12); color: var(--text-color); font-family: inherit; margin-bottom: 12px; resize: vertical; font-size: 0.95rem;"></textarea>`;
            opts += `<div class="bz-essay-actions">
                <button type="button" class="card-btn bz-btn-ai" id="btn-ai-${q.id}" onclick="window.gradeEssayWithAI(${q.id})"><i class="fas fa-magic"></i> صحّح إجابتي بالذكاء الاصطناعي</button>
                <button type="button" class="card-btn btn-exam btn-show-answer" onclick="window.showEssayAnswer(${q.id})" style="min-height: 44px;"><i class="fas fa-eye"></i> إظهار الإجابة النموذجية</button>
            </div>`;
            opts += `<div class="bz-quota-hint" id="ai-quota-${q.id}">الحد اليومي للتصحيح بالذكاء الاصطناعي: 15 محاولة يومياً</div>`;
            opts += `<div id="ai-result-${q.id}" style="display:none;"></div>`;
        }
        opts += '</div>';

        let explanationHtml = '';
        if (q.type === 'essay') {
            explanationHtml = `
            <div class="explanation" id="exp-${q.id}" style="display:none; margin-top: 15px;">
                <strong>✅ الإجابة النموذجية:</strong><br><br>
                ${q.explanation}
            </div>`;
        } else {
            explanationHtml = `
            <div class="explanation" id="exp-${q.id}">
                <strong>✅ الإجابة: <span class="correct-text-answer"></span></strong><br><br>
                <strong>📖 التعليل:</strong> ${q.explanation}
            </div>`;
        }

        card.innerHTML = `
            <div class="question-header">
                <span>📝 سؤال ${idx + 1}</span>
                <span style="display:inline-flex;align-items:center;gap:8px;">
                    <button type="button" class="bz-report-btn" title="بلّغ عن خطأ في السؤال" aria-label="بلّغ عن خطأ في السؤال" onclick="window.reportQuestion(${q.id})"><i class="fas fa-flag"></i></button>
                    <span class="question-status"></span>
                </span>
            </div>
            <div class="question-text">${q.text}</div>
            ${opts}
            ${explanationHtml}
        `;
        container.appendChild(card);
    });

    document.querySelectorAll('input[type="radio"]').forEach(input => {
        input.addEventListener('change', e => {
            const qId = parseInt(e.target.name.replace('q', ''));
            if (userAnswers[qId]) return;

            const ans = e.target.value;
            const correct = checkAnswer(qId, ans);

            e.target.parentElement.classList.add(currentMode === 'practice'
                ? (correct ? 'correct-answer' : 'wrong-answer')
                : 'selected');

            userAnswers[qId] = { answer: ans, isCorrect: correct };
            if (correct) score++;

            if (currentMode === 'practice') {
                showFeedback(qId, correct);
            } else {
                const card = e.target.closest('.question-card');
                card.querySelectorAll('input').forEach(i => { i.disabled = true; i.parentElement.classList.add('disabled'); });
            }

            saveState();
            updateProgress();
            updateLiveScore();
            updateNavigator();

            // Anonymous stat ping for most-missed questions in dashboard (non-blocking)
            if (Math.random() < 0.35 || !correct) {
                const qObj = questions.find((x) => x.id === qId);
                fetch('/api/report', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        kind: 'event',
                        eventType: 'answer',
                        examSlug: decodeURIComponent(location.pathname.split('/').pop() || '') + (location.search || ''),
                        questionId: qId,
                        questionText: qObj?.text || '',
                        isCorrect: correct
                    })
                }).catch(() => {});
            }
        });
    });
}

// ============================================
// AI ESSAY GRADER (Calls /api/grade-essay with safe fallback)
// ============================================
window.gradeEssayWithAI = async function (qId) {
    const q = questions.find((x) => x.id === qId);
    if (!q) return;

    const textarea = document.getElementById(`essay-input-${qId}`);
    const btn = document.getElementById(`btn-ai-${qId}`);
    const box = document.getElementById(`ai-result-${qId}`);
    const studentAnswer = (textarea?.value || '').trim();

    if (studentAnswer.length < 3) {
        if (box) {
            box.style.display = 'block';
            box.className = 'bz-ai-result';
            box.innerHTML = '<strong>✍️ اكتب إجابتك الأول</strong> — ولو سطر واحد — علشان الذكاء الاصطناعي يقدر يقيّمها لك.';
        }
        textarea?.focus();
        return;
    }

    if (btn) {
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> جاري التقييم...';
    }
    if (box) {
        box.style.display = 'block';
        box.className = 'bz-ai-result';
        box.innerHTML = '<i class="fas fa-robot"></i> جاري مراجعة إجابتك ومقارنتها بالإجابة النموذجية...';
    }

    try {
        const res = await fetch('/api/grade-essay', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                question: q.text,
                modelAnswer: q.explanation,
                studentAnswer,
                examSlug: decodeURIComponent(location.pathname.split('/').pop() || '')
            })
        });
        const data = await res.json();
        if (data?.quota && typeof data.quota.remaining === 'number') {
            document.querySelectorAll('.bz-quota-hint').forEach((el) => {
                el.textContent = `متبقي لك اليوم: ${data.quota.remaining} من ${data.quota.limit} محاولة بالذكاء الاصطناعي`;
            });
        }
        if (res.status === 429) {
            if (box) {
                box.innerHTML = `<strong>⏳ ${escapeHtml(data?.error || 'وصلت للحد اليومي للتصحيح بالذكاء الاصطناعي.')}</strong>`;
            }
            return;
        }
        if (!res.ok) throw new Error(data?.error || 'تعذر التقييم الآن');

        const s = Number(data.score) || 0;
        const scoreCls = s >= 8 ? '' : (s >= 5 ? 'mid' : 'low');
        const badgeText = data.provider === 'gemini'
            ? '🤖 تقييم Gemini AI'
            : (data.aiUnavailable ? '⚡ تقييم سريع (الذكاء الاصطناعي مشغول)' : '⚡ تقييم بالكلمات المفتاحية');

        const strengthsHtml = Array.isArray(data.strengths) && data.strengths.length
            ? `<div><strong>✅ نقاط صح عندك:</strong><ul class="bz-ai-list">${data.strengths.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`
            : '';
        const missingHtml = Array.isArray(data.missing_points) && data.missing_points.length
            ? `<div><strong>⚠️ نقاط محتاج تضيفها:</strong><ul class="bz-ai-list">${data.missing_points.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`
            : '';

        box.innerHTML = `
            <div class="bz-ai-header">
                <span class="bz-ai-score ${scoreCls}">الدرجة: ${s} / 10</span>
                <span class="bz-ai-badge">${badgeText}</span>
            </div>
            <div style="font-weight:700;margin-bottom:6px;">${escapeHtml(data.verdict || '')}</div>
            ${data.feedback ? `<p style="margin-bottom:8px;">${escapeHtml(data.feedback)}</p>` : ''}
            ${strengthsHtml}
            ${missingHtml}
            ${data.tip ? `<div class="bz-ai-tip">💡 نصيحة ليلة الامتحان: ${escapeHtml(data.tip)}</div>` : ''}
        `;

        // Also count the essay question as attempted
        if (!userAnswers[qId]) {
            const passed = s >= 5;
            userAnswers[qId] = { answer: 'essay_ai', isCorrect: passed, aiScore: s };
            if (passed) score++;
            const card = document.querySelector(`.question-card[data-id="${qId}"]`);
            const status = card?.querySelector('.question-status');
            if (card) card.classList.add(passed ? 'correct' : 'wrong');
            if (status) {
                status.textContent = `${s}/10`;
                status.style.color = passed ? 'var(--success-color)' : 'var(--warning-color)';
            }
            saveState();
            updateProgress();
            updateLiveScore();
            updateNavigator();
        }
    } catch (err) {
        if (box) {
            box.innerHTML = `<strong>⚠️ ${escapeHtml(err?.message || 'حدث خطأ أثناء الاتصال بالخادم')}</strong><br>يمكنك الضغط على «إظهار الإجابة النموذجية» للمراجعة فوراً.`;
        }
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = '<i class="fas fa-magic"></i> أعد تقييم الإجابة';
        }
    }
};

// ============================================
// TIMER
// ============================================
function startTimer(initial) {
    let timeLeft = initial;
    const el = document.getElementById('timer');
    if (!el) return;

    timerInterval = setInterval(() => {
        const h = Math.floor(timeLeft / 3600);
        const m = Math.floor((timeLeft % 3600) / 60);
        const s = timeLeft % 60;
        el.textContent = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;

        el.classList.toggle('warning', timeLeft <= 600 && timeLeft > 60);
        el.classList.toggle('danger', timeLeft <= 60);

        if (timeLeft <= 0) { clearInterval(timerInterval); finishExam(); }
        if (timeLeft % 10 === 0) saveTime(timeLeft);
        timeLeft--;
    }, 1000);
}
function stopTimer() { if (timerInterval) clearInterval(timerInterval); }

// ============================================
// CONFIRM & FINISH
// ============================================
function confirmSubmit() {
    const total = shuffledQuestions.length;
    const pct = total > 0 ? Math.round(score / total * 100) : 0;
    document.getElementById('answered-count').textContent = score;
    document.getElementById('final-score-preview').textContent = pct + '%';
    document.getElementById('final-score-preview').classList.toggle('failed', pct < 50);
    document.getElementById('confirm-modal').style.display = 'flex';
}
function closeConfirmModal() { document.getElementById('confirm-modal').style.display = 'none'; }

function finishExam() {
    stopTimer();
    closeConfirmModal();

    const total = shuffledQuestions.length;
    const pct = total > 0 ? Math.round(score / total * 100) : 0;

    if (currentMode === 'exam') {
        shuffledQuestions.forEach(q => {
            const data = userAnswers[q.id];
            if (data) {
                const card = document.querySelector(`.question-card[data-id="${q.id}"]`);
                const sel = card.querySelector(`input[value="${data.answer}"]`);
                if (sel) {
                    sel.parentElement.classList.remove('selected');
                    sel.parentElement.classList.add(data.isCorrect ? 'correct-answer' : 'wrong-answer');
                }
                showFeedback(q.id, data.isCorrect);
            } else {
                const question = questions.find(x => x.id === q.id);
                const card = document.querySelector(`.question-card[data-id="${q.id}"]`);
                const exp = document.getElementById(`exp-${q.id}`);
                const correctText = question.type === 'tf'
                    ? (question.correctAnswer === 'true' ? 'صح' : 'خطأ')
                    : question.options[question.correctAnswer];
                exp.querySelector('.correct-text-answer').textContent = correctText;
                card.querySelectorAll('.option-label').forEach(lbl => {
                    const inp = lbl.querySelector('input');
                    const isCorrect = question.type === 'tf'
                        ? inp.value === question.correctAnswer
                        : parseInt(inp.value) === question.correctAnswer;
                    if (isCorrect) lbl.classList.add('correct-answer');
                });
                exp.style.display = 'block';
                card.classList.add('wrong');
            }
        });
    }

    const submitBtn = document.getElementById('submit-btn');
    if (submitBtn) submitBtn.style.display = 'none';

    if (pct >= 85) createConfetti();
    clearState();
    window.scrollTo({ top: 0, behavior: 'smooth' });

    const wrongCount = getWrongQuestions().length;
    setTimeout(() => {
        const extra = wrongCount > 0 ? `\nعندك ${wrongCount} سؤال غلط — تقدر تضغط «ذاكر غلطاتك فقط» فوق وتراجعهم فوراً!` : '';
        alert(pct >= 50
            ? `🎉 مبروك! ${pct}% (${score}/${total})${extra}`
            : `😔 ${pct}% (${score}/${total})\nحاول مرة أخرى!${extra}`);
    }, 400);
}

// ============================================
// INIT EXAM
// ============================================
function initExam() {
    const tfQuestions = questions.filter(q => q.type === 'tf');
    const mcqQuestions = questions.filter(q => q.type === 'mcq');
    const essayQuestions = questions.filter(q => q.type === 'essay');

    const shuffledTf = window.disableShuffle ? tfQuestions : shuffleArray(tfQuestions);
    const shuffledMcq = window.disableShuffle ? mcqQuestions : shuffleArray(mcqQuestions);
    const shuffledEssay = window.disableShuffle ? essayQuestions : shuffleArray(essayQuestions);

    shuffledQuestions = [...shuffledTf, ...shuffledMcq, ...shuffledEssay];
    mistakesOnlyMode = false;

    renderQuestions();
    updateNavigator();
    updateProgress();
    updateLiveScore();
    startTimer(loadTime() || 7200);
    focusQuestionFromQuery();
}

function focusQuestionFromQuery() {
    try {
        const qParam = new URLSearchParams(location.search).get('q');
        if (!qParam) return;
        const targetId = String(qParam).trim();
        if (!/^\d+$/.test(targetId)) return;
        const card = document.querySelector(`.question-card[data-id="${targetId}"]`);
        if (!card) return;
        if (!document.getElementById('bz-q-focus-style')) {
            const st = document.createElement('style');
            st.id = 'bz-q-focus-style';
            st.textContent = `
                .question-card.bz-q-focus {
                    border: 2.5px solid #f59e0b !important;
                    box-shadow: 0 0 0 4px rgba(245, 158, 11, 0.24), 0 12px 32px rgba(245, 158, 11, 0.22) !important;
                    animation: bzQFocusPulse 1.4s ease-in-out 3;
                }
                @keyframes bzQFocusPulse {
                    0%, 100% { box-shadow: 0 0 0 4px rgba(245, 158, 11, 0.22), 0 10px 28px rgba(245, 158, 11, 0.18); }
                    50% { box-shadow: 0 0 0 8px rgba(245, 158, 11, 0.34), 0 16px 38px rgba(245, 158, 11, 0.3); }
                }
            `;
            document.head.appendChild(st);
        }
        setTimeout(() => {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.classList.add('bz-q-focus');
            setTimeout(() => card.classList.remove('bz-q-focus'), 6500);
        }, 220);
    } catch {}
}

// ============================================
// INIT
// ============================================
document.addEventListener('DOMContentLoaded', () => {
    loadTheme();

    if (typeof questions !== 'undefined' && questions.length > 0) {
        const landingPage = document.getElementById('landing-page');
        if (landingPage) landingPage.style.display = 'none';

        const examInterface = document.getElementById('exam-interface');
        if (examInterface) {
            examInterface.style.display = 'block';
            const liveScore = document.getElementById('score-live-container');
            if (liveScore) liveScore.style.display = 'block';
            initExam();
        }
    }

    setTimeout(() => document.getElementById('loading-screen')?.classList.add('hidden'), 600);
});

window.showEssayAnswer = function (qId) {
    const exp = document.getElementById(`exp-${qId}`);
    if (exp) {
        exp.style.display = 'block';
        exp.classList.add('correct-exp');
    }

    if (userAnswers[qId]) return;

    const card = document.querySelector(`.question-card[data-id="${qId}"]`);
    if (card) {
        const status = card.querySelector('.question-status');
        if (status) {
            status.textContent = '✓';
            status.style.color = 'var(--success-color)';
        }
        card.classList.add('correct');

        const textarea = card.querySelector('textarea');
        if (textarea) textarea.disabled = true;

        const btn = card.querySelector('.btn-show-answer');
        if (btn) btn.disabled = true;
    }

    userAnswers[qId] = { answer: 'essay_viewed', isCorrect: true };
    score++;

    saveState();
    updateProgress();
    updateLiveScore();
    updateNavigator();
};

const BZ_REPORT_WA_NUMBER = '201091913836';
const BZ_REPORT_REASONS = ['إجابة خاطئة', 'إملائي', 'غير واضح', 'ملغي'];
let bzActiveReport = { qId: null, qNum: 0, qText: '' };

function ensureReportModal() {
    let overlay = document.getElementById('bz-report-overlay');
    if (overlay) return overlay;

    overlay = document.createElement('div');
    overlay.id = 'bz-report-overlay';
    overlay.className = 'bz-report-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'bz-report-heading');
    overlay.innerHTML = `
        <div class="bz-report-card" role="document">
            <div class="bz-report-head">
                <div class="bz-report-title" id="bz-report-heading">
                    <span class="icon-badge"><i class="fas fa-flag"></i></span>
                    <span id="bz-report-title-text">إبلاغ عن سؤال</span>
                </div>
                <button type="button" class="bz-report-close" id="bz-report-close-btn" aria-label="إغلاق">
                    <i class="fas fa-times"></i>
                </button>
            </div>
            <div class="bz-report-chips" id="bz-report-chips">
                ${BZ_REPORT_REASONS.map(r => `<button type="button" class="bz-report-chip" data-reason="${r}">${r}</button>`).join('')}
            </div>
            <textarea id="bz-report-note" class="bz-report-textarea" placeholder="اكتب الملاحظة باختصار..."></textarea>
            <div id="bz-report-feedback" class="bz-report-feedback"></div>
            <div class="bz-report-actions">
                <button type="button" id="bz-report-submit-btn" class="bz-report-submit">
                    <i class="fas fa-paper-plane"></i> إرسال
                </button>
                <a id="bz-report-wa-btn" class="bz-report-wa" href="#" target="_blank" rel="noopener">
                    <i class="fab fa-whatsapp"></i> واتساب
                </a>
            </div>
        </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.classList.remove('open');
    overlay.querySelector('#bz-report-close-btn').addEventListener('click', close);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && overlay.classList.contains('open')) close();
    });

    const noteEl = overlay.querySelector('#bz-report-note');
    const waBtn = overlay.querySelector('#bz-report-wa-btn');
    const feedback = overlay.querySelector('#bz-report-feedback');
    const submitBtn = overlay.querySelector('#bz-report-submit-btn');

    const updateWaLink = () => {
        const examTitle = document.title || 'امتحان بصمجة زون';
        const noteVal = (noteEl.value || '').trim();
        const msgLines = [
            `مرحباً، عندي ملاحظة/بلاغ عن سؤال في موقع بصمجة زون:`,
            `• الامتحان: ${examTitle}`,
            `• السؤال رقم: ${bzActiveReport.qNum}`,
            bzActiveReport.qText ? `• نص السؤال: ${bzActiveReport.qText.slice(0, 180)}` : '',
            noteVal ? `• الملاحظة: ${noteVal}` : '',
            `• الرابط: ${location.href}`
        ].filter(Boolean);
        waBtn.href = `https://wa.me/${BZ_REPORT_WA_NUMBER}?text=${encodeURIComponent(msgLines.join('\n'))}`;
    };

    noteEl.addEventListener('input', () => {
        feedback.className = 'bz-report-feedback';
        updateWaLink();
    });

    overlay.querySelectorAll('.bz-report-chip').forEach(chip => {
        chip.addEventListener('click', () => {
            const wasSelected = chip.classList.contains('selected');
            overlay.querySelectorAll('.bz-report-chip').forEach(c => c.classList.remove('selected'));
            if (!wasSelected) chip.classList.add('selected');
            feedback.className = 'bz-report-feedback';
            noteEl.placeholder = wasSelected
                ? 'وضّح المشكلة تحديداً (مثال: الإجابة الصح أ مش ب)...'
                : `وضّح سبب «${chip.dataset.reason}» تحديداً...`;
            noteEl.focus();
            updateWaLink();
        });
    });

    submitBtn.addEventListener('click', async () => {
        const selectedChip = overlay.querySelector('.bz-report-chip.selected')?.dataset.reason || '';
        const rawNote = noteEl.value.trim();
        if (rawNote.length < 6) {
            feedback.textContent = selectedChip
                ? `من فضلك وضّح سبب «${selectedChip}» في جملة قصيرة (6 أحرف على الأقل).`
                : 'اختر نوع المشكلة ثم اكتب توضيحاً قصيراً (6 أحرف على الأقل).';
            feedback.className = 'bz-report-feedback show err';
            noteEl.focus();
            return;
        }
        const finalNote = selectedChip ? `[${selectedChip}] ${rawNote}` : rawNote;
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> جاري الإرسال...';
        try {
            const res = await fetch('/api/report', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    kind: 'report',
                    examSlug: decodeURIComponent(location.pathname.split('/').pop() || '') + (location.search || ''),
                    questionId: bzActiveReport.qId,
                    questionText: bzActiveReport.qText,
                    note: finalNote
                })
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                feedback.textContent = data.message || 'شكراً لك! تم استلام بلاغك بنجاح في لوحة الإدارة.';
                feedback.className = 'bz-report-feedback show ok';
                noteEl.value = '';
                overlay.querySelectorAll('.bz-report-chip').forEach(c => c.classList.remove('selected'));
                setTimeout(() => close(), 1500);
            } else {
                feedback.textContent = data.error || 'تعذر إرسال البلاغ الآن. يمكنك إرساله عبر واتساب.';
                feedback.className = 'bz-report-feedback show err';
            }
        } catch {
            feedback.textContent = 'تعذر الاتصال بالخادم حالياً. يمكنك إرساله مباشرة عبر واتساب.';
            feedback.className = 'bz-report-feedback show err';
        } finally {
            submitBtn.disabled = false;
            submitBtn.innerHTML = '<i class="fas fa-paper-plane"></i> إرسال';
        }
    });

    overlay._updateWaLink = updateWaLink;
    return overlay;
}

window.reportQuestion = function (qId) {
    const idx = questions.findIndex((x) => x.id === qId);
    const qObj = idx >= 0 ? questions[idx] : null;
    const plainText = String(qObj?.text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    bzActiveReport = { qId, qNum: idx >= 0 ? idx + 1 : qId, qText: plainText };

    const overlay = ensureReportModal();
    overlay.querySelector('#bz-report-title-text').textContent = `إبلاغ عن سؤال ${bzActiveReport.qNum}`;
    overlay.querySelector('#bz-report-feedback').className = 'bz-report-feedback';
    overlay.querySelectorAll('.bz-report-chip').forEach(c => c.classList.remove('selected'));
    overlay.querySelector('#bz-report-note').value = '';
    if (overlay._updateWaLink) overlay._updateWaLink();

    overlay.classList.add('open');
    setTimeout(() => overlay.querySelector('#bz-report-note')?.focus(), 120);
};

window.setTheme = setTheme;
window.startExam = startExam;
window.backToMenu = backToMenu;
window.openMindMap = openMindMap;
window.closeMindMap = closeMindMap;
window.toggleNode = toggleNode;
window.confirmSubmit = confirmSubmit;
window.closeConfirmModal = closeConfirmModal;
window.finishExam = finishExam;
window.toggleMobileNavigator = toggleMobileNavigator;
window.closeMobileNavigator = closeMobileNavigator;
