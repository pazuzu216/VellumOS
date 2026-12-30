(function () {
  'use strict';

  var VERSION = '0.3.0';
  var REQUEST_TIMEOUT_MS = 12000;
  var DEVICE_HEARTBEAT_MS = 20000;
  var MAX_SAMPLES = 768;
  var SHAKE_EFFORT_STORAGE_KEY = 'tsim_shake_entropy_effort_v1';
  var DEFAULT_SHAKE_EFFORT = 3;
  var SHAKE_EFFORT_PROFILES = {
    1: { level: 1, label: 'Very light', acceleration: 0.65, reversals: 1, durationMs: 180, energy: 2 },
    2: { level: 2, label: 'Light', acceleration: 0.72, reversals: 1, durationMs: 180, energy: 2 },
    3: { level: 3, label: 'Normal', acceleration: 0.8, reversals: 2, durationMs: 180, energy: 2 },
    4: { level: 4, label: 'Firm', acceleration: 0.95, reversals: 3, durationMs: 260, energy: 3 },
    5: { level: 5, label: 'Very firm', acceleration: 1.1, reversals: 4, durationMs: 360, energy: 4 }
  };
  var SHAKE_REVERSAL_MIN_GAP_MS = 35;
  var SHAKE_REVERSAL_MAX_GAP_MS = 650;
  var SHAKE_REVERSAL_DOT = -0.08;
  var CAST_QUIET_ACCELERATION = 1;
  var CAST_QUIET_SAMPLE_COUNT = 1;
  var CAST_LAUNCH_ACCELERATION = 0.65;
  var CAST_MIN_DURATION_MS = 130;
  var CAST_STOP_FALLBACK_MS = 320;
  var CAST_MAX_DURATION_MS = 15000;
  var CAST_BRAKE_ACCELERATION = 0.5;
  var CAST_BRAKE_DOT = -0.12;
  var SETTLE_ACCELERATION = 0.9;
  var SETTLE_DURATION_MS = 110;
  var SETTLE_SAMPLE_COUNT = 3;
  var TABLE_ROLL_DURATION_MS = 560;

  var elements = {
    enabledToggle: document.getElementById('enabledToggle'),
    connectionLight: document.getElementById('connectionLight'),
    serverStatus: document.getElementById('serverStatus'),
    sensorStatus: document.getElementById('sensorStatus'),
    queueStatus: document.getElementById('queueStatus'),
    shakeEffort: document.getElementById('shakeEffort'),
    shakeEffortValue: document.getElementById('shakeEffortValue'),
    motionStage: document.getElementById('motionStage'),
    stageLabel: document.getElementById('stageLabel'),
    rollExpression: document.getElementById('rollExpression'),
    motionMeterFill: document.getElementById('motionMeterFill'),
    errorMessage: document.getElementById('errorMessage')
  };

  var initialShakeEffort = readShakeEffort();
  var state = {
    deviceId: getDeviceId(),
    shakeEffort: initialShakeEffort,
    enabled: false,
    armed: false,
    sensorAvailable: typeof window.DeviceMotionEvent !== 'undefined',
    activeChallenge: null,
    samples: [],
    sampleStartedAt: 0,
    peak: 0,
    energy: 0,
    previousVector: null,
    finalizing: false,
    completionTimer: null,
    gesture: createGestureState(initialShakeEffort),
    audioContext: null,
    audioMaster: null,
    audioNoiseBuffer: null,
    audioSequence: 0,
    audioTableRolls: 0,
    secrets: new Map(),
    pendingRequests: new Map(),
    requestSequence: 0,
    heartbeatTimer: null,
    status: null
  };

  function createGestureState(effortLevel) {
    return {
      phase: 'shaking',
      shakeEffort: normalizeShakeEffort(effortLevel),
      shakeStartedAt: 0,
      shakeCompletedAt: 0,
      lastStrongDirection: null,
      lastStrongAt: 0,
      lastReversalAt: 0,
      shakeReversals: 0,
      castArmed: false,
      castQuietSamples: 0,
      castDirection: null,
      castStartedAt: 0,
      castDurationMs: 0,
      brakeAt: 0,
      brakePeak: 0,
      settleStartedAt: 0,
      settleSamples: 0,
      settleDurationMs: 0,
      tableSoundEndsAt: 0
    };
  }

  function hostTarget() {
    if (window.parent && window.parent !== window) return window.parent;
    if (window.opener && !window.opener.closed) return window.opener;
    return null;
  }

  function getDeviceId() {
    var key = 'tsim_shake_entropy_device_id';
    try {
      var existing = String(window.localStorage.getItem(key) || '').trim();
      if (existing) return existing;
      var bytes = new Uint8Array(12);
      window.crypto.getRandomValues(bytes);
      var generated = 'mobile-' + bytesToBase64Url(bytes);
      window.localStorage.setItem(key, generated);
      return generated;
    } catch (_error) {
      return 'mobile-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
    }
  }

  function normalizeShakeEffort(value) {
    var level = Math.round(Number(value));
    return SHAKE_EFFORT_PROFILES[level] ? level : DEFAULT_SHAKE_EFFORT;
  }

  function getShakeEffortProfile(value) {
    return SHAKE_EFFORT_PROFILES[normalizeShakeEffort(value)];
  }

  function readShakeEffort() {
    try {
      return normalizeShakeEffort(window.localStorage.getItem(SHAKE_EFFORT_STORAGE_KEY));
    } catch (_error) {
      return DEFAULT_SHAKE_EFFORT;
    }
  }

  function saveShakeEffort(value) {
    try {
      window.localStorage.setItem(SHAKE_EFFORT_STORAGE_KEY, String(normalizeShakeEffort(value)));
    } catch (_error) {}
  }

  function renderShakeEffort(value) {
    var profile = getShakeEffortProfile(value);
    elements.shakeEffort.value = String(profile.level);
    elements.shakeEffort.setAttribute('aria-valuetext', profile.label);
    elements.shakeEffortValue.textContent = profile.label;
  }

  function applyShakeEffort(value) {
    var nextLevel = normalizeShakeEffort(value);
    var changed = nextLevel !== state.shakeEffort;
    state.shakeEffort = nextLevel;
    saveShakeEffort(nextLevel);
    renderShakeEffort(nextLevel);
    if (!changed) return;

    if (!state.activeChallenge) {
      state.gesture = createGestureState(nextLevel);
      return;
    }
    if (state.finalizing || state.gesture.phase !== 'shaking') return;
    resetGestureCollection();
    setStage(
      state.armed ? 'waiting' : 'idle',
      state.armed ? 'Shake the phone' : 'Shake source inactive',
      state.activeChallenge.expression || ''
    );
  }

  function bytesToBase64(bytes) {
    var binary = '';
    for (var i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return window.btoa(binary);
  }

  function bytesToBase64Url(bytes) {
    return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  }

  function textBytes(value) {
    return new TextEncoder().encode(String(value || ''));
  }

  function hexFromBytes(bytes) {
    return Array.from(bytes).map(function (value) {
      return value.toString(16).padStart(2, '0');
    }).join('');
  }

  async function sha256Hex(value) {
    var bytes = value instanceof Uint8Array ? value : textBytes(value);
    var digest = await window.crypto.subtle.digest('SHA-256', bytes);
    return hexFromBytes(new Uint8Array(digest));
  }

  async function deriveClientSeed(challengeId, motionDigest, randomBytes) {
    var source = 'tsim-shake-client-seed-v1\n'
      + challengeId + '\n'
      + motionDigest + '\n'
      + bytesToBase64(randomBytes);
    var digest = await window.crypto.subtle.digest('SHA-256', textBytes(source));
    return new Uint8Array(digest);
  }

  async function buildCommitment(challengeId, motionDigest, nonceBase64, seedBase64) {
    return sha256Hex(
      'tsim-shake-client-v1\n'
      + challengeId + '\n'
      + motionDigest.toLowerCase() + '\n'
      + nonceBase64 + '\n'
      + seedBase64
    );
  }

  function vectorMagnitude(vector) {
    return Math.sqrt(
      vector.x * vector.x
      + vector.y * vector.y
      + vector.z * vector.z
    );
  }

  function normalizedVector(vector, magnitude) {
    var divisor = magnitude || vectorMagnitude(vector);
    if (!divisor) return null;
    return {
      x: vector.x / divisor,
      y: vector.y / divisor,
      z: vector.z / divisor
    };
  }

  function vectorDot(left, right) {
    if (!left || !right) return 0;
    return left.x * right.x + left.y * right.y + left.z * right.z;
  }

  function getDiceAudioContext() {
    var AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;
    if (!state.audioContext) {
      state.audioContext = new AudioContextClass();
      state.audioMaster = state.audioContext.createGain();
      state.audioMaster.gain.value = 0.22;
      state.audioMaster.connect(state.audioContext.destination);
    }
    if (state.audioContext.state === 'suspended') {
      state.audioContext.resume().catch(function () {});
    }
    return state.audioContext.state === 'running' ? state.audioContext : null;
  }

  function unlockDiceAudio() {
    getDiceAudioContext();
  }

  function getDiceNoiseBuffer(context) {
    if (state.audioNoiseBuffer && state.audioNoiseBuffer.sampleRate === context.sampleRate) {
      return state.audioNoiseBuffer;
    }
    var frameCount = Math.max(1, Math.floor(context.sampleRate * 0.8));
    var buffer = context.createBuffer(1, frameCount, context.sampleRate);
    var channel = buffer.getChannelData(0);
    for (var index = 0; index < channel.length; index += 1) {
      channel[index] = Math.random() * 2 - 1;
    }
    state.audioNoiseBuffer = buffer;
    return buffer;
  }

  function connectAudioNode(context, node, pan) {
    if (typeof context.createStereoPanner === 'function') {
      var panner = context.createStereoPanner();
      panner.pan.value = Math.max(-0.8, Math.min(0.8, Number(pan) || 0));
      node.connect(panner);
      panner.connect(state.audioMaster);
      return panner;
    }
    node.connect(state.audioMaster);
    return null;
  }

  function scheduleDiceClick(context, at, volume, frequency, duration, pan) {
    var clickDuration = Math.max(0.025, Number(duration) || 0.05);
    var oscillator = context.createOscillator();
    var toneGain = context.createGain();
    oscillator.type = 'triangle';
    oscillator.frequency.setValueAtTime(Math.max(320, Number(frequency) || 1600), at);
    oscillator.frequency.exponentialRampToValueAtTime(
      Math.max(220, (Number(frequency) || 1600) * 0.58),
      at + clickDuration
    );
    toneGain.gain.setValueAtTime(Math.max(0.001, Number(volume) || 0.08), at);
    toneGain.gain.exponentialRampToValueAtTime(0.001, at + clickDuration);
    oscillator.connect(toneGain);
    connectAudioNode(context, toneGain, pan);
    oscillator.start(at);
    oscillator.stop(at + clickDuration + 0.01);

    var noise = context.createBufferSource();
    var filter = context.createBiquadFilter();
    var noiseGain = context.createGain();
    noise.buffer = getDiceNoiseBuffer(context);
    filter.type = 'bandpass';
    filter.frequency.value = Math.max(500, (Number(frequency) || 1600) * 0.78);
    filter.Q.value = 1.4;
    noiseGain.gain.setValueAtTime(Math.max(0.001, (Number(volume) || 0.08) * 0.72), at);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, at + clickDuration * 0.72);
    noise.connect(filter);
    filter.connect(noiseGain);
    connectAudioNode(context, noiseGain, -pan);
    noise.start(at, 0, clickDuration);
  }

  function playShakeClink(magnitude) {
    var context = getDiceAudioContext();
    if (!context) return;
    state.audioSequence += 1;
    var variation = state.audioSequence % 4;
    scheduleDiceClick(
      context,
      context.currentTime + 0.005,
      Math.min(0.12, 0.052 + magnitude * 0.006),
      1680 + variation * 210,
      0.045 + variation * 0.006,
      variation % 2 ? 0.28 : -0.28
    );
  }

  function playTableRollSound() {
    var context = getDiceAudioContext();
    if (!context) return;
    state.audioTableRolls += 1;
    var startAt = context.currentTime + 0.01;
    var noiseBuffer = getDiceNoiseBuffer(context);

    var impact = context.createBufferSource();
    var impactFilter = context.createBiquadFilter();
    var impactGain = context.createGain();
    impact.buffer = noiseBuffer;
    impactFilter.type = 'lowpass';
    impactFilter.frequency.value = 620;
    impactGain.gain.setValueAtTime(0.2, startAt);
    impactGain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.12);
    impact.connect(impactFilter);
    impactFilter.connect(impactGain);
    connectAudioNode(context, impactGain, 0);
    impact.start(startAt, 0, 0.13);

    var roll = context.createBufferSource();
    var rollFilter = context.createBiquadFilter();
    var rollGain = context.createGain();
    roll.buffer = noiseBuffer;
    rollFilter.type = 'bandpass';
    rollFilter.frequency.setValueAtTime(1050, startAt);
    rollFilter.frequency.exponentialRampToValueAtTime(520, startAt + 0.58);
    rollFilter.Q.value = 0.8;
    rollGain.gain.setValueAtTime(0.08, startAt + 0.025);
    rollGain.gain.exponentialRampToValueAtTime(0.001, startAt + 0.6);
    roll.connect(rollFilter);
    rollFilter.connect(rollGain);
    connectAudioNode(context, rollGain, 0);
    roll.start(startAt + 0.025, 0.08, 0.58);

    var bounceTimes = [0.018, 0.078, 0.15, 0.245, 0.365, 0.51];
    for (var index = 0; index < bounceTimes.length; index += 1) {
      scheduleDiceClick(
        context,
        startAt + bounceTimes[index],
        0.15 * Math.pow(0.76, index),
        1260 + ((index * 317) % 780),
        0.058 + index * 0.006,
        index % 2 ? 0.44 : -0.38
      );
    }
  }

  function requestHost(type, payload) {
    var target = hostTarget();
    if (!target) return Promise.reject(new Error('VELLUM_HOST_UNAVAILABLE'));
    state.requestSequence += 1;
    var requestId = 'shake-' + Date.now().toString(36) + '-' + state.requestSequence.toString(36);
    return new Promise(function (resolve, reject) {
      var timer = window.setTimeout(function () {
        state.pendingRequests.delete(requestId);
        reject(new Error('HOST_REQUEST_TIMEOUT'));
      }, REQUEST_TIMEOUT_MS);
      state.pendingRequests.set(requestId, {
        resolve: resolve,
        reject: reject,
        timer: timer
      });
      target.postMessage(Object.assign({
        type: type,
        requestId: requestId
      }, payload || {}), '*');
    });
  }

  function resolveHostRequest(message) {
    var requestId = String(message.requestId || '');
    var pending = state.pendingRequests.get(requestId);
    if (!pending) return;
    state.pendingRequests.delete(requestId);
    window.clearTimeout(pending.timer);
    if (message.success === false) {
      var error = new Error(String(message.error || 'SHAKE_ENTROPY_FAILED'));
      error.code = String(message.error || 'SHAKE_ENTROPY_FAILED');
      pending.reject(error);
    } else {
      pending.resolve(message.result || {});
    }
  }

  function showError(error) {
    var code = String(error && (error.code || error.message) || error || '');
    var messages = {
      SHAKE_ENTROPY_UNAVAILABLE: 'The server does not support Shake to Roll in this version.',
      SHAKE_DEVICE_NOT_REGISTERED: 'This phone lost its registration. Reopen Shake to Roll.',
      SHAKE_MOTION_INSUFFICIENT: 'Shake the phone more clearly and try again.',
      SHAKE_TIMEOUT: 'The roll waited too long for a shake.',
      MOTION_PERMISSION_DENIED: 'The browser did not grant movement access.',
      PERMISSION_DENIED: 'VellumOS has not granted movement access to this app.',
      HOST_REQUEST_TIMEOUT: 'VellumOS did not answer the request.'
    };
    elements.errorMessage.textContent = messages[code] || code || 'Unknown error';
    elements.errorMessage.hidden = false;
  }

  function clearError() {
    elements.errorMessage.hidden = true;
    elements.errorMessage.textContent = '';
  }

  function setStage(stageName, label, expression) {
    elements.motionStage.dataset.state = stageName;
    elements.stageLabel.textContent = label;
    elements.rollExpression.textContent = expression || '';
  }

  function applyStatus(status) {
    if (!status || typeof status !== 'object') return;
    state.status = status;
    state.enabled = status.enabled === true;
    elements.enabledToggle.checked = state.enabled;
    elements.serverStatus.textContent = status.readyDevices > 0
      ? 'Ready'
      : (status.registeredDevices > 0 ? 'Phone registered' : 'Connected');
    elements.connectionLight.classList.add('online');
    elements.queueStatus.textContent = String(
      Math.max(0, Number(status.queuedRolls) || 0) + (status.activeChallengeId ? 1 : 0)
    );
    if (!state.activeChallenge && status.activeChallengeId) {
      setStage(state.armed ? 'waiting' : 'idle', state.armed ? 'Shake the phone' : 'Shake source inactive', status.activeExpression || '');
    } else if (!state.activeChallenge && state.armed) {
      setStage('waiting', 'Ready for the next roll', '');
    } else if (!state.activeChallenge) {
      setStage('idle', state.enabled ? 'Shake source inactive' : 'Not enabled', '');
    }
    updateControls();
  }

  function updateControls() {
    if (!state.sensorAvailable) {
      elements.sensorStatus.textContent = 'Unavailable';
      elements.enabledToggle.disabled = true;
      return;
    }
    elements.enabledToggle.disabled = false;
    elements.sensorStatus.textContent = state.armed ? 'Active' : 'Inactive';
  }

  function motionPermissionRequiresGesture() {
    return !!(
      typeof window.DeviceMotionEvent !== 'undefined'
      && typeof window.DeviceMotionEvent.requestPermission === 'function'
    );
  }

  async function requestMotionPermission() {
    if (motionPermissionRequiresGesture()) {
      var permission = await window.DeviceMotionEvent.requestPermission();
      if (permission !== 'granted') throw new Error('MOTION_PERMISSION_DENIED');
    }
  }

  async function setArmed(armed) {
    clearError();
    if (armed) {
      await requestMotionPermission();
      window.addEventListener('devicemotion', onDeviceMotion, { passive: true });
      state.armed = true;
      try {
        await requestHost('coc-app-shake-register', {
          deviceId: state.deviceId,
          label: navigator.userAgentData && navigator.userAgentData.platform
          ? String(navigator.userAgentData.platform) : 'Mobile browser',
          ready: true,
          sensorAvailable: true
        });
        var status = await requestHost('coc-app-shake-preference', { enabled: true });
        applyStatus(status);
      } catch (error) {
        window.removeEventListener('devicemotion', onDeviceMotion);
        state.armed = false;
        requestHost('coc-app-shake-update', {
          ready: false,
          sensorAvailable: state.sensorAvailable
        }).catch(function () {});
        updateControls();
        throw error;
      }
    } else {
      window.removeEventListener('devicemotion', onDeviceMotion);
      state.armed = false;
      resetCollection();
      await requestHost('coc-app-shake-update', {
        ready: false,
        sensorAvailable: state.sensorAvailable
      }).catch(function () {});
      var disabledStatus = await requestHost('coc-app-shake-preference', { enabled: false });
      applyStatus(disabledStatus);
    }
    updateControls();
  }

  function resetGestureCollection() {
    if (state.completionTimer) window.clearTimeout(state.completionTimer);
    state.completionTimer = null;
    state.samples = [];
    state.sampleStartedAt = 0;
    state.peak = 0;
    state.energy = 0;
    state.previousVector = null;
    state.finalizing = false;
    state.gesture = createGestureState(state.shakeEffort);
    elements.motionMeterFill.style.width = '0%';
  }

  function resetCollection() {
    state.activeChallenge = null;
    resetGestureCollection();
    if (state.armed) setStage('waiting', 'Ready for the next roll', '');
  }

  function vectorFromMotion(event) {
    var direct = event.acceleration;
    if (direct && [direct.x, direct.y, direct.z].some(function (value) { return Number.isFinite(value); })) {
      return {
        x: Number(direct.x) || 0,
        y: Number(direct.y) || 0,
        z: Number(direct.z) || 0,
        direct: true
      };
    }
    var gravity = event.accelerationIncludingGravity;
    if (!gravity) return null;
    return {
      x: Number(gravity.x) || 0,
      y: Number(gravity.y) || 0,
      z: Number(gravity.z) || 0,
      direct: false
    };
  }

  function recordMotionSample(event, measured, magnitude, now) {
    if (!state.sampleStartedAt) state.sampleStartedAt = now;
    state.peak = Math.max(state.peak, magnitude);
    state.energy += Math.max(0, magnitude - 0.2);
    if (state.samples.length < MAX_SAMPLES) {
      state.samples.push([
        Math.round((now - state.sampleStartedAt) * 10),
        Math.round(measured.x * 1000),
        Math.round(measured.y * 1000),
        Math.round(measured.z * 1000),
        Math.round((Number(event.interval) || 0) * 10)
      ]);
    }
  }

  function setMotionProgress(percent) {
    elements.motionMeterFill.style.width = Math.max(0, Math.min(100, percent)).toFixed(1) + '%';
  }

  function updateShakePhase(measured, magnitude, now) {
    var gesture = state.gesture;
    var effort = getShakeEffortProfile(gesture.shakeEffort);
    if (!gesture.shakeStartedAt) gesture.shakeStartedAt = now;
    elements.motionStage.dataset.state = 'shaking';
    elements.stageLabel.textContent = 'Shake the phone';

    if (magnitude >= effort.acceleration) {
      var direction = normalizedVector(measured, magnitude);
      var gapMs = gesture.lastStrongAt ? now - gesture.lastStrongAt : 0;
      var reversalGapMs = gesture.lastReversalAt ? now - gesture.lastReversalAt : Number.POSITIVE_INFINITY;
      if (
        gesture.lastStrongDirection
        && gapMs <= SHAKE_REVERSAL_MAX_GAP_MS
        && reversalGapMs >= SHAKE_REVERSAL_MIN_GAP_MS
        && vectorDot(direction, gesture.lastStrongDirection) <= SHAKE_REVERSAL_DOT
      ) {
        gesture.shakeReversals += 1;
        gesture.lastReversalAt = now;
        playShakeClink(magnitude);
      }
      gesture.lastStrongDirection = direction;
      gesture.lastStrongAt = now;
    }

    var shakeDurationMs = Math.max(0, now - gesture.shakeStartedAt);
    var reversalProgress = gesture.shakeReversals / effort.reversals;
    var durationProgress = shakeDurationMs / effort.durationMs;
    setMotionProgress(Math.min(44, Math.min(1, reversalProgress) * 34 + Math.min(1, durationProgress) * 10));
    if (
      gesture.shakeReversals >= effort.reversals
      && shakeDurationMs >= effort.durationMs
      && state.energy >= effort.energy
    ) {
      gesture.phase = 'cast-ready';
      gesture.shakeCompletedAt = now;
      gesture.castArmed = false;
      gesture.castQuietSamples = 0;
      elements.motionStage.dataset.state = 'cast-ready';
      elements.stageLabel.textContent = 'Cast forward and stop';
      setMotionProgress(46);
    }
  }

  function beginCast(measured, magnitude, now) {
    var gesture = state.gesture;
    gesture.phase = 'casting';
    gesture.castDirection = normalizedVector(measured, magnitude);
    gesture.castStartedAt = now;
    gesture.castDurationMs = 0;
    elements.motionStage.dataset.state = 'casting';
    elements.stageLabel.textContent = 'Casting forward';
    setMotionProgress(56);
  }

  function resetCastCandidate() {
    var gesture = state.gesture;
    gesture.phase = 'cast-ready';
    gesture.castArmed = false;
    gesture.castQuietSamples = 0;
    gesture.castDirection = null;
    gesture.castStartedAt = 0;
    gesture.castDurationMs = 0;
    elements.motionStage.dataset.state = 'cast-ready';
    elements.stageLabel.textContent = 'Cast forward and stop';
    setMotionProgress(46);
  }

  function beginSettle(now, brakePeak) {
    var gesture = state.gesture;
    gesture.phase = 'settling';
    gesture.brakeAt = now;
    gesture.brakePeak = Math.max(gesture.brakePeak, Number(brakePeak) || 0);
    gesture.settleStartedAt = 0;
    gesture.settleSamples = 0;
    gesture.tableSoundEndsAt = 0;
    elements.motionStage.dataset.state = 'settling';
    elements.stageLabel.textContent = 'Hold still';
    setMotionProgress(82);
  }

  function updateCastPhase(measured, magnitude, now) {
    var gesture = state.gesture;
    if (gesture.phase === 'cast-ready') {
      if (!gesture.castArmed) {
        if (magnitude <= CAST_QUIET_ACCELERATION) {
          gesture.castQuietSamples += 1;
          if (gesture.castQuietSamples >= CAST_QUIET_SAMPLE_COUNT) {
            gesture.castArmed = true;
          }
        } else {
          gesture.castQuietSamples = 0;
        }
        return;
      }
      if (magnitude >= CAST_LAUNCH_ACCELERATION) beginCast(measured, magnitude, now);
      return;
    }

    var elapsedMs = Math.max(0, now - gesture.castStartedAt);
    gesture.castDurationMs = elapsedMs;
    if (elapsedMs > CAST_MAX_DURATION_MS) {
      resetCastCandidate();
      return;
    }

    setMotionProgress(56 + Math.min(22, elapsedMs / CAST_MIN_DURATION_MS * 14));
    if (
      elapsedMs >= CAST_STOP_FALLBACK_MS
      && magnitude <= SETTLE_ACCELERATION
    ) {
      beginSettle(now, magnitude);
      updateSettlePhase(magnitude, now);
      return;
    }
    if (magnitude < CAST_BRAKE_ACCELERATION || !gesture.castDirection) return;
    var direction = normalizedVector(measured, magnitude);
    var alignment = vectorDot(direction, gesture.castDirection);
    if (elapsedMs < CAST_MIN_DURATION_MS) {
      if (alignment <= CAST_BRAKE_DOT) beginCast(measured, magnitude, now);
      return;
    }
    if (alignment > CAST_BRAKE_DOT) return;

    beginSettle(now, magnitude);
  }

  function scheduleGestureCompletion(now) {
    var gesture = state.gesture;
    if (gesture.phase === 'rolling' || state.completionTimer) return;
    gesture.phase = 'rolling';
    gesture.settleDurationMs = Math.max(0, now - gesture.settleStartedAt);
    gesture.tableSoundEndsAt = now + TABLE_ROLL_DURATION_MS;
    elements.motionStage.dataset.state = 'rolling';
    elements.stageLabel.textContent = 'Dice rolling';
    setMotionProgress(100);
    playTableRollSound();
    var remainingSoundMs = Math.max(0, gesture.tableSoundEndsAt - now);
    state.completionTimer = window.setTimeout(function () {
      state.completionTimer = null;
      var durationMs = Math.max(0, performance.now() - state.sampleStartedAt);
      finalizeContribution(durationMs).catch(showError);
    }, remainingSoundMs);
  }

  function updateSettlePhase(magnitude, now) {
    var gesture = state.gesture;
    if (magnitude <= SETTLE_ACCELERATION) {
      if (!gesture.settleStartedAt) gesture.settleStartedAt = now;
      gesture.settleSamples += 1;
    } else {
      gesture.settleStartedAt = 0;
      gesture.settleSamples = 0;
    }
    var settleDurationMs = gesture.settleStartedAt ? now - gesture.settleStartedAt : 0;
    setMotionProgress(82 + Math.min(16, settleDurationMs / SETTLE_DURATION_MS * 16));
    if (
      settleDurationMs >= SETTLE_DURATION_MS
      && gesture.settleSamples >= SETTLE_SAMPLE_COUNT
    ) {
      scheduleGestureCompletion(now);
    }
  }

  function onDeviceMotion(event) {
    if (!state.armed || !state.activeChallenge || state.finalizing) return;
    var vector = vectorFromMotion(event);
    if (!vector) return;
    var measured = vector;
    if (!vector.direct) {
      if (!state.previousVector) {
        state.previousVector = vector;
        return;
      }
      measured = {
        x: vector.x - state.previousVector.x,
        y: vector.y - state.previousVector.y,
        z: vector.z - state.previousVector.z
      };
      state.previousVector = vector;
    }
    var now = performance.now();
    var magnitude = vectorMagnitude(measured);
    recordMotionSample(event, measured, magnitude, now);
    if (state.gesture.phase === 'shaking') {
      updateShakePhase(measured, magnitude, now);
      return;
    }
    if (state.gesture.phase === 'cast-ready' || state.gesture.phase === 'casting') {
      updateCastPhase(measured, magnitude, now);
      return;
    }
    if (state.gesture.phase === 'settling') {
      updateSettlePhase(magnitude, now);
    }
  }

  async function finalizeContribution(durationMs) {
    if (state.finalizing || !state.activeChallenge) return;
    state.finalizing = true;
    var challenge = state.activeChallenge;
    var samplePayload = JSON.stringify({
      version: 2,
      challengeId: challenge.challengeId,
      gesture: {
        shakeReversals: state.gesture.shakeReversals,
        shakeDurationMs: Math.round(state.gesture.shakeCompletedAt - state.gesture.shakeStartedAt),
        castDurationMs: Math.round(state.gesture.castDurationMs),
        brakePeak: Math.round(state.gesture.brakePeak * 1000) / 1000,
        settleDurationMs: Math.round(state.gesture.settleDurationMs)
      },
      samples: state.samples
    });
    var motionDigest = await sha256Hex(samplePayload);
    var randomBytes = new Uint8Array(32);
    var nonceBytes = new Uint8Array(24);
    window.crypto.getRandomValues(randomBytes);
    window.crypto.getRandomValues(nonceBytes);
    var seedBytes = await deriveClientSeed(challenge.challengeId, motionDigest, randomBytes);
    var seedBase64 = bytesToBase64(seedBytes);
    var nonceBase64 = bytesToBase64(nonceBytes);
    var commitment = await buildCommitment(challenge.challengeId, motionDigest, nonceBase64, seedBase64);
    var secret = {
      seedBase64: seedBase64,
      nonceBase64: nonceBase64,
      motionDigest: motionDigest
    };
    state.secrets.set(challenge.challengeId, secret);
    setStage('collecting', 'Securing contribution', challenge.expression || '');
    try {
      await requestHost('coc-app-shake-commit', {
        challengeId: challenge.challengeId,
        commitment: commitment,
        motionDigest: motionDigest,
        sampleCount: state.samples.length,
        durationMs: Math.round(durationMs),
        peak: Math.round(state.peak * 1000) / 1000,
        energy: Math.round(state.energy * 1000) / 1000
      });
    } catch (error) {
      state.secrets.delete(challenge.challengeId);
      state.finalizing = false;
      throw error;
    }
  }

  async function revealContribution(message) {
    var challengeId = String(message.challengeId || '');
    var secret = state.secrets.get(challengeId);
    if (!secret) {
      showError('SHAKE_REVEAL_NOT_AVAILABLE');
      return;
    }
    try {
      await requestHost('coc-app-shake-reveal', Object.assign({
        challengeId: challengeId
      }, secret));
      state.secrets.delete(challengeId);
    } catch (error) {
      showError(error);
    }
  }

  function handleShakeEvent(message) {
    var type = String(message && message.type || '');
    if (type === 'SHAKE_ENTROPY_REQUEST') {
      if (state.activeChallenge && state.activeChallenge.challengeId === message.challengeId) return;
      state.activeChallenge = message;
      resetGestureCollection();
      elements.queueStatus.textContent = String(Math.max(1, Number(elements.queueStatus.textContent) || 0));
      setStage(state.armed ? 'waiting' : 'idle', state.armed ? 'Shake the phone' : 'Shake source inactive', message.expression || '');
      return;
    }
    if (type === 'SHAKE_ENTROPY_REVEAL_REQUEST') {
      revealContribution(message);
      return;
    }
    if (type === 'SHAKE_ENTROPY_ACCEPTED') {
      if (!state.activeChallenge || state.activeChallenge.challengeId === message.challengeId) {
        setStage('accepted', 'Contribution accepted', state.activeChallenge && state.activeChallenge.expression || '');
        state.activeChallenge = null;
        state.finalizing = false;
        elements.motionMeterFill.style.width = '100%';
        window.setTimeout(function () {
          if (!state.activeChallenge) resetCollection();
        }, 1200);
      }
      refreshRegistration();
      return;
    }
    if (type === 'SHAKE_ENTROPY_FAILED') {
      if (!state.activeChallenge || state.activeChallenge.challengeId === message.challengeId) {
        resetCollection();
      }
      showError(message.error || 'SHAKE_ENTROPY_FAILED');
    }
  }

  async function refreshRegistration() {
    try {
      var status = await requestHost('coc-app-shake-register', {
        deviceId: state.deviceId,
        label: 'Mobile browser',
        ready: state.armed,
        sensorAvailable: state.sensorAvailable
      });
      applyStatus(status);
      clearError();
    } catch (error) {
      elements.connectionLight.classList.remove('online');
      elements.serverStatus.textContent = 'No connection';
      showError(error);
    }
  }

  function scheduleHeartbeat() {
    window.clearTimeout(state.heartbeatTimer);
    state.heartbeatTimer = window.setTimeout(function beat() {
      refreshRegistration().finally(function () {
        state.heartbeatTimer = window.setTimeout(beat, DEVICE_HEARTBEAT_MS);
      });
    }, DEVICE_HEARTBEAT_MS);
  }

  window.addEventListener('message', function (event) {
    var target = hostTarget();
    if (target && event.source !== target) return;
    var data = event.data;
    if (!data || typeof data.type !== 'string') return;
    if (data.type === 'coc-host-shake-result') {
      resolveHostRequest(data);
      return;
    }
    if (data.type === 'coc-host-error' && data.requestId) {
      resolveHostRequest({
        requestId: data.requestId,
        success: false,
        error: data.error || data.decisionCode || 'VELLUM_HOST_ERROR'
      });
      return;
    }
    if (data.type === 'coc-host-shake-event') {
      handleShakeEvent(data.message || {});
      return;
    }
    if (data.type === 'coc-host-health-ping') {
      var target = hostTarget();
      if (target) target.postMessage({
        type: 'coc-app-health-pong',
        requestId: data.requestId || null
      }, '*');
      return;
    }
    if (data.type === 'coc-host-lifecycle' && data.state === 'active') {
      refreshRegistration();
    }
  });

  elements.enabledToggle.addEventListener('change', function () {
    if (elements.enabledToggle.checked) {
      setArmed(true).catch(function (error) {
        elements.enabledToggle.checked = false;
        state.enabled = false;
        showError(error);
        updateControls();
      });
    } else {
      setArmed(false).catch(showError);
    }
  });

  elements.shakeEffort.addEventListener('input', function () {
    renderShakeEffort(elements.shakeEffort.value);
  });

  elements.shakeEffort.addEventListener('change', function () {
    applyShakeEffort(elements.shakeEffort.value);
  });

  function releaseDeviceRegistration() {
    window.removeEventListener('devicemotion', onDeviceMotion);
    window.clearTimeout(state.heartbeatTimer);
    if (state.completionTimer) window.clearTimeout(state.completionTimer);
    state.completionTimer = null;
    if (state.audioContext && state.audioContext.state !== 'closed') {
      state.audioContext.close().catch(function () {});
    }
    var target = hostTarget();
    if (target && state.armed) {
      target.postMessage({
        type: 'coc-app-shake-update',
        ready: false,
        sensorAvailable: state.sensorAvailable
      }, '*');
    }
    state.armed = false;
  }

  window.addEventListener('pagehide', releaseDeviceRegistration);
  window.addEventListener('beforeunload', releaseDeviceRegistration);
  window.addEventListener('pointerdown', unlockDiceAudio, { passive: true });
  window.addEventListener('touchstart', unlockDiceAudio, { passive: true });

  var initialTarget = hostTarget();
  if (initialTarget) {
    initialTarget.postMessage({
      type: 'coc-app-health-ready',
      heartbeat: true,
      version: VERSION
    }, '*');
  }
  if (new URLSearchParams(window.location.search).has('playwright')) {
    window.__shakeToRollTestState = function () {
      return {
        phase: state.gesture.phase,
        shakeEffort: state.shakeEffort,
        shakeEffortProfile: getShakeEffortProfile(state.gesture.shakeEffort),
        shakeReversals: state.gesture.shakeReversals,
        shakeStartedAt: state.gesture.shakeStartedAt,
        shakeCompletedAt: state.gesture.shakeCompletedAt,
        castArmed: state.gesture.castArmed,
        castStartedAt: state.gesture.castStartedAt,
        castDurationMs: state.gesture.castDurationMs,
        sampleCount: state.samples.length,
        energy: state.energy,
        audioState: state.audioContext ? state.audioContext.state : 'uninitialized',
        audioClinks: state.audioSequence,
        audioTableRolls: state.audioTableRolls
      };
    };
  }
  renderShakeEffort(state.shakeEffort);
  updateControls();
  refreshRegistration().then(function () {
    if (!state.sensorAvailable || state.armed || motionPermissionRequiresGesture()) return null;
    return setArmed(true);
  }).catch(function (error) {
    elements.enabledToggle.checked = false;
    state.enabled = false;
    showError(error);
    updateControls();
  }).finally(scheduleHeartbeat);
}());
