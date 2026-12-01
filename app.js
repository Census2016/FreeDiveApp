(function() {
  var DEFAULT_ROUNDS = [
    { key: 'baseline_max', badge: 'Round 1 • Baseline', title: 'Max Breath Hold', restAfterSec: 45, restLabel: '45s Recovery' },
    { key: 'co2_1', badge: 'Round 2 • CO₂ Table', title: 'CO₂ Hold #1', restAfterSec: 45, restLabel: '45s Recovery' },
    { key: 'co2_2', badge: 'Round 3 • CO₂ Table', title: 'CO₂ Hold #2', restAfterSec: 45, restLabel: '45s Recovery' },
    { key: 'co2_3', badge: 'Round 4 • CO₂ Table', title: 'CO₂ Hold #3', restAfterSec: 45, restLabel: '45s Recovery' },
    { key: 'co2_4', badge: 'Round 5 • CO₂ Table', title: 'CO₂ Hold #4', restAfterSec: 120, restLabel: '2m 00s Recovery' },
    { key: 'final_max', badge: 'Round 6 • Peak Test', title: 'Max Breath Hold', restAfterSec: 0, restLabel: 'Session Complete' }
  ];

  var sessionLogs = JSON.parse(localStorage.getItem('apnea_session_logs') || '[]');
  var roundPBs = JSON.parse(localStorage.getItem('apnea_round_pbs') || '{}');

  var currentSession = [];
  var activeRoundIdx = null;
  var holdInterval = null;
  var holdStartMs = 0;

  var restInterval = null;
  var restSecondsLeft = 0;

  var audioCtx = null;
  var wakeLock = null;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatDuration(totalSec) {
    if (typeof totalSec !== 'number' || isNaN(totalSec) || totalSec <= 0) return '--:--';
    var mins = Math.floor(totalSec / 60);
    var secs = Math.floor(totalSec % 60);
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  function formatDeltaSec(diffSec) {
    if (typeof diffSec !== 'number' || isNaN(diffSec)) return 'Start';
    if (diffSec === 0) return '0s';
    var sign = diffSec > 0 ? '+' : '-';
    var abs = Math.abs(Math.round(diffSec));
    if (abs >= 60) {
      var m = Math.floor(abs / 60);
      var s = abs % 60;
      return sign + m + 'm ' + s + 's';
    }
    return sign + abs + 's';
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

  function playRestDoneSound() {
    try {
      unlockAudio();
      if (!audioCtx) return;
      var now = audioCtx.currentTime;

      var osc1 = audioCtx.createOscillator();
      var gain1 = audioCtx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(880, now);
      gain1.gain.setValueAtTime(0.35, now);
      gain1.gain.exponentialRampToValueAtTime(0.001, now + 0.5);
      osc1.connect(gain1);
      gain1.connect(audioCtx.destination);
      osc1.start(now);
      osc1.stop(now + 0.5);

      var osc2 = audioCtx.createOscillator();
      var gain2 = audioCtx.createGain();
      osc2.type = 'sine';
      osc2.frequency.setValueAtTime(1318.5, now + 0.15);
      gain2.gain.setValueAtTime(0.35, now + 0.15);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.8);
      osc2.connect(gain2);
      gain2.connect(audioCtx.destination);
      osc2.start(now + 0.15);
      osc2.stop(now + 0.8);
    } catch (err) {}
  }

  function playTrophySound() {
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

  // ==================== SESSION INITIALIZATION ====================
  function seedPBsFromLogs() {
    var updated = false;
    sessionLogs.forEach(function(log) {
      if (!log.times) return;
      Object.keys(log.times).forEach(function(key) {
        var val = log.times[key];
        if (typeof val === 'number' && val > 0) {
          if (!roundPBs[key] || val > roundPBs[key]) {
            roundPBs[key] = val;
            updated = true;
          }
        }
      });
    });
    if (updated) {
      localStorage.setItem('apnea_round_pbs', JSON.stringify(roundPBs));
    }
  }

  function resetCurrentSession() {
    clearInterval(holdInterval);
    holdInterval = null;
    activeRoundIdx = null;
    stopRestTimer();
    releaseWakeLock();

    currentSession = DEFAULT_ROUNDS.map(function(r) {
      return {
        key: r.key,
        badge: r.badge,
        title: r.title,
        restAfterSec: r.restAfterSec,
        restLabel: r.restLabel,
        elapsedSec: 0,
        completed: false,
        isPR: false
      };
    });

    renderRounds();
  }

  // ==================== REST TIMER ====================
  function startRestTimer(seconds, nextTitle) {
    if (!seconds || seconds <= 0) return;
    unlockAudio();
    clearInterval(restInterval);
    restSecondsLeft = seconds;

    var banner = document.getElementById('restBanner');
    var labelEl = document.getElementById('restBannerLabel');
    labelEl.textContent = nextTitle ? ('Rest Before ' + nextTitle) : 'Recovery Breathe-Up';
    updateRestDisplay();
    banner.classList.add('active');

    restInterval = setInterval(function() {
      restSecondsLeft--;
      if (restSecondsLeft <= 0) {
        clearInterval(restInterval);
        restInterval = null;
        document.getElementById('restCountdownDisplay').textContent = '00:00';
        playRestDoneSound();
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        setTimeout(function() {
          banner.classList.remove('active');
        }, 1500);
      } else {
        updateRestDisplay();
      }
    }, 1000);
  }

  function stopRestTimer() {
    clearInterval(restInterval);
    restInterval = null;
    var banner = document.getElementById('restBanner');
    if (banner) banner.classList.remove('active');
  }

  function updateRestDisplay() {
    document.getElementById('restCountdownDisplay').textContent = formatDuration(restSecondsLeft);
  }

  // ==================== HOLD TIMER LOGIC ====================
  function toggleRoundTimer(idx) {
    unlockAudio();

    // If tapping Stop on the currently running round
    if (activeRoundIdx === idx) {
      clearInterval(holdInterval);
      holdInterval = null;

      var finalSec = Math.max(1, Math.round((Date.now() - holdStartMs) / 1000));
      var item = currentSession[idx];
      item.elapsedSec = finalSec;
      item.completed = true;
      activeRoundIdx = null;

      // Check PB for this specific round
      var prevBest = roundPBs[item.key] || 0;
      if (finalSec > prevBest) {
        item.isPR = true;
        playTrophySound();
      } else {
        item.isPR = false;
      }

      renderRounds();

      // Start interval rest timer if configured for this round
      if (item.restAfterSec > 0) {
        var nextRound = currentSession[idx + 1];
        startRestTimer(item.restAfterSec, nextRound ? nextRound.title : null);
      } else {
        releaseWakeLock();
      }
      return;
    }

    // If another round was somehow running, stop it cleanly first
    if (activeRoundIdx !== null) {
      clearInterval(holdInterval);
      holdInterval = null;
      currentSession[activeRoundIdx].completed = true;
      activeRoundIdx = null;
    }

    // Stop any running rest countdown as soon as the next hold begins
    stopRestTimer();
    requestWakeLock();

    activeRoundIdx = idx;
    var round = currentSession[idx];
    round.completed = false;
    round.isPR = false;
    round.elapsedSec = 0;
    holdStartMs = Date.now();

    renderRounds();

    holdInterval = setInterval(function() {
      var sec = Math.floor((Date.now() - holdStartMs) / 1000);
      round.elapsedSec = sec;
      var clockEl = document.getElementById('clock-' + idx);
      if (clockEl) {
        clockEl.textContent = formatDuration(sec);
      }
    }, 250);
  }

  function renderRounds() {
    var container = document.getElementById('roundsContainer');
    if (!container) return;

    container.innerHTML = currentSession.map(function(r, idx) {
      var isRunning = activeRoundIdx === idx;
      var cardClass = 'round-card' + (isRunning ? ' running' : (r.completed ? ' completed' : ''));
      var trophyHtml = r.isPR ? '<span class="trophy-icon" title="New Personal Record!">🏆</span>' : '';
      var prevBest = roundPBs[r.key] || 0;
      var pbText = prevBest > 0 ? ('Best: ' + formatDuration(prevBest)) : 'No record yet';

      var btnClass = isRunning ? 'running-btn' : (r.completed ? 'done-btn' : '');
      var btnText = isRunning ? 'Stop Hold' : (r.completed ? 'Redo Hold' : 'Start Hold');
      var clockText = (isRunning || r.completed) ? formatDuration(r.elapsedSec) : '00:00';

      return '<div class="' + cardClass + '">' +
        '<div class="round-top">' +
          '<div>' +
            '<span class="round-badge">' + escapeHtml(r.badge) + '</span>' +
            '<h3 class="round-title">' + escapeHtml(r.title) + trophyHtml + '</h3>' +
            '<div class="round-meta">' + pbText + ' • Next: ' + escapeHtml(r.restLabel) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="round-timer-row">' +
          '<div class="hold-clock" id="clock-' + idx + '">' + clockText + '</div>' +
          '<button type="button" class="' + btnClass + '" data-action="toggle-round" data-idx="' + idx + '">' + btnText + '</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  // ==================== FINISH & LOGGING ====================
  function finishAndSaveSession() {
    document.getElementById('finishModal').classList.remove('active');

    if (activeRoundIdx !== null) {
      clearInterval(holdInterval);
      holdInterval = null;
      currentSession[activeRoundIdx].elapsedSec = Math.max(1, Math.round((Date.now() - holdStartMs) / 1000));
      currentSession[activeRoundIdx].completed = true;
      activeRoundIdx = null;
    }

    stopRestTimer();
    releaseWakeLock();

    var anyRecorded = currentSession.some(function(r) { return r.elapsedSec > 0; });
    if (!anyRecorded) {
      alert('Record at least one breath-hold before finishing your session.');
      return;
    }

    var timesMap = {};
    currentSession.forEach(function(r) {
      timesMap[r.key] = r.elapsedSec > 0 ? r.elapsedSec : null;
      if (r.elapsedSec > 0) {
        if (!roundPBs[r.key] || r.elapsedSec > roundPBs[r.key]) {
          roundPBs[r.key] = r.elapsedSec;
        }
      }
    });

    localStorage.setItem('apnea_round_pbs', JSON.stringify(roundPBs));

    var now = new Date();
    var dateStr = now.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

    var entry = {
      id: Date.now().toString(),
      date: dateStr,
      times: timesMap
    };

    sessionLogs.unshift(entry);
    localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));

    resetCurrentSession();
    switchScreen('screen-log');
  }

  // ==================== LOG SCREEN & BACKUP ====================
  function renderLogScreen() {
    sessionLogs = JSON.parse(localStorage.getItem('apnea_session_logs') || '[]');
    roundPBs = JSON.parse(localStorage.getItem('apnea_round_pbs') || '{}');

    // Summary Cards
    var baseValEl = document.getElementById('pbBaselineVal');
    var baseDeltaEl = document.getElementById('pbBaselineDelta');
    var co2ValEl = document.getElementById('pbCo2Val');
    var co2DeltaEl = document.getElementById('pbCo2Delta');
    var finalValEl = document.getElementById('pbFinalVal');
    var finalDeltaEl = document.getElementById('pbFinalDelta');

    var basePB = roundPBs.baseline_max || 0;
    baseValEl.textContent = formatDuration(basePB);
    var baseHistory = sessionLogs.map(function(l) { return l.times && l.times.baseline_max; }).filter(Boolean);
    if (baseHistory.length >= 2) {
      baseDeltaEl.textContent = formatDeltaSec(baseHistory[0] - baseHistory[baseHistory.length - 1]);
    } else {
      baseDeltaEl.textContent = baseHistory.length === 1 ? 'Baseline' : 'Start';
    }

    var co2Best = Math.max(roundPBs.co2_1 || 0, roundPBs.co2_2 || 0, roundPBs.co2_3 || 0, roundPBs.co2_4 || 0);
    co2ValEl.textContent = formatDuration(co2Best);
    co2DeltaEl.textContent = co2Best > 0 ? 'All-Time Best' : 'Start';

    var finalPB = roundPBs.final_max || 0;
    finalValEl.textContent = formatDuration(finalPB);
    var finalHistory = sessionLogs.map(function(l) { return l.times && l.times.final_max; }).filter(Boolean);
    if (finalHistory.length >= 2) {
      finalDeltaEl.textContent = formatDeltaSec(finalHistory[0] - finalHistory[finalHistory.length - 1]);
    } else {
      finalDeltaEl.textContent = finalHistory.length === 1 ? 'Baseline' : 'Start';
    }

    // History Table
    var tbody = document.getElementById('logTableBody');
    if (!tbody) return;
    if (sessionLogs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" style="color:var(--muted); padding:20px; text-align:center;">No dry apnea sessions logged yet.</td></tr>';
      return;
    }

    tbody.innerHTML = sessionLogs.map(function(entry) {
      var t = entry.times || {};
      return '<tr>' +
        '<td style="font-weight:600;">' + escapeHtml(entry.date) + '</td>' +
        '<td style="color:var(--accent); font-weight:700;">' + formatDuration(t.baseline_max) + '</td>' +
        '<td>' + formatDuration(t.co2_1) + '</td>' +
        '<td>' + formatDuration(t.co2_2) + '</td>' +
        '<td>' + formatDuration(t.co2_3) + '</td>' +
        '<td>' + formatDuration(t.co2_4) + '</td>' +
        '<td style="color:var(--green); font-weight:700;">' + formatDuration(t.final_max) + '</td>' +
        '<td><button type="button" class="sec sm" data-action="delete-log" data-id="' + entry.id + '">✕</button></td>' +
      '</tr>';
    }).join('');
  }

  function exportBackup() {
    var payload = {
      app: 'ApneaDryTrainer',
      version: 1,
      exportedAt: new Date().toISOString(),
      sessionLogs: sessionLogs,
      roundPBs: roundPBs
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

  function handleImport(event) {
    var file = event.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function(e) {
      try {
        var data = JSON.parse(e.target.result);
        if (!data || !Array.isArray(data.sessionLogs)) {
          alert('Invalid backup file.');
          return;
        }
        sessionLogs = data.sessionLogs;
        roundPBs = data.roundPBs || {};
        localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));
        localStorage.setItem('apnea_round_pbs', JSON.stringify(roundPBs));
        seedPBsFromLogs();
        renderLogScreen();
        renderRounds();
        alert('Backup restored!');
      } catch (err) {
        alert('Could not read backup file.');
      }
      event.target.value = '';
    };
    reader.readAsText(file);
  }

  // ==================== NAVIGATION & EVENTS ====================
  function switchScreen(screenId) {
    document.querySelectorAll('.screen').forEach(function(s) { s.classList.remove('active'); });
    document.getElementById(screenId).classList.add('active');

    document.getElementById('navTabTrain').classList.toggle('active', screenId === 'screen-train');
    document.getElementById('navTabLog').classList.toggle('active', screenId === 'screen-log');

    if (screenId === 'screen-log') {
      renderLogScreen();
    } else {
      renderRounds();
    }
    window.scrollTo(0, 0);
  }

  function initApp() {
    seedPBsFromLogs();
    resetCurrentSession();

    document.getElementById('navTabTrain').addEventListener('click', function() {
      switchScreen('screen-train');
    });

    document.getElementById('navTabLog').addEventListener('click', function() {
      switchScreen('screen-log');
    });

    document.getElementById('skipRestBtn').addEventListener('click', stopRestTimer);

    document.getElementById('resetSessionBtn').addEventListener('click', function() {
      if (confirm('Reset all timers for this session?')) {
        resetCurrentSession();
      }
    });

    document.getElementById('finishSessionBtn').addEventListener('click', function() {
      document.getElementById('finishModal').classList.add('active');
    });

    document.getElementById('modalCancelBtn').addEventListener('click', function() {
      document.getElementById('finishModal').classList.remove('active');
    });

    document.getElementById('modalConfirmBtn').addEventListener('click', finishAndSaveSession);

    document.getElementById('exportBackupBtn').addEventListener('click', exportBackup);

    var importBtn = document.getElementById('importBackupBtn');
    var importInput = document.getElementById('importFileInput');
    importBtn.addEventListener('click', function() { importInput.click(); });
    importInput.addEventListener('change', handleImport);

    document.addEventListener('click', function(e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var action = btn.getAttribute('data-action');

      if (action === 'toggle-round') {
        var idx = parseInt(btn.getAttribute('data-idx'), 10);
        toggleRoundTimer(idx);
      } else if (action === 'delete-log') {
        var id = btn.getAttribute('data-id');
        sessionLogs = sessionLogs.filter(function(item) { return item.id !== id; });
        localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));
        roundPBs = {};
        seedPBsFromLogs();
        localStorage.setItem('apnea_round_pbs', JSON.stringify(roundPBs));
        renderLogScreen();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
})();
