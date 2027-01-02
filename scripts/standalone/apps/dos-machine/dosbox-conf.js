(function (root) {
  'use strict';

  function normalizeBatchLines(text) {
    return String(text || '')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .split('\n')
      .map(function (line) { return line.trimRight(); })
      .filter(function (line) { return line.length > 0; });
  }

  function buildStartupBatch(config, preset, options) {
    var waitForStagedImport = !!(options && options.waitForStagedImport);
    var launchLines = normalizeBatchLines(config.launchCommand);
    var hasProgram = !!config.programDir;
    var lines = [
      '@ECHO OFF',
      'CLS',
      'PROMPT $P$G'
    ];

    if (waitForStagedImport) {
      lines.push('ECHO Loading staged files...');
      lines.push(':VELLUM_WAIT');
      lines.push('MOUNT -U C:');
      lines.push('MOUNT C .');
      lines.push('IF EXIST \\__VELLUM_READY__.TAG GOTO VELLUM_READY');
      lines.push('GOTO VELLUM_WAIT');
      lines.push(':VELLUM_READY');
      lines.push('DEL \\__VELLUM_READY__.TAG >NUL');
    }

    if (preset.id === 'dos-app') {
      if (hasProgram) {
        lines.push('C:');
        lines.push('CD \\APP');
        if (launchLines.length) {
          Array.prototype.push.apply(lines, launchLines);
        } else {
          lines.push('CLS');
        }
      } else {
        lines.push('C:');
        lines.push('CLS');
      }
    } else {
      lines.push('C:');
      lines.push('CLS');
    }
    return lines.join('\r\n') + '\r\n';
  }

  function buildDosboxConf(config, preset) {
    var cpuPreset = String((config && config.cpuPreset) || 'auto');
    var cpuCore = String((config && config.cpuCore) || 'auto');
    var audioEnabled = !config || config.audioEnabled !== false;
    var sbType = String((config && config.sbType) || 'sb16');
    var mpu401 = String((config && config.mpu401) || 'intelligent');
    var graphicsMachine = String((config && config.graphicsMachine) || 'svga_s3');
    var frameskip = Number((config && config.frameskip) || 0);
    var aspectCorrection = !!(config && config.aspectCorrection);
    var renderOutput = String((config && config.renderOutput) || 'surface');
    var renderScaler = String((config && config.renderScaler) || 'none');
    var ipxEnabled = !!(config && config.ipxEnabled);
    var cpuCycles = 'auto';
    if (!/^(none|sb1|sb2|sbpro1|sbpro2|sb16)$/i.test(sbType)) {
      sbType = 'sb16';
    }
    if (!/^(none|uart|intelligent)$/i.test(mpu401)) {
      mpu401 = 'intelligent';
    }
    if (!/^(svga_s3|vesa_nolfb|vgaonly|ega|cga|tandy|hercules)$/i.test(graphicsMachine)) {
      graphicsMachine = 'svga_s3';
    }
    if (!/^(surface|overlay|opengl|openglnb|ddraw)$/i.test(renderOutput)) {
      renderOutput = 'surface';
    }
    if (!/^(none|normal2x|normal3x|advmame2x|advmame3x|hq2x|hq3x|tv2x|scan2x)$/i.test(renderScaler)) {
      renderScaler = 'none';
    }
    if (!isFinite(frameskip) || frameskip < 0) frameskip = 0;
    if (frameskip > 5) frameskip = 5;
    frameskip = Math.round(frameskip);
    if (cpuPreset === 'slow') {
      if (cpuCore === 'auto') cpuCore = 'normal';
      cpuCycles = '3000';
    } else if (cpuPreset === 'normal') {
      if (cpuCore === 'auto') cpuCore = 'normal';
      cpuCycles = '12000';
    } else if (cpuPreset === 'fast') {
      if (cpuCore === 'auto') cpuCore = 'auto';
      cpuCycles = 'max 85%';
    }
    var lines = [
      '[dosbox]',
      'machine=' + graphicsMachine.toLowerCase(),
      '',
      '[sdl]',
      'fullscreen=false',
      'output=' + renderOutput.toLowerCase(),
      '',
      '[render]',
      'aspect=' + (aspectCorrection ? 'true' : 'false'),
      'frameskip=' + frameskip,
      'scaler=' + renderScaler.toLowerCase(),
      '',
      '[mixer]',
      'nosound=' + (audioEnabled ? 'false' : 'true'),
      'rate=22050',
      'blocksize=1024',
      'prebuffer=20',
      '',
      '[dos]',
      'xms=' + (((config && config.xms) !== false) ? 'true' : 'false'),
      'ems=' + (((config && config.ems) !== false) ? 'true' : 'false'),
      'umb=' + (((config && config.umb) !== false) ? 'true' : 'false'),
      '',
      '[cpu]',
      'core=' + cpuCore,
      'cycles=' + cpuCycles,
      '',
      '[speaker]',
      'pcspeaker=' + (((config && config.pcSpeaker) !== false) ? 'true' : 'false'),
      '',
      '[sblaster]',
      'sbtype=' + sbType.toLowerCase(),
      'sbbase=220',
      'irq=7',
      'dma=1',
      'hdma=5',
      'mixer=true',
      'oplmode=auto',
      'oplemu=default',
      'oplrate=22050',
      '',
      '[gus]',
      'gus=' + (((config && config.gus) === true) ? 'true' : 'false'),
      '',
      '[midi]',
      'mpu401=' + mpu401.toLowerCase(),
      '',
      '[ipx]',
      'ipx=' + (ipxEnabled ? 'true' : 'false'),
      '',
      '[autoexec]',
      'mount c .',
      'c:',
      'CALL START.BAT'
    ];
    return lines.join('\n');
  }

  function buildBootFiles(config, preset, options) {
    var encoder = new TextEncoder();
    var waitForStagedImport = !!(options && options.waitForStagedImport);
    var readme = [
      'Vellum DOS Machine',
      '',
      'This build uses a bundled local js-dos runtime.',
      'Your selected Home shared folder is loaded into C:\\SHARED.',
      'Your selected Home program folder is loaded into C:\\APP.',
      waitForStagedImport ? 'Large Home files are streamed into DOS after boot before START.BAT continues.' : 'Program files are bundled before boot.',
      'Use the menu bar to change program folders, launch script, and sync behavior.'
    ].join('\r\n') + '\r\n';

    return [
      { path: 'README.TXT', contents: encoder.encode(readme) },
      { path: 'START.BAT', contents: encoder.encode(buildStartupBatch(config, preset, options)) }
    ];
  }

  root.DosMachineConf = {
    buildDosboxConf: buildDosboxConf,
    buildBootFiles: buildBootFiles
  };
})(window);
