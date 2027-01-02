(function (root) {
  'use strict';

  var COMMAND_TYPE = 'vellum-amiga-command';
  var EVENT_TYPE = 'vellum-amiga-event';
  var queue = [];
  var runtimeReady = false;
  var lastRunState = null;
  var lastAudioState = null;

  function parentPost(message) {
    try {
      root.parent.postMessage(Object.assign({ type: EVENT_TYPE }, message), '*');
    } catch (err) {
      console.error(err);
    }
  }

  function asBytes(value) {
    if (!value) return null;
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (ArrayBuffer.isView(value)) {
      return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    }
    return null;
  }

  function legacyPost(payload) {
    root.postMessage(payload, '*');
  }

  function runScript(script) {
    legacyPost({ cmd: 'script', script: script });
  }

  function applyMachinePreset(command) {
    var preset = command.machinePreset || {};
    var script = [
      "(function(){",
      "var preset = " + JSON.stringify(preset) + ";",
      "function cfg(key, value) { if (value !== undefined && value !== null && typeof wasm_configure === 'function') wasm_configure(key, String(value)); }",
      "cfg('AGNUS_REVISION', preset.agnus);",
      "cfg('DENISE_REVISION', preset.denise);",
      "cfg('CHIP_RAM', preset.chipRam);",
      "cfg('SLOW_RAM', preset.slowRam);",
      "cfg('FAST_RAM', preset.fastRam);",
      "cfg('CPU_REVISION', preset.cpu);",
      "if (typeof wasm_power_on === 'function') wasm_power_on(1);",
      "})()"
    ].join('');
    runScript(script);
    parentPost({ event: 'machineConfigured', machine: command.machine || '' });
  }

  function closeInternalDialogs() {
    try {
      if (root.jQuery) {
        root.jQuery('#modal_roms,#modal_settings,#modal_reset').modal('hide');
      }
    } catch (err) {
      parentPost({ event: 'error', message: err.message });
    }
  }

  function sendLoad(command) {
    var payload = { cmd: 'load' };
    var rom = asBytes(command.romBuffer);
    var ext = asBytes(command.extRomBuffer);
    var media = asBytes(command.mediaBuffer);
    if (rom) payload.kickstart_rom = rom;
    if (ext) payload.kickstart_ext = ext;
    if (media && command.mediaName) {
      payload.file_name = String(command.mediaName);
      payload.file = media;
    }
    legacyPost(payload);
  }

  function handle(command) {
    switch (command.cmd) {
      case 'boot':
        closeInternalDialogs();
        applyMachinePreset(command);
        sendLoad(command);
        parentPost({ event: 'bootCommandAccepted' });
        break;
      case 'loadMedia':
        closeInternalDialogs();
        sendLoad(command);
        parentPost({ event: 'mediaCommandAccepted', mediaName: command.mediaName || '' });
        break;
      case 'loadRom':
        closeInternalDialogs();
        sendLoad(command);
        parentPost({ event: 'romCommandAccepted' });
        break;
      case 'reset':
        runScript("setTimeout(release_modifiers,0); wasm_reset(); if(!is_running()) app.button_run_click();");
        break;
      case 'runPause':
        legacyPost('button_run()');
        break;
      case 'warp':
        runScript("action('toggle_warp')");
        break;
      case 'audio':
        legacyPost('toggle_audio()');
        break;
      case 'keyboard':
        runScript("action('keyboard')");
        break;
      case 'openZip':
        legacyPost('open_zip()');
        break;
      case 'snapshotTools':
        runScript("action('take_snapshot')");
        break;
      case 'pollState':
        legacyPost('poll_state');
        break;
      case 'focus':
        try {
          var canvas = root.document.getElementById('canvas');
          if (canvas) canvas.focus();
        } catch (err) {
          parentPost({ event: 'error', message: err.message });
        }
        break;
      case 'closeDialogs':
        closeInternalDialogs();
        break;
      default:
        parentPost({ event: 'error', message: 'Unknown vAmiga command: ' + command.cmd });
        break;
    }
  }

  function flushQueue() {
    if (!runtimeReady) return;
    while (queue.length) {
      handle(queue.shift());
    }
  }

  function accept(command) {
    if (!command || command.type !== COMMAND_TYPE) return;
    if (!runtimeReady && command.cmd !== 'pollState' && command.cmd !== 'focus') {
      if (command.cmd === 'boot') {
        queue = queue.filter(function (item) {
          return item.cmd !== 'boot';
        });
      }
      queue.push(command);
      parentPost({ event: 'queued', cmd: command.cmd, queueLength: queue.length });
      return;
    }
    handle(command);
  }

  root.addEventListener('message', function (event) {
    if (event.source === root.parent && event.origin === location.origin) accept(event.data);
  });

  root.addEventListener('message', function (event) {
    if (!event.data || typeof event.data !== 'object') return;
    if (event.data.msg === 'render_run_state') {
      lastRunState = !!event.data.value;
      parentPost({
        event: 'state',
        running: lastRunState,
        warping: !!event.data.is_warping,
        audio: lastAudioState
      });
    } else if (event.data.msg === 'render_current_audio_state') {
      lastAudioState = event.data.value || 'unknown';
      parentPost({
        event: 'audio',
        audio: lastAudioState,
        running: lastRunState
      });
    } else if (event.data.msg === 'hide_zip_folder') {
      parentPost({ event: 'zipUnavailable' });
    }
  });

  root.setInterval(closeInternalDialogs, 750);

  function probeRuntimeReady() {
    if (!runtimeReady && typeof root.wasm_loadfile === 'function' && typeof root.wasm_reset === 'function') {
      runtimeReady = true;
      parentPost({ event: 'ready' });
      flushQueue();
    }
    root.setTimeout(probeRuntimeReady, runtimeReady ? 1000 : 100);
  }

  parentPost({ event: 'bridgeReady' });
  probeRuntimeReady();
})(window);
