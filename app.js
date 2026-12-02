(function() {
  var DEFAULT_ROUNDS = [
    {
      id: 'base_max',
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

  function safeGetJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function safeSetJSON(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {}
  }

  var sessionLogs = safeGetJSON('apnea_session_logs', []);
  var pbRecords = safeGetJSON('apnea_pb_records', {});
  var customNotes = safeGetJSON('apnea_custom_notes', {});
  var customRests = safeGetJSON('apnea_custom_rests', {});

  var roundsState = [];
  var activeHoldIdx = null;
  var holdStartTime = 0;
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

  function initRoundsState() {
    roundsState = DEFAULT_ROUNDS.map(function(def) {
      var savedNote = typeof customNotes[def.id] === 'string' ? customNotes[def.id] : def.defaultNote;
      var savedRest = typeof customRests[def.id] === 'number' ? customRests[def.id] : def.defaultRest;
      return {
        id: def.id,
        name: def.name,
        restSec: savedRest,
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
        var AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (AudioContextClass) audioCtx = new AudioContextClass();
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

  function playPRFanfare() {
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

  // ==================== HOLD TIMER & OVERLAY ====================
  function startHold(idx) {
    unlockAudio();
    stopRestTimer(false);
    requestWakeLock();

    activeHoldIdx = idx;
    holdStartTime = Date.now();

    var round = roundsState[idx];
    document.getElementById('overlayRoundName').textContent = round.name;
    document.getElementById('overlayTimer').textContent = '00:00';
    document.getElementById('holdOverlay').classList.add('active');

    clearInterval(holdInterval);
    holdInterval = setInterval(function() {
      var elapsedSec = Math.floor((Date.now() - holdStartTime) / 1000);
      document.getElementById('overlayTimer').textContent = formatDuration(elapsedSec);
    }, 200);
  }

  function stopHold() {
    if (activeHoldIdx === null) return;
    clearInterval(holdInterval);
    holdInterval = null;
    releaseWakeLock();

    var elapsedSec = Math.max(1, Math.round((Date.now() - holdStartTime) / 1000));
    var idx = activeHoldIdx;
    activeHoldIdx = null;

    document.getElementById('holdOverlay').classList.remove('active');

    var round = roundsState[idx];
    round.recordedSec = elapsedSec;

    var prevPB = pbRecords[round.id] || 0;
    if (elapsedSec > prevPB) {
      round.isPR = true;
      pbRecords[round.id] = elapsedSec;
      safeSetJSON('apnea_pb_records', pbRecords);
      playPRFanfare();
    } else {
      round.isPR = false;
    }

    if (idx < roundsState.length - 1 && round.restSec > 0) {
      startRestTimer(idx, round.restSec);
    } else {
      renderRounds();
    }
  }

  // ==================== INLINE RECOVERY TIMER ====================
  function startRestTimer(afterIdx, seconds) {
    clearInterval(restInterval);
    restAfterIdx = afterIdx;
    restSecondsLeft = parseInt(seconds, 10) || 45;
    renderRounds();
    scrollToInlineRest();

    restInterval = setInterval(function() {
      restSecondsLeft--;
      if (restSecondsLeft <= 0) {
        clearInterval(restInterval);
        restInterval = null;
        var el = document.getElementById('inlineRestTime');
        if (el) el.textContent = '00:00';
        playRestEndDing();
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        setTimeout(function() {
          restAfterIdx = null;
          renderRounds();
        }, 1200);
      } else {
        var el = document.getElementById('inlineRestTime');
        if (el) el.textContent = formatDuration(restSecondsLeft);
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

  function scrollToInlineRest() {
    setTimeout(function() {
      var card = document.getElementById('inlineRestCard');
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);
  }

  // ==================== RENDER TRAINER ====================
  function renderRounds() {
    var container = document.getElementById('roundsContainer');
    if (!container) return;

    var htmlParts = [];
    roundsState.forEach(function(round, idx) {
      var prevPB = pbRecords[round.id] || 0;
      var pbText = prevPB > 0 ? ('Personal Best: ' + formatDuration(prevPB)) : 'No record yet';
      var trophyHtml = round.isPR ? '<span class="trophy-icon" title="New Personal Best!">🏆</span>' : '';
      var hasRecorded = typeof round.recordedSec === 'number';
      var timeText = hasRecorded ? formatDuration(round.recordedSec) : '00:00';
      var timeClass = hasRecorded ? 'time-readout recorded' : 'time-readout';
      var btnText = hasRecorded ? 'Redo Hold' : 'Start Hold';
      var cardClass = hasRecorded ? 'round-card completed' : 'round-card';

      var hasNote = Boolean(round.note && round.note.trim().length > 0);
      var noteBtnClass = 'sec sm note-btn' + (hasNote ? ' has-note' : '');
      var noteBoxHtml = round.noteOpen
        ? '<div class="note-box">' +
            '<textarea class="note-textarea" rows="2" data-field="round-note" data-idx="' + idx + '" placeholder="Add breathing instructions...">' + escapeHtml(round.note) + '</textarea>' +
          '</div>'
        : '';

      var footerHtml = '';
      if (idx < roundsState.length - 1) {
        var optionsHtml = REST_OPTIONS.map(function(opt) {
          var sel = opt.sec === round.restSec ? ' selected' : '';
          return '<option value="' + opt.sec + '"' + sel + '>' + opt.label + '</option>';
        }).join('');

        footerHtml =
          '<div class="round-footer">' +
            '<span>Recovery interval after hold:</span>' +
            '<select class="rest-select" data-field="round-rest" data-idx="' + idx + '">' + optionsHtml + '</select>' +
          '</div>';
      }

      htmlParts.push(
        '<div class="' + cardClass + '" id="round-card-' + idx + '">' +
          '<div class="round-header">' +
            '<div class="round-title-wrap">' +
              '<div class="round-step">Round ' + (idx + 1) + ' of ' + roundsState.length + '</div>' +
              '<h3 class="round-title">' + escapeHtml(round.name) + ' ' + trophyHtml + '</h3>' +
              '<div class="pb-badge">' + pbText + '</div>' +
            '</div>' +
            '<div class="round-controls-top">' +
              '<button type="button" class="' + noteBtnClass + '" data-action="toggle-note" data-idx="' + idx + '">Notes</button>' +
            '</div>' +
          '</div>' +
          noteBoxHtml +
          '<div class="round-body">' +
            '<div class="' + timeClass + '">' + timeText + '</div>' +
            '<button type="button" data-action="start-hold" data-idx="' + idx + '">' + btnText + '</button>' +
          '</div>' +
          footerHtml +
        '</div>'
      );

      if (restAfterIdx === idx) {
        var nextRoundName = roundsState[idx + 1] ? roundsState[idx + 1].name : 'Next Round';
        htmlParts.push(
          '<div id="inlineRestCard" class="inline-rest-card">' +
            '<div>' +
              '<div class="inline-rest-label">Recovery Before ' + escapeHtml(nextRoundName) + '</div>' +
              '<div id="inlineRestTime" class="inline-rest-time">' + formatDuration(restSecondsLeft) + '</div>' +
            '</div>' +
            '<button type="button" class="skip-rest-btn" data-action="skip-rest">Skip Rest</button>' +
          '</div>'
        );
      }
    });

    container.innerHTML = htmlParts.join('');
  }

  // ==================== FINISH SESSION & LOG SCREEN ====================
  function finishAndLogSession() {
    var anyRecorded = roundsState.some(function(r) { return typeof r.recordedSec === 'number'; });
    if (!anyRecorded) {
      alert('Record at least one breath-hold before finishing the session.');
      return;
    }

    stopRestTimer(false);

    var now = new Date();
    var dateStr = now.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) +
      ' • ' + now.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

    var entry = {
      id: Date.now().toString(),
      date: dateStr,
      results: roundsState.map(function(r) {
        return {
          id: r.id,
          name: r.name,
          sec: r.recordedSec,
          isPR: r.isPR
        };
      })
    };

    sessionLogs.unshift(entry);
    safeSetJSON('apnea_session_logs', sessionLogs);

    initRoundsState();
    renderRounds();
    switchScreen('screen-log');
  }

  function renderLogScreen() {
    var pbGrid = document.getElementById('pbGrid');
    var historyContainer = document.getElementById('historyContainer');
    if (!pbGrid || !historyContainer) return;

    pbGrid.innerHTML = DEFAULT_ROUNDS.map(function(def) {
      var best = pbRecords[def.id] || 0;
      var firstVal = null;
      for (var i = sessionLogs.length - 1; i >= 0; i--) {
        var found = (sessionLogs[i].results || []).find(function(r) { return r.id === def.id && typeof r.sec === 'number'; });
        if (found) {
          firstVal = found.sec;
          break;
        }
      }

      var deltaHtml = '';
      if (best > 0 && firstVal !== null && best > firstVal) {
        deltaHtml = '<div class="pb-card-delta">+' + formatDuration(best - firstVal) + ' vs first</div>';
      }

      return '<div class="pb-card">' +
        '<div class="pb-card-title">' + escapeHtml(def.name) + '</div>' +
        '<div class="pb-card-val">' + (best > 0 ? formatDuration(best) : '--:--') + '</div>' +
        deltaHtml +
      '</div>';
    }).join('');

    if (sessionLogs.length === 0) {
      historyContainer.innerHTML = '<div style="text-align:center; color:var(--muted); padding:28px 16px; background:var(--card); border-radius:12px; border:1px dashed var(--border);">No sessions logged yet. Complete a session on the Trainer tab to track your progress.</div>';
      return;
    }

    historyContainer.innerHTML = sessionLogs.map(function(session) {
      var rowsHtml = (session.results || []).map(function(res) {
        var valStr = typeof res.sec === 'number' ? formatDuration(res.sec) : '--';
        var trophy = res.isPR ? ' 🏆' : '';
        return '<div class="history-row">' +
          '<span>' + escapeHtml(res.name) + '</span>' +
          '<span>' + valStr + trophy + '</span>' +
        '</div>';
      }).join('');

      return '<div class="history-card">' +
        '<div class="history-header">' +
          '<span class="history-date">' + escapeHtml(session.date) + '</span>' +
          '<button type="button" class="sec sm" data-action="delete-session" data-id="' + session.id + '">✕</button>' +
        '</div>' +
        rowsHtml +
      '</div>';
    }).join('');
  }

  // ==================== BACKUP & NAVIGATION ====================
  function exportBackup() {
    var payload = {
      app: 'ApneaDryTrainer',
      version: 2,
      exportedAt: new Date().toISOString(),
      sessionLogs: sessionLogs,
      pbRecords: pbRecords,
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
        if (!data || !Array.isArray(data.sessionLogs)) {
          alert('Invalid backup file format.');
          return;
        }
        sessionLogs = data.sessionLogs;
        pbRecords = data.pbRecords || {};
        customNotes = data.customNotes || {};
        customRests = data.customRests || {};

        safeSetJSON('apnea_session_logs', sessionLogs);
        safeSetJSON('apnea_pb_records', pbRecords);
        safeSetJSON('apnea_custom_notes', customNotes);
        safeSetJSON('apnea_custom_rests', customRests);

        initRoundsState();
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

  function switchScreen(screenId) {
    document.querySelectorAll('.screen').forEach(function(s) { s.classList.remove('active'); });
    var target = document.getElementById(screenId);
    if (target) target.classList.add('active');

    document.getElementById('navTabTrain').classList.toggle('active', screenId === 'screen-train');
    document.getElementById('navTabLog').classList.toggle('active', screenId === 'screen-log');

    if (screenId === 'screen-log') {
      renderLogScreen();
    } else {
      renderRounds();
    }
    window.scrollTo(0, 0);
  }

  // ==================== EVENT LISTENERS ====================
  function bindEvents() {
    document.getElementById('navTabTrain').addEventListener('click', function() {
      switchScreen('screen-train');
    });

    document.getElementById('navTabLog').addEventListener('click', function() {
      switchScreen('screen-log');
    });

    document.getElementById('holdOverlay').addEventListener('click', function() {
      stopHold();
    });

    document.getElementById('finishSessionBtn').addEventListener('click', finishAndLogSession);

    document.getElementById('resetSessionBtn').addEventListener('click', function() {
      if (confirm('Clear all times in the current session?')) {
        stopRestTimer(false);
        initRoundsState();
        renderRounds();
      }
    });

    document.getElementById('exportBackupBtn').addEventListener('click', exportBackup);

    var importBtn = document.getElementById('importBackupBtn');
    var importInput = document.getElementById('importFileInput');
    importBtn.addEventListener('click', function() { importInput.click(); });
    importInput.addEventListener('change', handleImportFile);

    document.addEventListener('click', function(e) {
      var actionEl = e.target.closest('[data-action]');
      if (!actionEl) return;

      var action = actionEl.getAttribute('data-action');
      var idx = parseInt(actionEl.getAttribute('data-idx'), 10);

      if (action === 'start-hold') {
        startHold(idx);
      } else if (action === 'toggle-note') {
        roundsState[idx].noteOpen = !roundsState[idx].noteOpen;
        renderRounds();
      } else if (action === 'skip-rest') {
        stopRestTimer(true);
      } else if (action === 'delete-session') {
        var id = actionEl.getAttribute('data-id');
        if (confirm('Delete this logged session?')) {
          sessionLogs = sessionLogs.filter(function(s) { return s.id !== id; });
          safeSetJSON('apnea_session_logs', sessionLogs);
          renderLogScreen();
        }
      }
    });

    document.addEventListener('input', function(e) {
      var field = e.target.getAttribute('data-field');
      if (field === 'round-note') {
        var idx = parseInt(e.target.getAttribute('data-idx'), 10);
        var val = e.target.value;
        roundsState[idx].note = val;
        customNotes[roundsState[idx].id] = val;
        safeSetJSON('apnea_custom_notes', customNotes);
      }
    });

    document.addEventListener('change', function(e) {
      var field = e.target.getAttribute('data-field');
      if (field === 'round-rest') {
        var idx = parseInt(e.target.getAttribute('data-idx'), 10);
        var sec = parseInt(e.target.value, 10) || 45;
        roundsState[idx].restSec = sec;
        customRests[roundsState[idx].id] = sec;
        safeSetJSON('apnea_custom_rests', customRests);
      }
    });
  }

  function init() {
    initRoundsState();
    bindEvents();
    renderRounds();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
