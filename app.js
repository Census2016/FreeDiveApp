(function() {
  var DEFAULT_ROUNDS = [
    {
      id: 'base-max',
      name: 'Baseline Max Breath Hold',
      defaultRestSec: 45,
      defaultNote: 'Take 2 minutes of deep, relaxed breathing before starting the timer.'
    },
    {
      id: 'co2-1',
      name: 'CO₂ Hold #1',
      defaultRestSec: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2-2',
      name: 'CO₂ Hold #2',
      defaultRestSec: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2-3',
      name: 'CO₂ Hold #3',
      defaultRestSec: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2-4',
      name: 'CO₂ Hold #4',
      defaultRestSec: 120,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'final-max',
      name: 'Final Max Breath Hold',
      defaultRestSec: 0,
      defaultNote: 'After the interval timer ends, take 3 deep breaths, hold on the final inhale, and start the timer.'
    }
  ];

  var REST_CHOICES = [
    { label: '15s', sec: 15 },
    { label: '30s', sec: 30 },
    { label: '45s', sec: 45 },
    { label: '1m', sec: 60 },
    { label: '1m 15s', sec: 75 },
    { label: '1m 30s', sec: 90 },
    { label: '1m 45s', sec: 105 },
    { label: '2m', sec: 120 }
  ];

  function safeReadJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function safeWriteJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {}
  }

  var sessionLogs = safeReadJSON('apnea_session_logs', []);
  var pbMap = safeReadJSON('apnea_pb_map', {});
  var customNotes = safeReadJSON('apnea_custom_notes', {});
  var customRests = safeReadJSON('apnea_custom_rests', {});

  var currentSession = [];
  var activeHoldIdx = null;
  var holdSeconds = 0;
  var holdInterval = null;

  var activeRestAfterIdx = null;
  var restSecondsLeft = 0;
  var restInterval = null;

  var audioCtx = null;
  var wakeLockSentinel = null;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatSec(totalSec) {
    var sec = Math.max(0, Math.floor(Number(totalSec) || 0));
    var m = String(Math.floor(sec / 60)).padStart(2, '0');
    var s = String(sec % 60).padStart(2, '0');
    return m + ':' + s;
  }

  function formatRestLabel(sec) {
    if (!sec || sec <= 0) return 'Final round';
    if (sec < 60) return sec + 's';
    var mins = Math.floor(sec / 60);
    var rem = sec % 60;
    return rem === 0 ? (mins + 'm') : (mins + 'm ' + rem + 's');
  }

  function unlockAudio() {
    try {
      if (!audioCtx) {
        var Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) audioCtx = new Ctx();
      }
      if (audioCtx && audioCtx.state === 'suspended') {
        audioCtx.resume();
      }
    } catch (e) {}
  }

  function playRestEndChime() {
    try {
      unlockAudio();
      if (!audioCtx) return;
      var now = audioCtx.currentTime;
      [880, 1318.5].forEach(function(freq, idx) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var start = now + idx * 0.14;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.32, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + 0.65);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + 0.65);
      });
    } catch (e) {}
  }

  function playTrophyFanfare() {
    try {
      unlockAudio();
      if (!audioCtx) return;
      var now = audioCtx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach(function(freq, i) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var start = now + i * 0.08;
        var dur = i === 3 ? 0.55 : 0.22;
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.28, start);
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
      if ('wakeLock' in navigator && !wakeLockSentinel) {
        navigator.wakeLock.request('screen').then(function(sentinel) {
          wakeLockSentinel = sentinel;
          wakeLockSentinel.addEventListener('release', function() {
            wakeLockSentinel = null;
          });
        }).catch(function() {});
      }
    } catch (e) {}
  }

  function releaseWakeLock() {
    try {
      if (wakeLockSentinel) {
        wakeLockSentinel.release();
        wakeLockSentinel = null;
      }
    } catch (e) {}
  }

  function buildFreshSession() {
    currentSession = DEFAULT_ROUNDS.map(function(r) {
      var savedNote = typeof customNotes[r.id] === 'string' ? customNotes[r.id] : r.defaultNote;
      var savedRest = (r.defaultRestSec > 0 && typeof customRests[r.id] === 'number')
        ? customRests[r.id]
        : r.defaultRestSec;
      return {
        id: r.id,
        name: r.name,
        restSec: savedRest,
        note: savedNote,
        noteOpen: false,
        seconds: null,
        isPR: false
      };
    });
  }

  function stopRestCountdown() {
    clearInterval(restInterval);
    restInterval = null;
    activeRestAfterIdx = null;
    restSecondsLeft = 0;
    renderTrainingScreen();
  }

  function startRestCountdown(afterIdx, durationSec) {
    clearInterval(restInterval);
    restInterval = null;
    if (!durationSec || durationSec <= 0 || afterIdx >= currentSession.length - 1) {
      activeRestAfterIdx = null;
      renderTrainingScreen();
      return;
    }

    activeRestAfterIdx = afterIdx;
    restSecondsLeft = durationSec;
    renderTrainingScreen();
    scrollToInlineRest();

    restInterval = setInterval(function() {
      restSecondsLeft--;
      var timerEl = document.getElementById('inlineRestTimer');
      if (timerEl) {
        timerEl.textContent = formatSec(restSecondsLeft);
      }
      if (restSecondsLeft <= 0) {
        clearInterval(restInterval);
        restInterval = null;
        playRestEndChime();
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        setTimeout(function() {
          activeRestAfterIdx = null;
          renderTrainingScreen();
        }, 1200);
      }
    }, 1000);
  }

  function scrollToInlineRest() {
    requestAnimationFrame(function() {
      var restCard = document.getElementById('inlineRestCard');
      if (restCard) {
        restCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }

  function startHold(idx) {
    unlockAudio();
    requestWakeLock();
    clearInterval(restInterval);
    restInterval = null;
    activeRestAfterIdx = null;

    activeHoldIdx = idx;
    holdSeconds = 0;

    var overlay = document.getElementById('holdOverlay');
    var labelEl = document.getElementById('overlayRoundLabel');
    var timerEl = document.getElementById('overlayBigTimer');

    if (labelEl) labelEl.textContent = currentSession[idx].name;
    if (timerEl) timerEl.textContent = '00:00';
    if (overlay) overlay.classList.add('active');

    clearInterval(holdInterval);
    holdInterval = setInterval(function() {
      holdSeconds++;
      if (timerEl) timerEl.textContent = formatSec(holdSeconds);
    }, 1000);
  }

  function stopHold() {
    if (activeHoldIdx === null) return;
    clearInterval(holdInterval);
    holdInterval = null;
    releaseWakeLock();

    var overlay = document.getElementById('holdOverlay');
    if (overlay) overlay.classList.remove('active');

    var idx = activeHoldIdx;
    activeHoldIdx = null;

    var round = currentSession[idx];
    var recorded = Math.max(1, holdSeconds);
    var prevBest = Number(pbMap[round.id]) || 0;
    var beatRecord = recorded > prevBest;

    round.seconds = recorded;
    round.isPR = beatRecord;

    if (beatRecord) {
      playTrophyFanfare();
    }

    if (round.restSec > 0 && idx < currentSession.length - 1) {
      startRestCountdown(idx, round.restSec);
    } else {
      renderTrainingScreen();
    }
  }

  function renderTrainingScreen() {
    var container = document.getElementById('roundsContainer');
    if (!container) return;

    var htmlParts = [];

    currentSession.forEach(function(round, idx) {
      var isDone = typeof round.seconds === 'number' && round.seconds > 0;
      var bestSec = Number(pbMap[round.id]) || 0;
      var pbText = bestSec > 0 ? ('PB: ' + formatSec(bestSec)) : 'PB: --:--';

      var restControlHtml = '';
      if (round.restSec > 0) {
        var optionsHtml = REST_CHOICES.map(function(choice) {
          var sel = choice.sec === round.restSec ? ' selected' : '';
          return '<option value="' + choice.sec + '"' + sel + '>' + choice.label + '</option>';
        }).join('');
        restControlHtml =
          '<label style="display:inline-flex; align-items:center; gap:5px;">' +
            '<span>Rest after:</span>' +
            '<select class="rest-select" data-rest-idx="' + idx + '">' + optionsHtml + '</select>' +
          '</label>';
      } else {
        restControlHtml = '<span>Final round</span>';
      }

      var noteBtnClass = round.noteOpen ? 'note-btn active' : 'note-btn';
      var noteAreaHtml = round.noteOpen
        ? '<div class="note-box">' +
            '<textarea class="note-textarea" rows="2" data-note-idx="' + idx + '">' + escapeHtml(round.note) + '</textarea>' +
          '</div>'
        : '';

      var trophyHtml = round.isPR ? '<span class="trophy-badge" title="New Personal Best!">🏆</span>' : '';
      var timeDisplayClass = isDone ? 'hold-display recorded' : 'hold-display';
      var timeText = isDone ? formatSec(round.seconds) : '00:00';
      var btnClass = isDone ? 'primary-btn done-state' : 'primary-btn';
      var btnLabel = isDone ? 'Redo Hold' : 'Start Hold';

      htmlParts.push(
        '<div class="round-card' + (isDone ? ' completed' : '') + '">' +
          '<div class="round-top">' +
            '<div>' +
              '<h2 class="round-title">' + (idx + 1) + '. ' + escapeHtml(round.name) + '</h2>' +
              '<div class="round-meta">' + restControlHtml + '</div>' +
            '</div>' +
            '<div class="round-controls-right">' +
              '<span class="pb-pill">' + pbText + '</span>' +
              '<button type="button" class="' + noteBtnClass + '" data-action="toggle-note" data-idx="' + idx + '">Notes</button>' +
            '</div>' +
          '</div>' +
          noteAreaHtml +
          '<div class="round-action-row">' +
            '<div class="' + timeDisplayClass + '">' + timeText + trophyHtml + '</div>' +
            '<button type="button" class="' + btnClass + '" data-action="start-hold" data-idx="' + idx + '">' + btnLabel + '</button>' +
          '</div>' +
        '</div>'
      );

      if (activeRestAfterIdx === idx && idx < currentSession.length - 1) {
        var nextRoundName = currentSession[idx + 1].name;
        htmlParts.push(
          '<div id="inlineRestCard" class="inline-rest-card">' +
            '<div>' +
              '<div class="inline-rest-label">Recovery Interval</div>' +
              '<div class="inline-rest-next">Next: <strong>' + escapeHtml(nextRoundName) + '</strong></div>' +
            '</div>' +
            '<div class="inline-rest-right">' +
              '<div id="inlineRestTimer" class="inline-rest-timer">' + formatSec(restSecondsLeft) + '</div>' +
              '<button type="button" class="skip-rest-btn" data-action="skip-rest">Skip</button>' +
            '</div>' +
          '</div>'
        );
      }
    });

    container.innerHTML = htmlParts.join('');
  }

  function finishAndLogSession() {
    var anyRecorded = currentSession.some(function(r) {
      return typeof r.seconds === 'number' && r.seconds > 0;
    });

    if (!anyRecorded) {
      alert('Record at least one breath-hold before finishing the session.');
      return;
    }

    clearInterval(restInterval);
    restInterval = null;
    activeRestAfterIdx = null;

    currentSession.forEach(function(r) {
      if (typeof r.seconds === 'number' && r.seconds > 0) {
        var prev = Number(pbMap[r.id]) || 0;
        if (r.seconds > prev) {
          pbMap[r.id] = r.seconds;
        }
      }
    });
    safeWriteJSON('apnea_pb_map', pbMap);

    var now = new Date();
    var dateLabel = now.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });

    var entry = {
      id: Date.now().toString(),
      date: dateLabel,
      rounds: currentSession.map(function(r) {
        return {
          id: r.id,
          name: r.name,
          seconds: r.seconds || 0,
          isPR: Boolean(r.isPR)
        };
      })
    };

    sessionLogs.unshift(entry);
    safeWriteJSON('apnea_session_logs', sessionLogs);

    buildFreshSession();
    renderTrainingScreen();
    switchTab('log');
  }

  function renderLogScreen() {
    var pbGrid = document.getElementById('pbGrid');
    var historyEl = document.getElementById('logHistoryContainer');
    if (!pbGrid || !historyEl) return;

    var oldestSession = sessionLogs.length > 0 ? sessionLogs[sessionLogs.length - 1] : null;

    pbGrid.innerHTML = DEFAULT_ROUNDS.map(function(r) {
      var best = Number(pbMap[r.id]) || 0;
      var deltaHtml = '<div class="pb-card-delta" style="color:var(--muted);">No record yet</div>';

      if (best > 0 && oldestSession && Array.isArray(oldestSession.rounds)) {
        var firstRound = oldestSession.rounds.find(function(item) { return item.id === r.id; });
        if (firstRound && firstRound.seconds > 0) {
          var diff = best - firstRound.seconds;
          if (diff > 0) {
            deltaHtml = '<div class="pb-card-delta">+' + formatSec(diff) + ' vs first</div>';
          } else {
            deltaHtml = '<div class="pb-card-delta" style="color:var(--muted);">Baseline PB</div>';
          }
        }
      }

      return '<div class="pb-card">' +
        '<div class="pb-card-label">' + escapeHtml(r.name) + '</div>' +
        '<div class="pb-card-val">' + (best > 0 ? formatSec(best) : '--:--') + '</div>' +
        deltaHtml +
      '</div>';
    }).join('');

    if (sessionLogs.length === 0) {
      historyEl.innerHTML = '<div style="text-align:center; color:var(--muted); padding:28px 14px; background:var(--card); border-radius:12px; border:1px dashed var(--border);">No sessions logged yet.<br/>Complete a session on the Training tab to track your progression.</div>';
      return;
    }

    historyEl.innerHTML = sessionLogs.map(function(log) {
      var chipsHtml = (log.rounds || []).map(function(r, i) {
        var valStr = r.seconds > 0 ? (formatSec(r.seconds) + (r.isPR ? ' 🏆' : '')) : '--:--';
        return '<div class="log-time-chip">' +
          '<span>#' + (i + 1) + ' ' + escapeHtml(r.name.replace('Breath Hold', 'Hold')) + '</span>' +
          '<strong>' + valStr + '</strong>' +
        '</div>';
      }).join('');

      return '<div class="log-entry">' +
        '<div class="log-entry-header">' +
          '<span>' + escapeHtml(log.date) + '</span>' +
          '<button type="button" class="sec-btn sm" data-action="delete-log" data-log-id="' + log.id + '">✕</button>' +
        '</div>' +
        '<div class="log-times-grid">' + chipsHtml + '</div>' +
      '</div>';
    }).join('');
  }

  function switchTab(tabName) {
    var trainScreen = document.getElementById('screen-train');
    var logScreen = document.getElementById('screen-log');
    var tabTrain = document.getElementById('tabTrainBtn');
    var tabLog = document.getElementById('tabLogBtn');

    if (tabName === 'log') {
      trainScreen.classList.remove('active');
      logScreen.classList.add('active');
      tabTrain.classList.remove('active');
      tabLog.classList.add('active');
      renderLogScreen();
    } else {
      logScreen.classList.remove('active');
      trainScreen.classList.add('active');
      tabLog.classList.remove('active');
      tabTrain.classList.add('active');
      renderTrainingScreen();
    }
    window.scrollTo(0, 0);
  }

  function exportBackup() {
    var payload = {
      app: 'ApneaDryTrainer',
      version: 2,
      exportedAt: new Date().toISOString(),
      sessionLogs: sessionLogs,
      pbMap: pbMap,
      customNotes: customNotes,
      customRests: customRests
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

  function importBackup(event) {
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
        pbMap = data.pbMap || {};
        customNotes = data.customNotes || {};
        customRests = data.customRests || {};

        safeWriteJSON('apnea_session_logs', sessionLogs);
        safeWriteJSON('apnea_pb_map', pbMap);
        safeWriteJSON('apnea_custom_notes', customNotes);
        safeWriteJSON('apnea_custom_rests', customRests);

        buildFreshSession();
        renderLogScreen();
        alert('Backup restored!');
      } catch (err) {
        alert('Could not read backup file.');
      }
      event.target.value = '';
    };
    reader.readAsText(file);
  }

  function initApp() {
    buildFreshSession();
    renderTrainingScreen();

    var overlay = document.getElementById('holdOverlay');
    if (overlay) {
      overlay.addEventListener('click', stopHold);
    }

    document.getElementById('tabTrainBtn').addEventListener('click', function() {
      switchTab('train');
    });

    document.getElementById('tabLogBtn').addEventListener('click', function() {
      switchTab('log');
    });

    document.getElementById('finishSessionBtn').addEventListener('click', finishAndLogSession);

    document.getElementById('resetSessionBtn').addEventListener('click', function() {
      if (confirm('Reset current session timers?')) {
        stopRestCountdown();
        buildFreshSession();
        renderTrainingScreen();
      }
    });

    document.getElementById('exportLogBtn').addEventListener('click', exportBackup);
    document.getElementById('importLogBtn').addEventListener('click', function() {
      document.getElementById('importLogInput').click();
    });
    document.getElementById('importLogInput').addEventListener('change', importBackup);

    document.addEventListener('click', function(e) {
      var btn = e.target.closest('[data-action]');
      if (!btn) return;
      var action = btn.getAttribute('data-action');
      var idx = parseInt(btn.getAttribute('data-idx'), 10);

      if (action === 'start-hold') {
        startHold(idx);
      } else if (action === 'toggle-note') {
        currentSession[idx].noteOpen = !currentSession[idx].noteOpen;
        renderTrainingScreen();
      } else if (action === 'skip-rest') {
        stopRestCountdown();
      } else if (action === 'delete-log') {
        var logId = btn.getAttribute('data-log-id');
        sessionLogs = sessionLogs.filter(function(item) { return item.id !== logId; });
        safeWriteJSON('apnea_session_logs', sessionLogs);
        renderLogScreen();
      }
    });

    document.addEventListener('change', function(e) {
      if (e.target.hasAttribute('data-rest-idx')) {
        var idx = parseInt(e.target.getAttribute('data-rest-idx'), 10);
        var newSec = parseInt(e.target.value, 10);
        if (!isNaN(idx) && currentSession[idx] && newSec > 0) {
          currentSession[idx].restSec = newSec;
          customRests[currentSession[idx].id] = newSec;
          safeWriteJSON('apnea_custom_rests', customRests);
        }
      }
    });

    document.addEventListener('input', function(e) {
      if (e.target.hasAttribute('data-note-idx')) {
        var idx = parseInt(e.target.getAttribute('data-note-idx'), 10);
        if (!isNaN(idx) && currentSession[idx]) {
          currentSession[idx].note = e.target.value;
          customNotes[currentSession[idx].id] = e.target.value;
          safeWriteJSON('apnea_custom_notes', customNotes);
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
