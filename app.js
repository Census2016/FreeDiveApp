(function() {
  var STORAGE_LOGS_KEY = 'apnea_session_logs_v1';
  var STORAGE_PBS_KEY = 'apnea_personal_bests_v1';
  var STORAGE_NOTES_KEY = 'apnea_custom_notes_v1';

  var DEFAULT_ROUNDS = [
    {
      id: 'baseline-max',
      badge: 'Round 1 • Baseline',
      name: 'Baseline Max Breath Hold',
      restSec: 45,
      defaultNote: 'Take 2 minutes of deep, relaxed breathing before starting the timer.'
    },
    {
      id: 'co2-1',
      badge: 'Round 2 • CO₂ Table',
      name: 'CO₂ Hold #1',
      restSec: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2-2',
      badge: 'Round 3 • CO₂ Table',
      name: 'CO₂ Hold #2',
      restSec: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2-3',
      badge: 'Round 4 • CO₂ Table',
      name: 'CO₂ Hold #3',
      restSec: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2-4',
      badge: 'Round 5 • CO₂ Table',
      name: 'CO₂ Hold #4',
      restSec: 120,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'final-max',
      badge: 'Round 6 • Peak Test',
      name: 'Final Max Breath Hold',
      restSec: 0,
      defaultNote: 'After the interval timer ends, take 3 deep breaths, hold on the final inhale, and start the timer.'
    }
  ];

  var sessionLogs = [];
  var personalBests = {};
  var customNotes = {};

  try {
    sessionLogs = JSON.parse(localStorage.getItem(STORAGE_LOGS_KEY) || '[]');
    if (!Array.isArray(sessionLogs)) sessionLogs = [];
  } catch (e) {
    sessionLogs = [];
  }

  try {
    personalBests = JSON.parse(localStorage.getItem(STORAGE_PBS_KEY) || '{}') || {};
  } catch (e) {
    personalBests = {};
  }

  try {
    customNotes = JSON.parse(localStorage.getItem(STORAGE_NOTES_KEY) || '{}') || {};
  } catch (e) {
    customNotes = {};
  }

  var rounds = [];
  var activeHoldIdx = null;
  var holdStartMs = 0;
  var holdInterval = null;

  var restAfterIdx = null;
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

  function formatDuration(totalSec) {
    var sec = Math.max(0, Math.floor(totalSec || 0));
    var m = String(Math.floor(sec / 60)).padStart(2, '0');
    var s = String(sec % 60).padStart(2, '0');
    return m + ':' + s;
  }

  function buildFreshRounds() {
    rounds = DEFAULT_ROUNDS.map(function(r) {
      var savedNote = typeof customNotes[r.id] === 'string' ? customNotes[r.id] : r.defaultNote;
      return {
        id: r.id,
        badge: r.badge,
        name: r.name,
        restSec: r.restSec,
        note: savedNote,
        noteOpen: false,
        recordedSec: null,
        isPR: false
      };
    });
  }

  // ==================== AUDIO & WAKE LOCK ====================
  function unlockAudio() {
    try {
      if (!audioCtx) {
        var AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) audioCtx = new AudioCtx();
      }
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume();
      }
    } catch (e) {}
  }

  function playRestEndDing() {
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
      osc2.frequency.setValueAtTime(1318.5, now + 0.14);
      gain2.gain.setValueAtTime(0.35, now + 0.14);
      gain2.gain.exponentialRampToValueAtTime(0.001, now + 0.8);
      osc2.connect(gain2);
      gain2.connect(audioCtx.destination);
      osc2.start(now + 0.14);
      osc2.stop(now + 0.8);
    } catch (e) {}
  }

  function playPRChime() {
    try {
      unlockAudio();
      if (!audioCtx) return;
      var now = audioCtx.currentTime;
      var notes = [523.25, 659.25, 783.99, 1046.5];

      notes.forEach(function(freq, idx) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var start = now + idx * 0.08;
        var dur = idx === notes.length - 1 ? 0.55 : 0.22;

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.3, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + dur);

        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + dur);
      });
    } catch (e) {}
  }

  function requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !wakeLock) {
        navigator.wakeLock.request('screen').then(function(lock) {
          wakeLock = lock;
          wakeLock.addEventListener('release', function() { wakeLock = null; });
        }).catch(function() {});
      }
    } catch (e) {}
  }

  function releaseWakeLock() {
    try {
      if (wakeLock) {
        wakeLock.release();
        wakeLock = null;
      }
    } catch (e) {}
  }

  // ==================== HOLD TIMER & FULLSCREEN OVERLAY ====================
  function startHold(idx) {
    if (activeHoldIdx !== null) return;
    unlockAudio();
    stopRestTimer(false);
    requestWakeLock();

    activeHoldIdx = idx;
    holdStartMs = Date.now();

    var overlay = document.getElementById('holdOverlay');
    var nameEl = document.getElementById('overlayRoundName');
    var timerEl = document.getElementById('overlayTimerDisplay');

    if (nameEl) nameEl.textContent = rounds[idx].name;
    if (timerEl) timerEl.textContent = '00:00';
    if (overlay) overlay.classList.add('active');

    holdInterval = setInterval(function() {
      var elapsedSec = Math.floor((Date.now() - holdStartMs) / 1000);
      if (timerEl) timerEl.textContent = formatDuration(elapsedSec);
    }, 200);
  }

  function stopHold() {
    if (activeHoldIdx === null) return;
    clearInterval(holdInterval);
    holdInterval = null;
    releaseWakeLock();

    var idx = activeHoldIdx;
    activeHoldIdx = null;

    var overlay = document.getElementById('holdOverlay');
    if (overlay) overlay.classList.remove('active');

    var elapsedSec = Math.max(1, Math.round((Date.now() - holdStartMs) / 1000));
    var round = rounds[idx];
    round.recordedSec = elapsedSec;

    var prevPB = personalBests[round.id] || 0;
    if (elapsedSec > prevPB) {
      round.isPR = true;
      personalBests[round.id] = elapsedSec;
      localStorage.setItem(STORAGE_PBS_KEY, JSON.stringify(personalBests));
      playPRChime();
    } else {
      round.isPR = false;
    }

    if (round.restSec > 0 && idx < rounds.length - 1) {
      startRestTimer(idx, round.restSec);
    } else {
      renderRounds();
    }
  }

  // ==================== INLINE RECOVERY TIMER ====================
  function scrollToInlineRest() {
    setTimeout(function() {
      var restCard = document.getElementById('inlineRestCard');
      if (restCard) {
        restCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);
  }

  function startRestTimer(afterIdx, seconds) {
    clearInterval(restInterval);
    restAfterIdx = afterIdx;
    restSecondsLeft = seconds;
    renderRounds();
    scrollToInlineRest();

    restInterval = setInterval(function() {
      restSecondsLeft--;
      if (restSecondsLeft <= 0) {
        clearInterval(restInterval);
        restInterval = null;
        var disp = document.getElementById('inlineRestCountdown');
        if (disp) disp.textContent = '00:00';
        playRestEndDing();
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        setTimeout(function() {
          restAfterIdx = null;
          renderRounds();
        }, 1400);
      } else {
        var disp = document.getElementById('inlineRestCountdown');
        if (disp) disp.textContent = formatDuration(restSecondsLeft);
      }
    }, 1000);
  }

  function stopRestTimer(shouldRender) {
    clearInterval(restInterval);
    restInterval = null;
    restAfterIdx = null;
    if (shouldRender !== false) {
      renderRounds();
    }
  }

  // ==================== RENDER ROUNDS ====================
  function renderRounds() {
    var container = document.getElementById('roundsContainer');
    if (!container) return;

    var htmlParts = [];

    rounds.forEach(function(r, idx) {
      var isDone = typeof r.recordedSec === 'number';
      var cardClass = 'round-card' + (isDone ? ' completed' : '');
      var trophyHtml = r.isPR ? '<span title="New Personal Record!">🏆</span>' : '';
      var pbSec = personalBests[r.id] || 0;
      var pbLabel = pbSec > 0 ? ('Best: ' + formatDuration(pbSec)) : 'No record yet';
      var restLabel = r.restSec > 0
        ? ('Next rest: ' + (r.restSec >= 60 ? (r.restSec / 60) + 'm' : r.restSec + 's'))
        : 'Final Round';

      var timeText = isDone ? formatDuration(r.recordedSec) : '00:00';
      var timeClass = 'time-readout' + (isDone ? ' recorded' : '');
      var btnLabel = isDone ? 'Redo Hold' : 'Start Hold';
      var btnClass = isDone ? 'sec' : 'primary';

      var noteBoxHtml = r.noteOpen
        ? '<div class="note-box">' +
            '<textarea class="note-textarea" rows="2" data-note-idx="' + idx + '">' + escapeHtml(r.note) + '</textarea>' +
          '</div>'
        : '';

      htmlParts.push(
        '<div class="' + cardClass + '" id="round-card-' + idx + '">' +
          '<div class="round-top">' +
            '<div>' +
              '<span class="round-badge">' + escapeHtml(r.badge) + '</span>' +
              '<h2 class="round-title">' + trophyHtml + escapeHtml(r.name) + '</h2>' +
              '<div class="round-meta">' + escapeHtml(pbLabel) + ' • ' + escapeHtml(restLabel) + '</div>' +
            '</div>' +
            '<button type="button" class="sec sm" data-action="toggle-note" data-idx="' + idx + '">' +
              (r.noteOpen ? 'Hide Note' : 'Notes') +
            '</button>' +
          '</div>' +
          noteBoxHtml +
          '<div class="round-controls">' +
            '<div class="' + timeClass + '">' + timeText + '</div>' +
            '<button type="button" class="' + btnClass + '" data-action="start-hold" data-idx="' + idx + '">' + btnLabel + '</button>' +
          '</div>' +
        '</div>'
      );

      // Render inline recovery timer right between this completed round and the next round
      if (restAfterIdx === idx && idx < rounds.length - 1) {
        var nextRoundName = rounds[idx + 1].name;
        htmlParts.push(
          '<div class="inline-rest-card" id="inlineRestCard">' +
            '<div>' +
              '<div class="inline-rest-label">Recovery Interval</div>' +
              '<div class="inline-rest-next">Up next: ' + escapeHtml(nextRoundName) + '</div>' +
            '</div>' +
            '<div style="display:flex; align-items:center; gap:10px;">' +
              '<div class="inline-rest-time" id="inlineRestCountdown">' + formatDuration(restSecondsLeft) + '</div>' +
              '<button type="button" class="sec sm" data-action="skip-rest">Skip</button>' +
            '</div>' +
          '</div>'
        );
      }
    });

    container.innerHTML = htmlParts.join('');
  }

  // ==================== LOG SCREEN & BACKUP ====================
  function renderLogScreen() {
    var pbGrid = document.getElementById('pbGrid');
    var historyContainer = document.getElementById('logHistoryContainer');

    if (pbGrid) {
      pbGrid.innerHTML = DEFAULT_ROUNDS.map(function(r) {
        var best = personalBests[r.id] || 0;
        var oldestVal = null;
        for (var i = sessionLogs.length - 1; i >= 0; i--) {
          var found = (sessionLogs[i].results || []).find(function(item) { return item.id === r.id && typeof item.sec === 'number'; });
          if (found) {
            oldestVal = found.sec;
            break;
          }
        }
        var deltaHtml = '';
        if (best > 0 && oldestVal !== null && best > oldestVal) {
          deltaHtml = '<div class="pb-delta">+' + formatDuration(best - oldestVal) + ' from start</div>';
        }
        return '<div class="pb-card">' +
          '<div class="pb-name">' + escapeHtml(r.name) + '</div>' +
          '<div class="pb-val">' + (best > 0 ? formatDuration(best) : '--:--') + '</div>' +
          deltaHtml +
        '</div>';
      }).join('');
    }

    if (historyContainer) {
      if (sessionLogs.length === 0) {
        historyContainer.innerHTML = '<div style="text-align:center; color:var(--muted); padding:28px 16px; background:var(--card); border-radius:12px; border:1px dashed var(--border);">No completed sessions yet.<br/>Finish a training session to track your progression.</div>';
        return;
      }

      historyContainer.innerHTML = sessionLogs.map(function(entry) {
        var rows = (entry.results || []).map(function(res) {
          var tStr = typeof res.sec === 'number' ? formatDuration(res.sec) : 'Skipped';
          var trophy = res.isPR ? ' 🏆' : '';
          return '<div class="log-row">' +
            '<span style="color:var(--muted);">' + escapeHtml(res.name) + '</span>' +
            '<span style="font-weight:700; font-variant-numeric:tabular-nums;">' + tStr + trophy + '</span>' +
          '</div>';
        }).join('');

        return '<div class="log-card">' +
          '<div class="log-header">' +
            '<strong>' + escapeHtml(entry.date) + '</strong>' +
            '<button type="button" class="sec sm" data-action="delete-log" data-id="' + escapeHtml(entry.id) + '">✕</button>' +
          '</div>' +
          rows +
        '</div>';
      }).join('');
    }
  }

  function saveFinishedSession() {
    var hasAnyHold = rounds.some(function(r) { return typeof r.recordedSec === 'number'; });
    if (!hasAnyHold) {
      alert('Record at least one breath-hold before saving your workout.');
      return;
    }

    var now = new Date();
    var dateStr = now.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

    var logEntry = {
      id: Date.now().toString(),
      date: dateStr,
      results: rounds.map(function(r) {
        return {
          id: r.id,
          name: r.name,
          sec: r.recordedSec,
          isPR: r.isPR
        };
      })
    };

    sessionLogs.unshift(logEntry);
    localStorage.setItem(STORAGE_LOGS_KEY, JSON.stringify(sessionLogs));

    stopRestTimer(false);
    buildFreshRounds();
    renderRounds();
    renderLogScreen();
    switchScreen('screen-log');
  }

  function switchScreen(screenId) {
    document.querySelectorAll('.screen').forEach(function(s) { s.classList.remove('active'); });
    var target = document.getElementById(screenId);
    if (target) target.classList.add('active');

    var tabTrain = document.getElementById('navTabTrain');
    var tabLog = document.getElementById('navTabLog');
    if (tabTrain) tabTrain.classList.toggle('active', screenId === 'screen-train');
    if (tabLog) tabLog.classList.toggle('active', screenId === 'screen-log');

    if (screenId === 'screen-log') {
      renderLogScreen();
    }
    window.scrollTo(0, 0);
  }

  function exportBackup() {
    var payload = {
      app: 'ApneaDryTrainer',
      version: 1,
      exportedAt: new Date().toISOString(),
      sessionLogs: sessionLogs,
      personalBests: personalBests,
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
        personalBests = data.personalBests || {};
        customNotes = data.customNotes || {};
        localStorage.setItem(STORAGE_LOGS_KEY, JSON.stringify(sessionLogs));
        localStorage.setItem(STORAGE_PBS_KEY, JSON.stringify(personalBests));
        localStorage.setItem(STORAGE_NOTES_KEY, JSON.stringify(customNotes));
        buildFreshRounds();
        renderRounds();
        renderLogScreen();
        alert('Backup restored!');
      } catch (err) {
        alert('Could not read the backup file.');
      }
      event.target.value = '';
    };
    reader.readAsText(file);
  }

  // ==================== EVENT LISTENERS ====================
  function initApp() {
    buildFreshRounds();
    renderRounds();
    renderLogScreen();

    var overlay = document.getElementById('holdOverlay');
    if (overlay) {
      overlay.addEventListener('click', function() {
        stopHold();
      });
    }

    var navTrain = document.getElementById('navTabTrain');
    if (navTrain) navTrain.addEventListener('click', function() { switchScreen('screen-train'); });

    var navLog = document.getElementById('navTabLog');
    if (navLog) navLog.addEventListener('click', function() { switchScreen('screen-log'); });

    var resetBtn = document.getElementById('resetSessionBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', function() {
        if (confirm('Reset all timers in the current session?')) {
          stopRestTimer(false);
          buildFreshRounds();
          renderRounds();
        }
      });
    }

    var finishBtn = document.getElementById('finishSessionBtn');
    if (finishBtn) {
      finishBtn.addEventListener('click', function() {
        var modal = document.getElementById('finishModal');
        if (modal) modal.classList.add('active');
      });
    }

    var cancelFinishBtn = document.getElementById('cancelFinishBtn');
    if (cancelFinishBtn) {
      cancelFinishBtn.addEventListener('click', function() {
        var modal = document.getElementById('finishModal');
        if (modal) modal.classList.remove('active');
      });
    }

    var confirmFinishBtn = document.getElementById('confirmFinishBtn');
    if (confirmFinishBtn) {
      confirmFinishBtn.addEventListener('click', function() {
        var modal = document.getElementById('finishModal');
        if (modal) modal.classList.remove('active');
        saveFinishedSession();
      });
    }

    var exportBtn = document.getElementById('exportBackupBtn');
    if (exportBtn) exportBtn.addEventListener('click', exportBackup);

    var importBtn = document.getElementById('importBackupBtn');
    var importInput = document.getElementById('importFileInput');
    if (importBtn && importInput) {
      importBtn.addEventListener('click', function() { importInput.click(); });
      importInput.addEventListener('change', handleImportFile);
    }

    document.addEventListener('click', function(e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var action = btn.getAttribute('data-action');
      var idx = parseInt(btn.getAttribute('data-idx'), 10);

      if (action === 'start-hold') {
        startHold(idx);
      } else if (action === 'toggle-note') {
        rounds[idx].noteOpen = !rounds[idx].noteOpen;
        renderRounds();
      } else if (action === 'skip-rest') {
        stopRestTimer(true);
      } else if (action === 'delete-log') {
        var id = btn.getAttribute('data-id');
        sessionLogs = sessionLogs.filter(function(item) { return item.id !== id; });
        localStorage.setItem(STORAGE_LOGS_KEY, JSON.stringify(sessionLogs));
        renderLogScreen();
      }
    });

    document.addEventListener('input', function(e) {
      var noteIdxAttr = e.target.getAttribute('data-note-idx');
      if (noteIdxAttr !== null) {
        var idx = parseInt(noteIdxAttr, 10);
        if (rounds[idx]) {
          rounds[idx].note = e.target.value;
          customNotes[rounds[idx].id] = e.target.value;
          localStorage.setItem(STORAGE_NOTES_KEY, JSON.stringify(customNotes));
        }
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
})();
