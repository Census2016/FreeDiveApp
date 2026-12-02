(function() {
  var DEFAULT_ROUNDS = [
    {
      key: 'baseline_max',
      badge: 'Max Hold',
      type: 'max',
      name: 'Baseline Max Breath Hold',
      defaultRest: 45,
      defaultNote: 'Take 2 minutes of deep, relaxed breathing before starting the timer.'
    },
    {
      key: 'co2_1',
      badge: 'CO₂ Round 1',
      type: 'co2',
      name: 'CO2 Hold #1',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'co2_2',
      badge: 'CO₂ Round 2',
      type: 'co2',
      name: 'CO2 Hold #2',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'co2_3',
      badge: 'CO₂ Round 3',
      type: 'co2',
      name: 'CO2 Hold #3',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'co2_4',
      badge: 'CO₂ Round 4',
      type: 'co2',
      name: 'CO2 Hold #4',
      defaultRest: 120,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'final_max',
      badge: 'Max Hold',
      type: 'max',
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

  function safeReadStorage(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function safeWriteStorage(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {}
  }

  var sessions = safeReadStorage('apnea_sessions', []);
  var personalBests = safeReadStorage('apnea_pbs', {});
  var customNotes = safeReadStorage('apnea_custom_notes', {});
  var customRests = safeReadStorage('apnea_custom_rests', {});

  var sessionState = DEFAULT_ROUNDS.map(function(r) {
    return {
      key: r.key,
      badge: r.badge,
      type: r.type,
      name: r.name,
      seconds: null,
      isPR: false,
      noteOpen: false,
      restSec: typeof customRests[r.key] === 'number' ? customRests[r.key] : r.defaultRest,
      note: typeof customNotes[r.key] === 'string' ? customNotes[r.key] : r.defaultNote
    };
  });

  // Active Hold Timer State
  var activeHoldIdx = null;
  var holdStartTime = 0;
  var holdElapsedSec = 0;
  var holdInterval = null;
  var wakeLock = null;

  // Inline Rest Timer State
  var restAfterIdx = null;
  var restSecondsLeft = 0;
  var restInterval = null;
  var audioCtx = null;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatMMSS(sec) {
    if (sec === null || sec === undefined || isNaN(sec)) return '--:--';
    var sTotal = Math.max(0, Math.floor(sec));
    var m = String(Math.floor(sTotal / 60)).padStart(2, '0');
    var s = String(sTotal % 60).padStart(2, '0');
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

  function playRestEndSound() {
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
    } catch (e) {}
  }

  function playPRSound() {
    try {
      unlockAudio();
      if (!audioCtx) return;
      var now = audioCtx.currentTime;
      var notes = [523.25, 659.25, 783.99, 1046.50];
      notes.forEach(function(freq, idx) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var start = now + (idx * 0.08);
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
    if ('wakeLock' in navigator) {
      navigator.wakeLock.request('screen').then(function(lock) {
        wakeLock = lock;
      }).catch(function() {});
    }
  }

  function releaseWakeLock() {
    if (wakeLock) {
      wakeLock.release().catch(function() {});
      wakeLock = null;
    }
  }

  // ==================== HOLD & REST TIMERS ====================
  function startHold(idx) {
    unlockAudio();
    stopRestTimer(false);

    activeHoldIdx = idx;
    holdElapsedSec = 0;
    holdStartTime = Date.now();

    var overlay = document.getElementById('holdOverlay');
    var nameEl = document.getElementById('overlayRoundName');
    var timerEl = document.getElementById('overlayTimer');

    if (nameEl) nameEl.textContent = sessionState[idx].name;
    if (timerEl) timerEl.textContent = '00:00';
    if (overlay) overlay.classList.add('active');

    requestWakeLock();

    clearInterval(holdInterval);
    holdInterval = setInterval(function() {
      holdElapsedSec = Math.floor((Date.now() - holdStartTime) / 1000);
      if (timerEl) timerEl.textContent = formatMMSS(holdElapsedSec);
    }, 250);
  }

  function stopHold() {
    if (activeHoldIdx === null) return;
    clearInterval(holdInterval);
    holdInterval = null;
    releaseWakeLock();

    var idx = activeHoldIdx;
    activeHoldIdx = null;

    var finalSec = Math.max(1, Math.floor((Date.now() - holdStartTime) / 1000));
    var item = sessionState[idx];
    item.seconds = finalSec;

    var prevBest = personalBests[item.key] || 0;
    if (finalSec > prevBest) {
      item.isPR = true;
      personalBests[item.key] = finalSec;
      safeWriteStorage('apnea_pbs', personalBests);
      playPRSound();
    } else {
      item.isPR = false;
    }

    var overlay = document.getElementById('holdOverlay');
    if (overlay) overlay.classList.remove('active');

    if (idx < sessionState.length - 1 && item.restSec > 0) {
      startRestTimer(idx, item.restSec);
    } else {
      renderTrainer();
    }
  }

  function startRestTimer(afterIdx, seconds) {
    clearInterval(restInterval);
    restAfterIdx = afterIdx;
    restSecondsLeft = seconds;
    renderTrainer();
    scrollToInlineRest();

    restInterval = setInterval(function() {
      restSecondsLeft--;
      if (restSecondsLeft <= 0) {
        clearInterval(restInterval);
        restInterval = null;
        restAfterIdx = null;
        playRestEndSound();
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        renderTrainer();
      } else {
        var display = document.getElementById('inlineRestCountdown');
        if (display) display.textContent = formatMMSS(restSecondsLeft);
      }
    }, 1000);
  }

  function stopRestTimer(shouldRender) {
    clearInterval(restInterval);
    restInterval = null;
    restAfterIdx = null;
    if (shouldRender !== false) renderTrainer();
  }

  function scrollToInlineRest() {
    setTimeout(function() {
      var el = document.getElementById('inlineRestCard');
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, 60);
  }

  // ==================== RENDER TRAINER ====================
  function renderTrainer() {
    var container = document.getElementById('roundsContainer');
    if (!container) return;

    var html = '';
    sessionState.forEach(function(item, idx) {
      var isDone = item.seconds !== null;
      var cardClass = 'round-card' + (isDone ? ' completed' : '');
      var badgeClass = 'round-badge ' + item.type;
      var trophy = item.isPR ? '<span>🏆</span>' : '';
      var pbVal = personalBests[item.key] ? formatMMSS(personalBests[item.key]) : '--:--';
      var readoutClass = 'time-readout' + (isDone ? ' recorded' : '');
      var btnLabel = isDone ? 'Redo Hold' : 'Start Hold';
      var hasCustomNote = item.note && item.note.trim().length > 0;

      var restSelectorHtml = '';
      if (idx < sessionState.length - 1) {
        var opts = REST_OPTIONS.map(function(o) {
          var sel = o.sec === item.restSec ? ' selected' : '';
          return '<option value="' + o.sec + '"' + sel + '>' + o.label + '</option>';
        }).join('');
        restSelectorHtml =
          '<div class="rest-row">' +
            '<span>Recovery interval after round</span>' +
            '<select class="rest-select" data-rest-idx="' + idx + '">' + opts + '</select>' +
          '</div>';
      }

      html +=
        '<div class="' + cardClass + '">' +
          '<div class="round-header">' +
            '<div>' +
              '<div class="' + badgeClass + '">' + escapeHtml(item.badge) + '</div>' +
              '<div class="round-title">' + escapeHtml(item.name) + trophy + '</div>' +
            '</div>' +
            '<div class="pb-pill">PB: ' + pbVal + '</div>' +
          '</div>' +
          '<div class="round-controls">' +
            '<div class="' + readoutClass + '">' + formatMMSS(item.seconds) + '</div>' +
            '<div class="btn-group">' +
              '<button type="button" class="btn-secondary btn-sm' + (hasCustomNote ? ' has-note' : '') + '" data-note-toggle="' + idx + '">Notes</button>' +
              '<button type="button" class="btn-primary" data-start-idx="' + idx + '">' + btnLabel + '</button>' +
            '</div>' +
          '</div>' +
          '<div class="note-drawer' + (item.noteOpen ? ' open' : '') + '">' +
            '<textarea class="note-textarea" rows="2" data-note-idx="' + idx + '">' + escapeHtml(item.note) + '</textarea>' +
          '</div>' +
          restSelectorHtml +
        '</div>';

      if (restAfterIdx === idx) {
        var nextName = sessionState[idx + 1] ? sessionState[idx + 1].name : 'Next Round';
        html +=
          '<div id="inlineRestCard" class="inline-rest-card">' +
            '<div>' +
              '<div class="inline-rest-label">Recovery Interval</div>' +
              '<div class="inline-rest-sub">Up next: ' + escapeHtml(nextName) + '</div>' +
            '</div>' +
            '<div style="display:flex; align-items:center; gap:10px;">' +
              '<div id="inlineRestCountdown" class="inline-rest-timer">' + formatMMSS(restSecondsLeft) + '</div>' +
              '<button type="button" id="skipRestBtn" class="btn-skip-rest">Skip</button>' +
            '</div>' +
          '</div>';
      }
    });

    container.innerHTML = html;
  }

  // ==================== FINISH SESSION & LOG SCREEN ====================
  function finishSession() {
    var recorded = sessionState.filter(function(r) { return r.seconds !== null; });
    if (recorded.length === 0) {
      alert('Complete at least one breath-hold before finishing your workout.');
      return;
    }

    var now = new Date();
    var datePart = now.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    var timePart = now.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false });

    var newEntry = {
      id: Date.now().toString(),
      date: datePart + ' • ' + timePart,
      holds: sessionState.map(function(r) {
        return {
          key: r.key,
          name: r.name,
          seconds: r.seconds,
          isPR: r.isPR
        };
      })
    };

    sessions.unshift(newEntry);
    safeWriteStorage('apnea_sessions', sessions);

    stopRestTimer(false);
    sessionState.forEach(function(r) {
      r.seconds = null;
      r.isPR = false;
    });

    renderTrainer();
    switchScreen('log');
  }

  function renderLogScreen() {
    var pbGrid = document.getElementById('pbGrid');
    var historyContainer = document.getElementById('historyContainer');
    if (!pbGrid || !historyContainer) return;

    pbGrid.innerHTML = DEFAULT_ROUNDS.map(function(r) {
      var best = personalBests[r.key];
      return '<div class="pb-card">' +
        '<div class="pb-card-label">' + escapeHtml(r.name) + '</div>' +
        '<div class="pb-card-val">' + (best ? formatMMSS(best) : '--:--') + '</div>' +
      '</div>';
    }).join('');

    if (sessions.length === 0) {
      historyContainer.innerHTML = '<div class="history-card" style="text-align:center; color:var(--muted);">No sessions logged yet.</div>';
      return;
    }

    historyContainer.innerHTML = sessions.map(function(sess) {
      var rows = (sess.holds || []).map(function(h) {
        var valStr = (h.seconds !== null && h.seconds !== undefined)
          ? (formatMMSS(h.seconds) + (h.isPR ? ' 🏆' : ''))
          : '--:--';
        return '<div class="history-row">' +
          '<span>' + escapeHtml(h.name) + '</span>' +
          '<span>' + valStr + '</span>' +
        '</div>';
      }).join('');

      return '<div class="history-card">' +
        '<div class="history-header">' +
          '<span class="history-date">' + escapeHtml(sess.date) + '</span>' +
          '<button type="button" class="btn-secondary btn-sm" data-del-session="' + escapeHtml(sess.id) + '">✕</button>' +
        '</div>' +
        rows +
      '</div>';
    }).join('');
  }

  // ==================== BACKUP EXPORT / IMPORT ====================
  function exportBackup() {
    var payload = {
      app: 'ApneaDryTrainer',
      version: 3,
      exportedAt: new Date().toISOString(),
      logs: sessions,
      pbs: personalBests,
      notes: customNotes,
      rests: customRests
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

  function handleImport(e) {
    var file = e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function(evt) {
      try {
        var data = JSON.parse(evt.target.result);
        var importedSessions = Array.isArray(data.logs) ? data.logs
          : (Array.isArray(data.sessions) ? data.sessions : null);

        if (!data || !importedSessions) {
          alert('Invalid backup file format.');
          return;
        }

        sessions = importedSessions.map(function(s) {
          var rawHolds = Array.isArray(s.holds) ? s.holds : (Array.isArray(s.rounds) ? s.rounds : []);
          return {
            id: s.id || String(Date.now()),
            date: s.date || 'Imported Session',
            holds: rawHolds.map(function(h) {
              return {
                key: h.key || h.id || '',
                name: h.name || '',
                seconds: typeof h.seconds === 'number' ? h.seconds : null,
                isPR: Boolean(h.isPR)
              };
            })
          };
        });

        personalBests = data.pbs || data.personalBests || {};
        customNotes = data.notes || data.customNotes || {};
        customRests = data.rests || data.customRests || {};

        safeWriteStorage('apnea_sessions', sessions);
        safeWriteStorage('apnea_pbs', personalBests);
        safeWriteStorage('apnea_custom_notes', customNotes);
        safeWriteStorage('apnea_custom_rests', customRests);

        sessionState.forEach(function(r, idx) {
          var def = DEFAULT_ROUNDS[idx];
          r.note = typeof customNotes[r.key] === 'string' ? customNotes[r.key] : def.defaultNote;
          r.restSec = typeof customRests[r.key] === 'number' ? customRests[r.key] : def.defaultRest;
        });

        renderTrainer();
        renderLogScreen();
        alert('Backup restored successfully!');
      } catch (err) {
        alert('Could not read the backup file.');
      }
      e.target.value = '';
    };
    reader.readAsText(file);
  }

  // ==================== NAVIGATION & EVENTS ====================
  function switchScreen(name) {
    var trainerScreen = document.getElementById('screen-trainer');
    var logScreen = document.getElementById('screen-log');
    var tabTrainer = document.getElementById('tabTrainer');
    var tabLog = document.getElementById('tabLog');

    if (name === 'log') {
      if (trainerScreen) trainerScreen.classList.remove('active');
      if (logScreen) logScreen.classList.add('active');
      if (tabTrainer) tabTrainer.classList.remove('active');
      if (tabLog) tabLog.classList.add('active');
      renderLogScreen();
    } else {
      if (logScreen) logScreen.classList.remove('active');
      if (trainerScreen) trainerScreen.classList.add('active');
      if (tabLog) tabLog.classList.remove('active');
      if (tabTrainer) tabTrainer.classList.add('active');
      renderTrainer();
    }
    window.scrollTo(0, 0);
  }

  function init() {
    renderTrainer();

    var overlay = document.getElementById('holdOverlay');
    if (overlay) {
      overlay.addEventListener('click', stopHold);
    }

    var finishBtn = document.getElementById('finishSessionBtn');
    if (finishBtn) {
      finishBtn.addEventListener('click', finishSession);
    }

    var tabTrainer = document.getElementById('tabTrainer');
    var tabLog = document.getElementById('tabLog');
    if (tabTrainer) tabTrainer.addEventListener('click', function() { switchScreen('trainer'); });
    if (tabLog) tabLog.addEventListener('click', function() { switchScreen('log'); });

    var exportBtn = document.getElementById('exportBackupBtn');
    var importBtn = document.getElementById('importBackupBtn');
    var importInput = document.getElementById('importFileInput');
    if (exportBtn) exportBtn.addEventListener('click', exportBackup);
    if (importBtn && importInput) {
      importBtn.addEventListener('click', function() { importInput.click(); });
      importInput.addEventListener('change', handleImport);
    }

    document.addEventListener('click', function(e) {
      var startBtn = e.target.closest('[data-start-idx]');
      if (startBtn) {
        startHold(parseInt(startBtn.getAttribute('data-start-idx'), 10));
        return;
      }

      var noteBtn = e.target.closest('[data-note-toggle]');
      if (noteBtn) {
        var nIdx = parseInt(noteBtn.getAttribute('data-note-toggle'), 10);
        sessionState[nIdx].noteOpen = !sessionState[nIdx].noteOpen;
        renderTrainer();
        return;
      }

      if (e.target.id === 'skipRestBtn' || e.target.closest('#skipRestBtn')) {
        stopRestTimer(true);
        return;
      }

      var delBtn = e.target.closest('[data-del-session]');
      if (delBtn) {
        var delId = delBtn.getAttribute('data-del-session');
        sessions = sessions.filter(function(s) { return s.id !== delId; });
        safeWriteStorage('apnea_sessions', sessions);
        renderLogScreen();
      }
    });

    document.addEventListener('change', function(e) {
      var restSel = e.target.closest('[data-rest-idx]');
      if (restSel) {
        var rIdx = parseInt(restSel.getAttribute('data-rest-idx'), 10);
        var val = parseInt(restSel.value, 10);
        sessionState[rIdx].restSec = val;
        customRests[sessionState[rIdx].key] = val;
        safeWriteStorage('apnea_custom_rests', customRests);
      }
    });

    document.addEventListener('input', function(e) {
      var noteArea = e.target.closest('[data-note-idx]');
      if (noteArea) {
        var idx = parseInt(noteArea.getAttribute('data-note-idx'), 10);
        var text = noteArea.value;
        sessionState[idx].note = text;
        customNotes[sessionState[idx].key] = text;
        safeWriteStorage('apnea_custom_notes', customNotes);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
