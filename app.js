(function() {
  var DEFAULT_ROUNDS = [
    {
      id: 'baseline_max',
      badge: 'Baseline',
      isCo2: false,
      name: 'Baseline Max Breath Hold',
      defaultRest: 45,
      defaultNote: 'Take 2 minutes of deep, relaxed breathing before starting the timer.'
    },
    {
      id: 'co2_1',
      badge: 'CO₂ Round 1',
      isCo2: true,
      name: 'CO₂ Hold #1',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2_2',
      badge: 'CO₂ Round 2',
      isCo2: true,
      name: 'CO₂ Hold #2',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2_3',
      badge: 'CO₂ Round 3',
      isCo2: true,
      name: 'CO₂ Hold #3',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'co2_4',
      badge: 'CO₂ Round 4',
      isCo2: true,
      name: 'CO₂ Hold #4',
      defaultRest: 120,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      id: 'final_max',
      badge: 'Peak Hold',
      isCo2: false,
      name: 'Final Max Breath Hold',
      defaultRest: 0,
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

  function safeLoad(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function safeSave(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {}
  }

  var sessions = safeLoad('apnea_sessions', []);
  var personalBests = safeLoad('apnea_pbs', {});
  var customNotes = safeLoad('apnea_custom_notes', {});
  var customRests = safeLoad('apnea_custom_rests', {});

  var currentSession = [];
  var activeHoldIdx = null;
  var holdStartTime = 0;
  var holdInterval = null;
  var wakeLock = null;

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

  function formatSec(totalSec) {
    if (totalSec === null || totalSec === undefined || isNaN(totalSec)) return '--:--';
    var s = Math.max(0, Math.floor(totalSec));
    var mins = Math.floor(s / 60);
    var secs = s % 60;
    return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0');
  }

  function initSessionState() {
    currentSession = DEFAULT_ROUNDS.map(function(r) {
      var savedNote = Object.prototype.hasOwnProperty.call(customNotes, r.id)
        ? customNotes[r.id]
        : r.defaultNote;
      var savedRest = Object.prototype.hasOwnProperty.call(customRests, r.id)
        ? customRests[r.id]
        : r.defaultRest;

      return {
        id: r.id,
        badge: r.badge,
        isCo2: r.isCo2,
        name: r.name,
        restSec: savedRest,
        note: savedNote,
        noteOpen: false,
        seconds: null,
        isPR: false
      };
    });
  }

  // ==================== AUDIO & WAKE LOCK ====================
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

  function playRestDoneSound() {
    try {
      unlockAudio();
      if (!audioCtx) return;
      var now = audioCtx.currentTime;
      [880, 1318.5].forEach(function(freq, i) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var t = now + i * 0.14;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.32, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.65);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(t);
        osc.stop(t + 0.65);
      });
    } catch (e) {}
  }

  function playPRFanfare() {
    try {
      unlockAudio();
      if (!audioCtx) return;
      var now = audioCtx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach(function(freq, i) {
        var osc = audioCtx.createOscillator();
        var gain = audioCtx.createGain();
        var t = now + i * 0.08;
        var dur = i === 3 ? 0.55 : 0.22;
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.28, t);
        gain.gain.exponentialRampToValueAtTime(0.001, t + dur);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(t);
        osc.stop(t + dur);
      });
    } catch (e) {}
  }

  function requestWakeLock() {
    try {
      if ('wakeLock' in navigator) {
        navigator.wakeLock.request('screen').then(function(lock) {
          wakeLock = lock;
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

  // ==================== HOLD OVERLAY TIMER ====================
  function startHold(idx) {
    unlockAudio();
    stopRestTimer(false);
    activeHoldIdx = idx;
    holdStartTime = Date.now();

    var round = currentSession[idx];
    document.getElementById('overlayRoundName').textContent = round.name;
    document.getElementById('overlayTimer').textContent = '00:00';
    document.getElementById('holdOverlay').classList.add('active');

    requestWakeLock();
    clearInterval(holdInterval);
    holdInterval = setInterval(function() {
      var elapsed = Math.floor((Date.now() - holdStartTime) / 1000);
      document.getElementById('overlayTimer').textContent = formatSec(elapsed);
    }, 200);
  }

  function stopHold() {
    if (activeHoldIdx === null) return;
    clearInterval(holdInterval);
    holdInterval = null;
    releaseWakeLock();

    var elapsed = Math.max(1, Math.floor((Date.now() - holdStartTime) / 1000));
    var idx = activeHoldIdx;
    activeHoldIdx = null;

    document.getElementById('holdOverlay').classList.remove('active');

    var round = currentSession[idx];
    round.seconds = elapsed;

    var prevPB = personalBests[round.id] || 0;
    if (elapsed > prevPB) {
      round.isPR = true;
      playPRFanfare();
    } else {
      round.isPR = false;
    }

    if (idx < currentSession.length - 1 && round.restSec > 0) {
      startRestTimer(idx, round.restSec);
    } else {
      renderTrainer();
    }
  }

  // ==================== INLINE RECOVERY TIMER ====================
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
        playRestDoneSound();
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        renderTrainer();
      } else {
        var timerEl = document.getElementById('inlineRestCountdown');
        if (timerEl) {
          timerEl.textContent = formatSec(restSecondsLeft);
        }
      }
    }, 1000);
  }

  function stopRestTimer(shouldRender) {
    clearInterval(restInterval);
    restInterval = null;
    restAfterIdx = null;
    if (shouldRender !== false) {
      renderTrainer();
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

  // ==================== RENDER TRAINER ====================
  function renderTrainer() {
    var container = document.getElementById('roundsContainer');
    if (!container) return;

    var html = currentSession.map(function(round, idx) {
      var isDone = round.seconds !== null;
      var cardClass = 'round-card' + (isDone ? ' completed' : '');
      var badgeClass = 'round-badge' + (round.isCo2 ? ' co2' : '');
      var trophy = round.isPR ? '<span>🏆</span>' : '';
      var timeDisplay = isDone
        ? '<div class="recorded-time">' + formatSec(round.seconds) + '</div>'
        : '<div class="recorded-time pending">--:--</div>';

      var pbVal = personalBests[round.id];
      var pbText = pbVal ? ('Personal Best: ' + formatSec(pbVal)) : 'No record yet';

      var btnLabel = isDone ? 'Redo Hold' : 'Start Hold';
      var btnClass = 'btn-primary' + (isDone ? ' done-state' : '');

      var hasNote = Boolean(round.note && round.note.trim().length > 0);
      var noteBtnClass = 'btn-sec' + (hasNote ? ' has-note' : '');

      var restSelectHtml = '';
      if (idx < currentSession.length - 1) {
        var opts = REST_CHOICES.map(function(opt) {
          var sel = opt.sec === round.restSec ? ' selected' : '';
          return '<option value="' + opt.sec + '"' + sel + '>Rest: ' + opt.label + '</option>';
        }).join('');
        restSelectHtml = '<select class="rest-select" data-action="change-rest" data-idx="' + idx + '">' + opts + '</select>';
      }

      var noteBoxHtml = round.noteOpen
        ? '<div class="note-box">' +
            '<textarea class="note-textarea" rows="2" data-action="edit-note" data-idx="' + idx + '">' + escapeHtml(round.note) + '</textarea>' +
          '</div>'
        : '';

      var inlineRestHtml = '';
      if (restAfterIdx === idx && restSecondsLeft > 0) {
        var nextRound = currentSession[idx + 1];
        var nextName = nextRound ? nextRound.name : 'Next Round';
        inlineRestHtml =
          '<div id="inlineRestCard" class="inline-rest-card">' +
            '<div>' +
              '<div class="inline-rest-label">Recovery Interval</div>' +
              '<div class="inline-rest-next">Next: ' + escapeHtml(nextName) + '</div>' +
            '</div>' +
            '<div class="inline-rest-right">' +
              '<div id="inlineRestCountdown" class="inline-rest-timer">' + formatSec(restSecondsLeft) + '</div>' +
              '<button type="button" class="btn-skip-rest" data-action="skip-rest">Skip</button>' +
            '</div>' +
          '</div>';
      }

      return '<div class="' + cardClass + '">' +
        '<div class="round-top">' +
          '<div class="round-title-wrap">' +
            '<span class="' + badgeClass + '">' + escapeHtml(round.badge) + '</span>' +
            '<h3 class="round-title">' + trophy + escapeHtml(round.name) + '</h3>' +
            '<div class="pb-sub">' + pbText + '</div>' +
          '</div>' +
          timeDisplay +
        '</div>' +
        '<div class="round-controls">' +
          '<button type="button" class="' + btnClass + '" data-action="start-hold" data-idx="' + idx + '">' + btnLabel + '</button>' +
          '<button type="button" class="' + noteBtnClass + '" data-action="toggle-note" data-idx="' + idx + '">Notes</button>' +
          restSelectHtml +
        '</div>' +
        noteBoxHtml +
      '</div>' + inlineRestHtml;
    }).join('');

    container.innerHTML = html;
  }

  // ==================== FINISH & LOG ====================
  function finishWorkout() {
    var recorded = currentSession.filter(function(r) { return r.seconds !== null; });
    if (recorded.length === 0) {
      alert('Record at least one breath-hold before logging the workout.');
      return;
    }

    stopRestTimer(false);

    var now = new Date();
    var dateStr = now.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    }) + ' • ' + now.toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit'
    });

    var entry = {
      id: Date.now().toString(),
      date: dateStr,
      rounds: currentSession.map(function(r) {
        if (r.seconds !== null && r.seconds > (personalBests[r.id] || 0)) {
          personalBests[r.id] = r.seconds;
        }
        return {
          id: r.id,
          name: r.name,
          seconds: r.seconds,
          isPR: r.isPR
        };
      })
    };

    sessions.unshift(entry);
    safeSave('apnea_sessions', sessions);
    safeSave('apnea_pbs', personalBests);

    initSessionState();
    renderTrainer();
    switchTab('log');
  }

  function renderLogScreen() {
    var pbGrid = document.getElementById('pbGrid');
    var historyContainer = document.getElementById('historyContainer');
    if (!pbGrid || !historyContainer) return;

    var oldestSession = sessions.length > 0 ? sessions[sessions.length - 1] : null;

    pbGrid.innerHTML = DEFAULT_ROUNDS.map(function(r) {
      var pb = personalBests[r.id];
      var deltaHtml = '';
      if (pb && oldestSession && Array.isArray(oldestSession.rounds)) {
        var firstMatch = oldestSession.rounds.find(function(item) { return item.id === r.id; });
        if (firstMatch && typeof firstMatch.seconds === 'number' && pb > firstMatch.seconds) {
          deltaHtml = '<div class="pb-card-delta">+' + (pb - firstMatch.seconds) + 's vs first</div>';
        }
      }

      return '<div class="pb-card">' +
        '<div class="pb-card-label">' + escapeHtml(r.name) + '</div>' +
        '<div class="pb-card-val">' + (pb ? formatSec(pb) : '--:--') + '</div>' +
        deltaHtml +
      '</div>';
    }).join('');

    if (sessions.length === 0) {
      historyContainer.innerHTML = '<div style="color:var(--muted); text-align:center; padding:28px 14px; background:var(--card); border:1px dashed var(--border); border-radius:12px;">No sessions logged yet.</div>';
      return;
    }

    historyContainer.innerHTML = sessions.map(function(sess) {
      var rowsHtml = (sess.rounds || []).map(function(r) {
        var trophy = r.isPR ? '🏆 ' : '';
        return '<div class="history-row">' +
          '<span class="history-row-name">' + escapeHtml(r.name) + '</span>' +
          '<span class="history-row-time">' + trophy + formatSec(r.seconds) + '</span>' +
        '</div>';
      }).join('');

      return '<div class="history-card">' +
        '<div class="history-header">' +
          '<span class="history-date">' + escapeHtml(sess.date) + '</span>' +
          '<button type="button" class="btn-sec" style="padding:4px 9px; font-size:0.75rem;" data-action="delete-session" data-id="' + escapeHtml(sess.id) + '">✕</button>' +
        '</div>' +
        '<div class="history-rows">' + rowsHtml + '</div>' +
      '</div>';
    }).join('');
  }

  // ==================== BACKUP EXPORT / IMPORT ====================
  function exportBackup() {
    var payload = {
      app: 'ApneaDryTrainer',
      version: 3,
      exportedAt: new Date().toISOString(),
      sessions: sessions,
      personalBests: personalBests,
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

  function handleImportFile(e) {
    var file = e.target.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function(ev) {
      try {
        var data = JSON.parse(ev.target.result);
        if (!data || typeof data !== 'object') {
          alert('Invalid backup file format.');
          return;
        }

        // Support both v3 (sessions/rounds) and v2 (logs/holds)
        if (Array.isArray(data.sessions)) {
          sessions = data.sessions;
          personalBests = data.personalBests || data.pbs || {};
          customNotes = data.customNotes || data.notes || {};
          customRests = data.customRests || {};
        } else if (Array.isArray(data.logs)) {
          sessions = data.logs.map(function(log) {
            return {
              id: log.id || Date.now().toString(),
              date: log.date || '',
              rounds: (log.holds || []).map(function(h) {
                return {
                  id: h.key || h.id,
                  name: h.name,
                  seconds: h.seconds,
                  isPR: Boolean(h.isPR)
                };
              })
            };
          });
          personalBests = data.pbs || data.personalBests || {};
          customNotes = data.notes || data.customNotes || {};
          customRests = data.customRests || {};
        } else {
          alert('Invalid backup file format.');
          return;
        }

        safeSave('apnea_sessions', sessions);
        safeSave('apnea_pbs', personalBests);
        safeSave('apnea_custom_notes', customNotes);
        safeSave('apnea_custom_rests', customRests);

        initSessionState();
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
  function switchTab(tab) {
    document.querySelectorAll('.screen').forEach(function(s) { s.classList.remove('active'); });
    document.getElementById('navTabTrainer').classList.toggle('active', tab === 'trainer');
    document.getElementById('navTabLog').classList.toggle('active', tab === 'log');

    if (tab === 'log') {
      renderLogScreen();
      document.getElementById('screen-log').classList.add('active');
    } else {
      renderTrainer();
      document.getElementById('screen-trainer').classList.add('active');
    }
    window.scrollTo(0, 0);
  }

  function bindEvents() {
    document.getElementById('navTabTrainer').addEventListener('click', function() {
      switchTab('trainer');
    });

    document.getElementById('navTabLog').addEventListener('click', function() {
      switchTab('log');
    });

    document.getElementById('holdOverlay').addEventListener('click', stopHold);

    document.getElementById('finishWorkoutBtn').addEventListener('click', finishWorkout);

    document.getElementById('resetSessionBtn').addEventListener('click', function() {
      if (confirm('Reset all recorded holds for this session?')) {
        stopRestTimer(false);
        initSessionState();
        renderTrainer();
      }
    });

    document.getElementById('exportBackupBtn').addEventListener('click', exportBackup);

    var importBtn = document.getElementById('importBackupBtn');
    var importInput = document.getElementById('importFileInput');
    importBtn.addEventListener('click', function() { importInput.click(); });
    importInput.addEventListener('change', handleImportFile);

    document.addEventListener('click', function(e) {
      var el = e.target.closest('[data-action]');
      if (!el) return;
      var action = el.getAttribute('data-action');
      var idx = parseInt(el.getAttribute('data-idx'), 10);

      if (action === 'start-hold') {
        startHold(idx);
      } else if (action === 'toggle-note') {
        currentSession[idx].noteOpen = !currentSession[idx].noteOpen;
        renderTrainer();
      } else if (action === 'skip-rest') {
        stopRestTimer(true);
      } else if (action === 'delete-session') {
        var id = el.getAttribute('data-id');
        if (confirm('Delete this logged session?')) {
          sessions = sessions.filter(function(s) { return s.id !== id; });
          safeSave('apnea_sessions', sessions);
          renderLogScreen();
        }
      }
    });

    document.addEventListener('input', function(e) {
      var el = e.target.closest('[data-action="edit-note"]');
      if (!el) return;
      var idx = parseInt(el.getAttribute('data-idx'), 10);
      var r = currentSession[idx];
      r.note = e.target.value;
      customNotes[r.id] = r.note;
      safeSave('apnea_custom_notes', customNotes);
    });

    document.addEventListener('change', function(e) {
      var el = e.target.closest('[data-action="change-rest"]');
      if (!el) return;
      var idx = parseInt(el.getAttribute('data-idx'), 10);
      var sec = parseInt(el.value, 10) || 45;
      var r = currentSession[idx];
      r.restSec = sec;
      customRests[r.id] = sec;
      safeSave('apnea_custom_rests', customRests);
    });
  }

  function init() {
    initSessionState();
    bindEvents();
    renderTrainer();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
