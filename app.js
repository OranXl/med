/* =========================================================
   Тренажёр вопросов из PDF  (оптимизировано для iPhone/Safari)
   - Загружаем 2 PDF-файла, извлекаем текст через pdf.js
   - Парсим пары «вопрос / ответ»
   - Показываем вопросы в случайном порядке
   ========================================================= */

if (window.pdfjsLib) {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

// ---------- DOM ----------
const $ = (id) => document.getElementById(id);
const screens = {
  setup: $('screen-setup'),
  quiz: $('screen-quiz'),
  results: $('screen-results'),
};
const pdfInput   = $('pdf-input');
const dropZone   = $('drop-zone');
const fileListEl = $('file-list');
const btnStart   = $('btn-start');

// ---------- Состояние ----------
let files = [];      // [{ name, questions: [{q, a}], error? }]
let deck = [];       // перемешанная колода вопросов
let idx = 0;
let stats = { right: 0, wrong: 0 };
let wrongItems = [];

// ---------- Утилиты ----------
function showScreen(name) {
  Object.values(screens).forEach(s => s.classList.remove('active'));
  screens[name].classList.add('active');
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2500);
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------- Извлечение текста из PDF ----------
async function extractPdfText(file) {
  if (!window.pdfjsLib) throw new Error('Библиотека pdf.js не загрузилась (нужен интернет)');
  const buf = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    // Группируем items по строкам (по y-координате), чтобы сохранить порядок чтения
    let lastY = null;
    let line = '';
    const lines = [];
    for (const item of content.items) {
      const y = item.transform[5];
      if (lastY === null || Math.abs(y - lastY) > 2) {
        if (line.trim()) lines.push(line.trim());
        line = item.str;
      } else {
        line += (line && !line.endsWith(' ') && item.str ? ' ' : '') + item.str;
      }
      lastY = y;
    }
    if (line.trim()) lines.push(line.trim());
    pages.push(lines.join('\n'));
  }
  return pages.join('\n\n');
}

// ---------- Парсинг вопрос/ответ ----------
const ANS_WORDS = '(?:ответы|ответ|answers\\s*key|answer|ans|о|a)';
const ANS_LINE_RE   = new RegExp('^\\s*' + ANS_WORDS + '\\s*[.:—-]\\s*(.*)$', 'i');
const QWORD_LINE_RE = /^\s*(?:вопросы|questions?)\s*[.:—-]?\s*$/i;   // заголовок "Вопросы:"
const QLEAD_RE = /^\s*(?:в|q|вопрос|question)\s*[.:—-]\s+\S/i; // строка вида "В: текст"
const NEW_Q_RE = /^\s*(?:(?:вопрос|question|задание|билет|q)\s*№?\s*\d+\s*[.:)—]?\s+|(?:[№#]\s*)?\d{1,3}\s*[.)]\s+)\S/i;
const Q_PREFIX_CLEAN_RE = /^\s*(?:вопрос|question|задание|билет|q)\s*№?\s*\d*\s*[.:—)]?\s*/i;
const NUM_PREFIX_CLEAN_RE = /^\s*(?:[№#]\s*)?\d{1,3}\s*[.)]\s+/;
const QLEAD_RE_CLEAN = /^\s*(?:в|q|вопрос|question)\s*[.:—-]\s*/i;

// Разбивает поток текста (из PDF или вставленный вручную) на пары {q, a}
function parseQA(rawText) {
  const lines = rawText.split('\n').map(l => l.replace(/\s+/g, ' ').trim());
  const items = []; // [{q, a}]
  let cur = null;   // текущий вопрос {q, aParts}

  const commit = () => {
    if (cur && cur.q.trim()) {
      items.push({ q: cur.q.trim(), a: cur.aParts.join(' ').trim() });
    }
    cur = null;
  };
  const newQ = (text) => {
    commit();
    cur = { q: text, aParts: [] };
  };
  const cleanQ = (t) => t
    .replace(NUM_PREFIX_CLEAN_RE, '')
    .replace(Q_PREFIX_CLEAN_RE, '')
    .replace(/^\s*(?:вопрос|question|задание|билет)\s*№?\s*\d+\s*[.:—)]?\s*/i, '')
    .replace(/^\s*\d{1,3}\s*[.)]\s*/g, '')
    .replace(QLEAD_RE_CLEAN, '')
    .trim();

  for (const line of lines) {
    if (!line) continue;
    if (QWORD_LINE_RE.test(line)) { commit(); continue; } // служебный заголовок

    const ans = line.match(ANS_LINE_RE);
    if (ans && cur) { cur.aParts.push(ans[1]); continue; }

    if (NEW_Q_RE.test(line) || QLEAD_RE.test(line)) { newQ(cleanQ(line)); continue; }

    if (!cur) { newQ(cleanQ(line)); continue; }

    // Обычная строка при открытом вопросе:
    if (cur.aParts.length > 0) {
      cur.aParts.push(line);              // продолжение ответа
    } else if (/\?\s*$/.test(cur.q)) {
      cur.aParts.push(line);              // ответ без ключа «Ответ:» после знака вопроса
    } else {
      cur.q += ' ' + line;                // многострочный вопрос
    }
  }
  commit();

  // Доп. проход: вопрос и ответ могут быть слиты ("...? Ответ: ...", "В: ... О: ...")
  // Граница ответа: сразу после знака вопроса или после ". " перед ключом
  const SPLIT_ANS_RE = new RegExp('(?<=\\?)\\s*(?=' + ANS_WORDS + '\\s*[.:—-])|\\s+(?=' + ANS_WORDS + '\\s*[.:—-]\\s+)', 'gi');
  const LEAD_ANS_RE  = new RegExp('^\\s*' + ANS_WORDS + '\\s*[.:—-]\\s*', 'i');
  const refined = [];
  for (const it of items) {
    const parts = it.q.split(SPLIT_ANS_RE);
    if (it.a) parts.push(LEAD_ANS_RE.test(it.a) ? it.a : 'Ответ: ' + it.a);
    if (parts.length >= 2) {
      const q = cleanQ(parts[0]);
      const a = parts.slice(1).join(' ').replace(LEAD_ANS_RE, '').trim();
      refined.push({ q, a });
    } else {
      refined.push(it);
    }
  }

  return refined.filter(x => x.q.length > 1);
}

// ---------- Работа с файлами ----------
pdfInput.addEventListener('change', () => handleFiles(pdfInput.files));

['dragover', 'dragleave', 'drop'].forEach(ev =>
  dropZone.addEventListener(ev, e => {
    e.preventDefault();
    dropZone.classList.toggle('dragover', ev === 'dragover');
    if (ev === 'drop') handleFiles(e.dataTransfer.files);
  })
);

async function handleFiles(list) {
  const arr = Array.from(list).filter(f => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf');
  if (!arr.length) { toast('Выберите PDF-файлы'); return; }
  btnStart.disabled = true;
  btnStart.textContent = 'Читаю PDF…';

  for (const f of arr) {
    // не добавляем дубликат файла с таким же именем
    files = files.filter(x => x.name !== f.name);
    const entry = { name: f.name, questions: [] };
    files.push(entry);
    renderFileList();
    try {
      const text = await extractPdfText(f);
      entry.questions = parseQA(text);
      if (!entry.questions.length) entry.error = 'Не удалось найти вопросы';
    } catch (e) {
      entry.error = e.message || 'Ошибка чтения файла';
    }
    renderFileList();
  }

  const total = files.reduce((s, f) => s + f.questions.length, 0);
  btnStart.disabled = total === 0;
  btnStart.textContent = total ? `Начать (${total} вопр.)` : 'Начать';
  pdfInput.value = '';
}

function renderFileList() {
  fileListEl.innerHTML = '';
  files.forEach((f, i) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'f-name';
    name.textContent = f.name;
    const count = document.createElement('span');
    count.className = 'f-count';
    count.textContent = f.error ? '⚠️ ' + f.error : `${f.questions.length} вопр.`;
    if (f.error) count.style.color = '#ff9b6b';
    const rm = document.createElement('button');
    rm.className = 'f-remove';
    rm.textContent = '×';
    rm.onclick = () => { files.splice(i, 1); renderFileList(); updateStartBtn(); };
    li.append(name, count, rm);
    fileListEl.appendChild(li);
  });
}

function updateStartBtn() {
  const total = files.reduce((s, f) => s + f.questions.length, 0);
  btnStart.disabled = total === 0;
  btnStart.textContent = total ? `Начать (${total} вопр.)` : 'Начать';
}

// ---------- Викторина ----------
btnStart.addEventListener('click', () => startQuiz(shuffle(collectAll())));

function collectAll() {
  const all = [];
  files.forEach(f => f.questions.forEach(q => all.push({ ...q, source: f.name })));
  return all;
}

function startQuiz(items) {
  if (!items.length) { toast('Нет вопросов'); return; }
  deck = items;
  idx = 0;
  stats = { right: 0, wrong: 0 };
  wrongItems = [];
  showScreen('quiz');
  renderQuestion();
}

function renderQuestion() {
  const item = deck[idx];
  $('progress-fill').style.width = ((idx) / deck.length * 100) + '%';
  $('progress-text').textContent = `${idx + 1} / ${deck.length}`;
  $('mode-badge').textContent = item.source;
  $('q-text').textContent = item.q;

  const aBlock = $('a-block');
  aBlock.hidden = true;
  $('a-text').textContent = item.a || '(ответ не найден в PDF — проверьте формат)';

  const hasAnswer = !!item.a;
  $('btn-reveal').hidden = !hasAnswer;
  $('nav-selfeval').hidden = !hasAnswer;
  $('nav-next').hidden = hasAnswer;

  // перезапуск анимации карточки
  const card = $('q-card');
  card.style.animation = 'none';
  void card.offsetWidth;
  card.style.animation = '';
  card.scrollTop = 0;
}

$('btn-reveal').addEventListener('click', () => {
  $('a-block').hidden = false;
  $('btn-reveal').hidden = true;
  $('nav-selfeval').hidden = false;
});

$('btn-right').addEventListener('click', () => { stats.right++; next(); });
$('btn-wrong').addEventListener('click', () => { stats.wrong++; wrongItems.push(deck[idx]); next(); });
$('btn-skip').addEventListener('click', () => next());

function next() {
  idx++;
  if (idx >= deck.length) finish();
  else renderQuestion();
}

function finish() {
  $('progress-fill').style.width = '100%';
  $('res-total').textContent = deck.length;
  $('res-right').textContent = stats.right;
  $('res-wrong').textContent = stats.wrong;
  $('btn-only-wrong').hidden = wrongItems.length === 0;
  showScreen('results');
}

// ---------- Результаты ----------
$('btn-again').addEventListener('click', () => startQuiz(shuffle(collectAll())));
$('btn-only-wrong').addEventListener('click', () => startQuiz(shuffle(wrongItems.map(x => ({ ...x })))));
$('btn-new-files').addEventListener('click', () => { files = []; renderFileList(); updateStartBtn(); showScreen('setup'); });
$('btn-back').addEventListener('click', () => showScreen('setup'));

showScreen('setup');
