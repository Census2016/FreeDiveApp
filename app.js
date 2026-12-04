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
  var voiceEnabled = safeReadStorage('apnea_voice_enabled', false);
  var selectedVoiceURI = safeReadStorage('apnea_selected_voice', '');

  var sessionState = DEFAULT_ROUNDS.map(function(r) {
    return {
      key: r.key,
      shortLabel: r.shortLabel,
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

  var selectedIdx = 0;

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
    var part = String(dateStr).split('•')[0].trim();
    var tokens = part.split(' ');
    if (tokens.length >= 2) {
      return tokens[0] + ' ' + tokens[1];
    }
    return part.slice(0, 8);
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
    loadVoices();
    var modal = document.getElementById('voiceModal');
    if (modal) {
      modal.hidden = false;
      renderVoiceModalList();
    }
  }

  function closeVoiceModal() {
    var modal = document.getElementById('voiceModal');
    if (modal) {
      modal.hidden = true;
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
  function getHistoryForRound(roundKey, roundName) {
    var points = [];
    // sessions is newest-first; iterate backwards to get chronological order
    for (var i = sessions.length - 1; i >= 0; i--) {
      var sess = sessions[i];
      var holds = sess.holds || [];
      for (var j = 0; j < holds.length; j++) {
        var h = holds[j];
        var matchByKey = h.key && h.key === roundKey;
        var matchByName = !h.key && h.name && h.name === roundName;
        if ((matchByKey || matchByName) && typeof h.seconds === 'number' && h.seconds > 0) {
          points.push({
            date: sess.date || '',
            shortDate: extractShortDate(sess.date),
            seconds: h.seconds,
            isPR: Boolean(h.isPR)
          });
          break;
        }
      }
    }
    return points;
  }

  function buildProgressionSVG(points) {
    var width = 360;
    var height = 185;
    var padLeft = 44;
    var padRight = 18;
    var padTop = 26;
    var padBottom = 28;
    var plotW = width - padLeft - padRight;
    var plotH = height - padTop - padBottom;

    var vals = points.map(function(p) { return p.seconds; });
    var rawMin = Math.min.apply(null, vals);
    var rawMax = Math.max.apply(null, vals);

    var yMin = Math.max(0, Math.floor((rawMin - 10) / 15) * 15);
    var yMax = Math.ceil((rawMax + 10) / 15) * 15;
    if (yMax <= yMin) {
      yMax = yMin + 30;
    }

    var yRange = yMax - yMin;
    var ySteps = 3;
    var gridHtml = '';
    for (var g = 0; g <= ySteps; g++) {
      var frac = g / ySteps;
      var valSec = Math.round(yMin + frac * yRange);
      var yPos = padTop + plotH - frac * plotH;
      gridHtml += '<line x1="' + padLeft + '" y1="' + yPos.toFixed(1) + '" x2="' + (width - padRight) + '" y2="' + yPos.toFixed(1) + '" stroke="rgba(132,165,184,0.16)" stroke-width="1" />';
      gridHtml += '<text x="' + (padLeft - 7) + '" y="' + (yPos + 3.5).toFixed(1) + '" text-anchor="end" fill="#84a5b8" font-size="10" font-family="inherit">' + formatMMSS(valSec) + '</text>';
    }

    var bestSec = rawMax;
    var bestIdx = 0;
    for (var b = 0; b < points.length; b++) {
      if (points[b].seconds >= bestSec) {
        bestSec = points[b].seconds;
        bestIdx = b;
      }
    }

    var coords = points.map(function(p, idx) {
      var x = points.length === 1
        ? padLeft + plotW / 2
        : padLeft + (idx / (points.length - 1)) * plotW;
      var y = padTop + plotH - ((p.seconds - yMin) / yRange) * plotH;
      return { x: x, y: y, point: p, idx: idx };
    });

    // Smooth SVG path (Catmull-Rom to cubic bezier)
    var linePath = '';
    if (coords.length === 1) {
      linePath = 'M ' + coords[0].x.toFixed(1) + ' ' + coords[0].y.toFixed(1);
    } else {
      linePath = 'M ' + coords[0].x.toFixed(1) + ' ' + coords[0].y.toFixed(1);
      for (var k = 0; k < coords.length - 1; k++) {
        var p0 = coords[k === 0 ? k : k - 1];
        var p1 = coords[k];
        var p2 = coords[k + 1];
        var p3 = coords[k + 2 < coords.length ? k + 2 : k + 1];

        var cp1x = p1.x + (p2.x - p0.x) / 6;
        var cp1y = p1.y + (p2.y - p0.y) / 6;
        var cp2x = p2.x - (p3.x - p1.x) / 6;
        var cp2y = p2.y - (p3.y - p1.y) / 6;

        cp1y = Math.max(padTop, Math.min(padTop + plotH, cp1y));
        cp2y = Math.max(padTop, Math.min(padTop + plotH, cp2y));

        linePath += ' C ' + cp1x.toFixed(1) + ' ' + cp1y.toFixed(1) + ', ' + cp2x.toFixed(1) + ' ' + cp2y.toFixed(1) + ', ' + p2.x.toFixed(1) + ' ' + p2.y.toFixed(1);
      }
    }

    var areaHtml = '';
    if (coords.length > 1) {
      var baseY = (padTop + plotH).toFixed(1);
      var areaPath = linePath + ' L ' + coords[coords.length - 1].x.toFixed(1) + ' ' + baseY + ' L ' + coords[0].x.toFixed(1) + ' ' + baseY + ' Z';
      areaHtml = '<path d="' + areaPath + '" fill="url(#progAreaGrad)" />';
    }

    // X-axis date labels (max 5 evenly spaced so they never overlap)
    var maxLabels = 5;
    var step = coords.length <= maxLabels ? 1 : Math.ceil((coords.length - 1) / (maxLabels - 1));
    var xLabelsHtml = '';
    for (var xIdx = 0; xIdx < coords.length; xIdx += step) {
      var c = coords[xIdx];
      xLabelsHtml += '<text x="' + c.x.toFixed(1) + '" y="' + (height - 7) + '" text-anchor="middle" fill="#84a5b8" font-size="9.5" font-family="inherit">' + escapeHtml(c.point.shortDate) + '</text>';
    }
    if (coords.length > 1 && (coords.length - 1) % step !== 0) {
      var lastC = coords[coords.length - 1];
      xLabelsHtml += '<text x="' + lastC.x.toFixed(1) + '" y="' + (height - 7) + '" text-anchor="middle" fill="#84a5b8" font-size="9.5" font-family="inherit">' + escapeHtml(lastC.point.shortDate) + '</text>';
    }

    // Dots & PR Trophy badge
    var dotsHtml = coords.map(function(c) {
      var isBest = c.idx === bestIdx;
      var r = isBest ? 5 : 3.8;
      var dot = '<circle cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="' + r + '" fill="#061422" stroke="#2dd4bf" stroke-width="2.4" />';
      if (isBest) {
        dot += '<text x="' + c.x.toFixed(1) + '" y="' + (c.y - 10).toFixed(1) + '" text-anchor="middle" font-size="12">🏆</text>';
      }
      return dot;
    }).join('');

    return (
      '<svg class="prog-svg" viewBox="0 0 ' + width + ' ' + height + '" preserveAspectRatio="none">' +
        '<defs>' +
          '<linearGradient id="progAreaGrad" x1="0" y1="0" x2="0" y2="1">' +
            '<stop offset="0%" stop-color="#2dd4bf" stop-opacity="0.32" />' +
            '<stop offset="100%" stop-color="#2dd4bf" stop-opacity="0.0" />' +
          '</linearGradient>' +
          '<filter id="progGlow" x="-20%" y="-20%" width="140%" height="140%">' +
            '<feGaussianBlur stdDeviation="2.5" result="blur" />' +
            '<feMerge>' +
              '<feMergeNode in="blur" />' +
              '<feMergeNode in="SourceGraphic" />' +
            '</feMerge>' +
          '</filter>' +
        '</defs>' +
        gridHtml +
        areaHtml +
        (coords.length > 1 ? '<path d="' + linePath + '" fill="none" stroke="#2dd4bf" stroke-width="2.6" stroke-linecap="round" filter="url(#progGlow)" />' : '') +
        dotsHtml +
        xLabelsHtml +
      '</svg>'
    );
  }

  function openProgressionModal(roundKey) {
    var roundDef = null;
    for (var i = 0; i < DEFAULT_ROUNDS.length; i++) {
      if (DEFAULT_ROUNDS[i].key === roundKey) {
        roundDef = DEFAULT_ROUNDS[i];
        break;
      }
    }
    if (!roundDef) return;

    var modal = document.getElementById('progressionModal');
    var titleEl = document.getElementById('progModalTitle');
    var statsEl = document.getElementById('progStatsRow');
    var chartEl = document.getElementById('progChartWrap');
    var attemptsEl = document.getElementById('progAttemptsList');
    if (!modal || !titleEl || !statsEl || !chartEl || !attemptsEl) return;

    titleEl.textContent = roundDef.name + ' — Progression';

    var history = getHistoryForRound(roundDef.key, roundDef.name);
    var storedBest = personalBests[roundDef.key] || 0;

    if (history.length === 0 && !storedBest) {
      statsEl.innerHTML = '';
      chartEl.innerHTML = '<div class="prog-empty">No recorded holds for this round yet. Complete a session and tap <strong>Finish &amp; Log Workout</strong> to track your progress.</div>';
      attemptsEl.innerHTML = '';
      modal.hidden = false;
      return;
    }

    var sum = 0;
    var maxFromHistory = 0;
    for (var k = 0; k < history.length; k++) {
      sum += history[k].seconds;
      if (history[k].seconds > maxFromHistory) {
        maxFromHistory = history[k].seconds;
      }
    }

    var bestSec = Math.max(storedBest, maxFromHistory);
    var avgSec = history.length > 0 ? Math.round(sum / history.length) : bestSec;
    var totalCount = history.length > 0 ? history.length : (storedBest ? 1 : 0);

    statsEl.innerHTML =
      '<div class="prog-stat">' +
        '<div class="prog-stat-label">Personal Best</div>' +
        '<div class="prog-stat-val accent">' + formatMMSS(bestSec) + '</div>' +
      '</div>' +
      '<div class="prog-stat">' +
        '<div class="prog-stat-label">Average</div>' +
        '<div class="prog-stat-val">' + formatMMSS(avgSec) + '</div>' +
      '</div>' +
      '<div class="prog-stat">' +
        '<div class="prog-stat-label">Total Holds</div>' +
        '<div class="prog-stat-val">' + totalCount + '</div>' +
      '</div>';

    if (history.length > 0) {
      chartEl.innerHTML = buildProgressionSVG(history);

      var recent = history.slice().reverse().slice(0, 6);
      attemptsEl.innerHTML =
        '<div class="prog-attempts-title">Recent Attempts</div>' +
        recent.map(function(item) {
          var isTop = item.seconds === bestSec;
          return '<div class="prog-attempt-row">' +
            '<span class="prog-attempt-date">' + escapeHtml(item.date) + '</span>' +
            '<span class="prog-attempt-time">' + formatMMSS(item.seconds) + (isTop ? ' 🏆' : '') + '</span>' +
          '</div>';
        }).join('');
    } else {
      chartEl.innerHTML = '<div class="prog-empty">Personal best recorded (' + formatMMSS(storedBest) + '). Log more sessions to plot your trend line.</div>';
      attemptsEl.innerHTML = '';
    }

    modal.hidden = false;
  }

  function closeProgressionModal() {
    var modal = document.getElementById('progressionModal');
    if (modal) {
      modal.hidden = true;
    }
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

  // ==================== RENDER TRAINER ====================
  function renderTrainer() {
    renderStepper();
    renderFeaturedCard();
    renderInlineRest();
    renderCarousel();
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
          '<span class="pb-card-chart-icon" aria-hidden="true">' +
            '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">' +
              '<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"></polyline>' +
              '<polyline points="16 7 22 7 22 13"></polyline>' +
            '</svg>' +
          '</span>' +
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
    loadVoices();
    updateVoiceToggleUI();
    renderTrainer();

    var voiceBtn = document.getElementById('voiceToggleBtn');
    if (voiceBtn) {
      voiceBtn.addEventListener('click', toggleVoiceCues);
    }

    var voiceSettingsBtn = document.getElementById('voiceSettingsBtn');
    var closeVoiceModalBtn = document.getElementById('closeVoiceModalBtn');
    var voiceModal = document.getElementById('voiceModal');
    if (voiceSettingsBtn) {
      voiceSettingsBtn.addEventListener('click', openVoiceModal);
    }
    if (closeVoiceModalBtn) {
      closeVoiceModalBtn.addEventListener('click', closeVoiceModal);
    }
    if (voiceModal) {
      voiceModal.addEventListener('click', function(e) {
        if (e.target === voiceModal) {
          closeVoiceModal();
        }
      });
    }

    var closeProgModalBtn = document.getElementById('closeProgModalBtn');
    var progModal = document.getElementById('progressionModal');
    if (closeProgModalBtn) {
      closeProgModalBtn.addEventListener('click', closeProgressionModal);
    }
    if (progModal) {
      progModal.addEventListener('click', function(e) {
        if (e.target === progModal) {
          closeProgressionModal();
        }
      });
    }

    var safetyBtn = document.getElementById('safetyInfoBtn');
    var safetyBanner = document.getElementById('safetyBanner');
    if (safetyBtn && safetyBanner) {
      safetyBtn.addEventListener('click', function() {
        safetyBanner.hidden = !safetyBanner.hidden;
      });
    }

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
      var pbCard = e.target.closest('[data-pb-key]');
      if (pbCard) {
        openProgressionModal(pbCard.getAttribute('data-pb-key'));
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
