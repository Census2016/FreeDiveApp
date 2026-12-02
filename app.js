// Default 6-Round Dry Freediving Protocol
var DEFAULT_ROUNDS = [
  {
    key: 'baseline_max',
    name: 'Baseline Max Breath Hold',
    restAfterSec: 45,
    defaultNote: 'Take 2 minutes of deep, relaxed breathing before starting the timer.'
  },
  {
    key: 'co2_1',
    name: 'CO₂ Hold #1',
    restAfterSec: 45,
    defaultNote: 'Exhale completely before starting the timer.'
  },
  {
    key: 'co2_2',
    name: 'CO₂ Hold #2',
    restAfterSec: 45,
    defaultNote: 'Exhale completely before starting the timer.'
  },
  {
    key: 'co2_3',
    name: 'CO₂ Hold #3',
    restAfterSec: 45,
    defaultNote: 'Exhale completely before starting the timer.'
  },
  {
    key: 'co2_4',
    name: 'CO₂ Hold #4',
    restAfterSec: 120,
    defaultNote: 'Exhale completely before starting the timer.'
  },
  {
    key: 'final_max',
    name: 'Final Max Breath Hold',
    restAfterSec: 0,
    defaultNote: 'After the interval timer ends, take 3 deep breaths, hold on the final inhale, and start the timer.'
  }
];

// State & Storage
var sessionLogs = JSON.parse(localStorage.getItem('apnea_session_logs') || '[]');
var pbHistory = JSON.parse(localStorage.getItem('apnea_pb_history') || '{}');
var customNotes = JSON.parse(localStorage.getItem('apnea_custom_notes') || '{}');

var currentRounds = [];
var activeHoldIdx = null;
var holdStartTime = 0;
var holdInterval = null;

var restSecondsLeft = 0;
var restInterval = null;
var restAfterIdx = null;

var audioCtx = null;
var wakeLock = null;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatSeconds(totalSec) {
  var sec = Math.max(0, Math.floor(totalSec));
  var m = String(Math.floor(sec / 60)).padStart(2, '0');
  var s = String(sec % 60).padStart(2, '0');
  return m + ':' + s;
}

function formatRestLabel(sec) {
  if (!sec || sec <= 0) return 'No rest';
  if (sec % 60 === 0) return (sec / 60) + 'm';
  if (sec > 60) return Math.floor(sec / 60) + 'm ' + (sec % 60) + 's';
  return sec + 's';
}

// ==================== WAKE LOCK & AUDIO ====================
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', function() { wakeLock = null; });
    }
  } catch (err) {}
}

function releaseWakeLock() {
  try {
    if (wakeLock) {
      wakeLock.release();
      wakeLock = null;
    }
  } catch (err) {}
}

function unlockAudio() {
  if (!audioCtx) {
    var AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) audioCtx = new AudioContextClass();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume();
  }
}

function playDingSound() {
  try {
    unlockAudio();
    if (!audioCtx) return;
    var now = audioCtx.currentTime;

    var osc1 = audioCtx.createOscillator();
    var gain1 = audioCtx.createGain();
    osc1.type = 'sine';
    osc1.frequency.setValueAtTime(880, now);
    gain1.gain.setValueAtTime(0.35, now);
    gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.55);
    osc1.connect(gain1);
    gain1.connect(audioCtx.destination);
    osc1.start(now);
    osc1.stop(now + 0.55);

    var osc2 = audioCtx.createOscillator();
    var gain2 = audioCtx.createGain();
    osc2.type = 'sine';
    osc2.frequency.setValueAtTime(1318.5, now + 0.14);
    gain2.gain.setValueAtTime(0.35, now + 0.14);
    gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.85);
    osc2.connect(gain2);
    gain2.connect(audioCtx.destination);
    osc2.start(now + 0.14);
    osc2.stop(now + 0.85);
  } catch (err) {}
}

function playPRSound() {
  try {
    unlockAudio();
    if (!audioCtx) return;
    var now = audioCtx.currentTime;
    var notes = [523.25, 659.25, 783.99, 1046.50];

    notes.forEach(function(freq, i) {
      var osc = audioCtx.createOscillator();
      var gain = audioCtx.createGain();
      var start = now + (i * 0.08);
      var dur = i === notes.length - 1 ? 0.55 : 0.22;

      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.3, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + dur);
    });
  } catch (err) {}
}

// ==================== HOLD OVERLAY & RECOVERY TIMERS ====================
function openHoldOverlay(idx) {
  var r = currentRounds[idx];
  var overlay = document.getElementById('holdOverlay');
  var titleEl = document.getElementById('overlayExerciseTitle');
  var timerEl = document.getElementById('overlayTimerDisplay');
  if (!overlay || !titleEl || !timerEl) return;

  titleEl.textContent = r.name;
  timerEl.textContent = '00:00';
  overlay.classList.add('active');
}

function closeHoldOverlay() {
  var overlay = document.getElementById('holdOverlay');
  if (overlay) overlay.classList.remove('active');
}

function startHold(idx) {
  unlockAudio();
  requestWakeLock();
  stopRestTimer(false);

  if (activeHoldIdx !== null && activeHoldIdx !== idx) {
    stopHold(activeHoldIdx, false);
  }

  activeHoldIdx = idx;
  holdStartTime = Date.now();
  currentRounds[idx].elapsedSec = 0;
  currentRounds[idx].isPB = false;

  openHoldOverlay(idx);
  renderRounds();

  clearInterval(holdInterval);
  holdInterval = setInterval(function() {
    var elapsed = Math.floor((Date.now() - holdStartTime) / 1000);
    currentRounds[idx].elapsedSec = elapsed;

    var overlayTimerEl = document.getElementById('overlayTimerDisplay');
    if (overlayTimerEl) {
      overlayTimerEl.textContent = formatSeconds(elapsed);
    }

    var cardTimerEl = document.getElementById('round-timer-' + idx);
    if (cardTimerEl) {
      cardTimerEl.textContent = formatSeconds(elapsed);
    }
  }, 200);
}

function stopHold(idx, triggerRest) {
  clearInterval(holdInterval);
  holdInterval = null;
  releaseWakeLock();
  closeHoldOverlay();

  var elapsed = Math.max(1, Math.floor((Date.now() - holdStartTime) / 1000));
  var r = currentRounds[idx];
  r.elapsedSec = elapsed;
  r.completed = true;
  activeHoldIdx = null;

  var prevBest = pbHistory[r.key] || 0;
  if (elapsed > prevBest) {
    r.isPB = true;
    playPRSound();
  } else {
    r.isPB = false;
  }

  if (triggerRest && r.restAfterSec > 0) {
    startRestTimer(r.restAfterSec, idx);
  } else {
    renderRounds();
  }
}

function startRestTimer(seconds, afterIdx) {
  unlockAudio();
  clearInterval(restInterval);
  restSecondsLeft = seconds;
  restAfterIdx = typeof afterIdx === 'number' ? afterIdx : null;

  renderRounds();
  scrollToInlineRest();

  restInterval = setInterval(function() {
    restSecondsLeft--;
    if (restSecondsLeft <= 0) {
      clearInterval(restInterval);
      restInterval = null;
      var disp = document.getElementById('inlineRestDisplay');
      if (disp) disp.textContent = '00:00';
      playDingSound();
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      setTimeout(function() {
        restAfterIdx = null;
        renderRounds();
      }, 1500);
    } else {
      var disp = document.getElementById('inlineRestDisplay');
      if (disp) disp.textContent = formatSeconds(restSecondsLeft);
    }
  }, 1000);
}

function scrollToInlineRest() {
  requestAnimationFrame(function() {
    var restEl = document.getElementById('inlineRestCard');
    if (restEl) {
      restEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  });
}

function stopRestTimer(shouldRender) {
  clearInterval(restInterval);
  restInterval = null;
  restAfterIdx = null;
  if (shouldRender !== false) {
    renderRounds();
  }
}

// ==================== TRAINING SESSION ====================
function resetTrainingSession() {
  clearInterval(holdInterval);
  holdInterval = null;
  activeHoldIdx = null;
  closeHoldOverlay();
  stopRestTimer(false);
  releaseWakeLock();

  currentRounds = DEFAULT_ROUNDS.map(function(item) {
    var savedNote = typeof customNotes[item.key] === 'string'
      ? customNotes[item.key]
      : item.defaultNote;

    return {
      key: item.key,
      name: item.name,
      restAfterSec: item.restAfterSec,
      note: savedNote,
      noteOpen: false,
      elapsedSec: 0,
      completed: false,
      isPB: false
    };
  });

  renderRounds();
}

function renderRounds() {
  var container = document.getElementById('roundsContainer');
  if (!container) return;

  container.innerHTML = currentRounds.map(function(r, idx) {
    var isRunning = activeHoldIdx === idx;
    var prevBest = pbHistory[r.key] || 0;
    var bestLabel = prevBest > 0 ? 'PB: ' + formatSeconds(prevBest) : 'No PB yet';

    var cardClasses = 'round-card';
    if (isRunning) cardClasses += ' active-hold';
    else if (r.completed) cardClasses += ' completed';

    var trophyHtml = r.isPB ? '<span class="pb-trophy" title="New Personal Record!">🏆</span>' : '';

    var btnClass = 'hold-btn';
    var btnText = 'Start Hold';
    if (isRunning) {
      btnClass += ' running';
      btnText = 'Stop Hold';
    } else if (r.completed) {
      btnClass += ' done';
      btnText = 'Redo Hold';
    }

    var restHint = r.restAfterSec > 0
      ? 'Followed by ' + formatRestLabel(r.restAfterSec) + ' recovery'
      : 'Final round — session complete';

    var noteBoxHtml = r.noteOpen
      ? '<div class="note-wrap">' +
          '<textarea rows="2" class="note-textarea" data-note-key="' + r.key + '" data-idx="' + idx + '" placeholder="Add breathing cues or notes...">' + escapeHtml(r.note) + '</textarea>' +
        '</div>'
      : '';

    var inlineRestHtml = '';
    if (restAfterIdx === idx) {
      var nextRoundName = currentRounds[idx + 1] ? currentRounds[idx + 1].name : 'Next Round';
      inlineRestHtml =
        '<div id="inlineRestCard" class="inline-rest-card">' +
          '<div class="inline-rest-left">' +
            '<span class="inline-rest-label">Recovery Before ' + escapeHtml(nextRoundName) + '</span>' +
            '<span class="inline-rest-time" id="inlineRestDisplay">' + formatSeconds(restSecondsLeft) + '</span>' +
          '</div>' +
          '<button type="button" class="sec sm" data-action="skip-rest">Skip Rest</button>' +
        '</div>';
    }

    return '<div class="' + cardClasses + '" id="round-card-' + idx + '">' +
      '<div class="round-top">' +
        '<div>' +
          '<div class="round-title">' + trophyHtml + escapeHtml(r.name) + '</div>' +
          '<div class="round-meta">' + bestLabel + ' • ' + restHint + '</div>' +
        '</div>' +
        '<button type="button" class="sec sm" data-action="toggle-note" data-idx="' + idx + '">Notes</button>' +
      '</div>' +
      noteBoxHtml +
      '<div class="round-controls">' +
        '<div class="round-timer" id="round-timer-' + idx + '">' + formatSeconds(r.elapsedSec) + '</div>' +
        '<button type="button" class="' + btnClass + '" data-action="toggle-hold" data-idx="' + idx + '">' + btnText + '</button>' +
      '</div>' +
    '</div>' +
    inlineRestHtml;
  }).join('');
}

function finishSession() {
  if (activeHoldIdx !== null) {
    stopHold(activeHoldIdx, false);
  }
  stopRestTimer(false);

  var anyCompleted = currentRounds.some(function(r) { return r.completed && r.elapsedSec > 0; });
  if (!anyCompleted) {
    alert('Record at least one breath-hold before finishing the session.');
    return;
  }

  currentRounds.forEach(function(r) {
    if (r.completed && r.elapsedSec > 0) {
      var prev = pbHistory[r.key] || 0;
      if (r.elapsedSec > prev) {
        pbHistory[r.key] = r.elapsedSec;
      }
    }
  });
  localStorage.setItem('apnea_pb_history', JSON.stringify(pbHistory));

  var now = new Date();
  var dateStr = now.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  var timeStr = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

  var logEntry = {
    id: Date.now().toString(),
    date: dateStr + ' • ' + timeStr,
    rounds: currentRounds.map(function(r) {
      return {
        key: r.key,
        name: r.name,
        sec: r.completed ? r.elapsedSec : 0,
        isPB: Boolean(r.isPB)
      };
    })
  };

  sessionLogs.unshift(logEntry);
  localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));

  resetTrainingSession();
  renderLogScreen();
  showScreen('screen-log');
}

// ==================== PROGRESSION LOG SCREEN ====================
function formatDeltaSec(diff) {
  if (diff === 0) return '0s';
  var sign = diff > 0 ? '+' : '-';
  var abs = Math.abs(diff);
  if (abs >= 60) {
    return sign + Math.floor(abs / 60) + 'm ' + (abs % 60) + 's';
  }
  return sign + abs + 's';
}

function renderLogScreen() {
  sessionLogs = JSON.parse(localStorage.getItem('apnea_session_logs') || '[]');
  pbHistory = JSON.parse(localStorage.getItem('apnea_pb_history') || '{}');

  var pbGrid = document.getElementById('pbSummaryGrid');
  if (pbGrid) {
    pbGrid.innerHTML = DEFAULT_ROUNDS.map(function(def) {
      var best = pbHistory[def.key] || 0;
      var deltaHtml = '<div class="pb-delta neutral">No data</div>';

      var chronological = sessionLogs.slice().reverse();
      var firstRecorded = null;
      for (var i = 0; i < chronological.length; i++) {
        var found = (chronological[i].rounds || []).find(function(x) { return x.key === def.key && x.sec > 0; });
        if (found) {
          firstRecorded = found.sec;
          break;
        }
      }

      if (best > 0 && firstRecorded !== null) {
        var diff = best - firstRecorded;
        if (diff > 0) {
          deltaHtml = '<div class="pb-delta good">' + formatDeltaSec(diff) + ' vs 1st</div>';
        } else {
          deltaHtml = '<div class="pb-delta neutral">Baseline</div>';
        }
      }

      return '<div class="pb-card">' +
        '<div class="pb-label">' + escapeHtml(def.name) + '</div>' +
        '<div class="pb-val">' + (best > 0 ? formatSeconds(best) : '--:--') + '</div>' +
        deltaHtml +
      '</div>';
    }).join('');
  }

  var historyContainer = document.getElementById('sessionHistoryContainer');
  if (!historyContainer) return;

  if (sessionLogs.length === 0) {
    historyContainer.innerHTML = '<div style="text-align:center; color:var(--muted); padding:28px 16px; background:var(--card); border-radius:12px; border:1px dashed var(--border);">No sessions logged yet.<br/>Complete a session in the <strong>Training</strong> tab to track your progress.</div>';
    return;
  }

  historyContainer.innerHTML = sessionLogs.map(function(entry) {
    var rowsHtml = (entry.rounds || []).map(function(r) {
      var timeDisplay = r.sec > 0 ? formatSeconds(r.sec) : '--:--';
      var trophy = r.isPB ? '🏆 ' : '';
      var valClass = r.isPB ? 'log-round-val pb' : 'log-round-val';
      return '<div class="log-round-row">' +
        '<span class="log-round-name">' + trophy + escapeHtml(r.name) + '</span>' +
        '<span class="' + valClass + '">' + timeDisplay + '</span>' +
      '</div>';
    }).join('');

    return '<div class="log-entry-card">' +
      '<div class="log-entry-header">' +
        '<span class="log-date">' + escapeHtml(entry.date) + '</span>' +
        '<button type="button" class="sec sm" data-action="delete-log" data-id="' + entry.id + '">✕</button>' +
      '</div>' +
      rowsHtml +
    '</div>';
  }).join('');
}

// ==================== BACKUP & RESTORE ====================
function exportBackup() {
  var payload = {
    app: 'ApneaDryTrainer',
    version: 3,
    exportedAt: new Date().toISOString(),
    sessionLogs: sessionLogs,
    pbHistory: pbHistory,
    customNotes: customNotes
  };
  var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url;
  a.download = 'apnea-backup-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function handleImportFile(event) {
  var file = event.target.files[0];
  if (!file) return;
  var reader = new FileReader();
  reader.onload = function(e) {
    try {
      var data = JSON.parse(e.target.result);
      if (!data || !Array.isArray(data.sessionLogs)) {
        alert('Invalid backup file format.');
        return;
      }
      sessionLogs = data.sessionLogs;
      pbHistory = data.pbHistory || {};
      customNotes = data.customNotes || {};
      localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));
      localStorage.setItem('apnea_pb_history', JSON.stringify(pbHistory));
      localStorage.setItem('apnea_custom_notes', JSON.stringify(customNotes));
      resetTrainingSession();
      renderLogScreen();
      alert('Backup restored!');
    } catch (err) {
      alert('Could not read the backup file.');
    }
    event.target.value = '';
  };
  reader.readAsText(file);
}

// ==================== NAVIGATION & EVENTS ====================
function showScreen(screenId) {
  document.querySelectorAll('.screen').forEach(function(s) { s.classList.remove('active'); });
  document.getElementById(screenId).classList.add('active');

  document.getElementById('navTabTrain').classList.toggle('active', screenId === 'screen-train');
  document.getElementById('navTabLog').classList.toggle('active', screenId === 'screen-log');

  if (screenId === 'screen-log') {
    renderLogScreen();
  }
  window.scrollTo(0, 0);
}

document.addEventListener('click', function(e) {
  var overlay = document.getElementById('holdOverlay');
  if (overlay && overlay.classList.contains('active')) {
    if (activeHoldIdx !== null) {
      stopHold(activeHoldIdx, true);
    } else {
      closeHoldOverlay();
    }
    return;
  }

  var actionEl = e.target.closest('[data-action]');
  if (!actionEl) return;

  var action = actionEl.getAttribute('data-action');
  var idx = parseInt(actionEl.getAttribute('data-idx'), 10);
  var id = actionEl.getAttribute('data-id');

  if (action === 'toggle-hold') {
    if (activeHoldIdx === idx) {
      stopHold(idx, true);
    } else {
      startHold(idx);
    }
  } else if (action === 'toggle-note') {
    currentRounds[idx].noteOpen = !currentRounds[idx].noteOpen;
    renderRounds();
  } else if (action === 'skip-rest') {
    stopRestTimer(true);
  } else if (action === 'delete-log') {
    sessionLogs = sessionLogs.filter(function(item) { return item.id !== id; });
    localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));
    renderLogScreen();
  }
});

document.addEventListener('input', function(e) {
  var noteKey = e.target.getAttribute('data-note-key');
  if (!noteKey) return;
  var idx = parseInt(e.target.getAttribute('data-idx'), 10);
  var val = e.target.value;

  if (currentRounds[idx]) {
    currentRounds[idx].note = val;
  }
  customNotes[noteKey] = val;
  localStorage.setItem('apnea_custom_notes', JSON.stringify(customNotes));
});

document.getElementById('navTabTrain').addEventListener('click', function() { showScreen('screen-train'); });
document.getElementById('navTabLog').addEventListener('click', function() { showScreen('screen-log'); });
document.getElementById('resetSessionBtn').addEventListener('click', resetTrainingSession);
document.getElementById('finishSessionBtn').addEventListener('click', finishSession);
document.getElementById('exportBackupBtn').addEventListener('click', exportBackup);

var importBtn = document.getElementById('importBackupBtn');
var importInput = document.getElementById('importFileInput');
if (importBtn && importInput) {
  importBtn.addEventListener('click', function() { importInput.click(); });
  importInput.addEventListener('change', handleImportFile);
}

// Init
resetTrainingSession();
renderLogScreen();
