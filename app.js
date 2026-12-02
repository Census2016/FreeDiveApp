(function() {
  var DEFAULT_ROUNDS = [
    {
      id: 'baseline_max',
      name: 'Baseline Max Breath Hold',
      defaultRest: 45,
      defaultNote: 'Take 2 minutes of deep, relaxed breathing before starting the timer.'
    },
    {
      id: 'co2_1',
      name: 'CO2 Hold #1',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2_2',
      name: 'CO2 Hold #2',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2_3',
      name: 'CO2 Hold #3',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2_4',
      name: 'CO2 Hold #4',
      defaultRest: 120,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'final_max',
      name: 'Final Max Breath Hold',
      defaultRest: 0,
      defaultNote: 'After the interval timer ends, take 3 deep breaths, hold on the final inhale, and start the timer.'
    }
  ];

  var REST_OPTIONS = [
    { label: '15s', sec: 15 },
    { label: '30s', sec: 30 },
    { label: '45s', sec: 45 },
    { label: '1m', sec: 60 },
    { label: '1m 15s', sec: 75 },
    { label: '1m 30s', sec: 90 },
    { label: '1m 45s', sec: 105 },
    { label: '2m', sec: 120 }
  ];

  function safeParse(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  var sessionLogs = safeParse('apnea_session_logs', []);
  var personalBests = safeParse('apnea_pbs', {});
  var customNotes = safeParse('apnea_custom_notes', {});
  var customRests = safeParse('apnea_custom_rests', {});

  var roundsState = [];
  var baselinePBsForSession = {};
  var activeHoldIdx = null;
  var holdSeconds = 0;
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
    if (totalSec === null || totalSec === undefined || isNaN(totalSec)) return '--:--';
    var sec = Math.max(0, Math.floor(totalSec));
    var m = String(Math.floor(sec / 60)).padStart(2, '0');
    var s = String(sec % 60).padStart(2, '0');
    return m + ':' + s;
  }

  // ==================== AUDIO & WAKE LOCK ====================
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
    } catch (e) {}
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
    } catch (e) {}
  }

  function requestWakeLock() {
    try {
      if ('wakeLock' in navigator && !wakeLock) {
        navigator.wakeLock.request('screen').then(function(lock) {
          wakeLock = lock;
          wakeLock.addEventListener('release', function() {
            wakeLock = null;
          });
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

  // ==================== SESSION STATE ====================
  function resetSession() {
    clearInterval(holdInterval);
    holdInterval = null;
    activeHoldIdx = null;
    holdSeconds = 0;
    stopRestTimer(true);
    releaseWakeLock();

    baselinePBsForSession = Object.assign({}, personalBests);

    roundsState = DEFAULT_ROUNDS.map(function(def) {
      var savedNote = typeof customNotes[def.id] === 'string' ? customNotes[def.id] : def.defaultNote;
      var savedRest = typeof customRests[def.id] === 'number' ? customRests[def.id] : def.defaultRest;
      return {
        id: def.id,
        name: def.name,
        restAfter: savedRest,
        note: savedNote,
        noteOpen: false,
        seconds: null,
        isPR: false
      };
    });

    var overlay = document.getElementById('holdOverlay');
    if (overlay) overlay.classList.remove('active');
    renderRounds();
  }

  // ==================== HOLD OVERLAY & TIMERS ====================
  function startHold(idx) {
    if (activeHoldIdx !== null) return;
    unlockAudio();
    stopRestTimer(true);
    requestWakeLock();

    activeHoldIdx = idx;
    holdSeconds = 0;

    var round = roundsState[idx];
    var titleEl = document.getElementById('overlayExerciseName');
    var timerEl = document.getElementById('overlayTimer');
    var overlay = document.getElementById('holdOverlay');

    if (titleEl) titleEl.textContent = round.name;
    if (timerEl) timerEl.textContent = '00:00';
    if (overlay) overlay.classList.add('active');

    holdInterval = setInterval(function() {
      holdSeconds++;
      if (timerEl) timerEl.textContent = formatDuration(holdSeconds);
    }, 1000);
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

    var round = roundsState[idx];
    var recorded = Math.max(1, holdSeconds);
    round.seconds = recorded;

    var prevBest = baselinePBsForSession[round.id] || 0;
    if (recorded > prevBest) {
      round.isPR = true;
      playPRSound();
    } else {
      round.isPR = false;
    }

    renderRounds();

    if (round.restAfter > 0 && idx < roundsState.length - 1) {
      startRestTimer(idx, round.restAfter);
    }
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
        var countEl = document.getElementById('inlineRestCountdown');
        if (countEl) countEl.textContent = '00:00';
        playDingSound();
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        setTimeout(function() {
          restAfterIdx = null;
          renderRounds();
        }, 1200);
      } else {
        var countEl = document.getElementById('inlineRestCountdown');
        if (countEl) countEl.textContent = formatDuration(restSecondsLeft);
      }
    }, 1000);
  }

  function stopRestTimer(skipRender) {
    clearInterval(restInterval);
    restInterval = null;
    restAfterIdx = null;
    if (!skipRender) {
      renderRounds();
    }
  }

  function scrollToInlineRest() {
    setTimeout(function() {
      var el = document.getElementById('inlineRestCard');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);
  }

  // ==================== RENDERING ====================
  function renderRounds() {
    var container = document.getElementById('roundsContainer');
    if (!container) return;

    container.innerHTML = roundsState.map(function(r, idx) {
      var isDone = r.seconds !== null;
      var cardClass = 'round-card' + (isDone ? ' completed' : '');
      var trophyHtml = r.isPR ? '<span class="trophy-badge" title="New Personal Best!">🏆</span>' : '';
      var timeDisplay = isDone ? formatDuration(r.seconds) : '--:--';
      var timeClass = 'round-time' + (isDone ? ' recorded' : '');

      var prevPB = baselinePBsForSession[r.id] || 0;
      var pbLabel = prevPB > 0 ? ('PB: ' + formatDuration(prevPB)) : 'No PB yet';

      var btnLabel = isDone ? 'Redo Hold' : 'Start Hold';
      var btnClass = isDone ? 'btn-sec' : 'btn-primary';

      var restSelectorHtml = '';
      if (idx < roundsState.length - 1) {
        var opts = REST_OPTIONS.map(function(o) {
          var sel = o.sec === r.restAfter ? ' selected' : '';
          return '<option value="' + o.sec + '"' + sel + '>' + o.label + '</option>';
        }).join('');
        restSelectorHtml =
          '<div class="rest-config">' +
            '<span>Rest after:</span>' +
            '<select class="rest-select" data-rest-idx="' + idx + '">' + opts + '</select>' +
          '</div>';
      }

      var noteBtnClass = 'btn-sec sm' + (r.noteOpen ? ' active-note' : '');
      var noteAreaHtml = r.noteOpen
        ? '<textarea class="note-textarea" rows="2" data-note-idx="' + idx + '" placeholder="Add breathing notes...">' + escapeHtml(r.note) + '</textarea>'
        : '';

      var inlineRestHtml = '';
      if (restAfterIdx === idx && idx < roundsState.length - 1) {
        var nextName = roundsState[idx + 1].name;
        inlineRestHtml =
          '<div class="inline-rest-card" id="inlineRestCard">' +
            '<div class="inline-rest-top">' +
              '<span class="inline-rest-label">Recovery Before ' + escapeHtml(nextName) + '</span>' +
              '<button type="button" class="btn-skip" data-action="skip-rest">Skip Rest</button>' +
            '</div>' +
            '<div class="inline-rest-time" id="inlineRestCountdown">' + formatDuration(restSecondsLeft) + '</div>' +
          '</div>';
      }

      return '<div class="' + cardClass + '">' +
        '<div class="round-top">' +
          '<div>' +
            '<div class="round-title">' + escapeHtml(r.name) + trophyHtml + '</div>' +
            '<div class="round-sub">' + pbLabel + '</div>' +
          '</div>' +
          '<div class="' + timeClass + '">' + timeDisplay + '</div>' +
        '</div>' +
        '<div class="round-controls">' +
          '<button type="button" class="' + btnClass + '" data-action="start-hold" data-idx="' + idx + '">' + btnLabel + '</button>' +
          '<button type="button" class="' + noteBtnClass + '" data-action="toggle-note" data-idx="' + idx + '">Notes</button>' +
          restSelectorHtml +
        '</div>' +
        noteAreaHtml +
      '</div>' + inlineRestHtml;
    }).join('');
  }

  function renderLogScreen() {
    var pbGrid = document.getElementById('pbGrid');
    if (pbGrid) {
      pbGrid.innerHTML = DEFAULT_ROUNDS.map(function(def) {
        var best = personalBests[def.id] || 0;
        return '<div class="pb-card">' +
          '<div class="pb-name">' + escapeHtml(def.name) + '</div>' +
          '<div class="pb-val">' + (best > 0 ? formatDuration(best) : '--:--') + '</div>' +
        '</div>';
      }).join('');
    }

    var historyContainer = document.getElementById('historyContainer');
    if (!historyContainer) return;

    if (sessionLogs.length === 0) {
      historyContainer.innerHTML = '<div class="empty-box">No sessions logged yet.<br/>Complete a session on the Trainer tab and tap <strong>Finish &amp; Log Workout</strong>.</div>';
      return;
    }

    historyContainer.innerHTML = sessionLogs.map(function(entry) {
      var rows = (entry.rounds || []).map(function(r) {
        var trophy = r.isPR ? ' 🏆' : '';
        var val = (r.seconds !== null && r.seconds !== undefined) ? (formatDuration(r.seconds) + trophy) : '--:--';
        return '<div class="history-row">' +
          '<span>' + escapeHtml(r.name) + '</span>' +
          '<strong>' + val + '</strong>' +
        '</div>';
      }).join('');

      return '<div class="history-card">' +
        '<div class="history-header">' +
          '<span>' + escapeHtml(entry.date) + '</span>' +
          '<button type="button" class="btn-del-log" data-action="delete-log" data-id="' + escapeHtml(entry.id) + '">✕</button>' +
        '</div>' +
        rows +
      '</div>';
    }).join('');
  }

  function finishWorkout() {
    var hasAnyHold = roundsState.some(function(r) { return r.seconds !== null; });
    if (!hasAnyHold) {
      alert('Record at least one breath-hold before finishing the workout.');
      return;
    }

    roundsState.forEach(function(r) {
      if (r.seconds !== null && r.seconds > (personalBests[r.id] || 0)) {
        personalBests[r.id] = r.seconds;
      }
    });
    localStorage.setItem('apnea_pbs', JSON.stringify(personalBests));

    var now = new Date();
    var dateStr = now.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
      ' • ' + now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

    var logEntry = {
      id: Date.now().toString(),
      date: dateStr,
      rounds: roundsState.map(function(r) {
        return {
          id: r.id,
          name: r.name,
          seconds: r.seconds,
          isPR: r.isPR
        };
      })
    };

    sessionLogs.unshift(logEntry);
    localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));

    resetSession();
    switchTab('log');
  }

  // ==================== BACKUP & RESTORE (Supports v1, v2 & v3) ====================
  function exportBackup() {
    var payload = {
      app: 'ApneaDryTrainer',
      version: 3,
      exportedAt: new Date().toISOString(),
      sessions: sessionLogs,
      personalBests: personalBests,
      customNotes: customNotes,
      customRests: customRests
    };
    var blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'apnea-trainer-backup-' + new Date().toISOString().slice(0, 10) + '.json';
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
        if (!data || typeof data !== 'object') {
          alert('Invalid backup file format.');
          return;
        }

        var rawSessions = null;
        if (Array.isArray(data.sessions)) {
          rawSessions = data.sessions;
        } else if (Array.isArray(data.logs)) {
          rawSessions = data.logs;
        } else if (Array.isArray(data.history)) {
          rawSessions = data.history;
        }

        if (!rawSessions) {
          alert('Invalid backup file format.');
          return;
        }

        // Normalize older v1/v2 log entries ("holds" with "key") into current "rounds" with "id"
        sessionLogs = rawSessions.map(function(entry, index) {
          var items = Array.isArray(entry.rounds) ? entry.rounds : (Array.isArray(entry.holds) ? entry.holds : []);
          var normalizedRounds = items.map(function(item) {
            return {
              id: item.id || item.key || 'unknown',
              name: item.name || 'Breath Hold',
              seconds: (item.seconds !== undefined && item.seconds !== null) ? Number(item.seconds) : null,
              isPR: Boolean(item.isPR)
            };
          });
          return {
            id: String(entry.id || (Date.now() + index)),
            date: entry.date || 'Imported Session',
            rounds: normalizedRounds
          };
        });

        var importedPBs = data.personalBests || data.pbs || {};
        personalBests = Object.assign({}, importedPBs);

        // Recalculate PBs from imported sessions so nothing is missed
        sessionLogs.forEach(function(s) {
          (s.rounds || []).forEach(function(r) {
            if (r.id && typeof r.seconds === 'number' && r.seconds > (personalBests[r.id] || 0)) {
              personalBests[r.id] = r.seconds;
            }
          });
        });

        var importedNotes = data.customNotes || data.notes || {};
        var importedRests = data.customRests || data.rests || {};

        customNotes = importedNotes;
        customRests = importedRests;

        localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));
        localStorage.setItem('apnea_pbs', JSON.stringify(personalBests));
        localStorage.setItem('apnea_custom_notes', JSON.stringify(customNotes));
        localStorage.setItem('apnea_custom_rests', JSON.stringify(customRests));

        resetSession();
        renderLogScreen();
        alert('Backup restored successfully!');
      } catch (err) {
        alert('Could not read the backup file.');
      }
      event.target.value = '';
    };
    reader.readAsText(file);
  }

  // ==================== NAVIGATION & EVENTS ====================
  function switchTab(tab) {
    var trainerScreen = document.getElementById('screen-trainer');
    var logScreen = document.getElementById('screen-log');
    var navTrainer = document.getElementById('navTrainer');
    var navLog = document.getElementById('navLog');

    if (tab === 'log') {
      if (trainerScreen) trainerScreen.classList.remove('active');
      if (logScreen) logScreen.classList.add('active');
      if (navTrainer) navTrainer.classList.remove('active');
      if (navLog) navLog.classList.add('active');
      renderLogScreen();
    } else {
      if (logScreen) logScreen.classList.remove('active');
      if (trainerScreen) trainerScreen.classList.add('active');
      if (navLog) navLog.classList.remove('active');
      if (navTrainer) navTrainer.classList.add('active');
      renderRounds();
    }
    window.scrollTo(0, 0);
  }

  function bindEvents() {
    var navTrainer = document.getElementById('navTrainer');
    var navLog = document.getElementById('navLog');
    if (navTrainer) navTrainer.addEventListener('click', function() { switchTab('trainer'); });
    if (navLog) navLog.addEventListener('click', function() { switchTab('log'); });

    var overlay = document.getElementById('holdOverlay');
    if (overlay) {
      overlay.addEventListener('click', function(e) {
        e.preventDefault();
        stopHold();
      });
    }

    var finishBtn = document.getElementById('finishSessionBtn');
    if (finishBtn) finishBtn.addEventListener('click', finishWorkout);

    var resetBtn = document.getElementById('resetSessionBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', function() {
        if (confirm('Reset all timers in this session?')) {
          resetSession();
        }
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
        roundsState[idx].noteOpen = !roundsState[idx].noteOpen;
        renderRounds();
      } else if (action === 'skip-rest') {
        stopRestTimer(false);
      } else if (action === 'delete-log') {
        var id = btn.getAttribute('data-id');
        sessionLogs = sessionLogs.filter(function(item) { return item.id !== id; });
        localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));
        renderLogScreen();
      }
    });

    document.addEventListener('input', function(e) {
      var noteIdx = e.target.getAttribute('data-note-idx');
      if (noteIdx !== null) {
        var idx = parseInt(noteIdx, 10);
        var val = e.target.value;
        roundsState[idx].note = val;
        customNotes[roundsState[idx].id] = val;
        localStorage.setItem('apnea_custom_notes', JSON.stringify(customNotes));
      }
    });

    document.addEventListener('change', function(e) {
      var restIdx = e.target.getAttribute('data-rest-idx');
      if (restIdx !== null) {
        var idx = parseInt(restIdx, 10);
        var sec = parseInt(e.target.value, 10) || 45;
        roundsState[idx].restAfter = sec;
        customRests[roundsState[idx].id] = sec;
        localStorage.setItem('apnea_custom_rests', JSON.stringify(customRests));
      }
    });
  }

  function init() {
    resetSession();
    bindEvents();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
