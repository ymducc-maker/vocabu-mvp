import React, { useEffect, useMemo, useRef, useState } from 'react';
import PlacementStep from './features/placement/PlacementStep';
import './App.css';

/* =========================================================
   Vocabu — MVP build 7f (stabilized)
   ---------------------------------------------------------
   • «Ещё один пакет» — стабильный, без зависимостей от гонок
   • Прогресс: уроки/слова/точность/скорость/SRS-статус/мосты
   • SRS-кнопки: 10м / 4ч / 20ч / 3д / 7д / 30д (2 ряда)
   • «Настроить план» — панель без повторного теста
   • Тексты: «Перейти к повторам», интервал-подсказки
   ========================================================= */

/** ===================== Типы и хранилище ===================== */
type Step = 'placement' | 'learn' | 'review' | 'progress';
type LessonMode = 'standard' | 'lite';

type Plan = {
  createdAt: number;
  context: string;
  style: string;
  pair: string;
  horizon: number;
  recommendation: { perDay: number; perWeek: number; total: number };
  todaySet: Array<{
    id: string;
    term: string;
    translation: string;
    source?: string;
  }>;
  pool: Array<{
    id: string;
    term: string;
    translation: string;
    source?: string;
  }>;
  comfortMode?: boolean;
  userWords?: Array<{ id: string; term: string; translation: string }>;
};

type FlipWord = {
  id: string;
  term: string;
  translation: string;
  source?: string;
};

type LessonEvent =
  | { id: string; ex: 'FLIP'; known: boolean; at: number }
  | { id: string; ex: 'MCQ'; correct: boolean; latency: number; at: number }
  | {
      id: string;
      ex: 'TYPE';
      correct: boolean;
      typos: number;
      latency: number;
      at: number;
    };

type ProgressState = {
  date: string;
  done: number;
  target: number;
  countedIds: string[];
  lessons: number;
};

type Grade = 'Again' | 'Hard' | 'Good' | 'Easy' | 'Solid' | 'Master';

type SrsItem = {
  id: string;
  term: string;
  translation: string;
  reps: number;
  dueAt: number;
  lastGrade?: Grade;
  createdAt: number;
  source?: string;
};

type SrsHistoryRow = { id: string; grade: Grade; at: number };

const LS = {
  STEP: 'vocabu.ui.step.v1',
  PLAN: 'vocabu.plan.v1',
  MODE: 'vocabu.lessonMode.v1',
  PROGRESS: 'vocabu.progress.v1',
  LESSON_EVENTS: 'vocabu.lessonEvents.v1',
  SRS_QUEUE: 'vocabu.srsQueue.v1',
  SRS_HISTORY: 'vocabu.srsHistory.v1',
};

const safeParse = <T>(raw: string | null): T | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};
const readLS = <T>(k: string): T | null =>
  safeParse<T>(localStorage.getItem(k));
const writeLS = <T>(k: string, v: T) =>
  localStorage.setItem(k, JSON.stringify(v));

function todayKey() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString().slice(0, 10);
}

const progressStore = {
  read(): ProgressState {
    const today = todayKey();
    const raw = readLS<ProgressState>(LS.PROGRESS);
    if (!raw || raw.date !== today) {
      const fresh: ProgressState = {
        date: today,
        done: 0,
        target: 0,
        countedIds: [],
        lessons: 0,
      };
      writeLS(LS.PROGRESS, fresh);
      return fresh;
    }
    return raw;
  },
  setTarget(target: number) {
    const st = this.read();
    const next: ProgressState = {
      ...st,
      target: Math.max(0, Math.floor(target)) || 0,
    };
    writeLS(LS.PROGRESS, next);
    return next;
  },
  incrementUnique(id: string) {
    const st = this.read();
    if (!id || st.countedIds.includes(id)) return st;
    const next: ProgressState = {
      ...st,
      done: st.done + 1,
      countedIds: [...st.countedIds, id],
    };
    writeLS(LS.PROGRESS, next);
    return next;
  },
  addManyUnique(ids: string[]) {
    const st = this.read();
    const add = ids.filter((id) => id && !st.countedIds.includes(id));
    if (!add.length) return st;
    const next: ProgressState = {
      ...st,
      done: st.done + add.length,
      countedIds: [...st.countedIds, ...add],
    };
    writeLS(LS.PROGRESS, next);
    return next;
  },
  incLesson() {
    const st = this.read();
    const next: ProgressState = { ...st, lessons: st.lessons + 1 };
    writeLS(LS.PROGRESS, next);
    return next;
  },
};

/** ===================== Вспом. функции ===================== */
function shuffle<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const now = () => Date.now();
function normalizeStr(s: string) {
  return s.toLowerCase().trim().replace(/\s+/g, ' ');
}
function levDist(a: string, b: string) {
  const s = normalizeStr(a),
    t = normalizeStr(b);
  const m = s.length,
    n = t.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array(n + 1).fill(0)
  );
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
    }
  }
  return dp[m][n];
}
function isTypeInCorrect(input: string, target: string) {
  const d = levDist(input, target);
  return d <= 1 || normalizeStr(input) === normalizeStr(target);
}
function msToHuman(ms: number) {
  if (ms <= 0) return 'сейчас';
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}м`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}ч`;
  const d = Math.round(h / 24);
  return `${d}д`;
}

/** ===================== Пакет урока ===================== */
function uniqueCandidates(plan: Plan) {
  const seen: Record<string, boolean> = {};
  return [...(plan.todaySet || []), ...(plan.pool || [])].filter((w) => {
    if (seen[w.id]) return false;
    seen[w.id] = true;
    return true;
  });
}

function pickLessonWords(
  plan: Plan,
  already: string[],
  size: number
): FlipWord[] {
  const seen = new Set(already);
  const candidates = uniqueCandidates(plan).filter((w) => !seen.has(w.id));
  return candidates.slice(0, Math.max(1, size)).map((w) => ({
    id: w.id,
    term: w.term,
    translation: w.translation,
    source: w.source,
  }));
}
function allCandidates(plan: Plan): FlipWord[] {
  return uniqueCandidates(plan).map((w) => ({
    id: w.id,
    term: w.term,
    translation: w.translation,
    source: w.source,
  }));
}
function makeOptions(correct: FlipWord, candidates: FlipWord[], total = 4) {
  const distr = candidates
    .filter((c) => c.id !== correct.id)
    .map((c) => c.translation);
  const pick = shuffle(distr).slice(0, Math.max(0, total - 1));
  return shuffle([
    { text: correct.translation, correct: true },
    ...pick.map((t) => ({ text: t, correct: false })),
  ]);
}

/** ===================== Упражнения ===================== */
const FlipCard: React.FC<{
  word: FlipWord;
  onKnown: () => void;
  onLater: () => void;
}> = ({ word, onKnown, onLater }) => {
  const [show, setShow] = useState(false);
  return (
    <div className="card">
      <h3>Шаг 1: Flip — вспомните значение</h3>
      <div className="muted" style={{ marginBottom: 8 }}>
        Нажмите <b>слово</b>, чтобы увидеть значение. Если уверены —{' '}
        <b>«Знаю»</b>. Если хотите вернуться позже — <b>«Повторить позже»</b>.
      </div>
      <div
        className="srs__card"
        style={{
          cursor: 'pointer',
          userSelect: 'none',
          minHeight: 120,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
        }}
        onClick={() => setShow((v) => !v)}
      >
        {!show ? (
          <>
            <div className="srs__term" style={{ marginBottom: 6 }}>
              {word.term}
            </div>
            <div className="muted">
              Нажмите карточку, чтобы показать перевод
            </div>
          </>
        ) : (
          <>
            <div className="srs__term" style={{ marginBottom: 6 }}>
              {word.term}
            </div>
            <div className="srs__translation">{word.translation}</div>
          </>
        )}
      </div>
      <div className="buttonsRow" style={{ marginTop: 10 }}>
        <button className="btn" onClick={onLater}>
          Повторить позже
        </button>
        <button className="btn btn-primary" onClick={onKnown}>
          Знаю
        </button>
      </div>
      <div className="muted" style={{ marginTop: 6 }}>
        🗣️ Тренировка произношения — скоро.
      </div>
    </div>
  );
};

const MCQ: React.FC<{
  word: FlipWord;
  candidates: FlipWord[];
  onAnswer: (correct: boolean, latency: number) => void;
}> = ({ word, candidates, onAnswer }) => {
  const [opts, setOpts] = useState<{ text: string; correct: boolean }[]>([]);
  const [picked, setPicked] = useState<number | null>(null);
  const [ts, setTs] = useState<number>(() => now());
  useEffect(() => {
    setOpts(makeOptions(word, candidates));
    setPicked(null);
    setTs(now());
  }, [word.id]);
  return (
    <div className="card">
      <h3>Шаг 2: Выбор — найдите правильный перевод</h3>
      <div className="muted" style={{ marginBottom: 8 }}>
        Что значит слово: <b>{word.term}</b>?
      </div>
      <div style={{ display: 'grid', gap: 8 }}>
        {opts.map((o, i) => (
          <button
            key={i}
            className={`btn ${
              picked === i ? (o.correct ? 'btn-primary' : 'srs-again') : ''
            }`}
            onClick={() => setPicked(i)}
          >
            {o.text}
          </button>
        ))}
      </div>
      <div className="buttonsRow" style={{ marginTop: 10 }}>
        <button
          className="btn btn-primary"
          disabled={picked == null}
          onClick={() =>
            onAnswer(picked != null ? opts[picked].correct : false, now() - ts)
          }
        >
          Далее →
        </button>
      </div>
    </div>
  );
};

const TypeIn: React.FC<{
  word: FlipWord;
  onAnswer: (correct: boolean, typos: number, latency: number) => void;
}> = ({ word, onAnswer }) => {
  const [val, setVal] = useState('');
  const [ts, setTs] = useState<number>(() => now());
  useEffect(() => {
    setVal('');
    setTs(now());
  }, [word.id]);
  const check = () => {
    const ok = isTypeInCorrect(val, word.term);
    const typos = levDist(val, word.term);
    onAnswer(ok, typos, now() - ts);
  };
  return (
    <div className="card">
      <h3>Шаг 3: Ввод — напишите слово</h3>
      <div className="muted" style={{ marginBottom: 8 }}>
        Напишите по-английски: «{word.translation}»
      </div>
      <input
        value={val}
        onChange={(e) => setVal(e.target.value)}
        className="input"
        placeholder="_ _ _"
        style={{
          padding: 10,
          borderRadius: 8,
          border: '1px solid #ddd',
          width: '100%',
          marginBottom: 8,
        }}
      />
      <div className="buttonsRow">
        <button className="btn btn-primary" onClick={check}>
          Проверить →
        </button>
      </div>
    </div>
  );
};

/** ===================== Итог урока ===================== */
const LessonSummary: React.FC<{
  stats: {
    total: number;
    flipKnown: number;
    mcqCorrect: number;
    typeCorrect: number;
    avgLatencyMs: number;
    buckets: { today: number; in3d: number; in7d: number };
  };
  canShowNextPack: boolean;
  onNextPack: () => void;
  onExtraPack: () => void;
  onToSRS: () => void;
  onToPlan: () => void;
}> = ({
  stats,
  canShowNextPack,
  onNextPack,
  onExtraPack,
  onToSRS,
  onToPlan,
}) => (
  <div className="card">
    <h3>Урок завершён</h3>
    <div className="line">
      <b>Пройдено слов:</b> {stats.total}
    </div>
    <div className="line">
      Flip «Знаю»: <b>{stats.flipKnown}</b>
    </div>
    <div className="line">
      Точность: Выбор{' '}
      <b>{Math.round((stats.mcqCorrect / Math.max(1, stats.total)) * 100)}%</b>,
      Ввод{' '}
      <b>{Math.round((stats.typeCorrect / Math.max(1, stats.total)) * 100)}%</b>
    </div>
    <div className="line">
      Средняя скорость: ~
      {Math.round(stats.avgLatencyMs / Math.max(1, stats.total))} мс/слово
    </div>
    <div className="card" style={{ marginTop: 10 }}>
      <h4 style={{ margin: 0, marginBottom: 6 }}>План повторов</h4>
      <div className="muted">
        Сегодня: {stats.buckets.today} · Через 3 дня: {stats.buckets.in3d} ·
        Через неделю: {stats.buckets.in7d}
      </div>
      <div className="muted" style={{ marginTop: 6 }}>
        Интервалы: 10м → 4ч → 20ч → 3д → 7д → 30д.
      </div>
    </div>

    <div className="buttonsRow" style={{ marginTop: 12 }}>
      {canShowNextPack && (
        <button className="btn btn-primary" onClick={onNextPack}>
          Следующий пакет
        </button>
      )}
      <button className="btn btn-primary" onClick={onExtraPack}>
        Ещё один пакет (по желанию)
      </button>
      <button className="btn btn-secondary" onClick={onToSRS}>
        Перейти к повторам →
      </button>
      <button className="btn" onClick={onToPlan}>
        ← Настроить план
      </button>
    </div>
  </div>
);

/** ===================== Контроллер урока ===================== */
type Stage = 'flip' | 'mcq' | 'type' | 'summary';
const LessonController: React.FC<{
  initialWords: FlipWord[];
  candidates: FlipWord[];
  mode: LessonMode;
  onFinish: (events: LessonEvent[], wordIds: string[]) => void;
  incrementDaily: (id: string) => void;
  canShowNextPack: boolean;
  onNextPack: () => void;
  onExtraPack: () => void;
  onToSRS: () => void;
  onToPlan: () => void;
}> = ({
  initialWords,
  candidates,
  mode,
  onFinish,
  incrementDaily,
  canShowNextPack,
  onNextPack,
  onExtraPack,
  onToSRS,
  onToPlan,
}) => {
  const [words, setWords] = useState<FlipWord[]>(() => initialWords.slice());
  const [idx, setIdx] = useState(0);
  const [stage, setStage] = useState<Stage>('flip');
  const [events, setEvents] = useState<LessonEvent[]>([]);
  const saved = useRef(false);
  const current = words[idx];

  useEffect(() => {
    if (stage !== 'summary' || saved.current) return;
    saved.current = true;
    onFinish(
      events,
      words.map((w) => w.id)
    );
  }, [stage]); // eslint-disable-line

  const goNextWord = () => {
    if (idx < words.length - 1) {
      setIdx(idx + 1);
      setStage('flip');
    } else {
      setStage('summary');
    }
  };
  const header = current ? (
    <div className="muted" style={{ marginBottom: 8 }}>
      Слово {Math.min(idx + 1, words.length)} из {words.length}
    </div>
  ) : null;

  if (!current && stage !== 'summary')
    return (
      <div className="card">
        <h3>Нет слов для урока</h3>
        <div className="muted">Добавьте план на шаге «План и Плейсмент».</div>
      </div>
    );

  if (stage === 'flip' && current) {
    return (
      <>
        {header}
        <FlipCard
          word={current}
          onKnown={() => {
            setEvents((e) => [
              ...e,
              { id: current.id, ex: 'FLIP', known: true, at: now() },
            ]);
            incrementDaily(current.id);
            setStage('mcq');
          }}
          onLater={() => {
            setEvents((e) => [
              ...e,
              { id: current.id, ex: 'FLIP', known: false, at: now() },
            ]);
            const rest = words.filter((_, i) => i !== idx);
            setWords([...rest, current]);
            setIdx(Math.min(idx, rest.length - 1));
          }}
        />
      </>
    );
  }
  if (stage === 'mcq' && current) {
    return (
      <>
        {header}
        <MCQ
          word={current}
          candidates={candidates}
          onAnswer={(correct, latency) => {
            setEvents((e) => [
              ...e,
              { id: current.id, ex: 'MCQ', correct, latency, at: now() },
            ]);
            if (mode === 'lite') goNextWord();
            else setStage('type');
          }}
        />
      </>
    );
  }
  if (stage === 'type' && current) {
    return (
      <>
        {header}
        <TypeIn
          word={current}
          onAnswer={(correct, typos, latency) => {
            setEvents((e) => [
              ...e,
              {
                id: current.id,
                ex: 'TYPE',
                correct,
                typos,
                latency,
                at: now(),
              },
            ]);
            goNextWord();
          }}
        />
      </>
    );
  }

  // Итоги
  const flipKnown = events.filter((e) => e.ex === 'FLIP' && e.known).length;
  const mcqTotal = events.filter((e) => e.ex === 'MCQ').length;
  const mcqCorrect = events.filter((e) => e.ex === 'MCQ' && e.correct).length;
  const typeTotal = events.filter((e) => e.ex === 'TYPE').length;
  const typeCorrect = events.filter((e) => e.ex === 'TYPE' && e.correct).length;
  const avgLatency =
    events
      .filter(
        (e: any) =>
          (e.ex === 'MCQ' || e.ex === 'TYPE') &&
          typeof (e as any).latency === 'number'
      )
      .reduce((a, b: any) => a + (b.latency || 0), 0) /
    Math.max(1, mcqTotal + typeTotal);

  const buckets = {
    today: Math.ceil(words.length * 0.3),
    in3d: Math.ceil(words.length * 0.5),
    in7d:
      words.length -
      Math.ceil(words.length * 0.3) -
      Math.ceil(words.length * 0.5),
  };

  return (
    <LessonSummary
      stats={{
        total: words.length,
        flipKnown,
        mcqCorrect,
        typeCorrect,
        avgLatencyMs: Math.round(avgLatency || 0),
        buckets,
      }}
      canShowNextPack={canShowNextPack}
      onNextPack={onNextPack}
      onExtraPack={onExtraPack}
      onToSRS={onToSRS}
      onToPlan={onToPlan}
    />
  );
};

/** ===================== SRS (План повторений) ===================== */
const INTERVALS = {
  Again: 10 * 60 * 1000, // 10 минут
  Hard: 4 * 60 * 60 * 1000, // 4 часа
  Good: 20 * 60 * 60 * 1000, // 20 часов
  Easy: 3 * 24 * 60 * 60 * 1000, // 3 дня
  Solid: 7 * 24 * 60 * 60 * 1000, // 7 дней
  Master: 30 * 24 * 60 * 60 * 1000, // 30 дней
} as const;

function startIntervalByMemoryScore(score: number): Grade {
  if (score >= 0.9) return 'Master';
  if (score >= 0.8) return 'Solid';
  if (score >= 0.6) return 'Good';
  if (score >= 0.4) return 'Hard';
  return 'Again';
}

function srsCalendarSummary(queue: SrsItem[]) {
  const nowTs = now();
  const endOfDay = (() => {
    const d = new Date();
    d.setHours(23, 59, 59, 999);
    return d.getTime();
  })();
  const end3d = nowTs + 3 * 24 * 60 * 60 * 1000;
  const end7d = nowTs + 7 * 24 * 60 * 60 * 1000;
  let today = 0,
    in3d = 0,
    in7d = 0;
  for (const it of queue) {
    if (it.dueAt <= endOfDay) today++;
    else if (it.dueAt <= end3d) in3d++;
    else if (it.dueAt <= end7d) in7d++;
  }
  return { today, in3d, in7d };
}

function nextDueMs(queue: SrsItem[]) {
  const future = queue.filter((q) => q.dueAt > now());
  if (!future.length) return 0;
  const min = Math.min(...future.map((f) => f.dueAt));
  return Math.max(0, min - now());
}

const SRSReview: React.FC<{
  queue: SrsItem[];
  onGrade: (item: SrsItem, g: Grade) => void;
}> = ({ queue, onGrade }) => {
  const due = useMemo(() => queue.filter((q) => q.dueAt <= now()), [queue]);
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (due.length > 0) setStarted(true);
  }, [due.length]);

  const [idx, setIdx] = useState(0);
  const current = due[idx];
  const next = () => setIdx((i) => (i < due.length - 1 ? i + 1 : 0));

  const cal = srsCalendarSummary(queue);
  const freshToday = useMemo(() => {
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    return queue.filter(
      (q) => q.reps === 0 && q.createdAt >= dayStart.getTime()
    );
  }, [queue]);
  const nextMs = useMemo(() => nextDueMs(queue), [queue]);

  if (!current && freshToday.length > 0) {
    return (
      <div className="card">
        <h3>Перейти к повторам — настройте ритм</h3>
        <div className="muted" style={{ marginBottom: 8 }}>
          Выберите интервалы для новых слов. Интервалы:{' '}
          <b>10м · 4ч · 20ч · 3д · 7д · 30д</b>.
        </div>

        <div style={{ display: 'grid', gap: 10 }}>
          {freshToday.map((it) => (
            <div key={it.id} className="card" style={{ padding: 12 }}>
              <div className="srs__term">{it.term}</div>
              <div className="srs__translation">({it.translation})</div>
              <div
                className="srs__actions"
                style={{
                  marginTop: 8,
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3,1fr)',
                  gap: 6,
                }}
              >
                <button
                  className="btn srs-again"
                  onClick={() => onGrade(it, 'Again')}
                >
                  10м
                </button>
                <button
                  className="btn srs-hard"
                  onClick={() => onGrade(it, 'Hard')}
                >
                  4ч
                </button>
                <button
                  className="btn srs-good"
                  onClick={() => onGrade(it, 'Good')}
                >
                  20ч
                </button>
                <button
                  className="btn srs-easy"
                  onClick={() => onGrade(it, 'Easy')}
                >
                  3д
                </button>
                <button className="btn" onClick={() => onGrade(it, 'Solid')}>
                  7д
                </button>
                <button className="btn" onClick={() => onGrade(it, 'Master')}>
                  30д
                </button>
              </div>
            </div>
          ))}
        </div>

        <div className="muted" style={{ marginTop: 8 }}>
          Сегодня: {cal.today} · 3 дня: {cal.in3d} · Неделя: {cal.in7d} ·
          Ближайший повтор: {msToHuman(nextMs)}
        </div>
      </div>
    );
  }

  if (queue.length === 0) {
    return (
      <div className="card">
        <h3>План повторений (SRS)</h3>
        <div className="muted">
          Здесь будут появляться слова после уроков. Пока очередь пуста.
        </div>
      </div>
    );
  }

  if (!current) {
    return (
      <div className="card">
        <h3>
          {started ? 'План повторов сформирован' : 'План повторений (SRS)'}
        </h3>
        {started ? (
          <>
            <div>
              Отлично! Вы назначили повторы для всех карточек «на сейчас».
            </div>
            <div className="muted">
              Сегодня: {cal.today} · 3 дня: {cal.in3d} · Неделя: {cal.in7d} ·
              Ближайший повтор: {msToHuman(nextMs)}
            </div>
            <div className="muted" style={{ marginTop: 6 }}>
              Интервалы: 10м → 4ч → 20ч → 3д → 7д → 30д.
            </div>
          </>
        ) : (
          <>
            <div>На сейчас карточек нет.</div>
            <div className="muted">
              Сегодня: {cal.today} · 3 дня: {cal.in3d} · Неделя: {cal.in7d} ·
              Ближайший повтор: {msToHuman(nextMs)}
            </div>
            <div className="muted" style={{ marginTop: 8 }}>
              📆 Визуальный календарь — скоро.
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="card">
      <h3>План повторений (SRS)</h3>
      <div className="muted" style={{ marginBottom: 8 }}>
        Vocabu автоматически планирует повторы. Ниже — ручная корректировка
        темпа для карточек «на сейчас».
      </div>
      <div className="srs__counter">
        Карточка {idx + 1} из {due.length}
      </div>
      <div className="srs__card">
        <div className="srs__term">{current.term}</div>
        <div className="srs__translation">({current.translation})</div>
      </div>
      <div className="muted" style={{ marginBottom: 6 }}>
        Выберите интервал:
      </div>
      <div
        className="srs__actions"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3,1fr)',
          gap: 6,
        }}
      >
        <button
          className="btn srs-again"
          onClick={() => {
            onGrade(current, 'Again');
            next();
          }}
        >
          10м
        </button>
        <button
          className="btn srs-hard"
          onClick={() => {
            onGrade(current, 'Hard');
            next();
          }}
        >
          4ч
        </button>
        <button
          className="btn srs-good"
          onClick={() => {
            onGrade(current, 'Good');
            next();
          }}
        >
          20ч
        </button>
        <button
          className="btn srs-easy"
          onClick={() => {
            onGrade(current, 'Easy');
            next();
          }}
        >
          3д
        </button>
        <button
          className="btn"
          onClick={() => {
            onGrade(current, 'Solid');
            next();
          }}
        >
          7д
        </button>
        <button
          className="btn"
          onClick={() => {
            onGrade(current, 'Master');
            next();
          }}
        >
          30д
        </button>
      </div>
      <div className="muted" style={{ marginTop: 8 }}>
        Интервалы: 10м → 4ч → 20ч → 3д → 7д → 30д.
      </div>
    </div>
  );
};

/** ===================== Панель «Настроить план» ===================== */
const PlanSettingsPanel: React.FC<{
  plan: Plan;
  onClose: () => void;
  onApply: (next: Plan) => void;
}> = ({ plan, onClose, onApply }) => {
  const [context, setContext] = useState(plan.context || '');
  const [perDay, setPerDay] = useState<number>(
    plan.recommendation?.perDay || 10
  );
  const [userWordsText, setUserWordsText] = useState<string>(() => {
    const list = plan.userWords || [];
    return list.map((w) => `${w.term} — ${w.translation}`).join('\n');
  });
  const [difficulty, setDifficulty] = useState<'keep' | 'easier' | 'harder'>(
    'keep'
  );

  const apply = () => {
    const parsed: Plan['userWords'] = [];
    userWordsText
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean)
      .forEach((line) => {
        const m = line.split(/—|--|-|:/);
        if (m.length >= 2) {
          const term = m[0].trim();
          const translation = m.slice(1).join(' ').trim();
          const id = `user_${term}_${translation}`
            .toLowerCase()
            .replace(/\s+/g, '_');
          parsed.push({ id, term, translation });
        }
      });

    const base = uniqueCandidates(plan);
    const userAsWords = (parsed || []).map((w) => ({
      id: w.id,
      term: w.term,
      translation: w.translation,
      source: 'user' as const,
    }));
    let pool = shuffle([...userAsWords, ...base]);

    if (difficulty === 'easier') pool = pool.reverse();
    if (difficulty === 'harder') pool = shuffle(pool);

    const next: Plan = {
      ...plan,
      context,
      recommendation: {
        ...plan.recommendation,
        perDay: perDay || 10,
        perWeek: (perDay || 10) * 5,
        total: plan.recommendation?.total || 300,
      },
      userWords: parsed,
      pool,
      todaySet: plan.todaySet,
    };
    onApply(next);
  };

  return (
    <div className="card" style={{ border: '2px solid #e5e7eb' }}>
      <h3>Настроить план</h3>
      <div className="muted" style={{ marginBottom: 8 }}>
        Измените тему, дневную норму и свои слова. Мини-тест повторять не нужно.
      </div>

      <label className="muted" style={{ display: 'block', marginBottom: 6 }}>
        Тема / контекст
      </label>
      <input
        className="input"
        value={context}
        onChange={(e) => setContext(e.target.value)}
        placeholder="Напр.: IT, Travel, Business"
        style={{ marginBottom: 10 }}
      />

      <label className="muted" style={{ display: 'block', marginBottom: 6 }}>
        Дневная норма
      </label>
      <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
        {[8, 10, 15, 20].map((n) => (
          <button
            key={n}
            className={`btn ${perDay === n ? 'btn-primary' : ''}`}
            onClick={() => setPerDay(n)}
          >
            {n}
          </button>
        ))}
      </div>

      <label className="muted" style={{ display: 'block', marginBottom: 6 }}>
        Ваши слова (каждое с новой строки: слово — перевод)
      </label>
      <textarea
        className="input"
        rows={6}
        value={userWordsText}
        onChange={(e) => setUserWordsText(e.target.value)}
        placeholder={`espresso — эспрессо\nstrong coffee — крепкий кофе`}
      />

      <label
        className="muted"
        style={{ display: 'block', margin: '10px 0 6px' }}
      >
        Пересобрать пул
      </label>
      <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
        <button
          className={`btn ${difficulty === 'keep' ? 'btn-primary' : ''}`}
          onClick={() => setDifficulty('keep')}
        >
          Без изменений
        </button>
        <button
          className={`btn ${difficulty === 'easier' ? 'btn-primary' : ''}`}
          onClick={() => setDifficulty('easier')}
        >
          Слегка проще
        </button>
        <button
          className={`btn ${difficulty === 'harder' ? 'btn-primary' : ''}`}
          onClick={() => setDifficulty('harder')}
        >
          Слегка сложнее
        </button>
      </div>

      <div className="buttonsRow">
        <button className="btn" onClick={onClose}>
          Отмена
        </button>
        <button className="btn btn-primary" onClick={apply}>
          Сохранить изменения
        </button>
      </div>
    </div>
  );
};

/** ===================== Главный компонент ===================== */
function AppInner() {
  const [step, setStep] = useState<Step>(
    () => readLS<Step>(LS.STEP) || 'placement'
  );
  const [lessonMode, setLessonMode] = useState<LessonMode>(
    () => readLS<LessonMode>(LS.MODE) || 'standard'
  );
  useEffect(() => writeLS(LS.STEP, step), [step]);
  useEffect(() => writeLS(LS.MODE, lessonMode), [lessonMode]);

  const [plan, setPlan] = useState<Plan | null>(() => readLS<Plan>(LS.PLAN));
  useEffect(() => {
    if (plan) writeLS(LS.PLAN, plan);
  }, [plan]);

  // Автоподхват плана и переход в «Обучение» при первом запуске
  useEffect(() => {
    const id = setInterval(() => {
      const p = readLS<Plan>(LS.PLAN);
      if (p && (!plan || p.createdAt !== plan.createdAt)) {
        setPlan(p);
        progressStore.setTarget(p.recommendation?.perDay || 10);
        const prog = progressStore.read();
        if (prog.done === 0) {
          setStep('learn');
          writeLS(LS.STEP, 'learn' as any);
        }
      }
    }, 400);
    return () => clearInterval(id);
  }, [plan?.createdAt]);

  const [progress, setProgress] = useState<ProgressState>(() =>
    progressStore.read()
  );
  useEffect(() => {
    const t = Number(plan?.recommendation?.perDay || 0);
    setProgress(progressStore.setTarget(t || 10));
  }, [plan?.createdAt]);

  useEffect(() => {
    const handler = (e: Event) => {
      try {
        const d = (e as any).detail as { step?: Step };
        if (d?.step) setStep(d.step);
      } catch {}
    };
    window.addEventListener('vocabu:navigate', handler);
    return () => window.removeEventListener('vocabu:navigate', handler);
  }, []);

  const dailyTarget =
    progress.target || Number(plan?.recommendation?.perDay || 10);
  const PACK_SIZE = useMemo(
    () => (dailyTarget > 0 ? dailyTarget : 10),
    [dailyTarget]
  );

  // «Ещё один пакет» — осознанные пуски
  const [extraRequests, setExtraRequests] = useState(0);

  const lessonWords = useMemo<FlipWord[]>(() => {
    if (!plan) return [];
    const needExtra = extraRequests > 0;
    if (!needExtra && progress.done >= dailyTarget) return [];
    return pickLessonWords(plan, progress.countedIds, PACK_SIZE);
  }, [
    plan,
    progress.countedIds,
    PACK_SIZE,
    progress.done,
    dailyTarget,
    extraRequests,
  ]);

  const candidates = useMemo<FlipWord[]>(
    () => (plan ? allCandidates(plan) : []),
    [plan]
  );

  const [srsQueue, setSrsQueue] = useState<SrsItem[]>(
    () => readLS<SrsItem[]>(LS.SRS_QUEUE) ?? []
  );
  const [srsHistory, setSrsHistory] = useState<SrsHistoryRow[]>(
    () => readLS<SrsHistoryRow[]>(LS.SRS_HISTORY) ?? []
  );
  useEffect(() => writeLS(LS.SRS_QUEUE, srsQueue), [srsQueue]);
  useEffect(() => writeLS(LS.SRS_HISTORY, srsHistory), [srsHistory]);

  const finishLesson = (events: LessonEvent[], wordIds: string[]) => {
    const prev = readLS<LessonEvent[]>(LS.LESSON_EVENTS) ?? [];
    writeLS(LS.LESSON_EVENTS, [...prev, ...events]);
    setProgress(progressStore.addManyUnique(wordIds));
    setProgress(progressStore.incLesson());
    if (extraRequests > 0) setExtraRequests(extraRequests - 1);

    const byId: Record<
      string,
      { flip?: boolean; mcq?: boolean; type?: boolean; lat?: number[] }
    > = {};
    for (const e of events) {
      if (!byId[e.id]) byId[e.id] = { lat: [] };
      if (e.ex === 'FLIP') byId[e.id].flip = e.known;
      if (e.ex === 'MCQ') {
        byId[e.id].mcq = e.correct;
        (byId[e.id].lat as number[]).push(e.latency);
      }
      if (e.ex === 'TYPE') {
        byId[e.id].type = e.correct;
        (byId[e.id].lat as number[]).push(e.latency);
      }
    }

    const toAdd: SrsItem[] = [];
    const mapExisting = new Map(srsQueue.map((q) => [q.id, q]));
    const fromPlanDict: Record<string, FlipWord> = {};
    [...(plan?.todaySet ?? []), ...(plan?.pool ?? [])].forEach(
      (w) =>
        (fromPlanDict[w.id] = {
          id: w.id,
          term: w.term,
          translation: w.translation,
          source: w.source,
        })
    );

    wordIds.forEach((id) => {
      const meta = byId[id] || {};
      const score =
        (meta.flip ? 0.2 : 0) + (meta.mcq ? 0.35 : 0) + (meta.type ? 0.45 : 0);
      const startGrade = startIntervalByMemoryScore(score);
      const baseMs = INTERVALS[startGrade];

      const existing = mapExisting.get(id);
      const word = fromPlanDict[id];
      if (!word) return;

      if (existing) {
        const updated: SrsItem = {
          ...existing,
          reps: existing.reps,
          lastGrade: existing.lastGrade ?? startGrade,
          dueAt: Math.max(existing.dueAt, now() + baseMs * 0.5),
          createdAt: existing.createdAt,
        };
        mapExisting.set(id, updated);
      } else {
        toAdd.push({
          id,
          term: word.term,
          translation: word.translation,
          reps: 0,
          lastGrade: startGrade,
          dueAt: now() + baseMs,
          createdAt: now(),
          source: word.source,
        });
      }
    });

    setSrsQueue([...mapExisting.values(), ...toAdd]);
  };

  const gradeSrs = (item: SrsItem, g: Grade) => {
    const ms = INTERVALS[g] ?? INTERVALS.Good;
    const updated: SrsItem = {
      ...item,
      reps: (item.reps ?? 0) + 1,
      lastGrade: g,
      dueAt: now() + ms,
    };
    setSrsQueue((prev) => [updated, ...prev.filter((x) => x.id !== item.id)]);
    setSrsHistory((prev) => [...prev, { id: item.id, grade: g, at: now() }]);
  };

  // ======= Агрегаты для Прогресса =======
  const lessonEvents = readLS<LessonEvent[]>(LS.LESSON_EVENTS) ?? [];
  const todayEvents = lessonEvents.filter((e) => {
    const d = new Date(e.at);
    d.setHours(0, 0, 0, 0);
    return d.toISOString().slice(0, 10) === progress.date;
  });
  const mcqT = todayEvents.filter((e) => e.ex === 'MCQ').length;
  const mcqC = todayEvents.filter((e) => e.ex === 'MCQ' && e.correct).length;
  const typeT = todayEvents.filter((e) => e.ex === 'TYPE').length;
  const typeC = todayEvents.filter((e) => e.ex === 'TYPE' && e.correct).length;
  const avgLatencyMs = (() => {
    const arr = todayEvents.filter(
      (e: any) =>
        (e.ex === 'MCQ' || e.ex === 'TYPE') &&
        typeof (e as any).latency === 'number'
    ) as any[];
    if (!arr.length) return 0;
    return Math.round(
      arr.reduce((a, b) => a + (b.latency || 0), 0) / arr.length
    );
  })();
  const calSummary = srsCalendarSummary(srsQueue);
  const nextRepeatMs = nextDueMs(srsQueue);
  const todayGrades = (() => {
    const start = new Date(progress.date);
    start.setHours(0, 0, 0, 0);
    const end = new Date(progress.date);
    end.setHours(23, 59, 59, 999);
    const rows = srsHistory.filter(
      (h) => h.at >= start.getTime() && h.at <= end.getTime()
    );
    const acc: Record<Grade, number> = {
      Again: 0,
      Hard: 0,
      Good: 0,
      Easy: 0,
      Solid: 0,
      Master: 0,
    };
    rows.forEach((r) => (acc[r.grade] = (acc[r.grade] || 0) + 1));
    return acc;
  })();

  const resetAll = () => {
    localStorage.clear();
    location.reload();
  };

  // Настройки плана — показ панели
  const [showPlanSettings, setShowPlanSettings] = useState(false);

  return (
    <div className="app">
      <nav className="nav">
        <button
          className={`navLink ${step === 'placement' ? 'active' : ''}`}
          onClick={() => setStep('placement')}
        >
          План и Плейсмент
        </button>
        <button
          className={`navLink ${step === 'learn' ? 'active' : ''}`}
          onClick={() => setStep('learn')}
        >
          Обучение
        </button>
        <button
          className={`navLink ${step === 'review' ? 'active' : ''}`}
          onClick={() => setStep('review')}
        >
          План повторений
        </button>
        <button
          className={`navLink ${step === 'progress' ? 'active' : ''}`}
          onClick={() => setStep('progress')}
        >
          Прогресс
        </button>

        <div
          style={{
            marginLeft: 'auto',
            display: 'flex',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <span className="muted">
            Сегодня: <b>{progress.done}</b> /{' '}
            {progress.target || Number(plan?.recommendation?.perDay || 10)}
          </span>
          <button className="btn" onClick={resetAll}>
            Сбросить данные
          </button>
        </div>
      </nav>

      {/* ---------- План ---------- */}
      {step === 'placement' && (
        <div className="page">
          <PlacementStep
            // @ts-ignore — если компонент отдаёт план коллбеком, подхватим мгновенно
            onPlanReady={(p: Plan) => {
              if (!p) return;
              setPlan(p);
              progressStore.setTarget(p.recommendation?.perDay || 10);
              setStep('learn');
            }}
          />
          {plan && (
            <div className="card" style={{ marginTop: 12 }}>
              <div className="buttonsRow">
                <button
                  className="btn btn-primary"
                  onClick={() => setStep('learn')}
                >
                  Начать обучение →
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ---------- Обучение ---------- */}
      {step === 'learn' && (
        <div className="page">
          {!plan ? (
            <div className="card">
              <h3>Обучение</h3>
              <div className="muted">
                Сформируйте план на шаге «План и Плейсмент», чтобы начать.
              </div>
              <div className="buttonsRow" style={{ marginTop: 8 }}>
                <button className="btn" onClick={() => setStep('placement')}>
                  ← К плану
                </button>
              </div>
            </div>
          ) : lessonWords.length === 0 ? (
            <div className="card">
              <h3>На сегодня слов больше нет</h3>
              <div className="muted">
                Вы прошли все запланированные на сегодня слова.
              </div>
              <div className="buttonsRow" style={{ marginTop: 8 }}>
                <button
                  className="btn btn-secondary"
                  onClick={() => setStep('review')}
                >
                  Перейти к повторам →
                </button>
                <button
                  className="btn btn-primary"
                  onClick={() => setExtraRequests(extraRequests + 1)}
                >
                  Ещё один пакет (по желанию)
                </button>
                <button
                  className="btn"
                  onClick={() => setShowPlanSettings(true)}
                >
                  ← Настроить план
                </button>
              </div>
              {showPlanSettings && plan && (
                <div style={{ marginTop: 12 }}>
                  <PlanSettingsPanel
                    plan={plan}
                    onClose={() => setShowPlanSettings(false)}
                    onApply={(next) => {
                      setPlan(next);
                      setShowPlanSettings(false);
                      progressStore.setTarget(
                        next.recommendation?.perDay || 10
                      );
                    }}
                  />
                </div>
              )}
            </div>
          ) : (
            <>
              <div className="card" style={{ marginBottom: 12 }}>
                <h3>Урок: {lessonWords.length} слов из вашего плана</h3>
                <div className="muted" style={{ marginBottom: 8 }}>
                  Для каждого слова: Flip → Выбор → Ввод (в лёгком режиме «Ввод»
                  пропускается).
                </div>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                  }}
                >
                  <label
                    className="muted"
                    style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                  >
                    <input
                      type="checkbox"
                      checked={lessonMode === 'lite'}
                      onChange={(e) =>
                        setLessonMode(e.target.checked ? 'lite' : 'standard')
                      }
                    />
                    Лёгкий режим (пропуск шага «Ввод»)
                  </label>
                  <button
                    className="btn"
                    onClick={() => setShowPlanSettings(!showPlanSettings)}
                  >
                    Настроить план
                  </button>
                </div>
              </div>

              {showPlanSettings && plan && (
                <div style={{ marginBottom: 12 }}>
                  <PlanSettingsPanel
                    plan={plan}
                    onClose={() => setShowPlanSettings(false)}
                    onApply={(next) => {
                      setPlan(next);
                      setShowPlanSettings(false);
                      progressStore.setTarget(
                        next.recommendation?.perDay || 10
                      );
                    }}
                  />
                </div>
              )}

              <LessonController
                initialWords={lessonWords}
                candidates={candidates}
                mode={lessonMode}
                incrementDaily={(id) =>
                  setProgress(progressStore.incrementUnique(id))
                }
                canShowNextPack={
                  progress.done + lessonWords.length < (progress.target || 10)
                }
                onNextPack={() =>
                  window.dispatchEvent(
                    new CustomEvent('vocabu:navigate', {
                      detail: { step: 'learn' },
                    })
                  )
                }
                onExtraPack={() => {
                  setExtraRequests(extraRequests + 1);
                  window.dispatchEvent(
                    new CustomEvent('vocabu:navigate', {
                      detail: { step: 'learn' },
                    })
                  );
                }}
                onToSRS={() =>
                  window.dispatchEvent(
                    new CustomEvent('vocabu:navigate', {
                      detail: { step: 'review' },
                    })
                  )
                }
                onToPlan={() => setShowPlanSettings(true)}
                onFinish={(events, ids) => {
                  setProgress(progressStore.addManyUnique(ids));
                  finishLesson(events, ids);
                }}
              />
            </>
          )}
        </div>
      )}

      {/* ---------- SRS ---------- */}
      {step === 'review' && (
        <div className="page">
          <SRSReview queue={srsQueue} onGrade={gradeSrs} />
          <div className="buttonsRow" style={{ marginTop: 12 }}>
            <button className="btn" onClick={() => setStep('learn')}>
              ← К обучению
            </button>
            <button className="btn" onClick={() => setStep('progress')}>
              К прогрессу →
            </button>
          </div>
        </div>
      )}

      {/* ---------- Прогресс ---------- */}
      {step === 'progress' && (
        <div className="page">
          <div className="card">
            <h3>Ваш прогресс</h3>
            <div className="muted" style={{ marginBottom: 8 }}>
              Сегодня: <b>{progress.done}</b> слов · Дневная цель:{' '}
              {progress.target || Number(plan?.recommendation?.perDay || 10)} ·
              Уроков: <b>{progress.lessons}</b> · Дата: {progress.date}
            </div>

            <div className="card" style={{ marginBottom: 8 }}>
              <h4 style={{ margin: 0, marginBottom: 6 }}>
                Точность и скорость
              </h4>
              <div className="muted">
                Выбор: {mcqC}/{mcqT} (
                {mcqT ? Math.round((mcqC / mcqT) * 100) : 0}%) · Ввод: {typeC}/
                {typeT} ({typeT ? Math.round((typeC / typeT) * 100) : 0}%) ·
                Средняя скорость: {avgLatencyMs} мс
              </div>
            </div>

            <div className="card" style={{ marginBottom: 8 }}>
              <h4 style={{ margin: 0, marginBottom: 6 }}>
                SRS — ближайшие повторы
              </h4>
              <div className="muted">
                Сегодня: {calSummary.today} · 3 дня: {calSummary.in3d} · Неделя:{' '}
                {calSummary.in7d} · Ближайший повтор: {msToHuman(nextRepeatMs)}
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                Оценки сегодня — Again: {todayGrades.Again} · Hard:{' '}
                {todayGrades.Hard} · Good: {todayGrades.Good} · Easy:{' '}
                {todayGrades.Easy} · 7д: {todayGrades.Solid} · 30д:{' '}
                {todayGrades.Master}
              </div>
            </div>

            <div className="buttonsRow">
              <button
                className="btn btn-secondary"
                onClick={() => setStep('review')}
              >
                Перейти к повторам →
              </button>
              <button
                className="btn btn-primary"
                onClick={() => {
                  setExtraRequests(extraRequests + 1);
                  setStep('learn');
                }}
              >
                Ещё один пакет
              </button>
            </div>

            <div className="muted" style={{ marginTop: 10 }}>
              🔐 Данные хранятся локально. Синхронизация — позже.
              <br />
              👩‍🏫 Экспорт для преподавателя — скоро.
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** ===================== Обёртка с перехватом ошибок ===================== */
class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { err: string | null }
> {
  constructor(props: any) {
    super(props);
    this.state = { err: null };
  }
  static getDerivedStateFromError(e: any) {
    return { err: e?.message || String(e) || 'Unknown error' };
  }
  componentDidCatch(e: any) {
    console.error('App crashed:', e);
  }
  render() {
    if (this.state.err) {
      return (
        <div className="app">
          <div className="card">
            <h3>Ошибка в приложении</h3>
            <div className="muted">
              Перехватили ошибку, чтобы не показывать пустой экран.
            </div>
            <pre style={{ whiteSpace: 'pre-wrap' }}>{this.state.err}</pre>
            <div className="buttonsRow" style={{ marginTop: 8 }}>
              <button
                className="btn"
                onClick={() => {
                  localStorage.clear();
                  location.reload();
                }}
              >
                Очистить данные и перезагрузить
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children as any;
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <AppInner />
    </AppErrorBoundary>
  );
}
