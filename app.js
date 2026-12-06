(function() {
  var DEFAULT_ROUNDS = [
    {
      key: 'baseline_max',
      shortLabel: 'Baseline',
      badge: 'Max Hold',
      type: 'max',
      name: 'Baseline Max Breath Hold',
      defaultRest: 45,
      defaultNote: 'Take 2 minutes of deep, relaxed breathing before starting the timer.'
    },
    {
      key: 'co2_1',
      shortLabel: 'CO2 1',
      badge: 'CO₂ Round 1',
      type: 'co2',
      name: 'CO2 Hold #1',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'co2_2',
      shortLabel: 'CO2 2',
      badge: 'CO₂ Round 2',
      type: 'co2',
      name: 'CO2 Hold #2',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'co2_3',
      shortLabel: 'CO2 3',
      badge: 'CO₂ Round 3',
      type: 'co2',
      name: 'CO2 Hold #3',
      defaultRest: 45,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'co2_4',
      shortLabel: 'CO2 4',
      badge: 'CO₂ Round 4',
      type: 'co2',
      name: 'CO2 Hold #4',
      defaultRest: 120,
      defaultNote: 'Exhale completely before starting the timer.'
    },
    {
      key: 'final_max',
      shortLabel: 'Final Max',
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

  var DRAFT_STORAGE_KEY = 'apnea_in_progress';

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

  function safeRemoveStorage(key) {
    try {
      localStorage.removeItem(key);
    } catch (e) {}
  }

  var sessions = safeReadStorage('apnea_sessions', []);
  var personalBests = safeReadStorage('apnea_pbs', {});
  var customNotes = safeReadStorage('apnea_custom_notes', {});
  var customRests = safeReadStorage('apnea_custom_rests', {});
  var voiceEnabled = safeReadStorage('apnea_voice_enabled', false);
  var selectedVoiceURI = safeReadStorage('apnea_selected_voice', '');

  var savedDraft = safeReadStorage(DRAFT_STORAGE_KEY, null);
  var restoredFromDraft = false;

  var sessionState = DEFAULT_ROUNDS.map(function(r) {
    var draftRound = null;
    if (savedDraft && Array.isArray(savedDraft.rounds)) {
      for (var i = 0; i < savedDraft.rounds.length; i++) {
        if (savedDraft.rounds[i] && savedDraft.rounds[i].key === r.key) {
          draftRound = savedDraft.rounds[i];
          break;
        }
      }
    }
    var secVal = (draftRound && typeof draftRound.seconds === 'number') ? draftRound.seconds : null;
    if (secVal !== null) restoredFromDraft = true;

    return {
      key: r.key,
      shortLabel: r.shortLabel,
      badge: r.badge,
      type: r.type,
      name: r.name,
      seconds: secVal,
      isPR: Boolean(draftRound && draftRound.isPR),
      noteOpen: false,
      restSec: typeof customRests[r.key] === 'number' ? customRests[r.key] : r.defaultRest,
      note: typeof customNotes[r.key] === 'string' ? customNotes[r.key] : r.defaultNote
    };
  });

  var selectedIdx = 0;
  if (savedDraft && typeof savedDraft.selectedIdx === 'number' && savedDraft.selectedIdx >= 0 && savedDraft.selectedIdx < sessionState.length) {
    selectedIdx = savedDraft.selectedIdx;
  }

  function persistDraft() {
    var hasRecorded = sessionState.some(function(r) { return r.seconds !== null; });
    if (!hasRecorded) {
      safeRemoveStorage(DRAFT_STORAGE_KEY);
      return;
    }
    safeWriteStorage(DRAFT_STORAGE_KEY, {
      selectedIdx: selectedIdx,
      updatedAt: Date.now(),
      rounds: sessionState.map(function(r) {
        return {
          key: r.key,
          seconds: r.seconds,
          isPR: r.isPR
        };
      })
    });
  }

  function clearDraft() {
    restoredFromDraft = false;
    safeRemoveStorage(DRAFT_STORAGE_KEY);
  }

  // Active Hold Timer State
  var activeHoldIdx = null;
  var holdStartTime = 0;
  var holdElapsedSec = 0;
  var lastAnnouncedSec = 0;
  var holdInterval = null;
  var wakeLock = null;

  // Inline Rest Timer State
  var restAfterIdx = null;
  var restSecondsLeft = 0;
  var restInterval = null;
  var audioCtx = null;

  // Cached Speech Voices
  var availableVoices = [];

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

  function formatRestShort(sec) {
    if (!sec || sec <= 0) return 'No Rest';
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    if (m === 0) return s + 's Rest';
    return m + ':' + String(s).padStart(2, '0') + ' Rest';
  }

  function extractShortDate(dateStr) {
    if (!dateStr) return '';
    var parts = String(dateStr).split('•');
    var dateOnly = parts[0].trim();
    var tokens = dateOnly.split(/\s+/);
    if (tokens.length >= 2) {
      return tokens[0] + ' ' + tokens[1];
    }
    return dateOnly;
  }

  // ==================== RESILIENT DOM SELF-INJECTION ====================
  function ensureDomContainers() {
    if (!document.getElementById('voiceModal')) {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div id="voiceModal" class="voice-modal" role="dialog" aria-modal="true" aria-labelledby="voiceModalTitle" hidden>' +
          '<div class="voice-modal-card">' +
            '<div class="voice-modal-header">' +
              '<div>' +
                '<h3 id="voiceModalTitle">Select Voice</h3>' +
                '<p class="voice-modal-sub">Tap a voice to preview &amp; select</p>' +
              '</div>' +
              '<button type="button" class="icon-btn" id="closeVoiceModalBtn" aria-label="Close">&times;</button>' +
            '</div>' +
            '<div class="voice-list" id="voiceListContainer"></div>' +
          '</div>' +
        '</div>'
      );
    }

    if (!document.getElementById('progressionModal')) {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div id="progressionModal" class="voice-modal" role="dialog" aria-modal="true" aria-labelledby="progModalTitle" hidden>' +
          '<div class="voice-modal-card prog-modal-card">' +
            '<div class="voice-modal-header">' +
              '<div>' +
                '<div class="prog-modal-kicker" id="progModalBadge">Max Hold</div>' +
                '<h3 id="progModalTitle">Baseline Max Breath Hold</h3>' +
              '</div>' +
              '<button type="button" class="icon-btn" id="closeProgModalBtn" aria-label="Close">&times;</button>' +
            '</div>' +
            '<div class="prog-stats-row" id="progStatsRow"></div>' +
            '<div class="prog-chart-wrap" id="progChartWrap"></div>' +
            '<div class="prog-recent-section" id="progRecentSection"></div>' +
          '</div>' +
        '</div>'
      );
    }

    if (!document.getElementById('holdOverlay')) {
      document.body.insertAdjacentHTML(
        'beforeend',
        '<div id="holdOverlay" class="hold-overlay" role="dialog" aria-modal="true">' +
          '<div class="overlay-ripple"></div>' +
          '<div class="overlay-content">' +
            '<div class="overlay-badge" id="overlayBadge">Max Hold</div>' +
            '<h2 class="overlay-title" id="overlayRoundName">Baseline Max Breath Hold</h2>' +
            '<div class="overlay-ring-wrap">' +
              '<svg class="progress-ring" viewBox="0 0 220 220">' +
                '<circle class="ring-bg" cx="110" cy="110" r="98"></circle>' +
                '<circle class="ring-pulse" cx="110" cy="110" r="98"></circle>' +
              '</svg>' +
              '<div class="overlay-timer" id="overlayTimer">00:00</div>' +
            '</div>' +
            '<p class="overlay-hint">Tap anywhere on screen to stop</p>' +
          '</div>' +
        '</div>'
      );
    }
  }

  // ==================== SPLASH SCREEN ====================
  function dismissSplash() {
    var splash = document.getElementById('launchSplash');
    if (!splash) return;
    setTimeout(function() {
      splash.classList.add('fade-out');
      setTimeout(function() {
        splash.remove();
      }, 500);
    }, 1100);
  }

  // ==================== TEXT-TO-SPEECH (VOICE CUES & PICKER) ====================
  function loadVoices() {
    if (!('speechSynthesis' in window)) return;
    try {
      var list = window.speechSynthesis.getVoices() || [];
      if (list.length > 0) {
        availableVoices = list;
        var modal = document.getElementById('voiceModal');
        if (modal && !modal.hidden) {
          renderVoiceModalList();
        }
      }
    } catch (e) {}
  }

  if ('speechSynthesis' in window) {
    loadVoices();
    if (typeof window.speechSynthesis.onvoiceschanged !== 'undefined') {
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
  }

  function getChosenVoice() {
    if (!availableVoices.length) loadVoices();
    if (!availableVoices.length) return null;

    if (selectedVoiceURI) {
      for (var i = 0; i < availableVoices.length; i++) {
        if (availableVoices[i].voiceURI === selectedVoiceURI) {
          return availableVoices[i];
        }
      }
    }

    var enUS = null;
    var enAny = null;
    for (var j = 0; j < availableVoices.length; j++) {
      var v = availableVoices[j];
      var lang = (v.lang || '').toLowerCase();
      if (lang.indexOf('en-us') === 0 || lang.indexOf('en_us') === 0) {
        if (!enUS || v.default) enUS = v;
      } else if (lang.indexOf('en') === 0) {
        if (!enAny || v.default) enAny = v;
      }
    }
    return enUS || enAny || availableVoices[0];
  }

  function primeSpeech() {
    if (!voiceEnabled || !('speechSynthesis' in window)) return;
    try {
      var silent = new SpeechSynthesisUtterance(' ');
      silent.lang = 'en-US';
      silent.volume = 0;
      silent.rate = 1;
      var voice = getChosenVoice();
      if (voice) {
        silent.voice = voice;
        if (voice.lang) silent.lang = voice.lang;
      }
      window.speechSynthesis.speak(silent);
    } catch (e) {}
  }

  function formatSpokenTime(totalSec) {
    var mins = Math.floor(totalSec / 60);
    var secs = totalSec % 60;
    var parts = [];
    if (mins > 0) {
      parts.push(mins + (mins === 1 ? ' minute' : ' minutes'));
    }
    if (secs > 0) {
      parts.push(secs + (secs === 1 ? ' second' : ' seconds'));
    }
    return parts.join(' ');
  }

  function speakText(text, forceSpeak, overrideVoiceURI) {
    if ((!voiceEnabled && !forceSpeak) || !('speechSynthesis' in window)) return;
    try {
      if (window.speechSynthesis.paused) {
        window.speechSynthesis.resume();
      }
      var utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'en-US';
      utterance.rate = 0.95;
      utterance.pitch = 1.0;
      utterance.volume = 1.0;

      var voice = null;
      if (overrideVoiceURI) {
        for (var i = 0; i < availableVoices.length; i++) {
          if (availableVoices[i].voiceURI === overrideVoiceURI) {
            voice = availableVoices[i];
            break;
          }
        }
      }
      if (!voice) {
        voice = getChosenVoice();
      }
      if (voice) {
        utterance.voice = voice;
        if (voice.lang) utterance.lang = voice.lang;
      }
      window.speechSynthesis.speak(utterance);
    } catch (e) {}
  }

  function stopSpeech() {
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch (e) {}
    }
  }

  function updateVoiceToggleUI() {
    var btn = document.getElementById('voiceToggleBtn');
    var label = document.getElementById('voiceToggleLabel');
    if (!btn || !label) return;
    btn.classList.toggle('active', Boolean(voiceEnabled));
    btn.setAttribute('aria-pressed', voiceEnabled ? 'true' : 'false');
    label.textContent = voiceEnabled ? 'Voice On' : 'Voice Off';
  }

  function toggleVoiceCues() {
    if (!('speechSynthesis' in window)) {
      alert('Text-to-speech is not supported on this browser.');
      return;
    }
    voiceEnabled = !voiceEnabled;
    safeWriteStorage('apnea_voice_enabled', voiceEnabled);
    updateVoiceToggleUI();

    if (voiceEnabled) {
      loadVoices();
      speakText('Voice cues on');
    } else {
      stopSpeech();
    }
  }

  function openVoiceModal() {
    if (!('speechSynthesis' in window)) {
      alert('Text-to-speech is not supported on this browser.');
      return;
    }
    ensureDomContainers();
    loadVoices();
    var modal = document.getElementById('voiceModal');
    if (modal) {
      modal.hidden = false;
      modal.style.display = 'flex';
      renderVoiceModalList();
    }
  }

  function closeVoiceModal() {
    var modal = document.getElementById('voiceModal');
    if (modal) {
      modal.hidden = true;
      modal.style.display = 'none';
    }
  }

  function renderVoiceModalList() {
    var listEl = document.getElementById('voiceListContainer');
    if (!listEl) return;

    if (!availableVoices.length) {
      listEl.innerHTML = '<div class="voice-empty">Loading system voices... If none appear, make sure Text-to-Speech is enabled in your device settings.</div>';
      return;
    }

    var sorted = availableVoices.slice().sort(function(a, b) {
      var aEn = (a.lang || '').toLowerCase().indexOf('en') === 0 ? 0 : 1;
      var bEn = (b.lang || '').toLowerCase().indexOf('en') === 0 ? 0 : 1;
      if (aEn !== bEn) return aEn - bEn;
      return (a.name || '').localeCompare(b.name || '');
    });

    var autoSelected = selectedVoiceURI === '';
    var html =
      '<div class="voice-item' + (autoSelected ? ' selected' : '') + '" data-voice-uri="">' +
        '<div class="voice-item-info">' +
          '<div class="voice-item-name">System Default (Auto English)</div>' +
          '<div class="voice-item-lang">Recommended</div>' +
        '</div>' +
        '<button type="button" class="btn-test-voice" data-test-voice-uri="">Test</button>' +
      '</div>';

    html += sorted.map(function(v) {
      var isSel = v.voiceURI === selectedVoiceURI;
      return '<div class="voice-item' + (isSel ? ' selected' : '') + '" data-voice-uri="' + escapeHtml(v.voiceURI) + '">' +
        '<div class="voice-item-info">' +
          '<div class="voice-item-name">' + escapeHtml(v.name) + '</div>' +
          '<div class="voice-item-lang">' + escapeHtml(v.lang || '') + '</div>' +
        '</div>' +
        '<button type="button" class="btn-test-voice" data-test-voice-uri="' + escapeHtml(v.voiceURI) + '">Test</button>' +
      '</div>';
    }).join('');

    listEl.innerHTML = html;
  }

  // ==================== PROGRESSION CHART MODAL ====================
  function openProgressionModal(roundKey) {
    ensureDomContainers();
    var roundDef = null;
    for (var i = 0; i < DEFAULT_ROUNDS.length; i++) {
      if (DEFAULT_ROUNDS[i].key === roundKey) {
        roundDef = DEFAULT_ROUNDS[i];
        break;
      }
    }
    if (!roundDef) return;

    var modal = document.getElementById('progressionModal');
    var badgeEl = document.getElementById('progModalBadge');
    var titleEl = document.getElementById('progModalTitle');
    var statsEl = document.getElementById('progStatsRow');
    var chartWrap = document.getElementById('progChartWrap');
    var recentEl = document.getElementById('progRecentSection');
    if (!modal || !titleEl || !statsEl || !chartWrap || !recentEl) return;

    if (badgeEl) badgeEl.textContent = roundDef.badge;
    titleEl.textContent = roundDef.name;

    var entries = [];
    for (var sIdx = sessions.length - 1; sIdx >= 0; sIdx--) {
      var sess = sessions[sIdx];
      var holds = sess.holds || [];
      for (var hIdx = 0; hIdx < holds.length; hIdx++) {
        var h = holds[hIdx];
        var matchesKey = h.key === roundKey || (!h.key && h.name === roundDef.name);
        if (matchesKey && typeof h.seconds === 'number' && h.seconds > 0) {
          entries.push({
            dateFull: sess.date || 'Session',
            dateShort: extractShortDate(sess.date),
            seconds: h.seconds,
            isPR: Boolean(h.isPR)
          });
        }
      }
    }

    var storedBest = personalBests[roundKey] || 0;
    var computedBest = entries.reduce(function(max, item) {
      return item.seconds > max ? item.seconds : max;
    }, 0);
    var bestSec = Math.max(storedBest, computedBest);

    var avgSec = entries.length > 0
      ? Math.round(entries.reduce(function(sum, item) { return sum + item.seconds; }, 0) / entries.length)
      : 0;

    statsEl.innerHTML =
      '<div class="prog-stat-box">' +
        '<div class="prog-stat-label">Personal Best</div>' +
        '<div class="prog-stat-val">' + (bestSec > 0 ? formatMMSS(bestSec) : '--:--') + '</div>' +
      '</div>' +
      '<div class="prog-stat-box">' +
        '<div class="prog-stat-label">Average</div>' +
        '<div class="prog-stat-val">' + (avgSec > 0 ? formatMMSS(avgSec) : '--:--') + '</div>' +
      '</div>' +
      '<div class="prog-stat-box">' +
        '<div class="prog-stat-label">Total Holds</div>' +
        '<div class="prog-stat-val">' + entries.length + '</div>' +
      '</div>';

    if (entries.length === 0) {
      chartWrap.innerHTML = '<div class="voice-empty">No logged holds for this round yet.<br>Complete a workout and tap <strong>Finish &amp; Log Workout</strong> to track your progression.</div>';
      recentEl.innerHTML = '';
    } else {
      chartWrap.innerHTML = buildProgressionSvg(entries);

      var recent = entries.slice().reverse().slice(0, 6);
      recentEl.innerHTML =
        '<div class="prog-attempts-wrap">' +
          '<div class="prog-attempts-title">Recent Attempts</div>' +
          '<div class="prog-attempts-list">' +
            recent.map(function(item) {
              var badge = item.seconds === bestSec ? ' 🏆' : '';
              return '<div class="prog-attempt-row">' +
                '<span class="prog-attempt-date">' + escapeHtml(item.dateFull) + '</span>' +
                '<span class="prog-attempt-time">' + formatMMSS(item.seconds) + badge + '</span>' +
              '</div>';
            }).join('') +
          '</div>' +
        '</div>';
    }

    modal.hidden = false;
    modal.style.display = 'flex';
  }

  function closeProgressionModal() {
    var modal = document.getElementById('progressionModal');
    if (modal) {
      modal.hidden = true;
      modal.style.display = 'none';
    }
  }

  function buildProgressionSvg(entries) {
    var data = entries.slice(-12);
    var width = 360;
    var height = 200;
    var padLeft = 46;
    var padRight = 22;
    var padTop = 32;
    var padBottom = 30;
    var plotW = width - padLeft - padRight;
    var plotH = height - padTop - padBottom;

    var values = data.map(function(d) { return d.seconds; });
    var rawMin = Math.min.apply(null, values);
    var rawMax = Math.max.apply(null, values);

    var yMin = Math.max(0, Math.floor((rawMin - 10) / 15) * 15);
    var yMax = Math.ceil((rawMax + 10) / 15) * 15;
    if (yMax - yMin < 30) {
      yMax = yMin + 30;
    }

    var steps = 3;
    var gridHtml = '';
    for (var g = 0; g <= steps; g++) {
      var ratio = g / steps;
      var val = Math.round(yMin + (yMax - yMin) * ratio);
      var yPos = padTop + plotH - (ratio * plotH);
      gridHtml +=
        '<line x1="' + padLeft + '" y1="' + yPos.toFixed(1) + '" x2="' + (width - padRight) + '" y2="' + yPos.toFixed(1) + '" stroke="rgba(132,165,184,0.16)" stroke-width="1" />' +
        '<text x="' + (padLeft - 8) + '" y="' + (yPos + 4).toFixed(1) + '" text-anchor="end" fill="#84a5b8" font-size="10" font-family="sans-serif">' + formatMMSS(val) + '</text>';
    }

    var peakVal = Math.max.apply(null, values);
    var peakIdx = -1;
    for (var p = data.length - 1; p >= 0; p--) {
      if (data[p].seconds === peakVal) {
        peakIdx = p;
        break;
      }
    }

    var points = data.map(function(d, idx) {
      var x = data.length === 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (data.length - 1)) * plotW;
      var norm = (d.seconds - yMin) / (yMax - yMin);
      var y = padTop + plotH - (norm * plotH);
      return { x: x, y: y, item: d, idx: idx };
    });

    var linePath = '';
    if (points.length === 1) {
      linePath = 'M ' + points[0].x.toFixed(1) + ' ' + points[0].y.toFixed(1);
    } else {
      linePath = 'M ' + points[0].x.toFixed(1) + ' ' + points[0].y.toFixed(1);
      for (var i = 0; i < points.length - 1; i++) {
        var p0 = points[i];
        var p1 = points[i + 1];
        var cpx1 = p0.x + (p1.x - p0.x) * 0.4;
        var cpy1 = p0.y;
        var cpx2 = p0.x + (p1.x - p0.x) * 0.6;
        var cpy2 = p1.y;
        linePath += ' C ' + cpx1.toFixed(1) + ' ' + cpy1.toFixed(1) + ', ' + cpx2.toFixed(1) + ' ' + cpy2.toFixed(1) + ', ' + p1.x.toFixed(1) + ' ' + p1.y.toFixed(1);
      }
    }

    var areaHtml = '';
    if (points.length > 1) {
      var bottomY = (padTop + plotH).toFixed(1);
      var areaPath = linePath +
        ' L ' + points[points.length - 1].x.toFixed(1) + ' ' + bottomY +
        ' L ' + points[0].x.toFixed(1) + ' ' + bottomY + ' Z';
      areaHtml = '<path d="' + areaPath + '" fill="url(#progAreaGrad)" />';
    }

    var labelStep = Math.max(1, Math.ceil(points.length / 5));
    var xLabelsHtml = points.map(function(pt, idx) {
      if (idx % labelStep !== 0 && idx !== points.length - 1) return '';
      return '<text x="' + pt.x.toFixed(1) + '" y="' + (height - 8) + '" text-anchor="middle" fill="#84a5b8" font-size="10" font-family="sans-serif">' + escapeHtml(pt.item.dateShort) + '</text>';
    }).join('');

    var dotsHtml = points.map(function(pt) {
      var isPeak = pt.idx === peakIdx;
      var trophyMarkup = '';
      if (isPeak) {
        trophyMarkup = '<text x="' + pt.x.toFixed(1) + '" y="' + (pt.y - 12).toFixed(1) + '" text-anchor="middle" font-size="14">🏆</text>';
      }
      return trophyMarkup +
        '<circle cx="' + pt.x.toFixed(1) + '" cy="' + pt.y.toFixed(1) + '" r="' + (isPeak ? '5.5' : '4.2') + '" fill="#061624" stroke="#2dd4bf" stroke-width="2.5" />';
    }).join('');

    return '<svg viewBox="0 0 ' + width + ' ' + height + '" class="prog-svg" role="img" aria-label="Progression chart">' +
      '<defs>' +
        '<linearGradient id="progAreaGrad" x1="0" y1="0" x2="0" y2="1">' +
          '<stop offset="0%" stop-color="#2dd4bf" stop-opacity="0.28" />' +
          '<stop offset="100%" stop-color="#2dd4bf" stop-opacity="0.0" />' +
        '</linearGradient>' +
        '<filter id="progGlow" x="-20%" y="-20%" width="140%" height="140%">' +
          '<feGaussianBlur stdDeviation="3" result="blur" />' +
          '<feMerge>' +
            '<feMergeNode in="blur" />' +
            '<feMergeNode in="SourceGraphic" />' +
          '</feMerge>' +
        '</filter>' +
      '</defs>' +
      '<text x="' + (padLeft - 8) + '" y="14" text-anchor="end" fill="#84a5b8" font-size="9" font-weight="600" font-family="sans-serif">MM:SS</text>' +
      gridHtml +
      areaHtml +
      (points.length > 1 ? '<path d="' + linePath + '" fill="none" stroke="#2dd4bf" stroke-width="2.8" stroke-linecap="round" filter="url(#progGlow)" />' : '') +
      xLabelsHtml +
      dotsHtml +
    '</svg>';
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
    ensureDomContainers();
    selectedIdx = idx;
    unlockAudio();
    primeSpeech();
    stopRestTimer(false);

    activeHoldIdx = idx;
    holdElapsedSec = 0;
    lastAnnouncedSec = 0;
    holdStartTime = Date.now();

    var overlay = document.getElementById('holdOverlay');
    var badgeEl = document.getElementById('overlayBadge');
    var nameEl = document.getElementById('overlayRoundName');
    var timerEl = document.getElementById('overlayTimer');

    if (badgeEl) badgeEl.textContent = sessionState[idx].badge;
    if (nameEl) nameEl.textContent = sessionState[idx].name;
    if (timerEl) timerEl.textContent = '00:00';
    if (overlay) overlay.classList.add('active');

    requestWakeLock();

    clearInterval(holdInterval);
    holdInterval = setInterval(function() {
      holdElapsedSec = Math.floor((Date.now() - holdStartTime) / 1000);
      if (timerEl) timerEl.textContent = formatMMSS(holdElapsedSec);

      if (
        holdElapsedSec >= 30 &&
        (holdElapsedSec - 30) % 15 === 0 &&
        holdElapsedSec !== lastAnnouncedSec
      ) {
        lastAnnouncedSec = holdElapsedSec;
        speakText(formatSpokenTime(holdElapsedSec));
      }
    }, 250);
  }

  function stopHold() {
    if (activeHoldIdx === null) return;
    clearInterval(holdInterval);
    holdInterval = null;
    releaseWakeLock();
    stopSpeech();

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

    if (idx < sessionState.length - 1) {
      selectedIdx = idx + 1;
    }

    persistDraft();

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

  // ==================== START OVER / RESET WORKOUT ====================
  function resetWorkout(skipConfirm) {
    var completedCount = sessionState.filter(function(r) { return r.seconds !== null; }).length;
    if (completedCount === 0 && restAfterIdx === null) return;

    if (!skipConfirm) {
      var msg = 'Start over? This will clear your ' + completedCount + ' completed round' + (completedCount === 1 ? '' : 's') + ' from this session.';
      if (!confirm(msg)) return;
    }

    stopRestTimer(false);
    sessionState.forEach(function(r) {
      r.seconds = null;
      r.isPR = false;
    });
    selectedIdx = 0;
    clearDraft();
    renderTrainer();
  }

  // ==================== RENDER TRAINER ====================
  function renderTrainer() {
    renderResumeBanner();
    renderStepper();
    renderFeaturedCard();
    renderInlineRest();
    renderCarousel();
    renderFinishBar();
  }

  function renderResumeBanner() {
    var trainerScreen = document.getElementById('screen-trainer');
    if (!trainerScreen) return;

    var banner = document.getElementById('resumeSessionBanner');
    var completedCount = sessionState.filter(function(r) { return r.seconds !== null; }).length;

    if (!restoredFromDraft || completedCount === 0) {
      if (banner) banner.remove();
      return;
    }

    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'resumeSessionBanner';
      banner.style.cssText = 'display:flex; justify-content:space-between; align-items:center; gap:10px; padding:10px 12px; border-radius:12px; background:rgba(45,212,191,0.12); border:1px solid rgba(45,212,191,0.35); font-size:0.8rem; color:var(--text);';
      trainerScreen.insertBefore(banner, trainerScreen.firstChild);
    }

    banner.innerHTML =
      '<div>' +
        '<strong style="color:var(--accent);">Unfinished session restored</strong> ' +
        '<span style="color:var(--muted);">(' + completedCount + '/' + sessionState.length + ' rounds done)</span>' +
      '</div>' +
      '<button type="button" data-reset-workout="1" style="padding:5px 10px; border-radius:8px; border:1px solid rgba(248,113,113,0.45); background:rgba(248,113,113,0.14); color:#fecaca; font-size:0.75rem; font-weight:600; cursor:pointer; flex-shrink:0;">Start Over</button>';
  }

  function renderFinishBar() {
    var finishBtn = document.getElementById('finishSessionBtn');
    if (!finishBtn || !finishBtn.parentElement) return;

    var bar = finishBtn.parentElement;
    var completedCount = sessionState.filter(function(r) { return r.seconds !== null; }).length;
    var resetBtn = document.getElementById('resetSessionBtn');

    if (completedCount > 0) {
      bar.style.display = 'flex';
      bar.style.gap = '10px';
      finishBtn.style.flex = '1';

      if (!resetBtn) {
        resetBtn = document.createElement('button');
        resetBtn.type = 'button';
        resetBtn.id = 'resetSessionBtn';
        resetBtn.setAttribute('data-reset-workout', '1');
        resetBtn.textContent = 'Start Over';
        resetBtn.style.cssText = 'padding:14px 16px; border-radius:16px; border:1px solid rgba(248,113,113,0.38); background:rgba(248,113,113,0.10); color:#fecaca; font-size:0.9rem; font-weight:600; cursor:pointer; flex-shrink:0;';
        bar.insertBefore(resetBtn, finishBtn);
      }
    } else {
      bar.style.display = '';
      bar.style.gap = '';
      finishBtn.style.flex = '';
      if (resetBtn) resetBtn.remove();
    }
  }

  function renderStepper() {
    var track = document.getElementById('stepperTrack');
    if (!track) return;

    track.innerHTML = sessionState.map(function(item, idx) {
      var isDone = item.seconds !== null;
      var isActive = idx === selectedIdx;
      var cls = 'step-node' + (isActive ? ' active' : '') + (isDone ? ' done' : '');
      var dotContent = isDone ? '✓' : '';
      return '<button type="button" class="' + cls + '" data-select-idx="' + idx + '">' +
        '<span class="step-dot">' + dotContent + '</span>' +
        '<span class="step-label">' + escapeHtml(item.shortLabel) + '</span>' +
      '</button>';
    }).join('');
  }

  function renderFeaturedCard() {
    var container = document.getElementById('featuredRoundContainer');
    if (!container) return;

    var item = sessionState[selectedIdx];
    var isDone = item.seconds !== null;
    var pbVal = personalBests[item.key] ? formatMMSS(personalBests[item.key]) : '--:--';
    var trophy = item.isPR ? ' 🏆' : '';
    var timeDisplay = isDone ? formatMMSS(item.seconds) : '00:00';
    var btnLabel = isDone ? 'Redo Hold' : 'Start Hold';
    var hasNote = item.note && item.note.trim().length > 0;

    var restHtml = '';
    if (selectedIdx < sessionState.length - 1) {
      var opts = REST_OPTIONS.map(function(o) {
        var sel = o.sec === item.restSec ? ' selected' : '';
        return '<option value="' + o.sec + '"' + sel + '>' + o.label + '</option>';
      }).join('');
      restHtml =
        '<label class="rest-pill-wrap">' +
          '<span>Rest:</span>' +
          '<select class="rest-select" data-rest-idx="' + selectedIdx + '">' + opts + '</select>' +
        '</label>';
    }

    container.innerHTML =
      '<div class="featured-card">' +
        '<div class="featured-top">' +
          '<div>' +
            '<div class="featured-kicker">' + escapeHtml(item.badge) + '</div>' +
            '<div class="featured-title">' + escapeHtml(item.name) + trophy + '</div>' +
          '</div>' +
          '<div class="pb-pill">PB: ' + pbVal + '</div>' +
        '</div>' +
        '<div class="featured-dial-row">' +
          '<div class="dial-ring' + (isDone ? ' completed' : '') + '">' +
            '<span class="dial-status">' + (isDone ? 'Logged' : 'Ready') + '</span>' +
          '</div>' +
          '<div class="featured-time">' + timeDisplay + '</div>' +
        '</div>' +
        '<div class="featured-meta-row">' +
          '<button type="button" class="btn-note-toggle' + (hasNote ? ' has-note' : '') + '" data-note-toggle="' + selectedIdx + '">' +
            '<span>Notes</span>' +
            '<span>' + (item.noteOpen ? '▲' : '▼') + '</span>' +
          '</button>' +
          restHtml +
        '</div>' +
        '<div class="note-drawer' + (item.noteOpen ? ' open' : '') + '">' +
          '<textarea class="note-textarea" rows="2" data-note-idx="' + selectedIdx + '">' + escapeHtml(item.note) + '</textarea>' +
        '</div>' +
        '<button type="button" class="btn-start-hero" data-start-idx="' + selectedIdx + '">' +
          '<span>&#9654;</span> ' + btnLabel +
        '</button>' +
      '</div>';
  }

  function renderInlineRest() {
    var container = document.getElementById('inlineRestContainer');
    if (!container) return;

    if (restAfterIdx === null) {
      container.innerHTML = '';
      return;
    }

    var nextName = sessionState[restAfterIdx + 1] ? sessionState[restAfterIdx + 1].name : 'Next Round';
    container.innerHTML =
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

  function renderCarousel() {
    var carousel = document.getElementById('roundsCarousel');
    if (!carousel) return;

    carousel.innerHTML = sessionState.map(function(item, idx) {
      var isDone = item.seconds !== null;
      var isSelected = idx === selectedIdx;
      var cls = 'mini-card' + (isSelected ? ' selected' : '') + (isDone ? ' completed' : '');
      var timeStr = isDone ? formatMMSS(item.seconds) + (item.isPR ? ' 🏆' : '') : '--:--';
      var restStr = idx < sessionState.length - 1 ? formatRestShort(item.restSec) : 'Final';

      return '<div class="' + cls + '" data-select-idx="' + idx + '">' +
        '<div>' +
          '<div class="mini-card-top">' +
            '<span>Round ' + (idx + 1) + '</span>' +
            '<span>' + (isDone ? '✓' : '') + '</span>' +
          '</div>' +
          '<div class="mini-card-title">' + escapeHtml(item.shortLabel) + '</div>' +
          '<div class="mini-card-time">' + timeStr + '</div>' +
        '</div>' +
        '<div class="mini-card-footer">' +
          '<span class="mini-rest">' + restStr + '</span>' +
          '<button type="button" class="mini-play-btn" data-start-idx="' + idx + '" aria-label="Start ' + escapeHtml(item.name) + '">&#9654;</button>' +
        '</div>' +
      '</div>';
    }).join('');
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
    selectedIdx = 0;
    clearDraft();

    renderTrainer();
    switchScreen('log');
  }

  function renderLogScreen() {
    var pbGrid = document.getElementById('pbGrid');
    var historyContainer = document.getElementById('historyContainer');
    if (!pbGrid || !historyContainer) return;

    pbGrid.innerHTML = DEFAULT_ROUNDS.map(function(r) {
      var best = personalBests[r.key];
      return '<button type="button" class="pb-card" data-pb-key="' + escapeHtml(r.key) + '">' +
        '<div class="pb-card-top">' +
          '<span class="pb-card-label">' + escapeHtml(r.name) + '</span>' +
          '<span class="pb-card-chart-icon">Chart &rsaquo;</span>' +
        '</div>' +
        '<div class="pb-card-val">' + (best ? formatMMSS(best) : '--:--') + '</div>' +
      '</button>';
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
          '<button type="button" class="btn-ghost" data-del-session="' + escapeHtml(sess.id) + '">✕</button>' +
        '</div>' +
        rows +
      '</div>';
    }).join('');
  }

  // ==================== BACKUP EXPORT / IMPORT ====================
  function exportBackup() {
    var payload = {
      app: 'VyasApneaLab',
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
    a.download = 'vyas-apnea-lab-backup-' + new Date().toISOString().slice(0, 10) + '.json';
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
    ensureDomContainers();
    dismissSplash();
    loadVoices();
    updateVoiceToggleUI();
    renderTrainer();

    var voiceBtn = document.getElementById('voiceToggleBtn');
    if (voiceBtn) {
      voiceBtn.addEventListener('click', toggleVoiceCues);
    }

    var voiceSettingsBtn = document.getElementById('voiceSettingsBtn');
    if (voiceSettingsBtn) {
      voiceSettingsBtn.addEventListener('click', openVoiceModal);
    }

    var safetyBtn = document.getElementById('safetyInfoBtn');
    var safetyBanner = document.getElementById('safetyBanner');
    if (safetyBtn && safetyBanner) {
      safetyBtn.addEventListener('click', function() {
        safetyBanner.hidden = !safetyBanner.hidden;
      });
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
      if (e.target.closest('[data-reset-workout]')) {
        resetWorkout(false);
        return;
      }

      if (e.target.id === 'closeVoiceModalBtn' || e.target.closest('#closeVoiceModalBtn') || e.target.id === 'voiceModal') {
        closeVoiceModal();
        return;
      }

      if (e.target.id === 'closeProgModalBtn' || e.target.closest('#closeProgModalBtn') || e.target.id === 'progressionModal') {
        closeProgressionModal();
        return;
      }

      if (e.target.closest('#holdOverlay')) {
        stopHold();
        return;
      }

      var pbBtn = e.target.closest('[data-pb-key]');
      if (pbBtn) {
        openProgressionModal(pbBtn.getAttribute('data-pb-key'));
        return;
      }

      var testVoiceBtn = e.target.closest('[data-test-voice-uri]');
      if (testVoiceBtn) {
        e.stopPropagation();
        var testUri = testVoiceBtn.getAttribute('data-test-voice-uri');
        speakText('30 seconds', true, testUri);
        return;
      }

      var voiceItem = e.target.closest('[data-voice-uri]');
      if (voiceItem) {
        selectedVoiceURI = voiceItem.getAttribute('data-voice-uri');
        safeWriteStorage('apnea_selected_voice', selectedVoiceURI);
        renderVoiceModalList();
        speakText('30 seconds', true, selectedVoiceURI);
        return;
      }

      var startBtn = e.target.closest('[data-start-idx]');
      if (startBtn) {
        e.stopPropagation();
        startHold(parseInt(startBtn.getAttribute('data-start-idx'), 10));
        return;
      }

      var selectTarget = e.target.closest('[data-select-idx]');
      if (selectTarget) {
        selectedIdx = parseInt(selectTarget.getAttribute('data-select-idx'), 10);
        persistDraft();
        renderTrainer();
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
        renderCarousel();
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
