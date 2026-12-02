(function() {
  var DEFAULT_ROUNDS = [
    {
      key: 'baseline_max',
      name: 'Baseline Max Breath Hold',
      restSec: 45,
      defaultNote: 'Take 2 minutes of deep, relaxed breathing before starting the timer.'
    },
    {
      key: 'co2_1',
      name: 'CO₂ Hold #1',
      restSec: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'co2_2',
      name: 'CO₂ Hold #2',
      restSec: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'co2_3',
      name: 'CO₂ Hold #3',
      restSec: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'co2_4',
      name: 'CO₂ Hold #4',
      restSec: 120,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'final_max',
      name: 'Final Max Breath Hold',
      restSec: 0,
      defaultNote: 'After the interval timer ends, take 3 deep breaths, hold on the final inhale, and start the timer.'
    }
  ];

  var sessionLogs = JSON.parse(localStorage.getItem('apnea_session_logs') || '[]');
  var roundPBs = JSON.parse(localStorage.getItem('apnea_round_pbs') || '{}');
  var customNotes = JSON.parse(localStorage.getItem('apnea_custom_notes') || '{}');

  var currentRounds = [];
  var activeHoldIdx = null;
  var holdStartTime = null;
  var holdInterval = null;

  var recoverySecondsLeft = 0;
  var recoveryInterval = null;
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
    if (totalSec === null || totalSec === undefined || isNaN(totalSec)) return '--:--';
    var sec = Math.max(0, Math.round(totalSec));
    var m = String(Math.floor(sec / 60)).padStart(2, '0');
    var s = String(sec % 60).padStart(2, '0');
    return m + ':' + s;
  }

  function formatRestLabel(sec) {
    if (!sec || sec <= 0) return 'Final round (no rest after)';
    if (sec % 60 === 0) {
      var mins = sec / 60;
      return mins + ' min recovery after';
    }
    return sec + 's recovery after';
  }

  // ==================== WAKE LOCK & AUDIO ====================
  function requestWakeLock() {
    if ('wakeLock' in navigator && !wakeLock) {
      navigator.wakeLock.request('screen').then(function(lock) {
        wakeLock = lock;
        wakeLock.addEventListener('release', function() {
          wakeLock = null;
        });
      }).catch(function() {});
    }
  }

  function releaseWakeLock() {
    if (wakeLock) {
      wakeLock.release().catch(function() {});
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

  // ==================== RECOVERY TIMER ====================
  function startRecoveryTimer(seconds, nextRoundName) {
    if (!seconds || seconds <= 0) return;
    unlockAudio();
    clearInterval(recoveryInterval);
    recoverySecondsLeft = seconds;

    var banner = document.getElementById('recoveryBanner');
    var labelEl = document.getElementById('recoveryLabel');
    if (labelEl) {
      labelEl.textContent = nextRoundName
        ? ('Recovery before ' + nextRoundName)
        : 'Recovery Interval';
    }
    updateRecoveryDisplay();
    banner.classList.add('active');

    recoveryInterval = setInterval(function() {
      recoverySecondsLeft--;
      if (recoverySecondsLeft <= 0) {
        clearInterval(recoveryInterval);
        recoveryInterval = null;
        document.getElementById('recoveryCountdown').textContent = '00:00';
        playDingSound();
        if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
        setTimeout(function() {
          banner.classList.remove('active');
        }, 1500);
      } else {
        updateRecoveryDisplay();
      }
    }, 1000);
  }

  function stopRecoveryTimer() {
    clearInterval(recoveryInterval);
    recoveryInterval = null;
    var banner = document.getElementById('recoveryBanner');
    if (banner) banner.classList.remove('active');
  }

  function updateRecoveryDisplay() {
    var el = document.getElementById('recoveryCountdown');
    if (el) el.textContent = formatSeconds(recoverySecondsLeft);
  }

  // ==================== SESSION & HOLD TIMERS ====================
  function initFreshSession() {
    stopActiveHold(true);
    stopRecoveryTimer();
    currentRounds = DEFAULT_ROUNDS.map(function(r) {
      var savedNote = Object.prototype.hasOwnProperty.call(customNotes, r.key)
        ? customNotes[r.key]
        : r.defaultNote;
      return {
        key: r.key,
        name: r.name,
        restSec: r.restSec,
        note: savedNote,
        noteOpen: false,
        holdSec: null,
        isPR: false
      };
    });
    renderRounds();
  }

  function openHoldOverlay(roundName) {
    var overlay = document.getElementById('holdFocusOverlay');
    var nameEl = document.getElementById('overlayRoundName');
    var timerEl = document.getElementById('overlayTimerDisplay');
    if (nameEl) nameEl.textContent = roundName;
    if (timerEl) timerEl.textContent = '00:00';
    if (overlay) overlay.classList.add('active');
  }

  function closeHoldOverlay() {
    var overlay = document.getElementById('holdFocusOverlay');
    if (overlay) overlay.classList.remove('active');
  }

  function startHold(idx) {
    if (activeHoldIdx !== null) {
      stopActiveHold(false);
    }
    stopRecoveryTimer();
    unlockAudio();
    requestWakeLock();

    activeHoldIdx = idx;
    holdStartTime = Date.now();
    currentRounds[idx].holdSec = 0;
    currentRounds[idx].isPR = false;
    renderRounds();
    openHoldOverlay(currentRounds[idx].name);

    holdInterval = setInterval(function() {
      if (activeHoldIdx === null) return;
      var elapsed = Math.floor((Date.now() - holdStartTime) / 1000);
      currentRounds[activeHoldIdx].holdSec = elapsed;
      var formatted = formatSeconds(elapsed);

      var disp = document.getElementById('hold-disp-' + activeHoldIdx);
      if (disp) disp.textContent = formatted;

      var overlayTimer = document.getElementById('overlayTimerDisplay');
      if (overlayTimer) overlayTimer.textContent = formatted;
    }, 200);
  }

  function stopActiveHold(skipRecovery) {
    if (activeHoldIdx === null) return;
    clearInterval(holdInterval);
    holdInterval = null;
    releaseWakeLock();
    closeHoldOverlay();

    var idx = activeHoldIdx;
    var elapsed = Math.max(1, Math.round((Date.now() - holdStartTime) / 1000));
    activeHoldIdx = null;
    holdStartTime = null;

    var round = currentRounds[idx];
    round.holdSec = elapsed;

    var prevBest = roundPBs[round.key] || 0;
    if (elapsed > prevBest) {
      round.isPR = true;
      playPRSound();
    } else {
      round.isPR = false;
    }

    renderRounds();

    if (!skipRecovery && round.restSec > 0) {
      var nextRound = currentRounds[idx + 1];
      startRecoveryTimer(round.restSec, nextRound ? nextRound.name : null);
    }
  }

  function renderRounds() {
    var container = document.getElementById('roundsContainer');
    if (!container) return;

    container.innerHTML = currentRounds.map(function(r, idx) {
      var isHolding = activeHoldIdx === idx;
      var isCompleted = !isHolding && typeof r.holdSec === 'number' && r.holdSec > 0;

      var cardClass = 'round-card';
      if (isHolding) cardClass += ' holding';
      else if (isCompleted) cardClass += ' completed';

      var trophyHtml = r.isPR ? '<span class="pr-trophy" title="New Personal Record!">🏆</span>' : '';
      var prevBest = roundPBs[r.key] ? ('PB: ' + formatSeconds(roundPBs[r.key])) : 'No PB yet';

      var btnClass = isHolding ? 'red hold-btn' : (isCompleted ? 'sec hold-btn' : 'hold-btn');
      var btnText = isHolding ? 'Stop Hold' : (isCompleted ? 'Redo Hold' : 'Start Hold');

      var dispText = (isHolding || isCompleted) ? formatSeconds(r.holdSec) : '00:00';
      var dispClass = (isHolding || isCompleted) ? 'hold-display' : 'hold-display muted';

      var noteBoxHtml = r.noteOpen
        ? '<div class="note-box">' +
            '<textarea rows="2" class="note-textarea" data-note-idx="' + idx + '">' + escapeHtml(r.note) + '</textarea>' +
          '</div>'
        : '';

      return '<div class="' + cardClass + '">' +
        '<div class="round-top">' +
          '<div class="round-title-group">' +
            '<div class="round-name">' + escapeHtml(r.name) + ' ' + trophyHtml + '</div>' +
            '<div class="round-meta">' + formatRestLabel(r.restSec) + ' • ' + prevBest + '</div>' +
          '</div>' +
          '<div class="round-actions-top">' +
            '<button type="button" class="sec sm" data-action="toggle-note" data-idx="' + idx + '">Notes</button>' +
          '</div>' +
        '</div>' +
        noteBoxHtml +
        '<div class="round-controls">' +
          '<div class="' + dispClass + '" id="hold-disp-' + idx + '">' + dispText + '</div>' +
          '<button type="button" class="' + btnClass + '" data-action="toggle-hold" data-idx="' + idx + '">' + btnText + '</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }

  // ==================== FINISH & SAVE SESSION ====================
  function saveCurrentSession() {
    if (activeHoldIdx !== null) {
      stopActiveHold(true);
    }
    stopRecoveryTimer();

    var hasAnyHold = currentRounds.some(function(r) {
      return typeof r.holdSec === 'number' && r.holdSec > 0;
    });

    if (!hasAnyHold) {
      alert('Record at least one breath-hold before finishing the workout.');
      return;
    }

    var now = new Date();
    var dateStr = now.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric'
    });

    var resultsMap = {};
    currentRounds.forEach(function(r) {
      if (typeof r.holdSec === 'number' && r.holdSec > 0) {
        resultsMap[r.key] = r.holdSec;
        if (!roundPBs[r.key] || r.holdSec > roundPBs[r.key]) {
          roundPBs[r.key] = r.holdSec;
        }
      } else {
        resultsMap[r.key] = null;
      }
    });

    var entry = {
      id: Date.now().toString(),
      date: dateStr,
      results: resultsMap
    };

    sessionLogs.unshift(entry);
    localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));
    localStorage.setItem('apnea_round_pbs', JSON.stringify(roundPBs));

    initFreshSession();
    switchScreen('screen-log');
  }

  // ==================== LOG SCREEN RENDERING ====================
  function renderLogScreen() {
    sessionLogs = JSON.parse(localStorage.getItem('apnea_session_logs') || '[]');
    roundPBs = JSON.parse(localStorage.getItem('apnea_round_pbs') || '{}');

    // Summary PB cards
    var basePbEl = document.getElementById('statBaselinePb');
    var baseDeltaEl = document.getElementById('statBaselineDelta');
    var finalPbEl = document.getElementById('statFinalPb');
    var finalDeltaEl = document.getElementById('statFinalDelta');

    if (basePbEl) {
      basePbEl.textContent = roundPBs.baseline_max ? formatSeconds(roundPBs.baseline_max) : '--:--';
    }
    if (finalPbEl) {
      finalPbEl.textContent = roundPBs.final_max ? formatSeconds(roundPBs.final_max) : '--:--';
    }

    if (baseDeltaEl) {
      var baseHistory = sessionLogs
        .map(function(s) { return s.results && s.results.baseline_max; })
        .filter(function(v) { return typeof v === 'number' && v > 0; });
      if (baseHistory.length >= 2) {
        var diff = baseHistory[0] - baseHistory[baseHistory.length - 1];
        baseDeltaEl.textContent = (diff >= 0 ? '+' : '-') + formatSeconds(Math.abs(diff)) + ' vs first';
      } else if (baseHistory.length === 1) {
        baseDeltaEl.textContent = 'Baseline set';
      } else {
        baseDeltaEl.textContent = 'No sessions yet';
      }
    }

    if (finalDeltaEl) {
      var finalHistory = sessionLogs
        .map(function(s) { return s.results && s.results.final_max; })
        .filter(function(v) { return typeof v === 'number' && v > 0; });
      if (finalHistory.length >= 2) {
        var fDiff = finalHistory[0] - finalHistory[finalHistory.length - 1];
        finalDeltaEl.textContent = (fDiff >= 0 ? '+' : '-') + formatSeconds(Math.abs(fDiff)) + ' vs first';
      } else if (finalHistory.length === 1) {
        finalDeltaEl.textContent = 'Baseline set';
      } else {
        finalDeltaEl.textContent = 'No sessions yet';
      }
    }

    // All-time PBs list
    var allPbsEl = document.getElementById('allPbsContainer');
    if (allPbsEl) {
      allPbsEl.innerHTML = DEFAULT_ROUNDS.map(function(r) {
        var val = roundPBs[r.key] ? formatSeconds(roundPBs[r.key]) : '--:--';
        return '<div class="pb-row">' +
          '<span>' + escapeHtml(r.name) + '</span>' +
          '<strong style="font-variant-numeric:tabular-nums;">' + val + '</strong>' +
        '</div>';
      }).join('');
    }

    // Session History
    var histEl = document.getElementById('sessionHistoryContainer');
    if (!histEl) return;

    if (sessionLogs.length === 0) {
      histEl.innerHTML = '<div style="text-align:center; color:var(--muted); padding:28px 16px; background:var(--card); border-radius:12px; border:1px dashed var(--border);">No sessions logged yet.<br/>Complete a session on the Training tab and tap <strong>Finish Workout</strong>.</div>';
      return;
    }

    histEl.innerHTML = sessionLogs.map(function(session) {
      var res = session.results || {};
      var itemsHtml = DEFAULT_ROUNDS.map(function(r) {
        var shortLabel = r.name
          .replace('Baseline Max Breath Hold', 'Baseline Max')
          .replace('Final Max Breath Hold', 'Final Max');
        return '<div class="log-item">' +
          '<span>' + escapeHtml(shortLabel) + '</span>' +
          '<span>' + formatSeconds(res[r.key]) + '</span>' +
        '</div>';
      }).join('');

      return '<div class="log-card">' +
        '<div class="log-card-header">' +
          '<span>' + escapeHtml(session.date) + '</span>' +
          '<button type="button" class="sec sm" data-action="delete-log" data-id="' + session.id + '">✕</button>' +
        '</div>' +
        '<div class="log-times-grid">' + itemsHtml + '</div>' +
      '</div>';
    }).join('');
  }

  function recomputePBsFromLogs() {
    var rebuilt = {};
    sessionLogs.forEach(function(session) {
      var res = session.results || {};
      Object.keys(res).forEach(function(k) {
        var val = res[k];
        if (typeof val === 'number' && val > 0) {
          if (!rebuilt[k] || val > rebuilt[k]) {
            rebuilt[k] = val;
          }
        }
      });
    });
    roundPBs = rebuilt;
    localStorage.setItem('apnea_round_pbs', JSON.stringify(roundPBs));
  }

  // ==================== BACKUP & RESTORE ====================
  function exportBackup() {
    var payload = {
      app: 'ApneaDryTrainer',
      version: 2,
      exportedAt: new Date().toISOString(),
      sessionLogs: sessionLogs,
      roundPBs: roundPBs,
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
        localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));
        if (data.roundPBs && typeof data.roundPBs === 'object') {
          roundPBs = data.roundPBs;
        } else {
          recomputePBsFromLogs();
        }
        localStorage.setItem('apnea_round_pbs', JSON.stringify(roundPBs));

        if (data.customNotes && typeof data.customNotes === 'object') {
          customNotes = data.customNotes;
          localStorage.setItem('apnea_custom_notes', JSON.stringify(customNotes));
        }

        initFreshSession();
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

  function initApp() {
    document.getElementById('navTabTrain').addEventListener('click', function() {
      switchScreen('screen-train');
    });

    document.getElementById('navTabLog').addEventListener('click', function() {
      switchScreen('screen-log');
    });

    document.getElementById('skipRecoveryBtn').addEventListener('click', stopRecoveryTimer);

    document.getElementById('holdFocusOverlay').addEventListener('click', function() {
      if (activeHoldIdx !== null) {
        stopActiveHold(false);
      }
    });

    document.getElementById('resetSessionBtn').addEventListener('click', function() {
      if (confirm('Reset all timers in the current session?')) {
        initFreshSession();
      }
    });

    document.getElementById('finishSessionBtn').addEventListener('click', function() {
      document.getElementById('finishModal').classList.add('active');
    });

    document.getElementById('cancelFinishBtn').addEventListener('click', function() {
      document.getElementById('finishModal').classList.remove('active');
    });

    document.getElementById('confirmFinishBtn').addEventListener('click', function() {
      document.getElementById('finishModal').classList.remove('active');
      saveCurrentSession();
    });

    document.getElementById('exportBackupBtn').addEventListener('click', exportBackup);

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

      if (action === 'toggle-hold') {
        var idx = parseInt(btn.getAttribute('data-idx'), 10);
        if (activeHoldIdx === idx) {
          stopActiveHold(false);
        } else {
          startHold(idx);
        }
      } else if (action === 'toggle-note') {
        var noteIdx = parseInt(btn.getAttribute('data-idx'), 10);
        currentRounds[noteIdx].noteOpen = !currentRounds[noteIdx].noteOpen;
        renderRounds();
      } else if (action === 'delete-log') {
        var id = btn.getAttribute('data-id');
        sessionLogs = sessionLogs.filter(function(s) { return s.id !== id; });
        localStorage.setItem('apnea_session_logs', JSON.stringify(sessionLogs));
        recomputePBsFromLogs();
        renderLogScreen();
      }
    });

    document.addEventListener('input', function(e) {
      var noteIdxAttr = e.target.getAttribute('data-note-idx');
      if (noteIdxAttr !== null) {
        var idx = parseInt(noteIdxAttr, 10);
        var val = e.target.value;
        currentRounds[idx].note = val;
        customNotes[currentRounds[idx].key] = val;
        localStorage.setItem('apnea_custom_notes', JSON.stringify(customNotes));
      }
    });

    initFreshSession();
    renderLogScreen();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
  } else {
    initApp();
  }
})();
