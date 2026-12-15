if (window.pdfjsLib) {
  window.pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

const STORAGE_QUESTIONS = 'med_repo_questions_v3';
const STORAGE_PROGRESS = 'med_repo_progress_v3';
const STORAGE_FILES = 'med_repo_files_v3';

const BUNDLED_PDFS = [
  { url: './ГХ.pdf', name: 'ГХ.pdf', deck: 'ГХ' },
  { url: './ГТ .pdf', name: 'ГТ .pdf', deck: 'ГТ' }
];

const MSG_CORRECT = 'идеальный ответ как и твой борщ';
const MSG_WRONG = 'ну борщ явно вкусней этого ужасного ответа';

const state = {
  questions: [],
  loadedFiles: [],
  activeDeck: 'ALL',
  statusFilter: 'all',
  currentIndex: 0,
  progress: {},
  allowRetry: true,
  shuffleQuestions: true,
  shuffleOptions: true,
  randomOrderIds: [],
  shuffledOptionsMap: {}
};

function shuffleArray(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function detectDeckName(fileName) {
  const upper = fileName.toUpperCase();
  if (upper.includes('ГХ') || upper.includes('GH')) return 'ГХ';
  if (upper.includes('ГТ') || upper.includes('GT')) return 'ГТ';
  return fileName.replace(/\.pdf$/i, '').trim() || 'ТЕСТ';
}

async function extractLinesFromArrayBuffer(buffer) {
  if (!window.pdfjsLib) {
    throw new Error('Библиотека PDF.js не загружена.');
  }
  const pdf = await window.pdfjsLib.getDocument({ data: buffer }).promise;
  const allLines = [];

  for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();

    const rows = [];
    for (const item of content.items) {
      if (!item.str || !item.str.trim()) continue;
      const y = item.transform[5];
      const x = item.transform[4];

      let row = rows.find(r => Math.abs(r.y - y) < 3.5);
      if (!row) {
        row = { y, items: [] };
        rows.push(row);
      }
      row.items.push({ x, str: item.str });
    }

    rows.sort((a, b) => b.y - a.y);
    for (const row of rows) {
      row.items.sort((a, b) => a.x - b.x);
      allLines.push(row.items.map(i => i.str).join(' '));
    }
  }

  return allLines;
}

function parseQuestions(rawLines, deckName) {
  const lines = rawLines
    .map(l => l.replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const questions = [];
  let curQ = null;
  let curOpt = null;

  const flushQuestion = () => {
    if (!curQ) return;
    if (curOpt) {
      curQ.options.push(curOpt);
      curOpt = null;
    }
    if (curQ.options.length >= 2) {
      if (!curQ.options.some(o => o.isCorrect)) {
        curQ.options[0].isCorrect = true;
      }
      curQ.question = curQ.question.replace(/\s+/g, ' ').trim();
      curQ.options.forEach(o => {
        o.text = o.text.replace(/\s+/g, ' ').trim();
      });
      // Перемешиваем варианты сразу при парсинге, чтобы правильный не был первым
      curQ.options = shuffleArray(curQ.options);
      questions.push(curQ);
    }
    curQ = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const qMatch = line.match(/^(\d{1,3})\.\s*(.+)$/);
    if (qMatch) {
      const qNum = parseInt(qMatch[1], 10);
      const qRest = qMatch[2].trim();
      if (!curQ || curQ.options.length >= 2) {
        flushQuestion();
        curQ = {
          id: `${deckName}-${qNum}-${questions.length}`,
          deck: deckName,
          number: qNum,
          question: qRest,
          options: []
        };
        continue;
      }
    }

    if (!curQ) continue;

    const optMatch = line.match(/^([+\-−–—])\s*(.*)$/);
    if (optMatch) {
      const sign = optMatch[1];
      const text = optMatch[2].trim();
      if (curOpt) curQ.options.push(curOpt);
      curOpt = { text, isCorrect: sign === '+' };
      continue;
    }

    if (curQ.options.length === 0 && !curOpt) {
      curQ.question += ' ' + line;
      continue;
    }

    const prevText = curOpt ? curOpt.text.trim() : '';
    const prevLooksIncomplete = /[,(—–\-:]$/.test(prevText) || prevText === '';
    const startsLikeNewOption = /^[А-ЯЁA-Z0-9«≤≥<>$]/.test(line);

    if (curOpt && !prevLooksIncomplete && startsLikeNewOption && curQ.options.length < 4) {
      curQ.options.push(curOpt);
      curOpt = { text: line, isCorrect: false };
    } else if (curOpt) {
      curOpt.text += (curOpt.text ? ' ' : '') + line;
    } else {
      curQ.question += ' ' + line;
    }
  }

  flushQuestion();
  return questions;
}

function rebuildRandomOrder() {
  state.randomOrderIds = shuffleArray(state.questions.map(q => q.id));
  state.shuffledOptionsMap = {};
  for (const q of state.questions) {
    state.shuffledOptionsMap[q.id] = shuffleArray(q.options.map((_, idx) => idx));
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_QUESTIONS, JSON.stringify(state.questions));
    localStorage.setItem(STORAGE_PROGRESS, JSON.stringify(state.progress));
    localStorage.setItem(STORAGE_FILES, JSON.stringify(state.loadedFiles));
  } catch (e) {}
}

function getFilteredQuestions() {
  let list = state.questions;

  if (state.shuffleQuestions) {
    const map = new Map(state.questions.map(q => [q.id, q]));
    const ordered = [];
    const seen = new Set();

    for (const id of state.randomOrderIds) {
      if (map.has(id)) {
        ordered.push(map.get(id));
        seen.add(id);
      }
    }
    for (const q of state.questions) {
      if (!seen.has(q.id)) ordered.push(q);
    }
    list = ordered;
  }

  return list.filter(q => {
    if (state.activeDeck !== 'ALL' && q.deck !== state.activeDeck) return false;
    const prog = state.progress[q.id];
    if (state.statusFilter === 'unanswered') return !prog || !prog.solved;
    if (state.statusFilter === 'mistakes') return prog && prog.hasMistake;
    return true;
  });
}

function getDisplayOptions(question) {
  const base = question.options.map((opt, idx) => ({ ...opt, origIdx: idx }));
  if (!state.shuffleOptions) return base;

  if (!state.shuffledOptionsMap[question.id] || state.shuffledOptionsMap[question.id].length !== base.length) {
    state.shuffledOptionsMap[question.id] = shuffleArray(base.map(o => o.origIdx));
  }
  return state.shuffledOptionsMap[question.id].map(idx => base[idx]);
}

function handleOptionClick(question, origIdx) {
  const rec = state.progress[question.id] || {
    clicked: [],
    solved: false,
    hasMistake: false,
    lastResult: null
  };

  if (!state.allowRetry && rec.clicked.length > 0) return;

  if (!rec.clicked.includes(origIdx)) {
    rec.clicked.push(origIdx);
  }

  if (question.options[origIdx].isCorrect) {
    rec.solved = true;
    rec.lastResult = 'correct';
  } else {
    rec.hasMistake = true;
    rec.lastResult = 'wrong';
    if (!state.allowRetry) rec.solved = true;
  }

  state.progress[question.id] = rec;
  saveState();
  render();
}

function render() {
  const countAll = state.questions.length;
  const countGH = state.questions.filter(q => q.deck === 'ГХ').length;
  const countGT = state.questions.filter(q => q.deck === 'ГТ').length;

  document.getElementById('countAll').textContent = countAll;
  document.getElementById('countGH').textContent = countGH;
  document.getElementById('countGT').textContent = countGT;

  if (state.loadedFiles.length > 0) {
    document.getElementById('loadedFilesInfo').textContent =
      'Активные базы: ' + state.loadedFiles.join(', ');
    document.getElementById('headerSubtitle').textContent =
      `Всего вопросов: ${countAll} (ГХ: ${countGH}, ГТ: ${countGT})`;
  }

  document.querySelectorAll('.tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.deck === state.activeDeck);
  });

  const deckPool = state.activeDeck === 'ALL'
    ? state.questions
    : state.questions.filter(q => q.deck === state.activeDeck);

  let ok = 0;
  let err = 0;
  let answered = 0;

  for (const q of deckPool) {
    const p = state.progress[q.id];
    if (p && p.clicked.length > 0) {
      answered++;
      if (p.hasMistake) err++;
      else if (p.solved) ok++;
    }
  }

  document.getElementById('statCorrect').textContent = `✓ ${ok}`;
  document.getElementById('statWrong').textContent = `✕ ${err}`;

  const pct = deckPool.length > 0 ? Math.round((answered / deckPool.length) * 100) : 0;
  document.getElementById('progressBar').style.width = `${pct}%`;

  const list = getFilteredQuestions();
  const quizCard = document.getElementById('quizCard');
  const emptyState = document.getElementById('emptyState');

  if (list.length === 0) {
    quizCard.classList.add('hidden');
    emptyState.classList.remove('hidden');
    return;
  }

  quizCard.classList.remove('hidden');
  emptyState.classList.add('hidden');

  if (state.currentIndex >= list.length) state.currentIndex = list.length - 1;
  if (state.currentIndex < 0) state.currentIndex = 0;

  const currentQ = list[state.currentIndex];
  const prog = state.progress[currentQ.id] || {
    clicked: [],
    solved: false,
    hasMistake: false,
    lastResult: null
  };

  const badge = document.getElementById('deckBadge');
  badge.textContent = currentQ.deck;
  badge.className = currentQ.deck === 'ГТ' ? 'badge gt' : 'badge';

  document.getElementById('questionCounter').textContent =
    `Вопрос ${state.currentIndex + 1} из ${list.length} (№${currentQ.number})`;

  const jumpInput = document.getElementById('jumpInput');
  jumpInput.max = list.length;
  jumpInput.value = state.currentIndex + 1;

  document.getElementById('questionText').textContent = currentQ.question;

  const container = document.getElementById('optionsContainer');
  container.innerHTML = '';

  const options = getDisplayOptions(currentQ);
  const locked = !state.allowRetry && prog.clicked.length > 0;

  options.forEach((opt, idx) => {
    const wasClicked = prog.clicked.includes(opt.origIdx);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'option-btn';

    if (wasClicked) {
      btn.classList.add(opt.isCorrect ? 'correct' : 'wrong');
    }
    if (locked && !wasClicked) {
      btn.disabled = true;
    }

    const numSpan = document.createElement('span');
    numSpan.className = 'option-num';
    numSpan.textContent = String(idx + 1);

    const textSpan = document.createElement('span');
    textSpan.textContent = opt.text;

    btn.appendChild(numSpan);
    btn.appendChild(textSpan);
    btn.addEventListener('click', () => handleOptionClick(currentQ, opt.origIdx));
    container.appendChild(btn);
  });

  const feedbackBanner = document.getElementById('feedbackBanner');
  let result = prog.lastResult;
  if (!result && prog.clicked.length > 0) {
    const lastIdx = prog.clicked[prog.clicked.length - 1];
    result = currentQ.options[lastIdx]?.isCorrect ? 'correct' : 'wrong';
  }

  if (result === 'correct') {
    feedbackBanner.textContent = MSG_CORRECT;
    feedbackBanner.className = 'feedback-banner correct';
  } else if (result === 'wrong') {
    feedbackBanner.textContent = MSG_WRONG;
    feedbackBanner.className = 'feedback-banner wrong';
  } else {
    feedbackBanner.textContent = '';
    feedbackBanner.className = 'feedback-banner hidden';
  }

  document.getElementById('prevBtn').disabled = state.currentIndex === 0;
  document.getElementById('nextBtn').disabled = state.currentIndex >= list.length - 1;
}

async function handlePdfUpload(fileList) {
  const files = Array.from(fileList).filter(f => f.name.toLowerCase().endsWith('.pdf'));
  if (!files.length) {
    alert('Выберите файлы в формате PDF (ГХ.pdf и ГТ .pdf).');
    return;
  }

  const loader = document.getElementById('loadingIndicator');
  const statusEl = document.getElementById('parserStatus');
  loader.classList.remove('hidden');
  statusEl.textContent = 'Распознаю вопросы из PDF...';

  try {
    const parsedByDeck = {};
    const summaries = [];

    for (const file of files) {
      const deck = detectDeckName(file.name);
      const buffer = await file.arrayBuffer();
      const lines = await extractLinesFromArrayBuffer(buffer);
      const questions = parseQuestions(lines, deck);

      if (!parsedByDeck[deck]) parsedByDeck[deck] = [];
      parsedByDeck[deck].push(...questions);
      summaries.push(`${file.name} (${questions.length} вопр.)`);
    }

    const updatedDecks = new Set(Object.keys(parsedByDeck));
    const keptOld = state.questions.filter(q => !updatedDecks.has(q.deck));
    const merged = [...keptOld];
    for (const deck of updatedDecks) {
      merged.push(...parsedByDeck[deck]);
    }

    if (merged.length === 0) {
      throw new Error('Вопросы не найдены.');
    }

    state.questions = merged;
    state.loadedFiles = summaries;
    state.currentIndex = 0;
    rebuildRandomOrder();
    saveState();

    statusEl.textContent = `Загружено вопросов: ${merged.length}. Вопросы и ответы перемешаны.`;
    render();
  } catch (err) {
    console.error(err);
    statusEl.textContent = 'Ошибка: ' + err.message;
  } finally {
    loader.classList.add('hidden');
  }
}

async function loadBundledPdfsIfNeeded() {
  if (state.questions.length > 0) return;

  const loader = document.getElementById('loadingIndicator');
  const statusEl = document.getElementById('parserStatus');
  loader.classList.remove('hidden');

  try {
    const merged = [];
    const summaries = [];

    for (const item of BUNDLED_PDFS) {
      const resp = await fetch(encodeURI(item.url));
      if (!resp.ok) continue;
      const buffer = await resp.arrayBuffer();
      const lines = await extractLinesFromArrayBuffer(buffer);
      const parsed = parseQuestions(lines, item.deck);
      merged.push(...parsed);
      summaries.push(`${item.name} (${parsed.length} вопр.)`);
    }

    if (merged.length > 0) {
      state.questions = merged;
      state.loadedFiles = summaries;
      rebuildRandomOrder();
      saveState();
      statusEl.textContent = `Загружено вопросов из репозитория: ${merged.length}. Вопросы и ответы перемешаны.`;
      render();
    } else {
      document.getElementById('loadedFilesInfo').textContent =
        'Нажмите «Загрузить PDF» или перетащите ГХ.pdf и ГТ .pdf сюда';
    }
  } catch (e) {
    console.warn('Автозагрузка PDF из репозитория не сработала:', e);
    document.getElementById('loadedFilesInfo').textContent =
      'Нажмите «Загрузить PDF» или перетащите ГХ.pdf и ГТ .pdf сюда';
  } finally {
    loader.classList.add('hidden');
  }
}

async function init() {
  try {
    const savedQ = JSON.parse(localStorage.getItem(STORAGE_QUESTIONS) || 'null');
    const savedP = JSON.parse(localStorage.getItem(STORAGE_PROGRESS) || 'null');
    const savedF = JSON.parse(localStorage.getItem(STORAGE_FILES) || 'null');

    if (Array.isArray(savedQ) && savedQ.length > 0) state.questions = savedQ;
    if (savedP) state.progress = savedP;
    if (Array.isArray(savedF)) state.loadedFiles = savedF;
  } catch (e) {}

  rebuildRandomOrder();

  const pdfInput = document.getElementById('pdfInput');
  const uploadBtn = document.getElementById('uploadBtn');
  const dropzone = document.getElementById('dropzone');

  const openPicker = () => {
    pdfInput.value = '';
    pdfInput.click();
  };

  uploadBtn.addEventListener('click', openPicker);
  dropzone.addEventListener('click', openPicker);

  pdfInput.addEventListener('change', (e) => {
    if (e.target.files && e.target.files.length > 0) {
      handlePdfUpload(e.target.files);
    }
  });

  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });

  dropzone.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });

  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handlePdfUpload(e.dataTransfer.files);
    }
  });

  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      state.activeDeck = tab.dataset.deck;
      state.currentIndex = 0;
      if (state.shuffleQuestions) rebuildRandomOrder();
      render();
    });
  });

  document.getElementById('reshuffleBtn').addEventListener('click', () => {
    state.shuffleQuestions = true;
    state.shuffleOptions = true;
    document.getElementById('shuffleQuestionsToggle').checked = true;
    document.getElementById('shuffleOptionsToggle').checked = true;
    rebuildRandomOrder();
    state.currentIndex = 0;
    render();
  });

  document.getElementById('statusFilter').addEventListener('change', (e) => {
    state.statusFilter = e.target.value;
    state.currentIndex = 0;
    if (state.shuffleQuestions) rebuildRandomOrder();
    render();
  });

  document.getElementById('resetFilterBtn').addEventListener('click', () => {
    state.statusFilter = 'all';
    document.getElementById('statusFilter').value = 'all';
    state.currentIndex = 0;
    render();
  });

  document.getElementById('prevBtn').addEventListener('click', () => {
    if (state.currentIndex > 0) {
      state.currentIndex--;
      render();
    }
  });

  document.getElementById('nextBtn').addEventListener('click', () => {
    const list = getFilteredQuestions();
    if (state.currentIndex < list.length - 1) {
      state.currentIndex++;
      render();
    }
  });

  document.getElementById('jumpInput').addEventListener('change', (e) => {
    const list = getFilteredQuestions();
    const num = parseInt(e.target.value, 10);
    if (num >= 1 && num <= list.length) {
      state.currentIndex = num - 1;
      render();
    }
  });

  document.getElementById('settingsBtn').addEventListener('click', () => {
    document.getElementById('settingsPanel').classList.toggle('hidden');
  });

  document.getElementById('allowRetryToggle').addEventListener('change', (e) => {
    state.allowRetry = e.target.checked;
    render();
  });

  document.getElementById('shuffleQuestionsToggle').addEventListener('change', (e) => {
    state.shuffleQuestions = e.target.checked;
    if (state.shuffleQuestions) rebuildRandomOrder();
    state.currentIndex = 0;
    render();
  });

  document.getElementById('shuffleOptionsToggle').addEventListener('change', (e) => {
    state.shuffleOptions = e.target.checked;
    state.shuffledOptionsMap = {};
    render();
  });

  document.getElementById('resetProgressBtn').addEventListener('click', () => {
    if (confirm('Сбросить всю статистику ответов?')) {
      state.progress = {};
      saveState();
      render();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (['INPUT', 'SELECT'].includes(e.target.tagName)) return;
    const list = getFilteredQuestions();
    if (!list.length) return;

    if (e.key === 'ArrowLeft' && state.currentIndex > 0) {
      state.currentIndex--;
      render();
    } else if (e.key === 'ArrowRight' && state.currentIndex < list.length - 1) {
      state.currentIndex++;
      render();
    } else if (['1', '2', '3', '4'].includes(e.key)) {
      const opts = getDisplayOptions(list[state.currentIndex]);
      const chosen = opts[parseInt(e.key, 10) - 1];
      if (chosen) handleOptionClick(list[state.currentIndex], chosen.origIdx);
    }
  });

  render();
  await loadBundledPdfsIfNeeded();
}

init();