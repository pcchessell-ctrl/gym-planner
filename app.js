/* =====================================================================
   Gym Planner: stage 1 (gym programme, workout logging, progression)

   How it works, in plain English:
   - Your programme has 3 days, each with a list of exercises.
   - Each exercise has a target: sets x a rep range (e.g. 8-12) at a weight.
   - During a workout you type the weight and reps you actually did.
   - When you finish, the app updates next week's weight:
       * Hit the TOP of the rep range on EVERY set  -> weight goes up.
       * Otherwise                                  -> same weight, aim for more reps.
   - Everything is saved on your phone (no account, no internet needed).
   ===================================================================== */

const STORAGE_KEY = 'gymPlanner.v1';

/* ---------- Small helpers ---------- */
const uid = () => Math.random().toString(36).slice(2, 10);
const fmt = (n) => String(Math.round(Number(n) * 100) / 100);           // 42.50 -> "42.5"
const ukDate = (iso) => new Date(iso).toLocaleDateString('en-GB');        // DD/MM/YYYY
const ukDay = (iso) => new Date(iso).toLocaleDateString('en-GB', { weekday: 'short' });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* In-app "Are you sure?" box. (The browser's own pop-ups get blocked in some places,
   so the app draws its own.) Returns true if you tap the main button. */
function ask(message, okLabel = 'Yes', danger = true, showCancel = true) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'modal';
    overlay.innerHTML = `
      <div class="sheet">
        <p>${esc(message)}</p>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-m="ok">${esc(okLabel)}</button>
        ${showCancel ? '<button class="btn" data-m="no">Cancel</button>' : ''}
      </div>`;
    overlay.addEventListener('click', (e) => {
      const b = e.target.closest('[data-m]');
      if (!b && e.target !== overlay) return;   // taps inside the box (not on a button) do nothing
      overlay.remove();
      resolve(b ? b.dataset.m === 'ok' : false);
    });
    document.body.appendChild(overlay);
  });
}
const tell = (message) => ask(message, 'OK', false, false);

function ex(name, sets, repMin, repMax, weight, increment) {
  return { id: uid(), name, sets, repMin, repMax, weight, increment };
}

/* ---------- Starting programme (edit it in the Programme tab) ---------- */
function defaultState() {
  return {
    programme: {
      days: [
        //            name, sets, min reps, max reps, kg, +kg each time
        { id: uid(), name: 'Push', exercises: [
          ex('Bench press', 3, 3, 6, 110, 2.5),
          ex('Incline press', 3, 5, 8, 40, 2.5),
          ex('Tricep pushdown', 3, 8, 12, 25, 2),
          ex('Overhead extension', 3, 8, 12, 20, 2.5),
        ]},
        { id: uid(), name: 'Pull', exercises: [
          ex('Pulldown', 3, 8, 12, 50, 2.5),
          ex('Row', 3, 8, 10, 21, 2.5),
          ex('Incline curls', 3, 8, 12, 16, 2),
          ex('BB curl', 3, 7, 10, 25, 5),
        ]},
        { id: uid(), name: 'Legs', exercises: [
          ex('Leg press', 3, 6, 10, 160, 5),
          ex('Leg extension', 3, 8, 12, 65, 2.5),
          ex('Curl', 3, 8, 12, 70, 2.5),
        ]},
      ],
    },
    sessions: [],        // finished workouts, newest last
    active: null,        // the workout in progress (kept if you close the app)
  };
}

/* ---------- Saving and loading ---------- */
function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && saved.programme) return saved;
  } catch (e) { /* fall through to a fresh start */ }
  return defaultState();
}
function save() { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }

let state = load();
let ui = { tab: 'train', summary: null };

/* ---------- Lookups ---------- */
const findDay = (id) => state.programme.days.find((d) => d.id === id);
const findExercise = (id) => {
  for (const d of state.programme.days) {
    const e = d.exercises.find((x) => x.id === id);
    if (e) return e;
  }
  return null;
};
function lastTimeFor(exId) {
  for (let i = state.sessions.length - 1; i >= 0; i--) {
    const e = state.sessions[i].exercises.find((x) => x.exId === exId);
    if (e && e.sets.length) return e;
  }
  return null;
}
function nextDay() {
  const days = state.programme.days;
  const last = state.sessions[state.sessions.length - 1];
  if (!last) return days[0];
  const i = days.findIndex((d) => d.id === last.dayId);
  return days[(i + 1) % days.length] || days[0];
}
const target = (e) => `${e.sets} × ${e.repMin}–${e.repMax} @ ${fmt(e.weight)} kg`;

/* =====================================================================
   PROGRESSION: the "progressive overload" rule
   ===================================================================== */
function progress(exercise, loggedSets) {
  const sets = loggedSets.filter((s) => s.reps !== '' && s.weight !== '');
  if (!sets.length) {
    return { newWeight: exercise.weight, kind: 'skip', note: 'Not logged, target unchanged' };
  }
  // Base the next target on what you actually lifted (your lightest working set).
  const base = Math.min(...sets.map((s) => Number(s.weight)));
  const allSetsDone = sets.length >= exercise.sets;
  const hitTopEveryTime = sets.every((s) => Number(s.reps) >= exercise.repMax);

  if (allSetsDone && hitTopEveryTime) {
    const newWeight = base + Number(exercise.increment);
    return { newWeight, kind: 'up', note: `Hit ${exercise.repMax}+ reps on every set → up to ${fmt(newWeight)} kg` };
  }
  const reason = !allSetsDone
    ? `Only ${sets.length} of ${exercise.sets} sets logged`
    : `Aim for ${exercise.repMax} reps on every set`;
  return { newWeight: base, kind: 'same', note: `Stay at ${fmt(base)} kg. ${reason}` };
}

/* =====================================================================
   SCREENS
   ===================================================================== */
const app = document.getElementById('app');

function render() {
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === ui.tab));
  if (ui.summary) return renderSummary();
  if (ui.tab === 'train') return state.active ? renderWorkout() : renderTrain();
  if (ui.tab === 'programme') return renderProgramme();
  if (ui.tab === 'history') return renderHistory();
}

/* ----- Train: choose a day ----- */
function dayCard(day, hero) {
  return `
    <section class="card ${hero ? 'hero' : ''}">
      ${hero ? '<div class="eyebrow">Next up</div>' : ''}
      <h2>${esc(day.name)}</h2>
      <ul class="ex-list">
        ${day.exercises.map((e) => `<li><span>${esc(e.name)}</span><span class="muted">${target(e)}</span></li>`).join('')}
      </ul>
      <button class="btn ${hero ? 'primary' : ''}" data-action="start" data-day="${day.id}">Start ${esc(day.name)} workout</button>
    </section>`;
}
function renderTrain() {
  const next = nextDay();
  const others = state.programme.days.filter((d) => d.id !== next.id);
  app.innerHTML = `
    <h1>Train</h1>
    ${dayCard(next, true)}
    ${others.length ? '<h3>Or pick another day</h3>' : ''}
    ${others.map((d) => dayCard(d, false)).join('')}`;
}

/* ----- Workout in progress: log sets ----- */
function renderWorkout() {
  const a = state.active;
  const day = findDay(a.dayId);
  const started = new Date(a.startedAt).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

  const cards = a.exercises.map((ae, i) => {
    const e = findExercise(ae.exId);
    if (!e) return '';
    const last = lastTimeFor(ae.exId);
    const lastText = last ? last.sets.map((s) => `${fmt(s.weight)}×${s.reps}`).join(', ') : 'First time';
    const rows = ae.sets.map((s, j) => `
      <div class="set-row ${s.reps !== '' ? 'done' : ''}">
        <span class="label">Set ${j + 1}</span>
        <input type="number" inputmode="decimal" step="any" placeholder="${fmt(e.weight)}" value="${esc(s.weight)}" data-ex="${i}" data-set="${j}" data-field="weight">
        <input type="number" inputmode="numeric" placeholder="${e.repMin}–${e.repMax}" value="${esc(s.reps)}" data-ex="${i}" data-set="${j}" data-field="reps">
      </div>`).join('');
    return `
      <section class="card">
        <h2>${esc(e.name)}</h2>
        <div class="muted small">Target: ${target(e)}</div>
        <div class="muted small">Last time: ${lastText}</div>
        <div class="set-head"><span></span><span>Weight (kg)</span><span>Reps</span></div>
        ${rows}
        <button class="btn small" style="margin-top:10px" data-action="add-set" data-ex="${i}">+ Add set</button>
      </section>`;
  }).join('');

  app.innerHTML = `
    <h1>${esc(day ? day.name : 'Workout')}</h1>
    <p class="muted small">Started ${started}. Type what you actually did after each set. It saves as you go.</p>
    ${cards}
    <button class="btn primary" data-action="finish">Finish workout</button>
    <button class="btn danger" data-action="cancel">Cancel workout</button>`;
}

/* ----- After finishing: what changes next week ----- */
function renderSummary() {
  const s = ui.summary;
  app.innerHTML = `
    <h1>Workout saved 💪</h1>
    <p class="muted">Here's how your ${esc(s.dayName)} programme changes for next time:</p>
    <section class="card">
      ${s.changes.map((c) => `
        <div class="change">
          <strong>${esc(c.name)}</strong><br>
          <span class="${c.kind === 'up' ? 'up' : 'same'}">${c.kind === 'up' ? '▲ ' : ''}${esc(c.note)}</span>
        </div>`).join('')}
    </section>
    <button class="btn primary" data-action="close-summary">Done</button>`;
}

/* ----- Programme editor ----- */
function renderProgramme() {
  const days = state.programme.days;
  app.innerHTML = `
    <h1>Programme</h1>
    <p class="muted small">Set your starting weights here. After that, the app adjusts them for you after each workout.</p>
    ${days.map((d, di) => `
      <section class="card">
        <div class="row">
          <input value="${esc(d.name)}" data-prog="day-name" data-day="${di}" aria-label="Day name">
          ${days.length > 1 ? `<button class="link-btn" data-action="remove-day" data-day="${di}">Remove</button>` : ''}
        </div>
        ${d.exercises.map((e, ei) => `
          <div class="edit-ex">
            <div class="row">
              <input value="${esc(e.name)}" data-prog="name" data-day="${di}" data-ex="${ei}" aria-label="Exercise name">
              <button class="link-btn" data-action="remove-ex" data-day="${di}" data-ex="${ei}">✕</button>
            </div>
            <div class="edit-grid">
              ${[['sets', 'Sets'], ['repMin', 'Min reps'], ['repMax', 'Max reps'], ['weight', 'Kg'], ['increment', '+Kg']]
                .map(([f, label]) => `<div><label>${label}</label><input type="number" inputmode="decimal" step="any" value="${fmt(e[f])}" data-prog="${f}" data-day="${di}" data-ex="${ei}"></div>`).join('')}
            </div>
          </div>`).join('')}
        <button class="btn small" style="margin-top:12px" data-action="add-ex" data-day="${di}">+ Add exercise</button>
      </section>`).join('')}
    ${days.length < 7 ? '<button class="btn" data-action="add-day">+ Add a training day</button>' : ''}

    <h3>Backup</h3>
    <section class="card">
      <p class="muted small" style="margin-top:0">Your data lives only on this device. Save a backup now and then, for example to iCloud Drive or Google Drive.</p>
      <button class="btn" data-action="export">Save backup file</button>
      <button class="btn" data-action="import">Restore from backup</button>
      <input type="file" id="import-file" accept="application/json,.json" hidden>
    </section>`;
}

/* ----- History and progress ----- */
function renderHistory() {
  const sessions = [...state.sessions].reverse();
  if (!sessions.length) {
    app.innerHTML = `<h1>History</h1><section class="card"><p class="muted">No workouts yet. Finish your first one and it'll appear here.</p></section>`;
    return;
  }
  // Progress: how each exercise's target weight has moved over time
  const progressRows = state.programme.days.flatMap((d) => d.exercises).map((e) => {
    const weights = state.sessions
      .flatMap((s) => s.exercises.filter((x) => x.exId === e.id && x.sets.length))
      .map((x) => x.targetWeight);
    if (!weights.length) return '';
    const trail = [...weights.slice(-4), e.weight].map(fmt).join(' → ');
    return `<li><span>${esc(e.name)}</span><span class="muted">${trail} kg</span></li>`;
  }).join('');

  app.innerHTML = `
    <h1>History</h1>
    <h3>Progress (target weight)</h3>
    <section class="card"><ul class="ex-list">${progressRows}</ul></section>
    <h3>Workouts</h3>
    ${sessions.map((s) => `
      <details class="card">
        <summary class="row"><strong>${esc(s.dayName)}</strong><span class="muted">${ukDay(s.date)} ${ukDate(s.date)}</span></summary>
        ${s.exercises.filter((x) => x.sets.length).map((x) => `
          <div class="change">
            <strong>${esc(x.name)}</strong>
            <div class="muted small">${x.sets.map((st) => `${fmt(st.weight)} kg × ${st.reps}`).join(' · ')}</div>
          </div>`).join('')}
      </details>`).join('')}`;
}

/* =====================================================================
   ACTIONS (what happens when you tap things)
   ===================================================================== */
function startWorkout(dayId) {
  const day = findDay(dayId);
  state.active = {
    dayId,
    startedAt: new Date().toISOString(),
    exercises: day.exercises.map((e) => ({
      exId: e.id,
      sets: Array.from({ length: e.sets }, () => ({ weight: fmt(e.weight), reps: '' })),
    })),
  };
  save(); render(); window.scrollTo(0, 0);
}

async function finishWorkout() {
  const a = state.active;
  const empty = a.exercises.some((ae) => ae.sets.some((s) => s.reps === ''));
  if (empty && !(await ask('Some sets have no reps entered. Finish anyway? Empty sets are skipped.', 'Finish workout', false))) return;

  const day = findDay(a.dayId);
  const changes = [];
  const session = { id: uid(), date: new Date().toISOString(), dayId: a.dayId, dayName: day ? day.name : 'Workout', exercises: [] };

  a.exercises.forEach((ae) => {
    const e = findExercise(ae.exId);
    if (!e) return;
    const logged = ae.sets.filter((s) => s.reps !== '' && s.weight !== '')
      .map((s) => ({ weight: Number(s.weight), reps: Number(s.reps) }));
    const result = progress(e, ae.sets);
    session.exercises.push({ exId: e.id, name: e.name, targetWeight: e.weight, sets: logged });
    changes.push({ name: e.name, ...result });
    e.weight = result.newWeight;          // update next week's programme
  });

  state.sessions.push(session);
  state.active = null;
  ui.summary = { dayName: session.dayName, changes };
  save(); render(); window.scrollTo(0, 0);
}

function exportBackup() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `gym-planner-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function importBackup(file) {
  const reader = new FileReader();
  reader.onload = async () => {
    let data;
    try {
      data = JSON.parse(reader.result);
      if (!data.programme || !Array.isArray(data.sessions)) throw new Error('bad file');
    } catch (e) {
      return tell("That file doesn't look like a Gym Planner backup.");
    }
    if (!(await ask('Replace everything in the app with this backup?', 'Replace'))) return;
    state = data; save(); render();
    tell('Backup restored.');
  };
  reader.readAsText(file);
}

/* Taps */
document.addEventListener('click', async (ev) => {
  const tab = ev.target.closest('[data-tab]');
  if (tab) { ui.tab = tab.dataset.tab; ui.summary = null; render(); window.scrollTo(0, 0); return; }

  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const { action } = btn.dataset;
  const di = Number(btn.dataset.day);
  const ei = Number(btn.dataset.ex);

  switch (action) {
    case 'start': startWorkout(btn.dataset.day); break;
    case 'finish': finishWorkout(); break;
    case 'cancel':
      if (await ask('Cancel this workout? Nothing from it will be saved.', 'Cancel workout')) { state.active = null; save(); render(); }
      break;
    case 'add-set': {
      const ae = state.active.exercises[ei];
      const lastSet = ae.sets[ae.sets.length - 1];
      ae.sets.push({ weight: lastSet ? lastSet.weight : '', reps: '' });
      save(); render();
      break;
    }
    case 'close-summary': ui.summary = null; render(); break;
    case 'add-ex':
      state.programme.days[di].exercises.push(ex('New exercise', 3, 8, 12, 20, 2.5));
      save(); render();
      break;
    case 'remove-ex': {
      const e = state.programme.days[di].exercises[ei];
      if (await ask(`Remove ${e.name} from the programme? Its past workouts stay in History.`, 'Remove')) {
        state.programme.days[di].exercises.splice(ei, 1); save(); render();
      }
      break;
    }
    case 'add-day':
      state.programme.days.push({ id: uid(), name: `Day ${state.programme.days.length + 1}`, exercises: [] });
      save(); render();
      break;
    case 'remove-day': {
      const d = state.programme.days[di];
      if (await ask(`Remove the ${d.name} day? Its past workouts stay in History.`, 'Remove')) {
        state.programme.days.splice(di, 1); save(); render();
      }
      break;
    }
    case 'export': exportBackup(); break;
    case 'import': document.getElementById('import-file').click(); break;
  }
});

/* Typing in boxes: saves straight away, without redrawing (so the keyboard stays open) */
document.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.dataset.field && state.active) {
    const s = state.active.exercises[Number(el.dataset.ex)].sets[Number(el.dataset.set)];
    s[el.dataset.field] = el.value;
    if (el.dataset.field === 'reps') el.closest('.set-row').classList.toggle('done', el.value !== '');
    save();
  } else if (el.dataset.prog) {
    const day = state.programme.days[Number(el.dataset.day)];
    if (el.dataset.prog === 'day-name') { day.name = el.value; }
    else {
      const e = day.exercises[Number(el.dataset.ex)];
      if (el.dataset.prog === 'name') e.name = el.value;
      else if (el.value !== '' && !isNaN(Number(el.value))) e[el.dataset.prog] = Number(el.value);
    }
    save();
  }
});

document.addEventListener('change', (ev) => {
  if (ev.target.id === 'import-file' && ev.target.files[0]) importBackup(ev.target.files[0]);
});

render();
