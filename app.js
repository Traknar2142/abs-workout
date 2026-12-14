import { WorkoutAudio } from "./audio.js?v=7";

const moves = [
  { title: "Скалолаз", start: 3.40, end: 23.40 },
  { title: "Прыжки в планке", start: 33.30, end: 53.30 },
  { title: "Медвежья планка с касанием коленей", start: 63.15, end: 83.15 },
  { title: "Повороты таза в планке", start: 93.15, end: 113.15 },
  { title: "Планка «Человек-паук»", start: 123.15, end: 143.15 },
  { title: "Перекрёстный скалолаз", start: 153.15, end: 173.15 },
];

const el = (id) => document.getElementById(id);
const video = el("video");
const workoutAudio = new WorkoutAudio();
const screen = el("screen");
const primary = el("primary");
const roundInput = el("rounds");
const secondsInput = el("seconds");
const restInput = el("rest");
const roundRestInput = el("round-rest");
const settingInputs = [roundInput, secondsInput, restInput, roundRestInput];
const defaultRestSeconds = Number(restInput.defaultValue);
const stepButtons = [...document.querySelectorAll(".stepper button")];
const listRows = moves.map((move, index) => {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "move-button";
  button.addEventListener("click", (event) => {
    selectMove(index);
    if (event.detail > 0) screen.scrollIntoView({ block: "nearest" });
  });
  const picture = new Image();
  picture.src = `./move-${index + 1}.jpg`;
  picture.alt = "";
  const title = document.createElement("span");
  title.textContent = move.title;
  const duration = document.createElement("span");
  duration.className = "list-duration";
  button.append(picture, title, duration);
  item.append(button);
  el("moves").append(item);
  return { button, duration };
});

const preferenceKey = "core-circuit-settings-v1";
let saved = {};
try { saved = JSON.parse(localStorage.getItem(preferenceKey)) || {}; } catch {}
const limit = (value, input, fallback) => Number.isFinite(value)
  ? Math.max(Number(input.min), Math.min(Number(input.max), Math.round(value)))
  : fallback;
let rounds = limit(saved.rounds, roundInput, 1);
let seconds = limit(saved.seconds, secondsInput, 20);
let restSeconds = limit(saved.restSeconds, restInput, defaultRestSeconds);
let roundRestSeconds = limit(saved.roundRestSeconds, roundRestInput, Number(roundRestInput.defaultValue));
video.muted = true;
workoutAudio.muted = saved.muted === true;

let state = "ready";
let round = 1;
let phases = [];
let phaseIndex = 0;
let repeatedSeconds = 0;
let roundRest = null;
const spokenCues = new Set();
const countdownCues = ["", "one", "two", "three", "four", "five"];
let firstMove = null;
const completedMoves = new Set();
let frame = 0;
let wakeLock;
let wakePending = false;
let playAttempt = 0;
let mediaState = "loading";

function saveSettings() {
  try { localStorage.setItem(preferenceKey, JSON.stringify({ rounds, seconds, restSeconds, roundRestSeconds, muted: workoutAudio.muted })); } catch {}
}

function buildPhases() {
  const phases = [{ kind: "prep", move: 0, start: 0, end: moves[0].start, duration: moves[0].start }];
  moves.forEach((move, index) => {
    phases.push({ kind: "work", move: index, start: move.start, end: move.end, duration: seconds });
    if (restSeconds > 0 && index + 1 < moves.length) {
      const end = moves[index + 1].start;
      const sourceDuration = end - move.end;
      const duration = restSeconds === defaultRestSeconds ? sourceDuration : restSeconds;
      // Short rests keep the end of the source transition, including its countdown.
      const start = duration < sourceDuration ? end - duration : move.end;
      phases.push({ kind: "rest", move: index + 1, start, end, duration });
    }
  });
  return phases;
}

function exercisePhaseIndex(phases, moveIndex) {
  return phases.findIndex((phase) => phase.kind === "work" && phase.move === moveIndex);
}

function clockText(total) {
  const whole = Math.max(0, Math.ceil(total - 0.0001));
  return [Math.floor(whole / 60), whole % 60].map((part) => String(part).padStart(2, "0")).join(":");
}

function updateSettings() {
  roundInput.value = rounds;
  secondsInput.value = seconds;
  restInput.value = restSeconds;
  roundRestInput.value = roundRestSeconds;
  const locked = state === "running" || state === "paused";
  settingInputs.forEach((input) => { input.disabled = locked; });
  stepButtons.forEach((button) => {
    const input = el(button.dataset.for);
    const bound = Number(button.dataset.delta) < 0 ? input.min : input.max;
    button.disabled = locked || Number(input.value) === Number(bound);
  });
  const plan = buildPhases();
  const [prep, ...exercisePhases] = plan;
  const fullRound = exercisePhases.reduce((sum, phase) => sum + phase.duration, 0);
  const skipped = firstMove === null ? 0 : plan.slice(0, exercisePhaseIndex(plan, firstMove))
    .reduce((sum, phase) => sum + phase.duration, 0);
  const duration = Math.round(prep.duration + fullRound * rounds + roundRestSeconds * (rounds - 1) - skipped);
  const minutes = Math.floor(duration / 60);
  el("estimate").textContent = `≈ ${minutes ? `${minutes} мин ` : ""}${duration % 60} сек`;
  listRows.forEach((row) => { row.duration.textContent = `${seconds} сек`; });
}

function updateSound() {
  el("sound").setAttribute("aria-pressed", String(!workoutAudio.muted));
  el("sound-label").textContent = workoutAudio.muted ? "Звук выключен" : "Звук включён";
  el("sound").firstElementChild.textContent = workoutAudio.muted ? "◖×" : "◖))";
}

function render() {
  const phase = phases[phaseIndex];
  const inWorkout = state === "running" || state === "paused";
  const phaseKind = roundRest ? "rest" : phase?.kind;
  const moveIndex = roundRest ? 0 : inWorkout ? phase.move : (firstMove ?? 0);
  const phaseLabels = { prep: "Приготовьтесь", work: "Упражнение", rest: "Отдых" };
  const inWorkoutLabel = roundRest ? "Отдых между кругами" : phaseLabels[phaseKind];
  el("phase").textContent = state === "paused" ? "Пауза" : inWorkout ? inWorkoutLabel : "Готовы?";
  el("phase").dataset.kind = inWorkout && state !== "paused" ? phaseKind : "";
  el("round-status").textContent = `Круг ${inWorkout ? round : 1} из ${rounds}`;
  el("move-name").textContent = moves[moveIndex].title;
  el("move-count").textContent = inWorkout && phaseKind === "rest" ? "Дальше" : `Упражнение ${moveIndex + 1} из ${moves.length}`;
  if (!inWorkout) el("clock").textContent = clockText(seconds);
  if (!screen.classList.contains("playing")) el("poster").src = `./move-${moveIndex + 1}.jpg`;
  el("completion").hidden = state !== "complete";
  if (state === "complete") el("result").textContent = `Выполнено упражнений: ${completedMoves.size}`;
  primary.disabled = mediaState === "loading";
  const actionLabels = { ready: "Начать тренировку", running: "Пауза", paused: "Продолжить", complete: "Начать заново" };
  const loadingLabels = { loading: "Загружаем тренировку…", failed: "Повторить загрузку" };
  el("action-label").textContent = loadingLabels[mediaState] ?? actionLabels[state];
  el("action-icon").textContent = state === "running" ? "❚❚" : "▶";
  el("reset").hidden = !inWorkout;
  listRows.forEach((row, index) => {
    if (state !== "complete" && index === moveIndex) row.button.setAttribute("aria-current", "step");
    else row.button.removeAttribute("aria-current");
  });
  updateSettings();
}

function showFeedback(message = "") {
  const feedback = el("feedback");
  feedback.textContent = message;
  feedback.hidden = !message;
}

async function loadMedia() {
  mediaState = "loading";
  render();
  showFeedback();
  let url;
  try {
    // The hosting gateway can respond to Range requests with the whole file.
    // A local Blob lets the video element seek without network byte ranges.
    const [response] = await Promise.all([fetch("./workout.mp4?v=2"), workoutAudio.load()]);
    if (!response.ok) throw new Error("Video download failed");
    const recording = await response.blob();
    if (!recording.size) throw new Error("Video file is empty");
    url = URL.createObjectURL(recording);
    await new Promise((resolve, reject) => {
      const onMetadata = () => {
        video.removeEventListener("error", onError);
        resolve();
      };
      const onError = () => {
        video.removeEventListener("loadedmetadata", onMetadata);
        reject(new Error("Cannot read video"));
      };
      video.addEventListener("loadedmetadata", onMetadata, { once: true });
      video.addEventListener("error", onError, { once: true });
      video.src = url;
    });
    mediaState = "ready";
  } catch {
    if (url) {
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
    }
    mediaState = "failed";
    showFeedback("Не удалось загрузить видео или звук. Проверьте подключение и повторите загрузку.");
  }
  render();
}

async function keepScreenOn() {
  if (!navigator.wakeLock || wakeLock || wakePending || document.hidden) return;
  wakePending = true;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (state !== "running") {
      await lock.release();
      return;
    }
    wakeLock = lock;
    lock.addEventListener("release", () => { if (wakeLock === lock) wakeLock = undefined; }, { once: true });
  } catch {
    // Playback also works on browsers without screen wake lock.
  } finally { wakePending = false; }
}

function stopPlayback({ resetAudio = false } = {}) {
  playAttempt += 1;
  cancelAnimationFrame(frame);
  frame = 0;
  video.pause();
  workoutAudio.stop({ reset: resetAudio });
  wakeLock?.release().catch(() => {});
}

function setPhase(index) {
  phaseIndex = index;
  repeatedSeconds = 0;
  spokenCues.clear();
  workoutAudio.cancelCue();
  render();
}

function speakOnce(cue) {
  if (!spokenCues.has(cue) && workoutAudio.playCue(cue)) spokenCues.add(cue);
}

function speakCountdown(remaining, maxCount) {
  const second = Math.ceil(remaining - 0.0001);
  if (second >= 1 && second <= maxCount && remaining > second - 0.35) {
    speakOnce(countdownCues[second]);
  }
}

function updatePosition(duration, elapsed) {
  const timeLabel = clockText(duration - elapsed);
  if (el("clock").textContent !== timeLabel) el("clock").textContent = timeLabel;
  const fraction = Math.max(0, Math.min(1, elapsed / duration));
  el("progress").style.setProperty("--progress", fraction);
}

function seekToPhase(index) {
  if (video.error) video.load();
  const phase = phases[index];
  video.currentTime = phase.start;
  setPhase(index);
  updatePosition(phase.duration, 0);
}

function selectMove(index) {
  if (state === "ready" || state === "complete") {
    readSettings();
    state = "ready";
    firstMove = index;
    screen.classList.remove("playing");
    el("progress").style.setProperty("--progress", 0);
    render();
    return;
  }
  const resumeVideo = roundRest && state === "running";
  roundRest = null;
  seekToPhase(exercisePhaseIndex(phases, index));
  if (resumeVideo) play();
}

function remainingRoundRest() {
  return Math.max(0, roundRest.remaining - (performance.now() - roundRest.startedAt) / 1000);
}

function resumeRoundRest() {
  roundRest.startedAt = performance.now();
  state = "running";
  workoutAudio.start();
  render();
  updatePosition(roundRestSeconds, roundRestSeconds - roundRest.remaining);
  if (!frame) frame = requestAnimationFrame(updateFrame);
  keepScreenOn();
}

function sync() {
  if (state !== "running") return;
  if (roundRest) {
    const remaining = remainingRoundRest();
    if (remaining > 0) {
      updatePosition(roundRestSeconds, roundRestSeconds - remaining);
      if (roundRestSeconds - remaining >= 0.6) speakCountdown(remaining, 5);
    } else {
      roundRest = null;
      seekToPhase(exercisePhaseIndex(phases, 0));
      play();
    }
    return;
  }
  if (video.seeking) return;
  const phase = phases[phaseIndex];
  const position = video.currentTime;
  const clipDuration = phase.end - phase.start;
  const elapsed = repeatedSeconds + Math.max(0, Math.min(clipDuration, position - phase.start));
  if (elapsed < phase.duration - 0.0001) {
    if (position >= phase.end) {
      repeatedSeconds += clipDuration;
      video.currentTime = phase.start;
    }
    updatePosition(phase.duration, elapsed);
    if (!video.paused) {
      if (phase.kind === "work" && elapsed < 0.75) speakOnce("go");
      if (phase.kind !== "rest" || elapsed >= 0.6) {
        speakCountdown(phase.duration - elapsed, phase.kind === "work" ? 3 : 5);
      }
    }
    return;
  }
  if (phase.kind === "work") completedMoves.add(`${round}:${phase.move}`);
  const next = phases[phaseIndex + 1];
  if (next) {
    if (position >= next.start && position < next.end) {
      setPhase(phaseIndex + 1);
      updatePosition(next.duration, position - next.start);
    } else {
      seekToPhase(phaseIndex + 1);
    }
    if (phase.kind === "work" && next.kind === "rest") workoutAudio.playCue("stop");
  } else if (round < rounds) {
    round += 1;
    if (roundRestSeconds > 0) {
      roundRest = { remaining: roundRestSeconds, startedAt: 0 };
      spokenCues.clear();
      video.pause();
      screen.classList.remove("playing");
      resumeRoundRest();
      workoutAudio.playCue("stop");
    } else {
      seekToPhase(exercisePhaseIndex(phases, 0));
    }
  } else {
    state = "complete";
    firstMove = null;
    stopPlayback({ resetAudio: true });
    workoutAudio.playCue("stop");
    render();
  }
}

function updateFrame() {
  frame = 0;
  sync();
  if (state === "running" && !frame) frame = requestAnimationFrame(updateFrame);
}

function play() {
  const attempt = ++playAttempt;
  state = "running";
  render();
  showFeedback();
  workoutAudio.start();
  video.play().then(() => {
    if (attempt !== playAttempt) return;
    screen.classList.add("playing");
    if (!frame) frame = requestAnimationFrame(updateFrame);
    keepScreenOn();
  }).catch((error) => {
    if (attempt !== playAttempt) return;
    state = "paused";
    stopPlayback();
    render();
    showFeedback(video.error || error.name === "NotSupportedError"
      ? "Не удалось загрузить видео. Проверьте подключение и нажмите «Продолжить»."
      : "Воспроизведение остановлено. Нажмите «Продолжить».");
  });
}

primary.addEventListener("click", () => {
  if (mediaState === "failed") {
    loadMedia();
    return;
  }
  if (mediaState !== "ready") return;
  if (state === "running") {
    if (roundRest) roundRest.remaining = remainingRoundRest();
    state = "paused";
    stopPlayback();
    render();
    return;
  }
  if (roundRest) {
    resumeRoundRest();
    return;
  }
  if (state === "ready" || state === "complete") {
    readSettings();
    phases = buildPhases();
    round = 1;
    completedMoves.clear();
    state = "running";
    seekToPhase(firstMove === null ? 0 : exercisePhaseIndex(phases, firstMove));
  } else if (video.error) {
    const position = video.currentTime;
    video.load();
    video.currentTime = position;
  }
  play();
});

el("reset").addEventListener("click", () => {
  state = "ready";
  firstMove = null;
  roundRest = null;
  stopPlayback({ resetAudio: true });
  screen.classList.remove("playing");
  el("progress").style.setProperty("--progress", 0);
  showFeedback();
  render();
  primary.focus();
});

el("sound").addEventListener("click", () => {
  workoutAudio.muted = !workoutAudio.muted;
  if (!workoutAudio.muted && state === "running") workoutAudio.start();
  updateSound();
  saveSettings();
});

function readSettings() {
  rounds = limit(roundInput.valueAsNumber, roundInput, rounds);
  seconds = limit(secondsInput.valueAsNumber, secondsInput, seconds);
  restSeconds = limit(restInput.valueAsNumber, restInput, restSeconds);
  roundRestSeconds = limit(roundRestInput.valueAsNumber, roundRestInput, roundRestSeconds);
  saveSettings();
}

function applySettings() {
  readSettings();
  render();
}

settingInputs.forEach((input) => {
  input.addEventListener("change", applySettings);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") input.blur();
  });
});
stepButtons.forEach((button) => button.addEventListener("click", () => {
  const input = el(button.dataset.for);
  input.value = limit(input.valueAsNumber + Number(button.dataset.delta), input, Number(input.min));
  applySettings();
}));
video.addEventListener("timeupdate", sync);
video.addEventListener("error", () => {
  if (state !== "running") return;
  state = "paused";
  stopPlayback();
  render();
  showFeedback("Не удалось загрузить видео. Проверьте подключение и нажмите «Продолжить».");
});
video.addEventListener("pause", () => {
  if (!video.paused || state !== "running" || video.ended || roundRest) return;
  state = "paused";
  stopPlayback();
  render();
});
document.addEventListener("visibilitychange", () => {
  if (state === "running" && !document.hidden) keepScreenOn();
});
updateSound();
loadMedia();

const telegramApp = window.Telegram?.WebApp;
if (telegramApp?.initData) {
  telegramApp.ready();
  telegramApp.expand();
}
