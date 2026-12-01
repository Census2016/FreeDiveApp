// State & Storage
var SESSION_TEMPLATE = [
  {
    slot: 0,
    key: 'baseline_max',
    name: 'Baseline Max Breath Hold',
    restSec: 45,
    restLabel: '45s',
    defaultNote: 'Take 2 minutes of deep, relaxed breathing before starting the timer.'
  },
  {
    slot: 1,
    key: 'co2_1',
    name: 'CO2 Hold #1',
    restSec: 45,
    restLabel: '45s',
    defaultNote: 'Exhale completely before starting the timer.'
  },
  {
    slot: 2,
    key: 'co2_2',
    name: 'CO2 Hold #2',
    restSec: 45,
    restLabel: '45s',
    defaultNote: 'Exhale completely before starting the timer.'
  },
  {
    slot: 3,
    key: 'co2_3',
    name: 'CO2 Hold #3',
    restSec: 45,
    restLabel: '45s',
    defaultNote: 'Exhale completely before starting the timer.'
  },
  {
    slot: 4,
    key: 'co2_4',
    name: 'CO2 Hold #4',
    restSec: 120,
    restLabel: '2m 00s',
    defaultNote: 'Exhale completely before starting the timer.'
  },
  {
    slot: 5,
    key: 'final_max',
    name: 'Final Max Breath Hold',
    restSec: 0,
    restLabel: 'None',
    defaultNote: 'After the interval timer ends, take 3 deep breaths, hold on the final inhale, and start the timer.'
  }
];

var apneaLogs = JSON.parse(localStorage.getItem('apnea_session_logs') || '[]');
var apneaPBs = JSON.parse(localStorage.getItem('apnea_pb_history') || '{}');
var savedNotes = JSON.parse(localStorage.getItem('apnea_custom_notes') || '{}');

var rounds = [];
var activeHoldIndex = -1;
var holdStartTime = 0;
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

function formatSeconds(sec) {
  if (sec === null || sec === undefined || isNaN(sec)) return '--:--';
  var total = Math.max(0, Math.round(sec));
  var m = String(Math.floor(total / 60)).padStart(2, '0');
  var s = String(total % 60).padStart(2, '0');
  return m + ':' + s;
}

function formatDelta(diffSec) {
  if (diffSec === null || isNaN(diffSec)) return 'Baseline';
  var rounded = Math.round(diffSec);
  if (rounded === 0) return '0s';
  var sign = rounded > 0 ? '+' : '-';
  var abs = Math.abs(rounded);
  if (abs < 60) return sign + abs + 's';
  var m = Math.floor(abs / 60);
  var s = abs % 60;
  return sign + m + 'm ' + s + 's';
}

// ==================== WAKE LOCK & AUDIO ====================
async function requestWakeLock() {
  try {
    if ('wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', function() {
        wakeLock = null;
      });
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

// ==================== REST INTERVAL TIMER ====================
function startRestTimer(seconds, nextRoundName) {
  if (!seconds || seconds <= 0) return;
  unlockAudio();
  clearInterval(restInterval);
  restSecondsLeft = seconds;

  var labelEl = document.getElementById('restNextLabel');
  if (labelEl) {
    labelEl.textContent = nextRoundName ? ('Recovery before ' + nextRoundName) : 'Recovery Interval';
  }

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
  var m = String(Math.floor(restSecondsLeft / 60)).padStart(2, '0');
  var s = String(restSecondsLeft % 60).padStart(2, '0');
  document.getElementById('restCountdownDisplay').textContent = m + ':' + s;
}

// ==================== SESSION & HOLD TIMERS ====================
function resetSessionState() {
  clearInterval(holdInterval);
  holdInterval = null;
  activeHoldIndex = -1;
  stopRestTimer();
  releaseWakeLock();

  rounds = SESSION_TEMPLATE.map(function(item) {
    var noteText = Object.prototype.hasOwnProperty.call(savedNotes, item.key)
      ? savedNotes[item.key]
      : item.defaultNote;
    return {
      slot: item.slot,
      key: item.key,
      name: item.name,
      restSec: item.restSec,
      restLabel: item.restLabel,
      note: noteText,
      noteOpen: false,
      seconds: null,
      isPR: false
    };
  });
}

function startHold(idx) {
  if (activeHoldIndex !== -1) {
    stopHold(activeHoldIndex, false);
  }
  unlockAudio();
  stopRestTimer();
  requestWakeLock();

  activeHoldIndex = idx;
  rounds[idx].seconds = 0;
  rounds[idx].isPR = false;
  holdStartTime = Date.now();

  renderTrainingScreen();

  holdInterval = setInterval(function() {
    var elapsed = Math.floor((Date.now() - holdStartTime) / 1000);
    rounds[idx].seconds = elapsed;
    var displayEl = document.getElementById('round-timer-' + idx);
    if (displayEl) {
      displayEl.textContent = formatSeconds(elapsed);
    }
  }, 250);
}

function stopHold(idx, triggerRest) {
  clearInterval(holdInterval);
  holdInterval = null;

  var finalSec = Math.max(1, Math.floor((Date.now() - holdStartTime) / 1000));
  rounds[idx].seconds = finalSec;
  activeHoldIndex = -1;
  releaseWakeLock();

  var key = rounds[idx].key;
  var prevBest = apneaPBs[key] || 0;
  if (finalSec > prevBest) {
    rounds[idx].isPR = true;
    playPRSound();
  } else {
    rounds[idx].isPR = false;
  }

  renderTrainingScreen();

  if (triggerRest && rounds[idx].restSec > 0) {
    var nextName = rounds[idx + 1] ? rounds[idx + 1].name : '';
    startRestTimer(rounds[idx].restSec, nextName);
  }
}

function handleRoundTimerToggle(idx) {
  if (activeHoldIndex === idx) {
    stopHold(idx, true);
  } else {
    startHold(idx);
  }
}

function renderTrainingScreen() {
  var container = document.getElementById('roundsContainer');
  if (!container) return;

  container.innerHTML = rounds.map(function(r, idx) {
    var isRunning = activeHoldIndex === idx;
    var isCompleted = !isRunning && r.seconds !== null;
    var prevBest = apneaPBs[r.key] || 0;

    var cardClass = 'round-card';
    if (isRunning) cardClass += ' holding';
    else if (isCompleted) cardClass += ' completed';

    var trophyHtml = r.isPR ? '<span class="pr-trophy" title="New Personal Best!">🏆</span>' : '';
    var pbBadge = prevBest > 0
      ? '<span class="pb-badge">Best: ' + formatSeconds(prevBest) + '</span>'
      : '<span class="pb-badge">No Record</span>';

    var restInfo = r.restSec > 0
      ? ('Next: ' + r.restLabel + ' interval')
      : 'Final round';

    var btnText = isRunning ? 'Stop & Record' : (isCompleted ? 'Re-do Hold' : 'Start Hold');
    var btnClass = isRunning ? 'red' : (isCompleted ? 'sec' : '');

    var noteBoxHtml = r.noteOpen
      ? '<div class="note-box">' +
          '<textarea rows="2" class="note-textarea" placeholder="Add preparation or breathing notes..." data-field="round-note" data-idx="' + idx + '">' + escapeHtml(r.note) + '</textarea>' +
        '</div>'
      : '';

    return '<div class="' + cardClass + '" id="round-card-' + idx + '">' +
      '<div class="round-top">' +
        '<div>' +
          '<div class="round-title">' + trophyHtml + escapeHtml(r.name) + '</div>' +
          '<div class="round-meta">' + pbBadge + ' &bull; ' + restInfo + '</div>' +
        '</div>' +
        '<div class="round-timer" id="round-timer-' + idx + '">' + formatSeconds(r.seconds) + '</div>' +
      '</div>' +
      '<div class="round-actions">' +
        '<button type="button" class="sec sm" data-action="toggle-note" data-idx="' + idx + '">' + (r.noteOpen ? 'Hide Note' : 'Notes') + '</button>' +
        '<button type="button" class="' + btnClass + '" style="flex:1;" data-action="toggle-hold" data-idx="' + idx + '">' + btnText + '</button>' +
      '</div>' +
      noteBoxHtml +
    '</div>';
  }).join('');
}

// ==================== FINISH & LOG SESSION ====================
function openFinishModal() {
  if (activeHoldIndex !== -1) {
    stopHold(activeHoldIndex, false);
  }
  var completedCount = rounds.filter(function(r) { return r.seconds !== null; }).length;
  if (completedCount === 0) {
    alert('Record at least one breath hold before finishing the session.');
    return;
  }
  document.getElementById('finishModal').classList.add('active');
}

function confirmFinishSession() {
  document.getElementById('finishModal').classList.remove('active');
  stopRestTimer();

  rounds.forEach(function(r) {
    if (r.seconds !== null && r.seconds > 0) {
      var prev = apneaPBs[r.key] || 0;
      if (r.seconds > prev) {
        apneaPBs[r.key] = r.seconds;
      }
    }
  });
  localStorage.setItem('apnea_pb_history', JSON.stringify(apneaPBs));

  var now = new Date();
  var dateStr = now.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  var timeStr = now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

  var entry = {
    id: Date.now().toString(),
    date: dateStr + ' • ' + timeStr,
    holds: rounds.map(function(r) {
      return {
        key: r.key,
        name: r.name,
        seconds: r.seconds,
        isPR: r.isPR
      };
    })
  };

  apneaLogs.unshift(entry);
  localStorage.setItem('apnea_session_logs', JSON.stringify(apneaLogs));

  resetSessionState();
  renderTrainingScreen();
  showScreen('screen-log');
}

// ==================== LOG SCREEN & PROGRESSION ====================
function renderLogScreen() {
  apneaLogs = JSON.parse(localStorage.getItem('apnea_session_logs') || '[]');
  apneaPBs = JSON.parse(localStorage.getItem('apnea_pb_history') || '{}');

  renderSummaryStats();
  renderSessionHistory();
}

function renderSummaryStats() {
  var baseVal = document.getElementById('statBaseVal');
  var baseDelta = document.getElementById('statBaseDelta');
  var finalVal = document.getElementById('statFinalVal');
  var finalDelta = document.getElementById('statFinalDelta');
  var co2Val = document.getElementById('statCo2Val');
  var co2Delta = document.getElementById('statCo2Delta');

  if (!baseVal) return;

  var bestBase = apneaPBs['baseline_max'] || 0;
  baseVal.textContent = bestBase > 0 ? formatSeconds(bestBase) : '--:--';
  var baseHistory = apneaLogs
    .map(function(l) { var h = l.holds.find(function(x) { return x.key === 'baseline_max'; }); return h ? h.seconds : null; })
    .filter(function(s) { return s !== null && s > 0; });
  if (baseHistory.length >= 2) {
    var diffB = baseHistory[0] - baseHistory[baseHistory.length - 1];
    baseDelta.textContent = formatDelta(diffB);
    baseDelta.className = 'stat-delta ' + (diffB >= 0 ? 'good' : 'warn');
  } else {
    baseDelta.textContent = baseHistory.length === 1 ? 'Baseline' : 'No data';
    baseDelta.className = 'stat-delta neutral';
  }

  var bestFinal = apneaPBs['final_max'] || 0;
  finalVal.textContent = bestFinal > 0 ? formatSeconds(bestFinal) : '--:--';
  var finalHistory = apneaLogs
    .map(function(l) { var h = l.holds.find(function(x) { return x.key === 'final_max'; }); return h ? h.seconds : null; })
    .filter(function(s) { return s !== null && s > 0; });
  if (finalHistory.length >= 2) {
    var diffF = finalHistory[0] - finalHistory[finalHistory.length - 1];
    finalDelta.textContent = formatDelta(diffF);
    finalDelta.className = 'stat-delta ' + (diffF >= 0 ? 'good' : 'warn');
  } else {
    finalDelta.textContent = finalHistory.length === 1 ? 'Baseline' : 'No data';
    finalDelta.className = 'stat-delta neutral';
  }

  var co2Keys = ['co2_1', 'co2_2', 'co2_3', 'co2_4'];
  var bestCo2 = 0;
  co2Keys.forEach(function(k) {
    if ((apneaPBs[k] || 0) > bestCo2) bestCo2 = apneaPBs[k];
  });
  co2Val.textContent = bestCo2 > 0 ? formatSeconds(bestCo2) : '--:--';

  var co2SessionAvgs = apneaLogs.map(function(l) {
    var vals = l.holds
      .filter(function(h) { return co2Keys.indexOf(h.key) !== -1 && h.seconds !== null && h.seconds > 0; })
      .map(function(h) { return h.seconds; });
    if (vals.length === 0) return null;
    var sum = vals.reduce(function(a, b) { return a + b; }, 0);
    return sum / vals.length;
  }).filter(function(v) { return v !== null; });

  if (co2SessionAvgs.length >= 2) {
    var diffC = co2SessionAvgs[0] - co2SessionAvgs[co2SessionAvgs.length - 1];
    co2Delta.textContent = 'Avg ' + formatDelta(diffC);
    co2Delta.className = 'stat-delta ' + (diffC >= 0 ? 'good' : 'warn');
  } else {
    co2Delta.textContent = co2SessionAvgs.length === 1 ? 'Baseline' : 'No data';
    co2Delta.className = 'stat-delta neutral';
  }
}

function renderSessionHistory() {
  var container = document.getElementById('sessionHistoryContainer');
  if (!container) return;

  if (apneaLogs.length === 0) {
    container.innerHTML = '<div style="text-align:center; color:var(--muted); padding:32px 16px; background:var(--card); border-radius:12px; border:1px dashed var(--border);">No training sessions logged yet.<br/>Complete a session on the <strong>Train</strong> tab to track your progress.</div>';
    return;
  }

  container.innerHTML = apneaLogs.map(function(session) {
    var rows = session.holds.map(function(h) {
      var trophy = h.isPR ? '🏆 ' : '';
      var timeDisplay = h.seconds !== null ? formatSeconds(h.seconds) : 'Skipped';
      var valStyle = h.seconds !== null ? 'font-weight:700; color:var(--text);' : 'color:var(--muted);';
      return '<div class="log-hold-row">' +
        '<span>' + trophy + escapeHtml(h.name) + '</span>' +
        '<span style="' + valStyle + '">' + timeDisplay + '</span>' +
      '</div>';
    }).join('');

    return '<div class="log-card">' +
      '<div class="log-card-header">' +
        '<span style="font-weight:700; font-size:0.9rem;">' + escapeHtml(session.date) + '</span>' +
        '<button type="button" class="sec sm" data-action="delete-log" data-id="' + session.id + '">✕</button>' +
      '</div>' +
      '<div class="log-holds-list">' + rows + '</div>' +
    '</div>';
  }).join('');
}

// ==================== BACKUP & RESTORE ====================
function exportBackup() {
  var payload = {
    app: 'ApneaDryTrainer',
    version: 2,
    exportedAt: new Date().toISOString(),
    logs: apneaLogs,
    pbs: apneaPBs,
    notes: savedNotes
  };
  var jsonStr = JSON.stringify(payload, null, 2);
  var blob = new Blob([jsonStr], { type: 'application/json' });
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  var dateStamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = 'apnea-backup-' + dateStamp + '.json';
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
      savedNotes = data.notes || {};
      localStorage.setItem('apnea_session_logs', JSON.stringify(apneaLogs));
      localStorage.setItem('apnea_pb_history', JSON.stringify(apneaPBs));
      localStorage.setItem('apnea_custom_notes', JSON.stringify(savedNotes));
      resetSessionState();
      renderTrainingScreen();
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

function initApneaApp() {
  resetSessionState();
  renderTrainingScreen();
  renderLogScreen();

  document.getElementById('navTabTrain').addEventListener('click', function() {
    showScreen('screen-train');
  });

  document.getElementById('navTabLog').addEventListener('click', function() {
    showScreen('screen-log');
  });

  document.getElementById('skipRestBtn').addEventListener('click', stopRestTimer);

  document.getElementById('resetSessionBtn').addEventListener('click', function() {
    if (confirm('Reset all timers in the current session?')) {
      resetSessionState();
      renderTrainingScreen();
    }
  });

  document.getElementById('finishSessionBtn').addEventListener('click', openFinishModal);

  document.getElementById('modalCancelBtn').addEventListener('click', function() {
    document.getElementById('finishModal').classList.remove('active');
  });

  document.getElementById('modalConfirmBtn').addEventListener('click', confirmFinishSession);

  document.getElementById('exportBackupBtn').addEventListener('click', exportBackup);

  var importBtn = document.getElementById('importBackupBtn');
  var importInput = document.getElementById('importFileInput');
  importBtn.addEventListener('click', function() { importInput.click(); });
  importInput.addEventListener('change', handleImportFile);

  document.addEventListener('click', function(e) {
    var actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;

    var action = actionEl.getAttribute('data-action');
    if (action === 'toggle-hold') {
      var idx = parseInt(actionEl.getAttribute('data-idx'), 10);
      handleRoundTimerToggle(idx);
    } else if (action === 'toggle-note') {
      var noteIdx = parseInt(actionEl.getAttribute('data-idx'), 10);
      rounds[noteIdx].noteOpen = !rounds[noteIdx].noteOpen;
      renderTrainingScreen();
    } else if (action === 'delete-log') {
      var id = actionEl.getAttribute('data-id');
      if (confirm('Delete this logged session?')) {
        apneaLogs = apneaLogs.filter(function(item) { return item.id !== id; });
        localStorage.setItem('apnea_session_logs', JSON.stringify(apneaLogs));
        renderLogScreen();
      }
    }
  });

  document.addEventListener('input', function(e) {
    var field = e.target.getAttribute('data-field');
    if (field === 'round-note') {
      var idx = parseInt(e.target.getAttribute('data-idx'), 10);
      var val = e.target.value;
      rounds[idx].note = val;
      savedNotes[rounds[idx].key] = val;
      localStorage.setItem('apnea_custom_notes', JSON.stringify(savedNotes));
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApneaApp);
} else {
  initApneaApp();
}
