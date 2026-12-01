// State & Storage
var apneaLogs = JSON.parse(localStorage.getItem('apnea_session_logs') || '[]');
var apneaPBs = JSON.parse(localStorage.getItem('apnea_round_pbs') || '{}');

var DEFAULT_ROUNDS = [
  {
    id: 'baseline_max',
    name: 'Baseline Max Breath Hold',
    restSec: 45,
    note: 'Take 2 mins of deep breathing before starting the Timer'
  },
  {
    id: 'co2_1',
    name: 'CO₂ Hold #1',
    restSec: 45,
    note: 'Completely exhale all air before starting the Timer'
  },
  {
    id: 'co2_2',
    name: 'CO₂ Hold #2',
    restSec: 45,
    note: 'Completely exhale all air before starting the Timer'
  },
  {
    id: 'co2_3',
    name: 'CO₂ Hold #3',
    restSec: 45,
    note: 'Completely exhale all air before starting the Timer'
  },
  {
    id: 'co2_4',
    name: 'CO₂ Hold #4',
    restSec: 120,
    note: 'Completely exhale all air before starting the Timer'
  },
  {
    id: 'final_max',
    name: 'Max Breath Hold',
    restSec: 0,
    note: 'After the Interval timer stops.. Take 3 deep breaths, and then hold the last Breath and Start the Timer.'
  }
];

var currentSession = [];
var activeHoldIdx = null;
var holdStartTime = 0;
var holdSeconds = 0;
var holdInterval = null;

var restSecondsLeft = 0;
var restInterval = null;
var audioCtx = null;
var wakeLock = null;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatSec(totalSec) {
  if (totalSec === null || totalSec === undefined || isNaN(totalSec)) return '--:--';
  var s = Math.max(0, Math.floor(totalSec));
  var m = String(Math.floor(s / 60)).padStart(2, '0');
  var rem = String(s % 60).padStart(2, '0');
  return m + ':' + rem;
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
  if (wakeLock) {
    try { wakeLock.release(); } catch (err) {}
    wakeLock = null;
  }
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

// ==================== REST TIMER ====================
function startRestTimer(seconds) {
  if (!seconds || seconds <= 0) return;
  unlockAudio();
  clearInterval(restInterval);
  restSecondsLeft = seconds;
  updateRestBannerDisplay();
  document.getElementById('restBanner').classList.add('active');

  restInterval = setInterval(function() {
    restSecondsLeft--;
    if (restSecondsLeft <= 0) {
      clearInterval(restInterval);
      restInterval = null;
      document.getElementById('restCountdownDisplay').textContent = '00:00';
      playDingSound();
      if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
      setTimeout(function() {
        document.getElementById('restBanner').classList.remove('active');
      }, 1500);
    } else {
      updateRestBannerDisplay();
    }
  }, 1000);
}

function stopRestTimer() {
  clearInterval(restInterval);
  restInterval = null;
  document.getElementById('restBanner').classList.remove('active');
}

function updateRestBannerDisplay() {
  document.getElementById('restCountdownDisplay').textContent = formatSec(restSecondsLeft);
}

// ==================== SESSION MANAGEMENT ====================
function seedPBsFromLogs() {
  var updated = false;
  apneaLogs.forEach(function(log) {
    (log.rounds || []).forEach(function(r) {
      if (typeof r.seconds === 'number' && r.seconds > 0) {
        if (!apneaPBs[r.id] || r.seconds > apneaPBs[r.id]) {
          apneaPBs[r.id] = r.seconds;
          updated = true;
        }
      }
    });
  });
  if (updated) {
    localStorage.setItem('apnea_round_pbs', JSON.stringify(apneaPBs));
  }
}

function initNewSession() {
  clearInterval(holdInterval);
  holdInterval = null;
  activeHoldIdx = null;
  holdSeconds = 0;
  stopRestTimer();
  releaseWakeLock();

  currentSession = DEFAULT_ROUNDS.map(function(r) {
    return {
      id: r.id,
      name: r.name,
      restSec: r.restSec,
      note: r.note,
      noteOpen: true,
      seconds: null,
      isPR: false
    };
  });
  renderTrainingScreen();
}

function toggleHoldTimer(idx) {
  unlockAudio();

  // If another round is currently running, stop and record it first
  if (activeHoldIdx !== null && activeHoldIdx !== idx) {
    finishHoldRound(activeHoldIdx, false);
  }

  if (activeHoldIdx === idx) {
    // Stopping active hold
    finishHoldRound(idx, true);
  } else {
    // Starting hold
    stopRestTimer();
    activeHoldIdx = idx;
    holdStartTime = Date.now();
    holdSeconds = 0;
    requestWakeLock();
    renderTrainingScreen();

    holdInterval = setInterval(function() {
      holdSeconds = Math.floor((Date.now() - holdStartTime) / 1000);
      var timerEl = document.getElementById('round-timer-' + idx);
      if (timerEl) timerEl.textContent = formatSec(holdSeconds);
    }, 250);
  }
}

function finishHoldRound(idx, triggerRest) {
  clearInterval(holdInterval);
  holdInterval = null;
  releaseWakeLock();

  var finalSec = Math.max(1, Math.floor((Date.now() - holdStartTime) / 1000));
  var round = currentSession[idx];
  round.seconds = finalSec;

  var prevBest = apneaPBs[round.id] || 0;
  if (finalSec > prevBest) {
    round.isPR = true;
    playPRSound();
  } else {
    round.isPR = false;
  }

  activeHoldIdx = null;
  renderTrainingScreen();

  if (triggerRest && round.restSec > 0) {
    startRestTimer(round.restSec);
  }
}

function renderTrainingScreen() {
  var container = document.getElementById('roundsContainer');
  if (!container) return;

  container.innerHTML = currentSession.map(function(r, idx) {
    var isRunning = activeHoldIdx === idx;
    var isDone = !isRunning && r.seconds !== null;
    var prevPB = apneaPBs[r.id] || 0;

    var cardClass = 'round-card';
    if (isRunning) cardClass += ' active-hold';
    else if (isDone) cardClass += ' completed';

    var trophyHtml = r.isPR ? '<span class="pr-trophy" title="New Personal Record!">🏆</span>' : '';
    var pbBadge = prevPB > 0
      ? '<span class="pb-badge">Best: ' + formatSec(prevPB) + '</span>'
      : '<span class="pb-badge">No PB yet</span>';

    var restText = r.restSec > 0
      ? ('Next: ' + (r.restSec === 120 ? '2m' : r.restSec + 's') + ' Recovery')
      : 'Final Round';

    var displayTime = isRunning
      ? formatSec(holdSeconds)
      : (isDone ? formatSec(r.seconds) : '00:00');

    var btnClass = isRunning ? 'timer-btn stop' : (isDone ? 'timer-btn redo' : 'timer-btn start');
    var btnLabel = isRunning ? 'Stop & Record' : (isDone ? 'Redo Hold' : 'Start Hold');

    var hasNote = Boolean(r.note && r.note.trim().length > 0);
    var noteBtnStyle = hasNote
      ? 'padding:5px 9px; border-color:var(--accent); color:var(--accent); font-size:0.78rem;'
      : 'padding:5px 9px; font-size:0.78rem;';

    var noteAreaHtml = r.noteOpen
      ? '<div class="round-note-box">' +
          '<textarea rows="2" data-field="round-note" data-idx="' + idx + '" placeholder="Add note for this exercise...">' + escapeHtml(r.note || '') + '</textarea>' +
        '</div>'
      : '';

    return '<div class="' + cardClass + '">' +
      '<div class="round-header">' +
        '<div>' +
          '<div class="round-title">' + trophyHtml + (idx + 1) + '. ' + escapeHtml(r.name) + '</div>' +
          '<div class="round-sub">' + restText + '</div>' +
        '</div>' +
        '<div style="display:flex; align-items:center; gap:6px;">' +
          '<button type="button" class="sec sm" style="' + noteBtnStyle + '" data-action="toggle-note" data-idx="' + idx + '">Notes</button>' +
          pbBadge +
        '</div>' +
      '</div>' +
      noteAreaHtml +
      '<div class="round-controls">' +
        '<div class="round-timer" id="round-timer-' + idx + '">' + displayTime + '</div>' +
        '<button type="button" class="' + btnClass + '" data-action="toggle-hold" data-idx="' + idx + '">' + btnLabel + '</button>' +
      '</div>' +
    '</div>';
  }).join('');
}

function confirmFinishSession() {
  document.getElementById('finishModal').classList.remove('active');

  if (activeHoldIdx !== null) {
    finishHoldRound(activeHoldIdx, false);
  }
  stopRestTimer();

  var recordedRounds = currentSession.filter(function(r) { return r.seconds !== null && r.seconds > 0; });
  if (recordedRounds.length === 0) {
    alert('Record at least one breath hold before finishing your session.');
    return;
  }

  // Update PBs
  currentSession.forEach(function(r) {
    if (r.seconds !== null && r.seconds > 0) {
      if (!apneaPBs[r.id] || r.seconds > apneaPBs[r.id]) {
        apneaPBs[r.id] = r.seconds;
      }
    }
  });
  localStorage.setItem('apnea_round_pbs', JSON.stringify(apneaPBs));

  var now = new Date();
  var dateStr = now.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  var totalHoldSec = recordedRounds.reduce(function(sum, r) { return sum + r.seconds; }, 0);

  var entry = {
    id: Date.now().toString(),
    date: dateStr,
    totalHoldSec: totalHoldSec,
    rounds: currentSession.map(function(r) {
      return {
        id: r.id,
        name: r.name,
        seconds: r.seconds,
        isPR: r.isPR
      };
    })
  };

  apneaLogs.unshift(entry);
  localStorage.setItem('apnea_session_logs', JSON.stringify(apneaLogs));

  initNewSession();
  showScreen('screen-log');
}

// ==================== PROGRESSION LOG TAB ====================
function formatDeltaSec(diff) {
  if (diff === null || isNaN(diff) || diff === 0) return '0s';
  var sign = diff > 0 ? '+' : '-';
  var abs = Math.abs(Math.round(diff));
  if (abs < 60) return sign + abs + 's';
  var m = Math.floor(abs / 60);
  var s = abs % 60;
  return sign + m + 'm ' + s + 's';
}

function renderLogScreen() {
  apneaLogs = JSON.parse(localStorage.getItem('apnea_session_logs') || '[]');
  apneaPBs = JSON.parse(localStorage.getItem('apnea_round_pbs') || '{}');

  var pbGrid = document.getElementById('pbSummaryGrid');
  if (pbGrid) {
    pbGrid.innerHTML = DEFAULT_ROUNDS.map(function(r) {
      var best = apneaPBs[r.id] || 0;
      var deltaHtml = '<span class="pb-delta neutral">Start</span>';

      if (best > 0) {
        var matching = [];
        for (var i = apneaLogs.length - 1; i >= 0; i--) {
          var found = (apneaLogs[i].rounds || []).find(function(item) { return item.id === r.id && item.seconds > 0; });
          if (found) matching.push(found.seconds);
        }
        if (matching.length === 1) {
          deltaHtml = '<span class="pb-delta neutral">Baseline</span>';
        } else if (matching.length > 1) {
          var diff = best - matching[0];
          deltaHtml = '<span class="pb-delta ' + (diff >= 0 ? 'good' : 'neutral') + '">' + formatDeltaSec(diff) + ' vs 1st</span>';
        }
      }

      return '<div class="pb-card">' +
        '<div class="pb-label">' + escapeHtml(r.name) + '</div>' +
        '<div class="pb-val">' + (best > 0 ? formatSec(best) : '--:--') + '</div>' +
        deltaHtml +
      '</div>';
    }).join('');
  }

  var historyContainer = document.getElementById('sessionHistoryContainer');
  if (!historyContainer) return;

  if (apneaLogs.length === 0) {
    historyContainer.innerHTML = '<div style="text-align:center; color:var(--muted); padding:28px 16px; background:var(--card); border-radius:12px; border:1px dashed var(--border);">No sessions logged yet.<br/>Complete a training session to track your progression.</div>';
    return;
  }

  historyContainer.innerHTML = apneaLogs.map(function(log) {
    var rowsHtml = (log.rounds || []).map(function(r) {
      var trophy = r.isPR ? '🏆 ' : '';
      return '<div class="log-round-row">' +
        '<span>' + trophy + escapeHtml(r.name) + '</span>' +
        '<span class="log-round-time">' + (r.seconds ? formatSec(r.seconds) : '--:--') + '</span>' +
      '</div>';
    }).join('');

    return '<div class="log-card">' +
      '<div class="log-card-header">' +
        '<div>' +
          '<strong>' + escapeHtml(log.date) + '</strong>' +
          '<span class="total-badge">Total Apnea: ' + formatSec(log.totalHoldSec) + '</span>' +
        '</div>' +
        '<button type="button" class="sec sm" data-action="delete-log" data-id="' + log.id + '">✕</button>' +
      '</div>' +
      rowsHtml +
    '</div>';
  }).join('');
}

// ==================== BACKUP & RESTORE ====================
function exportBackup() {
  var payload = {
    app: 'ApneaDryTrainer',
    version: 1,
    exportedAt: new Date().toISOString(),
    logs: apneaLogs,
    pbs: apneaPBs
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
      if (!data || !Array.isArray(data.logs)) {
        alert('Invalid backup file format.');
        return;
      }
      apneaLogs = data.logs;
      apneaPBs = data.pbs || {};
      localStorage.setItem('apnea_session_logs', JSON.stringify(apneaLogs));
      localStorage.setItem('apnea_round_pbs', JSON.stringify(apneaPBs));
      seedPBsFromLogs();
      renderLogScreen();
      renderTrainingScreen();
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

document.getElementById('navTabTrain').addEventListener('click', function() {
  showScreen('screen-train');
});

document.getElementById('navTabLog').addEventListener('click', function() {
  showScreen('screen-log');
});

document.getElementById('resetSessionBtn').addEventListener('click', function() {
  if (confirm('Reset all timers in the current session?')) {
    initNewSession();
  }
});

document.getElementById('finishSessionBtn').addEventListener('click', function() {
  document.getElementById('finishModal').classList.add('active');
});

document.getElementById('modalContinueBtn').addEventListener('click', function() {
  document.getElementById('finishModal').classList.remove('active');
});

document.getElementById('modalConfirmFinishBtn').addEventListener('click', confirmFinishSession);
document.getElementById('skipRestBtn').addEventListener('click', stopRestTimer);
document.getElementById('exportBackupBtn').addEventListener('click', exportBackup);

document.getElementById('importBackupBtn').addEventListener('click', function() {
  document.getElementById('importFileInput').click();
});
document.getElementById('importFileInput').addEventListener('change', handleImportFile);

document.addEventListener('click', function(e) {
  var btn = e.target.closest('[data-action]');
  if (!btn) return;
  var action = btn.getAttribute('data-action');
  var idx = parseInt(btn.getAttribute('data-idx'), 10);
  var id = btn.getAttribute('data-id');

  if (action === 'toggle-hold') {
    toggleHoldTimer(idx);
  } else if (action === 'toggle-note') {
    currentSession[idx].noteOpen = !currentSession[idx].noteOpen;
    renderTrainingScreen();
  } else if (action === 'delete-log') {
    if (confirm('Delete this logged session?')) {
      apneaLogs = apneaLogs.filter(function(item) { return item.id !== id; });
      localStorage.setItem('apnea_session_logs', JSON.stringify(apneaLogs));
      apneaPBs = {};
      seedPBsFromLogs();
      localStorage.setItem('apnea_round_pbs', JSON.stringify(apneaPBs));
      renderLogScreen();
      renderTrainingScreen();
    }
  }
});

document.addEventListener('input', function(e) {
  var field = e.target.getAttribute('data-field');
  if (field === 'round-note') {
    var idx = parseInt(e.target.getAttribute('data-idx'), 10);
    if (currentSession[idx]) {
      currentSession[idx].note = e.target.value;
    }
  }
});

// ==================== INITIALIZE ====================
function initApp() {
  seedPBsFromLogs();
  initNewSession();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
