let state = null;
let currentProof = null;
let currentProofVerification = null;
const policyDirtyFields = new Set();
let policyDirtyTrackingInstalled = false;
let dashboardLoadGeneration = 0;
let pendingPrimarySourcePolicy = null;
let latestPairingSecret = '';
const policyControlIds = [
    'enabled',
    'required',
    'allowDegradedSlFallback',
    'allowCryptoOnlyFallback',
    'topPairAgentBtn',
    'topAddAgentBtn',
    'serverSeedSourceMode',
    'serverAudioFallbackMode',
    'minSources',
    'minExternalSources',
    'minAudioQualityToCount',
    'maxRounds',
    'commitTimeoutMs',
    'revealTimeoutMs'
];
const primarySourcePolicyControlIds = [
    'allowCryptoOnlyFallback',
    'serverSeedSourceMode',
    'serverAudioFallbackMode'
];

onClick('refreshBtn', load);
onClick('topPairAgentBtn', focusPairAgent);
onClick('topAddAgentBtn', focusAddAgent);
onClick('topProofsBtn', focusProofs);
onClick('savePolicyBtn', savePolicy);
onClick('savePrimarySourceBtn', savePrimarySourcePolicy);
onClick('addAgentBtn', addAgent);
onClick('createPairingBtn', createPairing);
onClick('copyInstallCommandBtn', copyInstallCommand);
onClick('selectInstallCommandBtn', selectInstallCommand);

function onClick(id, handler) {
  const el = document.getElementById(id);
  if (el) el.addEventListener('click', handler);
}

function installPolicyDirtyTracking() {
  if (policyDirtyTrackingInstalled) return;
  policyDirtyTrackingInstalled = true;
  policyControlIds.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    const mark = () => {
      policyDirtyFields.add(id);
      if (primarySourcePolicyControlIds.indexOf(id) !== -1) pendingPrimarySourcePolicy = null;
    };
    el.addEventListener('input', mark);
    el.addEventListener('change', mark);
  });
}

function clearPolicyDirty(ids) {
  ids.forEach(id => policyDirtyFields.delete(id));
}

function snapshotPolicyControls(ids) {
  const snapshot = {};
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    snapshot[id] = el.type === 'checkbox' ? { checked: el.checked } : { value: el.value };
  });
  return snapshot;
}

function restorePolicyControls(snapshot) {
  Object.keys(snapshot || {}).forEach(id => {
    const el = document.getElementById(id);
    const item = snapshot[id];
    if (!el || !item) return;
    if (Object.prototype.hasOwnProperty.call(item, 'checked')) {
      el.checked = !!item.checked;
    } else {
      el.value = String(item.value);
    }
  });
}

function nonPrimaryPolicyControlIds() {
  return policyControlIds.filter(id => primarySourcePolicyControlIds.indexOf(id) === -1);
}

function markPrimarySourcePolicyDirty() {
  primarySourcePolicyControlIds.forEach(id => policyDirtyFields.add(id));
}

function setPrimarySourcePolicyControls(policy) {
  setChecked('allowCryptoOnlyFallback', !!(policy && policy.allowCryptoOnlyFallback));
  setValue('serverSeedSourceMode', (policy && policy.serverSeedSourceMode) || 'crypto-plus-audio-preferred');
  setValue('serverAudioFallbackMode', (policy && policy.serverAudioFallbackMode) || 'progressive');
}

function primarySourcePolicyMatches(policy, expected) {
  if (!policy || !expected) return false;
  return !!policy.allowCryptoOnlyFallback === !!expected.allowCryptoOnlyFallback &&
    String(policy.serverSeedSourceMode || 'crypto-plus-audio-preferred') === String(expected.serverSeedSourceMode || 'crypto-plus-audio-preferred') &&
    String(policy.serverAudioFallbackMode || 'progressive') === String(expected.serverAudioFallbackMode || 'progressive');
}

function setPolicyValueFromServer(id, value) {
  if (policyDirtyFields.has(id)) return;
  setValue(id, value);
}

function setPolicyCheckedFromServer(id, value) {
  if (policyDirtyFields.has(id)) return;
  setChecked(id, value);
}

async function api(path, options) {
  const init = Object.assign({ cache: 'no-store', credentials: 'same-origin' }, options || {});
  if (init.method && init.method !== 'GET') {
    init.headers = Object.assign({}, init.headers, { 'X-TSim-Request': '1' });
  }
  const res = await fetch(path, init);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) {}
  if (!res.ok) {
    let message = (data && data.error) || text || res.statusText;
    if (data && data.session) {
      message += ' (session: ' + JSON.stringify(data.session) + ')';
    }
    throw new Error(message);
  }
  return data;
}

async function load() {
  const generation = ++dashboardLoadGeneration;
  try {
    const nextState = await api('/api/entropy/dashboard?tid=' + Date.now());
    if (generation !== dashboardLoadGeneration) return;
    state = nextState;
    render();
  } catch (error) {
    if (generation !== dashboardLoadGeneration) return;
    document.getElementById('status').innerHTML = '<span class="bad">Unavailable: ' + esc(error.message) + '</span>';
  }
}

function render() {
  installPolicyDirtyTracking();
  const v = state.verifiable || {};
  const p = v.policy || {};
  const primary = v.primarySource || {};
  const connected = typeof v.connectedAgentCount === 'number' ? v.connectedAgentCount : (v.connectedAgents || []).length;
  const highConnected = typeof v.highAssuranceConnectedCount === 'number'
    ? v.highAssuranceConnectedCount
    : (v.agentDetails || []).filter(a => a.connected && a.highAssurance).length;
  const ok = v.enabled && highConnected >= (p.minExternalSources || 0);
  let statusHtml = '<span class="tag ' + (v.enabled ? (ok ? 'good' : 'warn') : 'bad') + '">' + (v.enabled ? 'enabled' : 'disabled') + '</span> ';
  if (state.isAdmin) {
    statusHtml +=
      'high external ' + highConnected + '/' + (p.minExternalSources || 0) +
      ' | connected ' + connected +
      (p.allowDegradedSlFallback ? ' | <span class="tag warn">SL fallback allowed</span>' : '') +
      (p.allowCryptoOnlyFallback ? ' | <span class="tag warn">TSim primary fallback allowed</span>' : '') +
      ' | min agent audio ' + esc(p.minAudioQualityToCount || 'none') +
      ' | server <span class="key">' + esc(v.serverPublicKeyFingerprint || '-') + '</span>' +
      '<br>TSim primary source: <span class="tag good">' + esc(primary.entropySources || 'os') + '</span> ' +
      '<span class="muted">' + renderPrimarySummary(primary) + '</span>' +
      (v.runtimeConfigFile ? '<br>Runtime config: <span class="key">' + esc(v.runtimeConfigFile) + '</span>' : '') +
      (v.runtimeConfigDiagnostics ? '<br>Persistence: <span class="tag ' + (v.runtimeConfigDiagnostics.fileMatchesMemory ? 'good' : 'bad') + '">' + (v.runtimeConfigDiagnostics.fileMatchesMemory ? 'saved' : 'NOT SAVED') + '</span>' : '') +
      (v.apiVersion ? '<br>Entropy API: <span class="key">' + esc(v.apiVersion) + '</span>' : '') +
      '<br>Session: ' + esc((state.session && (state.session.username || state.session.displayName)) || '-') +
      ' | admin: yes' +
      '<br><span class="key">Policy status does not block adding agents.</span>';
  } else {
    statusHtml +=
      'connected sources ' + connected +
      ' | high external ' + highConnected + '/' + (p.minExternalSources || 0) +
      (p.allowCryptoOnlyFallback ? ' | <span class="tag warn">fallback allowed</span>' : '') +
      '<br>TSim primary source: <span class="tag good">' + esc(primary.entropySources || 'os') + '</span>' +
      '<br><span class="muted">You can install the CMD agent here. An SL/Admin must pair and enable it before it counts as a verified source.</span>';
  }
  document.getElementById('status').innerHTML = statusHtml;

  document.getElementById('policySection').hidden = !state.isAdmin;
  document.getElementById('registerSection').hidden = !state.isAdmin;
  document.getElementById('pairingSection').hidden = !state.isAdmin;
  const agentsSection = document.getElementById('agentsSection');
  if (agentsSection) agentsSection.hidden = !state.isAdmin;
  const debugReportsSection = document.getElementById('debugReportsSection');
  if (debugReportsSection) debugReportsSection.hidden = !state.isAdmin;
  const topPair = document.getElementById('topPairAgentBtn');
  if (topPair) topPair.hidden = !state.isAdmin;
  const topAdd = document.getElementById('topAddAgentBtn');
  if (topAdd) topAdd.hidden = !state.isAdmin;
  const psInstallerLink = document.getElementById('downloadPsInstaller');
  if (psInstallerLink) psInstallerLink.hidden = !state.isAdmin;
  const zipInstallerLink = document.getElementById('downloadZipPackage');
  if (zipInstallerLink) zipInstallerLink.hidden = !state.isAdmin;
  const hint = document.getElementById('adminHintSection');
  if (hint) hint.hidden = !!state.isAdmin;
  if (hint && !state.isAdmin) {
    const sessionName = (state.session && (state.session.username || state.session.displayName)) || '-';
    hint.innerHTML = '<h2>Admin Required</h2><p>Agent pairing, policy and trust controls require a TSim GM/admin session. Current server session: ' + esc(sessionName) + '.</p>';
  }
  setPolicyCheckedFromServer('enabled', !!v.enabled);
  setPolicyCheckedFromServer('required', !!v.required);
  setPolicyCheckedFromServer('allowDegradedSlFallback', !!p.allowDegradedSlFallback);
  setPolicyCheckedFromServer('allowCryptoOnlyFallback', !!p.allowCryptoOnlyFallback);
  setPolicyValueFromServer('serverSeedSourceMode', p.serverSeedSourceMode || 'crypto-plus-audio-preferred');
  setPolicyValueFromServer('serverAudioFallbackMode', p.serverAudioFallbackMode || 'progressive');
  if (pendingPrimarySourcePolicy) {
    if (primarySourcePolicyMatches(p, pendingPrimarySourcePolicy)) {
      pendingPrimarySourcePolicy = null;
      clearPolicyDirty(primarySourcePolicyControlIds);
    } else {
      markPrimarySourcePolicyDirty();
      setPrimarySourcePolicyControls(pendingPrimarySourcePolicy);
    }
  }
  setPolicyValueFromServer('minSources', p.minSources || 2);
  setPolicyValueFromServer('minExternalSources', p.minExternalSources || 1);
  setPolicyValueFromServer('minAudioQualityToCount', p.minAudioQualityToCount || 'none');
  setPolicyValueFromServer('maxRounds', p.maxRounds || 3);
  setPolicyValueFromServer('commitTimeoutMs', p.commitTimeoutMs || 1000);
  setPolicyValueFromServer('revealTimeoutMs', p.revealTimeoutMs || 1000);
  setAdminControlsEnabled(!!state.isAdmin);
  if (state.isAdmin) {
    renderPairings(v.pairings || []);
    renderAgents(v.agentDetails || [], v.recentAuthFailures || []);
    renderDebugReports(v.recentDebugReports || []);
  }
  renderProofs(v.recentProofs || []);
  renderDeployCommand();
}

function setAdminControlsEnabled(enabled) {
  const ids = [
    'enabled',
    'required',
    'allowDegradedSlFallback',
    'allowCryptoOnlyFallback',
    'serverSeedSourceMode',
    'serverAudioFallbackMode',
    'savePrimarySourceBtn',
    'minSources',
    'minExternalSources',
    'minAudioQualityToCount',
    'maxRounds',
    'commitTimeoutMs',
    'revealTimeoutMs',
    'savePolicyBtn',
    'pairLabel',
    'pairRole',
    'pairTtlMinutes',
    'createPairingBtn',
    'agentId',
    'agentRole',
    'publicKey',
    'addAgentBtn'
  ];
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = !enabled;
  });
}

function focusPairAgent() {
  const section = document.getElementById('pairingSection');
  if (section && section.scrollIntoView) section.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const input = document.getElementById('pairLabel');
  if (input && !input.disabled) input.focus();
}

function focusAddAgent() {
  const section = document.getElementById('registerSection');
  if (section && section.scrollIntoView) section.scrollIntoView({ behavior: 'smooth', block: 'center' });
  const input = document.getElementById('agentId');
  if (input && !input.disabled) input.focus();
}

function focusProofs() {
  const section = document.getElementById('proofsSection');
  if (section && section.scrollIntoView) section.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderDeployCommand() {
  const el = document.getElementById('installCommand');
  if (!el) return;
  el.value = buildInstallCommand(latestPairingSecret);
  setInstallerLinks(latestPairingSecret);
  const hint = document.getElementById('installCommandHint');
  if (hint) {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(location.hostname || '');
    hint.innerHTML = local
      ? '<span class="warn">This command uses localhost. For another PC, open Entropy Admin with the TSim server IP/hostname first, then copy the command.</span>'
      : 'Uses this page origin: <span class="key">' + esc(location.origin) + '</span>';
  }
}

function buildInstallCommand(pairingSecret) {
  const scriptUrl = location.origin + '/api/entropy/agent-install.ps1' + (pairingSecret ? '?pairing=' + encodeURIComponent(pairingSecret) : '');
  return "powershell -NoProfile -ExecutionPolicy Bypass -Command \"$u='" + scriptUrl + "'; $f=Join-Path $env:TEMP 'install-tsim-entropy-agent.ps1'; Invoke-WebRequest -UseBasicParsing -Uri $u -OutFile $f; & powershell -NoProfile -ExecutionPolicy Bypass -File $f\"";
}

function setInstallerLinks(pairingSecret) {
  const suffix = pairingSecret ? '?pairing=' + encodeURIComponent(pairingSecret) : '';
  const cmd = document.getElementById('downloadCmdInstaller');
  const ps = document.getElementById('downloadPsInstaller');
  if (cmd) cmd.href = '/api/entropy/agent-install.cmd' + suffix;
  if (ps) ps.href = '/api/entropy/agent-install.ps1' + suffix;
}

function selectInstallCommand() {
  const el = document.getElementById('installCommand');
  if (!el) return;
  el.focus();
  el.select();
  message('Command selected. Press Ctrl+C if browser clipboard is blocked.');
}

async function copyInstallCommand() {
  const command = buildInstallCommand(latestPairingSecret);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(command);
    } else {
      const ta = document.createElement('textarea');
      ta.value = command;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    message('Install command copied.');
  } catch (error) {
    message('Copy failed. Select the command manually.');
  }
}

function renderPairings(pairings) {
  const container = document.getElementById('pairings');
  if (!container) return;
  if (!pairings || !pairings.length) {
    container.innerHTML = '<p class="muted">No pairing sessions yet.</p>';
    return;
  }
  let html = '<h3>Pairing Sessions</h3><table><thead><tr><th>Code</th><th>Label / Role</th><th>Status</th><th>Claimed</th><th>Action</th></tr></thead><tbody>';
  for (const p of pairings.slice(0, 10)) {
    const cls = p.status === 'pending' ? 'warn' : (p.status === 'used' ? 'good' : 'bad');
    html += '<tr><td><span class="key">' + esc(p.pairingId || '-') + '</span><br><span class="muted">expires ' + esc(p.expiresAt || '-') + '</span></td>';
    html += '<td>' + esc(p.label || '-') + '<br><span class="tag">' + esc(p.role || 'node-high') + '</span></td>';
    html += '<td><span class="tag ' + cls + '">' + esc(p.status || '-') + '</span><br><span class="muted">by ' + esc(p.createdBy || '-') + '</span></td>';
    html += '<td>' + esc(p.claimedAgentId || '-') + (p.claimedFingerprint ? '<br><span class="key">' + esc(p.claimedFingerprint) + '</span>' : '') + '</td><td>';
    if (state.isAdmin && p.status === 'pending') html += '<button onclick="cancelPairing(&quot;' + escAttr(p.pairingId || '') + '&quot;)">Cancel</button>';
    else html += '-';
    html += '</td></tr>';
  }
  html += '</tbody></table>';
  container.innerHTML = html;
}

async function createPairing() {
  try {
    const result = await api('/api/entropy/pairings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        label: value('pairLabel'),
        role: value('pairRole') || 'node-high',
        ttlMinutes: getNumber('pairTtlMinutes', 10)
      })
    });
    latestPairingSecret = result.pairingCode || result.pairingSecret || '';
    const pairing = result.pairing || {};
    const install = result.install || {};
    document.getElementById('pairingResult').innerHTML =
      '<p><span class="tag good">Pairing code created</span> <span class="key">' + esc(latestPairingSecret) + '</span></p>' +
      '<p class="muted">Use this within ' + esc(pairing.expiresAt || '') + '. It can be used once.</p>' +
      '<textarea readonly onclick="this.select()">' + esc(install.installCommand || buildInstallCommand(latestPairingSecret)) + '</textarea>' +
      '<p><a class="buttonlink" href="' + escAttr(install.cmdUrl || ('/api/entropy/agent-install.cmd?pairing=' + encodeURIComponent(latestPairingSecret))) + '">Download Paired CMD Installer</a> ' +
      '<a class="buttonlink" href="' + escAttr(install.psUrl || ('/api/entropy/agent-install.ps1?pairing=' + encodeURIComponent(latestPairingSecret))) + '">Download Paired PS Installer</a></p>';
    renderDeployCommand();
    message('Pairing code created. Run the paired installer on the agent PC.');
    load();
  } catch (error) { message(error.message); }
}

async function cancelPairing(pairingId) {
  try {
    await api('/api/entropy/pairings/' + encodeURIComponent(pairingId) + '/cancel', { method: 'POST' });
    message('Pairing cancelled.');
    load();
  } catch (error) { message(error.message); }
}

function renderAgents(agents, authFailures) {
  authFailures = authFailures || [];
  if (!agents.length) {
    document.getElementById('agents').innerHTML = 'No agents configured.' + renderRecentAuthFailures(authFailures);
    return;
  }
  let html = '<table><thead><tr><th>Agent</th><th>Status</th><th>Role</th><th>Fingerprint</th><th>Action</th></tr></thead><tbody>';
  for (const a of agents) {
    const status = a.connected ? 'connected' : (a.enabled ? 'waiting' : 'disabled');
    const cls = a.connected ? 'good' : (a.enabled ? 'warn' : 'bad');
    html += '<tr><td>' + esc(a.id) + '</td><td><span class="tag ' + cls + '">' + status + '</span></td>';
    html += '<td>' + renderRoleControl(a) + '<br><span class="tag ' + (a.highAssurance ? 'good' : 'warn') + '">' + esc(a.assurance || 'high') + '</span>' + renderLastContribution(a.lastContribution) + '</td>';
    html += '<td><span class="key">' + esc(a.fingerprint || '-') + '</span>' + renderAgentAuthFailure(a.lastAuthFailure) + '</td><td>';
    if (state.isAdmin) html += '<button onclick="setAgentEnabled(&quot;' + escAttr(a.id) + '&quot;,' + (!a.enabled) + ')">' + (a.enabled ? 'Disable' : 'Enable') + '</button>';
    html += '</td></tr>';
  }
  html += '</tbody></table>';
  html += renderRecentAuthFailures(authFailures);
  document.getElementById('agents').innerHTML = html;
}

function renderAgentAuthFailure(failure) {
  if (!failure) return '';
  let html = '<br><span class="bad">Last auth failure: ' + esc(failure.reason || 'unknown') + '</span>';
  if (failure.expectedFingerprint) html += '<br><span class="muted">expected <span class="key">' + esc(failure.expectedFingerprint) + '</span></span>';
  if (failure.receivedFingerprint) html += '<br><span class="muted">received <span class="key">' + esc(failure.receivedFingerprint) + '</span></span>';
  if (state.isAdmin && failure.receivedPublicKey) html += '<br><button onclick="trustReceivedAgentKeyFromFailure(&quot;' + escAttr(failure.agentId || '') + '&quot;)">Replace key from latest attempt</button>';
  if (failure.at) html += '<br><span class="muted">' + esc(failure.at) + '</span>';
  return html;
}

function renderRecentAuthFailures(failures) {
  if (!failures || !failures.length) return '';
  let html = '<h3>Recent auth failures</h3><table><thead><tr><th>Agent</th><th>Reason</th><th>Fingerprints</th><th>Action</th></tr></thead><tbody>';
  for (const f of failures.slice(0, 5)) {
    html += '<tr><td>' + esc(f.agentId || '-') + '<br><span class="muted">' + esc(f.at || '') + '</span></td>';
    html += '<td><span class="bad">' + esc(f.reason || 'unknown') + '</span></td>';
    html += '<td>';
    if (f.expectedFingerprint) html += 'expected <span class="key">' + esc(f.expectedFingerprint) + '</span><br>';
    if (f.receivedFingerprint) html += 'received <span class="key">' + esc(f.receivedFingerprint) + '</span>';
    html += '</td><td>';
    if (state.isAdmin && f.receivedPublicKey) html += '<button onclick="trustReceivedAgentKeyFromFailure(&quot;' + escAttr(f.agentId || '') + '&quot;)">Replace key</button>';
    else html += '-';
    html += '</td></tr>';
  }
  html += '</tbody></table>';
  return html;
}

function renderRoleControl(agent) {
  if (!state.isAdmin) return esc(agent.role || 'node-high');
  const id = escAttr(agent.id || '');
  const role = String(agent.role || 'node-high');
  const options = [
    ['node-high', 'Node high'],
    ['sl-node-high', 'SL Node'],
    ['browser-low', 'Browser low']
  ];
  return '<select onchange="setAgentRole(&quot;' + id + '&quot;,this.value)">' + options.map(function(opt) {
    return '<option value="' + escAttr(opt[0]) + '"' + (role === opt[0] ? ' selected' : '') + '>' + esc(opt[1]) + '</option>';
  }).join('') + '</select>';
}

function renderLastContribution(contribution) {
  if (!contribution) return '<br><span class="muted">no roll contribution yet</span>';
  const quality = contribution.audioQuality || 'none';
  const tier = contribution.fallbackTier || contribution.entropySources || 'unknown';
  const cls = quality === 'good' ? 'good' : (quality === 'usable' || quality === 'weak' ? 'warn' : 'bad');
  const noise = contribution.audioNoisePercent == null ? '-' : String(contribution.audioNoisePercent);
  const avg = contribution.audioVolumeAverage == null ? '-' : String(contribution.audioVolumeAverage);
  const paused = contribution.audioQualityPaused ? ', paused' : '';
  return '<br><span class="tag ' + cls + '">' + esc(tier) + '</span> <span class="muted">audio ' + esc(quality) + ', RMS ' + esc(contribution.audioRmsPercent == null ? '-' : String(contribution.audioRmsPercent)) + '%, VOLavg ' + esc(avg) + '%, NOISE ' + esc(noise) + '%' + paused + '</span>';
}

function renderPrimarySummary(primary) {
  const policy = (primary && primary.seedPolicy) || {};
  const audio = (primary && primary.audioStatus) || {};
  const parts = [
    'mode ' + (policy.seedSourceMode || '-'),
    'fallback ' + (policy.audioFallbackMode || '-'),
    'audio ' + (primary.audioQuality || audio.audioQuality || 'none'),
    'VOL ' + (audio.volumePercent == null ? '-' : audio.volumePercent) + '%',
    'NOISE ' + (audio.noisePercent == null ? '-' : audio.noisePercent) + '%',
    'buffer ' + (audio.bufferLevel == null ? '-' : audio.bufferLevel) + ' B'
  ];
  return parts.join(' | ');
}

function renderDebugReports(reports) {
  const container = document.getElementById('debugReports');
  if (!container) return;
  if (!reports.length) {
    container.innerHTML = 'No debug reports uploaded.';
    return;
  }
  let html = '<table><thead><tr><th>Agent</th><th>Runtime</th><th>Node Audio</th><th>Action</th></tr></thead><tbody>';
  for (const r of reports.slice(0, 8)) {
    html += '<tr><td>' + esc(r.agentId || '-') + '<br><span class="muted">' + esc(r.receivedAt || '') + '</span></td>';
    html += '<td>' + esc(r.agentVersion || '-') + '<br><span class="key">' + esc((r.nodeVersion || '-') + ' ABI ' + (r.nodeModulesAbi || '-')) + '</span><br>' + esc((r.platform || '') + '/' + (r.arch || '')) + '</td>';
    html += '<td><span class="tag ' + (r.nodeAudioAvailable ? 'good' : 'bad') + '">' + (r.nodeAudioAvailable ? 'available' : 'unavailable') + '</span><br>' + esc(r.nodeAudioError || ('devices ' + (r.nodeAudioDeviceCount || 0))) + '</td>';
    html += '<td><button onclick="openDebugReport(&quot;' + escAttr(r.reportId || '') + '&quot;)">Open</button></td></tr>';
  }
  html += '</tbody></table>';
  container.innerHTML = html;
}

async function openDebugReport(id) {
  try {
    const report = await api('/api/entropy/agent-debug/' + encodeURIComponent(id));
    const summary = report.summary || {};
    const payload = report.payload || {};
    const body = payload.report || {};
    let html = '<section><h2>Debug Report Detail</h2>';
    html += '<p>Agent: <span class="key">' + esc(summary.agentId || '') + '</span> | received ' + esc(summary.receivedAt || '') + '</p>';
    html += '<p>Node: <span class="key">' + esc((summary.nodeVersion || '-') + ' ABI ' + (summary.nodeModulesAbi || '-')) + '</span></p>';
    if (summary.nodeAudioError) html += '<p><span class="bad">' + esc(summary.nodeAudioError) + '</span></p>';
    html += '<button onclick="downloadDebugReport(&quot;' + escAttr(id) + '&quot;)">Download JSON</button>';
    html += '<pre>' + esc(JSON.stringify({
      summary,
      nodeAudio: body.nodeAudio,
      nodeAudioDevices: body.nodeAudioDevices,
      packageFiles: body.packageFiles,
      windowsAudioInputs: body.windowsAudioInputs
    }, null, 2)) + '</pre></section>';
    document.getElementById('debugReportDetail').innerHTML = html;
  } catch (error) { message(error.message); }
}

async function downloadDebugReport(id) {
  try {
    const report = await api('/api/entropy/agent-debug/' + encodeURIComponent(id));
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'tsim-entropy-agent-debug-' + id + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 0);
  } catch (error) { message(error.message); }
}

function renderProofs(proofs) {
  if (!proofs.length) {
    document.getElementById('proofs').innerHTML = 'No proofs yet.';
    return;
  }
  let html = '<table><thead><tr><th>Roll</th><th>Status</th><th>Sources</th><th>Action</th></tr></thead><tbody>';
  for (const p of proofs.slice(0, 8)) {
    const level = p.securityLevel || p.status || '';
    const supplemental = p.supplementalEntropy || p.protocol === 'tsim-shake-entropy-v1' || level === 'low-assurance';
    const failed = p.status === 'failed' || level === 'failed';
    const levelLabel = failed
      ? level
      : (supplemental
        ? (level === 'verified' ? 'verified + supplemental' : (level === 'degraded' ? 'degraded + supplemental' : 'TSim + supplemental'))
        : level);
    const levelClass = failed ? 'bad' : (level === 'verified' ? 'good' : (supplemental ? 'info' : 'warn'));
    const proofView = p.proofView || (p.redacted ? 'redacted' : 'full');
    const expression = p.expression || (proofView === 'redacted' ? 'Redacted proof' : '');
    const kind = p.proofKind || (p.protocol === 'tsim-shake-entropy-v1' ? 'Shake to Roll' : 'Multi-source');
    html += '<tr><td><span class="key">' + esc(p.rollId) + '</span><br>' + esc(expression) + '<br><span class="muted">' + esc(kind) + '</span></td><td>' + esc(p.status || '') + '<br><span class="tag ' + levelClass + '">' + esc(levelLabel) + '</span></td><td>' + esc(String(p.sourceCount || 0)) + ' (' + esc(String(p.highAssuranceExternalSourceCount || 0)) + ' high ext)</td><td><button onclick="openProof(&quot;' + escAttr(p.rollId) + '&quot;)">Open</button></td></tr>';
  }
  html += '</tbody></table>';
  document.getElementById('proofs').innerHTML = html;
}

async function savePolicy() {
  try {
    dashboardLoadGeneration++;
    const updated = await api('/api/entropy/policy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        enabled: getChecked('enabled'),
        required: getChecked('required'),
        allowDegradedSlFallback: getChecked('allowDegradedSlFallback'),
        allowCryptoOnlyFallback: getChecked('allowCryptoOnlyFallback'),
        serverSeedSourceMode: value('serverSeedSourceMode') || 'crypto-plus-audio-preferred',
        serverAudioFallbackMode: value('serverAudioFallbackMode') || 'progressive',
        minSources: getNumber('minSources', 2),
        minExternalSources: getNumber('minExternalSources', 1),
        minAudioQualityToCount: value('minAudioQualityToCount') || 'none',
        maxRounds: getNumber('maxRounds', 3),
        commitTimeoutMs: getNumber('commitTimeoutMs', 1000),
        revealTimeoutMs: getNumber('revealTimeoutMs', 1000)
      })
    });
    if (state && state.verifiable && updated) state.verifiable = updated;
    message('Policy saved.');
    clearPolicyDirty([
      'enabled',
      'required',
      'allowDegradedSlFallback',
      'allowCryptoOnlyFallback',
      'serverSeedSourceMode',
      'serverAudioFallbackMode',
      'minSources',
      'minExternalSources',
      'minAudioQualityToCount',
      'maxRounds',
      'commitTimeoutMs',
      'revealTimeoutMs'
    ]);
    load();
  } catch (error) { message(error.message); }
}

async function savePrimarySourcePolicy() {
  const preservedNonPrimaryControls = snapshotPolicyControls(nonPrimaryPolicyControlIds());
  const body = {
    allowCryptoOnlyFallback: getChecked('allowCryptoOnlyFallback'),
    serverSeedSourceMode: value('serverSeedSourceMode') || 'crypto-plus-audio-preferred',
    serverAudioFallbackMode: value('serverAudioFallbackMode') || 'progressive'
  };
  pendingPrimarySourcePolicy = body;
  markPrimarySourcePolicyDirty();
  try {
    dashboardLoadGeneration++;
    const updated = await api('/api/entropy/primary-source-policy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (state && state.verifiable && updated) state.verifiable = updated;
    render();
    restorePolicyControls(preservedNonPrimaryControls);
    setPrimarySourcePolicyControls(body);
    const confirmed = primarySourcePolicyMatches(updated && updated.policy, body);
    if (confirmed) {
      pendingPrimarySourcePolicy = null;
      clearPolicyDirty(primarySourcePolicyControlIds);
      message('TSim default source saved.');
    } else {
      markPrimarySourcePolicyDirty();
      message('TSim default source save was not confirmed by server. Keeping local values.');
    }
  } catch (error) {
    restorePolicyControls(preservedNonPrimaryControls);
    setPrimarySourcePolicyControls(body);
    markPrimarySourcePolicyDirty();
    message(error.message);
  }
}

async function addAgent() {
  try {
    await api('/api/entropy/agents', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: value('agentId'), publicKey: value('publicKey'), role: value('agentRole'), enabled: true })
    });
    setValue('agentId', '');
    setValue('publicKey', '');
    message('Agent added/replaced.');
    load();
  } catch (error) { message(error.message); }
}

async function setAgentEnabled(id, enabled) {
  try {
    await api('/api/entropy/agents/' + encodeURIComponent(id), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled })
    });
    load();
  } catch (error) { message(error.message); }
}

async function setAgentRole(id, role) {
  try {
    await api('/api/entropy/agents/' + encodeURIComponent(id), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role })
    });
    load();
  } catch (error) { message(error.message); }
}

function findReceivedPublicKey(agentId) {
  const v = (state && state.verifiable) || {};
  const agents = v.agentDetails || [];
  for (const a of agents) {
    const f = a.lastAuthFailure;
    if (f && f.agentId === agentId && f.receivedPublicKey) return f.receivedPublicKey;
  }
  const failures = v.recentAuthFailures || [];
  for (const f of failures) {
    if (f && f.agentId === agentId && f.receivedPublicKey) return f.receivedPublicKey;
  }
  return '';
}

function hasConfiguredAgent(agentId) {
  const agents = (((state && state.verifiable) || {}).agentDetails) || [];
  return agents.some(a => a.id === agentId);
}

async function trustReceivedAgentKeyFromFailure(id) {
  try {
    if (!id) throw new Error('Missing agent id.');
    await api('/api/entropy/agents/' + encodeURIComponent(id) + '/trust-received', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ role: 'node-high' })
    });
    message('Agent key replaced from the latest auth attempt. Use Connect if the agent was stopped.');
    load();
  } catch (error) { message(error.message); }
}

async function openProof(id) {
  try {
    currentProof = await api('/api/entropy/proofs/' + encodeURIComponent(id));
    currentProofVerification = { pending: true };
    renderProofDetail(currentProofVerification);
    verifyProof();
  } catch (error) { message(error.message); }
}

async function verifyProof() {
  if (!currentProof) return;
  try {
    currentProofVerification = { pending: true };
    renderProofDetail(currentProofVerification);
    const result = await api('/api/entropy/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(currentProof)
    });
    currentProofVerification = result;
    renderProofDetail(currentProofVerification);
  } catch (error) {
    currentProofVerification = {
      ok: false,
      errors: [error.message],
      checks: [{ label: 'Verification request', status: 'fail', detail: error.message }]
    };
    renderProofDetail(currentProofVerification);
    message(error.message);
  }
}

function getProofView(proof) {
  return proof.proofView || (proof.redacted || !proof.transcript ? 'redacted' : 'full');
}

function isShakeProof(proof) {
  return !!proof && proof.protocol === 'tsim-shake-entropy-v1';
}

function hasSupplementalBrowserEntropy(proof) {
  if (!proof) return false;
  if (isShakeProof(proof) || proof.supplementalEntropy) return true;
  return getProofValidReveals(proof).some(function(reveal) {
    return reveal && (reveal.supplementalProtocol === 'tsim-shake-entropy-v1' || reveal.role === 'browser-low');
  });
}

function getProofValidReveals(proof) {
  if (proof && proof.validReveals && proof.validReveals.length) return proof.validReveals;
  const reveals = [];
  const rounds = (proof && proof.rounds) || [];
  for (const round of rounds) {
    for (const reveal of (round.validReveals || [])) reveals.push(reveal);
  }
  return reveals;
}

function proofDisplayTitle(proof, verify) {
  if (verify && verify.pending) return 'Verifying';
  if (verify && verify.ok === false) return 'Failed';
  if (isShakeProof(proof) && verify && verify.ok === true) return 'Integrity verified';
  if (isShakeProof(proof) && proof.status === 'failed') return 'Roll failed';
  if (isShakeProof(proof)) return 'Shake proof';
  if (getProofView(proof) === 'redacted') return 'Redacted';
  if (proof.securityLevel === 'verified' && hasSupplementalBrowserEntropy(proof)) return 'Verified + supplemental';
  if (proof.securityLevel === 'degraded' && hasSupplementalBrowserEntropy(proof)) return 'Degraded + supplemental';
  if (proof.securityLevel === 'degraded') return 'Degraded';
  if (proof.securityLevel === 'verified') return 'Verified';
  if (proof.status === 'failed') return 'Failed';
  return 'Proof';
}

function proofDisplayClass(proof, verify) {
  const title = proofDisplayTitle(proof, verify).toLowerCase();
  if (title === 'verified' || title === 'integrity verified' || title === 'verified + supplemental') return 'good';
  if (title === 'failed') return 'bad';
  return 'warn';
}

function proofExplanation(proof, verify) {
  const reveals = getProofValidReveals(proof);
  const external = new Set(reveals.map(r => String(r.sourceId || '')).filter(id => id && id !== 'server')).size;
  if (verify && verify.pending) return isShakeProof(proof)
    ? 'Checking the TSim and phone commitments, both one-time contributions, the derived roll stream and the signed result receipt.'
    : 'Checking signatures, commitments and the per-roll derivation from the stored proof.';
  if (verify && verify.ok === false) return 'The proof did not verify. See the failed checks below.';
  if (isShakeProof(proof)) return 'The committed phone contribution was combined with the other one-time inputs used for this roll. Browser attestation affects quorum eligibility, not whether its verified bytes contribute.';
  if (getProofView(proof) === 'redacted') return 'This verifies entropy integrity from signed commits/reveals, but hidden roll content is not shown to this user.';
  if (proof.securityLevel === 'degraded') return 'The ordinary sources completed through an allowed fallback: ' + (proof.degradedReason || 'degraded policy') + (hasSupplementalBrowserEntropy(proof) ? '. Verified phone entropy was also added; it did not cause the fallback.' : '.');
  if (proof.securityLevel === 'verified' && hasSupplementalBrowserEntropy(proof)) return 'The configured trusted quorum remained verified, and the committed phone contribution was added as extra entropy without replacing any ordinary source.';
  return 'The roll used ' + reveals.length + ' signed entropy reveal(s), including ' + external + ' external source(s), and can be replay-verified.';
}

function proofIntegrityMeaning(proof, verify) {
  if (verify && verify.pending) {
    return { label: 'Checking', className: 'warn', detail: 'Cryptographic proof checks are still running.' };
  }
  if (verify && verify.ok === false) {
    return { label: 'Failed', className: 'bad', detail: 'At least one stored commitment, signature, per-roll derivation or result check did not match.' };
  }
  if (verify && verify.ok === true) {
    return {
      label: 'Verified',
      className: 'good',
      detail: isShakeProof(proof)
        ? 'The phone and TSim commitments, one-time contributions, derived roll stream and signed result receipt all match.'
        : 'The stored signatures, commitments, contributions, per-roll derivation and result data match.'
    };
  }
  if (proof.status === 'failed' || proof.securityLevel === 'failed') {
    return { label: 'Failed', className: 'bad', detail: 'The roll or proof did not complete successfully.' };
  }
  return { label: 'Not checked', className: 'warn', detail: 'Run verification before trusting the stored receipt.' };
}

function proofEntropyContributionMeaning(proof, verify) {
  if (verify && verify.pending) {
    return { label: 'Checking contribution', className: 'info', detail: 'Confirming that every committed source was included when this roll stream was derived.' };
  }
  if (verify && verify.ok === false) {
    return { label: 'Cannot confirm', className: 'bad', detail: 'The failed proof cannot establish which entropy contribution produced the result.' };
  }
  if (hasSupplementalBrowserEntropy(proof) || proof.securityLevel === 'low-assurance' || proof.assurance === 'low') {
    return {
      label: 'Included in roll derivation',
      className: 'good',
      detail: 'Committed phone bytes were included as an additional one-time input when this roll stream was derived. They do not replace or reduce any other entropy contribution.'
    };
  }
  if (proof.finalSeedHash || proof.securityLevel === 'verified' || proof.securityLevel === 'degraded') {
    return {
      label: 'Sources combined',
      className: 'good',
      detail: 'The accepted one-time source contributions were combined to derive this roll\'s deterministic random stream.'
    };
  }
  return { label: 'Pending', className: 'info', detail: 'No final entropy-contribution conclusion is recorded yet.' };
}

function proofSourceAttestationMeaning(proof) {
  if (proof.securityLevel === 'verified' && hasSupplementalBrowserEntropy(proof) && !isShakeProof(proof)) {
    return {
      label: 'Trusted quorum + browser',
      className: 'good',
      detail: 'The attested sources met policy. The additional browser source is auditable but deliberately excluded from that trust count.'
    };
  }
  if (proof.securityLevel === 'degraded' && hasSupplementalBrowserEntropy(proof) && !isShakeProof(proof)) {
    return {
      label: 'Allowed fallback + browser',
      className: 'warn',
      detail: 'The ordinary source set used an allowed fallback. The browser contribution was still added and did not cause or worsen that fallback.'
    };
  }
  if (isShakeProof(proof) || proof.securityLevel === 'low-assurance' || proof.assurance === 'low') {
    return {
      label: 'Browser, not attested',
      className: 'info',
      detail: 'The contribution is auditable. Only the physical motion, browser integrity and device independence are not independently attested.'
    };
  }
  if (proof.securityLevel === 'verified') {
    return {
      label: 'Trusted signed sources',
      className: 'good',
      detail: 'The configured policy for trusted, signed external entropy sources was met.'
    };
  }
  if (proof.securityLevel === 'degraded') {
    return {
      label: 'Allowed fallback',
      className: 'warn',
      detail: 'The proof used an explicitly allowed fallback instead of the configured high-assurance quorum.'
    };
  }
  if (proof.status === 'failed' || proof.securityLevel === 'failed') {
    return { label: 'Unavailable', className: 'bad', detail: 'No successful source-assurance conclusion is available.' };
  }
  return { label: 'Pending', className: 'info', detail: 'The receipt has no final source-attestation conclusion yet.' };
}

function proofQuorumEligibilityMeaning(proof) {
  if (proof.securityLevel === 'verified' && !isShakeProof(proof)) {
    return {
      label: 'Policy quorum met',
      className: 'good',
      detail: hasSupplementalBrowserEntropy(proof)
        ? 'Trusted sources met policy without counting the browser contribution. The phone entropy is an additional plus.'
        : 'The roll reached the external-source quorum required by its policy.'
    };
  }
  if (proof.securityLevel === 'degraded' && !isShakeProof(proof)) {
    return {
      label: 'Fallback accepted',
      className: 'warn',
      detail: hasSupplementalBrowserEntropy(proof)
        ? 'The ordinary source set used an allowed fallback; the extra browser entropy neither counts against nor repairs that quorum.'
        : 'The configured quorum was not met, but policy allowed the roll to continue.'
    };
  }
  if (isShakeProof(proof) || proof.securityLevel === 'low-assurance' || proof.assurance === 'low') {
    return {
      label: 'Supplemental only',
      className: 'info',
      detail: 'This source adds entropy but is not counted as a trusted external Node/SL quorum source. It does not subtract from the quorum or weaken other sources.'
    };
  }
  if (proof.status === 'failed' || proof.securityLevel === 'failed') {
    return { label: 'Not met', className: 'bad', detail: 'The roll did not obtain an acceptable source set.' };
  }
  return { label: 'Pending', className: 'info', detail: 'No final quorum decision is recorded yet.' };
}

function renderProofMeaningBoxes(proof, verify) {
  const meanings = [
    { title: 'Proof integrity', value: proofIntegrityMeaning(proof, verify) },
    { title: 'Entropy contribution', value: proofEntropyContributionMeaning(proof, verify) },
    { title: 'Source attestation', value: proofSourceAttestationMeaning(proof) },
    { title: 'Quorum eligibility', value: proofQuorumEligibilityMeaning(proof) }
  ];
  let html = '';
  for (const meaning of meanings) {
    html += '<div class="proof-box"><div class="proof-label">' + esc(meaning.title) + '</div>';
    html += '<span class="tag ' + meaning.value.className + '">' + esc(meaning.value.label) + '</span><br>';
    html += esc(meaning.value.detail) + '</div>';
  }
  return html;
}

function renderProofResultBox(proof) {
  if (getProofView(proof) === 'redacted') {
    return '<div class="proof-box"><div class="proof-label">Result</div><span class="tag warn">Hidden</span><br><span class="muted">Roll expression and result are hidden by broadcast/privacy rules.</span></div>';
  }
  const transcript = proof.transcript || {};
  const expression = transcript.displayExpression || transcript.normalizedDiceExpr || transcript.rawDiceExpr || '';
  const player = transcript.player || transcript.loginUsername || '';
  return '<div class="proof-box"><div class="proof-label">Result</div>' +
    (player ? '<strong>' + esc(player) + '</strong><br>' : '') +
    (expression ? esc(expression) + '<br>' : '') +
    '<span class="key">' + esc(proof.result || 'No result recorded yet') + '</span></div>';
}

function revealMeetsProofAudioPolicy(reveal, proof) {
  const min = String((proof.policy && proof.policy.minAudioQualityToCount) || 'none');
  if (min === 'none') return true;
  const ranks = { none: 0, weak: 1, usable: 2, good: 3 };
  return (ranks[String(reveal.audioQuality || 'none')] || 0) >= (ranks[min] || 0);
}

function renderProofSources(proof) {
  const bySource = {};
  for (const reveal of getProofValidReveals(proof)) {
    const sourceId = String(reveal.sourceId || 'unknown');
    if (!bySource[sourceId]) bySource[sourceId] = { reveal, count: 0 };
    bySource[sourceId].reveal = reveal;
    bySource[sourceId].count += 1;
  }
  const ids = Object.keys(bySource).sort((a, b) => {
    if (a === 'server') return -1;
    if (b === 'server') return 1;
    return a.localeCompare(b);
  });
  if (!ids.length) return '<p class="muted">No valid source reveals in this proof.</p>';
  let html = '<div class="proof-sources">';
  for (const id of ids) {
    const item = bySource[id];
    const reveal = item.reveal || {};
    const role = reveal.role || (id === 'server' ? 'server' : 'agent');
    const assurance = reveal.assurance || (id === 'server' ? 'high' : '');
    const quorumText = id === 'server'
      ? 'TSim source'
      : (assurance === 'high' && role !== 'browser-low' && revealMeetsProofAudioPolicy(reveal, proof) ? 'quorum source' : 'supplemental entropy');
    const attestationText = assurance === 'low' ? 'browser, not attested' : (assurance || '-');
    const sourceLabel = id === 'server' ? 'TSim server' : (id === 'shake-browser' ? 'Phone browser' : id);
    html += '<div class="proof-source"><strong>' + esc(sourceLabel) + '</strong> ';
    html += '<span class="tag ' + (quorumText === 'supplemental entropy' ? 'info' : 'good') + '">' + esc(quorumText) + '</span><br>';
    html += 'Role: ' + esc(role) + ' | source attestation: ' + esc(attestationText) + ' | reveal rounds: ' + esc(String(item.count)) + '<br>';
    const audioBits = [];
    if (reveal.audioRmsPercent !== undefined && reveal.audioRmsPercent !== null) audioBits.push('RMS ' + esc(String(reveal.audioRmsPercent)) + '%');
    if (reveal.audioVolumeAverage !== undefined && reveal.audioVolumeAverage !== null) audioBits.push('VOLavg ' + esc(String(reveal.audioVolumeAverage)) + '%');
    if (reveal.audioNoisePercent !== undefined && reveal.audioNoisePercent !== null) audioBits.push('NOISE ' + esc(String(reveal.audioNoisePercent)) + '%');
    if (reveal.audioQualityPaused === true) audioBits.push('paused');
    html += 'Seed tier: ' + esc(reveal.fallbackTier || reveal.entropySources || '-') + ' | audio: ' + esc(reveal.audioQuality || '-') + (audioBits.length ? ' (' + audioBits.join(', ') + ')' : '') + '<br>';
    html += '<span class="key">' + esc(reveal.sourceFingerprint || '') + '</span></div>';
  }
  return html + '</div>';
}

function renderProofChecks(verify) {
  let checks = [];
  if (verify && verify.pending) {
    checks = [{ label: 'Verification running', status: 'warn', detail: 'Waiting for /api/entropy/verify.' }];
  } else if (verify && verify.checks && verify.checks.length) {
    checks = verify.checks;
  } else {
    checks = [{ label: 'Verification not run', status: 'warn', detail: 'Open or press Verify to check this proof.' }];
  }
  let html = '';
  for (const check of checks) {
    const status = check.status || 'warn';
    const mark = status === 'pass' ? 'OK' : (status === 'fail' ? '!' : '?');
    html += '<div class="proof-check ' + escAttr(status) + '"><div class="mark">' + mark + '</div><div><strong>' + esc(check.label || check.id || 'Check') + '</strong>';
    if (check.detail) html += '<div class="detail">' + esc(check.detail) + '</div>';
    html += '</div></div>';
  }
  if (verify && verify.errors && verify.errors.length) html += '<pre>' + esc(verify.errors.join('\n')) + '</pre>';
  return html;
}

function currentProofAssurance(proof, verify) {
  const verificationPending = !!(verify && verify.pending);
  if (verify && verify.ok === false) {
    return {
      status: 'fail',
      label: 'This receipt: verification failed',
      detail: 'A failed integrity check overrides the recorded assurance label. Do not treat this receipt as valid.'
    };
  }
  if (proof.status === 'failed' || proof.securityLevel === 'failed') {
    return {
      status: 'fail',
      label: 'This receipt: Failed',
      detail: 'The roll or proof did not complete successfully. Read the failed checks below for the exact cause.'
    };
  }
  const supplemental = hasSupplementalBrowserEntropy(proof);
  if (proof.securityLevel === 'verified' && supplemental && !isShakeProof(proof)) {
    return {
      status: verificationPending ? 'warn' : 'pass',
      label: verificationPending
        ? 'This receipt: Verified quorum + extra entropy (checking)'
        : (verify && verify.ok === true
          ? 'This receipt: Verified quorum + supplemental browser entropy'
          : 'This receipt: Quorum + supplemental entropy recorded (not checked)'),
      detail: 'The trusted quorum is evaluated without the browser. The verified phone contribution is then included as an independent extra input in this roll\'s derivation.'
    };
  }
  if (proof.securityLevel === 'degraded' && supplemental && !isShakeProof(proof)) {
    return {
      status: 'warn',
      label: 'This receipt: Verified fallback + supplemental browser entropy',
      detail: 'The ordinary sources used an allowed fallback. Phone entropy was added on top and did not lower the base assurance.'
    };
  }
  if (isShakeProof(proof) || proof.securityLevel === 'low-assurance' || proof.assurance === 'low') {
    const verified = !!(verify && verify.ok === true);
    return {
      status: verified ? 'pass' : 'info',
      label: verificationPending
        ? 'This receipt: Supplemental browser entropy (checking)'
        : (verified
          ? 'This receipt: TSim + verified supplemental browser entropy'
          : 'This receipt: Supplemental browser entropy (not checked)'),
      detail: verificationPending
        ? 'Integrity verification is still running. The phone contribution is recorded as additional entropy.'
        : 'The phone contribution is included in addition to the ordinary one-time inputs for this roll. Browser attestation controls quorum eligibility only; it does not turn the extra entropy into a negative.'
    };
  }
  if (proof.securityLevel === 'verified') {
    return {
      status: verificationPending ? 'warn' : 'pass',
      label: verificationPending
        ? 'This receipt: Quorum proof (checking)'
        : (verify && verify.ok === true ? 'This receipt: Verified quorum' : 'This receipt: Quorum recorded (not checked)'),
      detail: verificationPending
        ? 'The receipt records a verified quorum, but its integrity checks are still running.'
        : 'The configured high-assurance external-source quorum was met and the receipt passed its integrity checks.'
    };
  }
  if (proof.securityLevel === 'degraded') {
    return {
      status: 'warn',
      label: 'This receipt: Degraded',
      detail: 'An allowed fallback completed this roll. Its proof may still be internally valid, but its source assurance is weaker than the configured quorum.'
    };
  }
  return {
    status: 'warn',
    label: 'This receipt: Pending or unknown',
    detail: 'No final assurance level is recorded yet. Wait for verification and inspect the checks below.'
  };
}

function renderProofAssuranceGuide(proof, verify) {
  const current = currentProofAssurance(proof, verify);
  const levels = [
    {
      mark: 'V',
      status: 'pass',
      label: 'Verified quorum',
      detail: 'Base assurance: the configured high-assurance external-source quorum was met. A registered, signed Node/SL source counts only when its role and quality satisfy policy.'
    },
    {
      mark: 'D',
      status: 'warn',
      label: 'Verified fallback (degraded)',
      detail: 'Base assurance: an explicitly allowed fallback completed the roll without the configured quorum. This describes the ordinary source set.'
    },
    {
      mark: '+',
      status: 'info',
      label: 'Additional browser entropy (+)',
      detail: 'This is an add-on, not a lower grade. The committed browser bytes are included with the other one-time roll inputs and cannot weaken their entropy; missing device attestation only excludes them from the quorum count.'
    },
    {
      mark: '!',
      status: 'fail',
      label: 'Failed verification',
      detail: 'The roll did not complete, or proof verification found inconsistent data. The failed checks identify what did not match.'
    }
  ];
  let html = '<div class="proof-card"><div class="proof-title">How to read entropy and trust</div>';
  html += '<p class="muted">Read the base assurance and the + source separately. Adding a verified supplemental source never changes Verified to Degraded. Attestation only determines whether that source may count toward the trusted external quorum.</p>';
  for (const level of levels) {
    html += '<div class="proof-check ' + level.status + '"><div class="mark">' + level.mark + '</div><div><strong>' + esc(level.label) + '</strong><div class="detail">' + esc(level.detail) + '</div></div></div>';
  }
  html += '<div class="proof-check ' + current.status + '"><div class="mark">&gt;</div><div><strong>' + esc(current.label) + '</strong><div class="detail">' + esc(current.detail) + '</div></div></div>';
  return html + '</div>';
}

function renderProofKeyBox(label, value) {
  if (!value) return '';
  return '<div class="proof-box"><div class="proof-label">' + esc(label) + '</div><span class="key">' + esc(value) + '</span><br><button onclick="copyProofValue(\'' + escAttr(String(value)) + '\', \'' + escAttr(label) + '\')">Copy</button></div>';
}

function renderProofDetail(verify) {
  const title = proofDisplayTitle(currentProof, verify);
  const cardClass = proofDisplayClass(currentProof, verify);
  const chainHash = (currentProof.chain && (currentProof.chain.entryHash || currentProof.chain.hash)) || currentProof.chainEntryHash || '';
  let html = '<section><h2>' + (isShakeProof(currentProof) ? 'Shake to Roll Receipt' : 'Proof Receipt') + '</h2>';
  html += '<div class="proof-card ' + cardClass + '"><div class="proof-title"><span class="tag ' + cardClass + '">' + esc(title) + '</span><span class="key">' + esc(currentProof.rollId || '') + '</span></div>';
  html += '<p class="muted">' + esc(proofExplanation(currentProof, verify)) + '</p></div>';
  html += '<div class="proof-grid">';
  html += renderProofResultBox(currentProof);
  html += renderProofMeaningBoxes(currentProof, verify);
  html += renderProofKeyBox('rollId', currentProof.rollId || '');
  html += renderProofKeyBox('requestHash', currentProof.transcriptHash || '');
  html += renderProofKeyBox('One-time roll derivation hash', currentProof.finalSeedHash || '');
  html += renderProofKeyBox('chainHash', chainHash);
  html += '</div>';
  html += renderProofAssuranceGuide(currentProof, verify);
  html += '<div class="proof-card"><div class="proof-title">What was verified</div>' + renderProofChecks(verify) + '</div>';
  html += '<div class="proof-card"><div class="proof-title">Sources</div>' + renderProofSources(currentProof) + '</div>';
  html += '<button onclick="verifyProof()">Verify again</button>';
  html += '<details class="proof-advanced"><summary>Advanced proof data</summary><button onclick="copyProofValue(JSON.stringify(currentProof, null, 2), ' + "'Proof JSON'" + ')">Copy JSON</button> <button onclick="downloadProof()">Download JSON</button><pre>' + esc(JSON.stringify(currentProof, null, 2)) + '</pre></details></section>';
  document.getElementById('proofDetail').innerHTML = html;
}

function copyProofValue(value, label) {
  if (!navigator.clipboard || !navigator.clipboard.writeText) {
    message('Clipboard API unavailable.');
    return;
  }
  navigator.clipboard.writeText(String(value || '')).then(() => message(label + ' copied.')).catch(() => message('Clipboard failed.'));
}

function downloadProof() {
  const blob = new Blob([JSON.stringify(currentProof, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'tsim-entropy-proof-' + (currentProof.rollId || 'roll') + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 0);
}

function value(id) { return document.getElementById(id).value; }
function setValue(id, value) { document.getElementById(id).value = String(value); }
function getNumber(id, fallback) { const n = Number(value(id)); return Number.isFinite(n) ? n : fallback; }
function setChecked(id, value) { document.getElementById(id).checked = !!value; }
function getChecked(id) { return !!document.getElementById(id).checked; }
function message(text) { document.getElementById('message').textContent = text || ''; }
function esc(s) { return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function escAttr(s) { return String(s || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '&quot;'); }

load();
setInterval(load, 5000);
