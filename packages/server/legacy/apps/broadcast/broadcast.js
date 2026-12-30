/**
 * Broadcast Mode — Standalone App
 * Communicates with host via IPC channel 'keeper-broadcast'.
 */
(function () {
    'use strict';

    var sdk = new CocAppSDK();
    var _selectionDirty = false;
    var _manualDirty = false;

    // ---- State ----
    var _state = {
        mode: 'off',
        gameName: '',
        status: { from: '', to: '', active: null, confirmed: false },
        userList: [],
        selections: { fromUsers: [], toUsers: [] },
        manualValues: { from: '', to: '' },
        autoRenew: { beforeRoll: false, onNewUser: false },
        isKeeperPort: false
    };

    // ---- DOM refs ----
    var $gameName = document.getElementById('gameName');
    var $modeSelect = document.getElementById('modeSelect');
    var $statusIndicator = document.getElementById('statusIndicator');
    var $userSelectionSection = document.getElementById('userSelectionSection');
    var $manualSection = document.getElementById('manualSection');
    var $fromUserList = document.getElementById('fromUserList');
    var $toUserList = document.getElementById('toUserList');
    var $selectAllFrom = document.getElementById('selectAllFrom');
    var $selectAllTo = document.getElementById('selectAllTo');
    var $manualFrom = document.getElementById('manualFrom');
    var $manualTo = document.getElementById('manualTo');
    var $autoRenewRoll = document.getElementById('autoRenewRoll');
    var $autoRenewUser = document.getElementById('autoRenewUser');
    var $toast = document.getElementById('toast');

    // ---- Host communication ----
    function sendToHost(msg) {
        var target = (window.parent !== window) ? window.parent : (window.opener || null);
        if (target) {
            try { target.postMessage(msg, '*'); } catch (e) { /* ignore */ }
        }
    }

    function sendAction(action, extra) {
        var msg = Object.assign({ type: 'coc-app-broadcast-action', action: action }, extra || {});
        sendToHost(msg);
    }

    // ---- Avatar color helper ----
    var AVATAR_COLORS = [
        '#e91e63', '#9c27b0', '#673ab7', '#3f51b5', '#2196f3',
        '#00bcd4', '#009688', '#4caf50', '#ff9800', '#ff5722',
        '#795548', '#607d8b'
    ];
    function avatarColor(name) {
        var hash = 0;
        for (var i = 0; i < (name || '').length; i++) {
            hash = ((hash << 5) - hash) + name.charCodeAt(i);
            hash = hash & hash;
        }
        return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
    }

    function avatarInitial(name) {
        return (name || '?').charAt(0).toUpperCase();
    }

    // ---- Toast ----
    var _toastTimer = null;
    function showToast(msg, type) {
        if (!$toast) return;
        $toast.textContent = msg;
        $toast.className = 'bc-toast show' + (type === 'error' ? ' error' : '');
        clearTimeout(_toastTimer);
        _toastTimer = setTimeout(function () {
            $toast.className = 'bc-toast';
        }, 3000);
    }

    // ---- Render ----
    function renderAll() {
        renderMode();
        renderStatus();
        renderUserLists();
        renderManual();
        renderAutoRenew();
    }

    function renderMode() {
        if ($modeSelect.value !== _state.mode) {
            $modeSelect.value = _state.mode;
        }
        // Show/hide sections
        var isSelect = _state.mode === 'select';
        var isManual = _state.mode === 'manual';
        $userSelectionSection.classList.toggle('hidden', !isSelect);
        $manualSection.classList.toggle('hidden', !isManual);
    }

    function renderStatus() {
        var s = _state.status;
        if (s.confirmed === false) {
            $statusIndicator.className = 'bc-status';
            $statusIndicator.textContent = 'Broadcast status unknown. Refresh before rolling privately.';
        } else if (s.pending) {
            $statusIndicator.className = 'bc-status';
            $statusIndicator.textContent = 'Updating broadcast settings...';
        } else if (s.active) {
            $statusIndicator.className = 'bc-status active';
            $statusIndicator.textContent = s.summary || ('FROM: ' + (s.from || '?') + '  →  TO: ' + (s.to || '?'));
        } else {
            $statusIndicator.className = 'bc-status';
            $statusIndicator.textContent = 'Broadcast: OFF';
        }
    }

    function renderUserLists() {
        buildUserListDOM($fromUserList, 'from', _state.selections.fromUsers || []);
        buildUserListDOM($toUserList, 'to', _state.selections.toUsers || []);
        updateSelectAllState();
    }

    function buildUserListDOM(container, type, selectedArr) {
        container.innerHTML = '';
        var selectedSet = {};
        selectedArr.forEach(function (v) { selectedSet[v.toLowerCase()] = true; });
        var users = _state.userList || [];

        // SL option for FROM only
        if (type === 'from') {
            container.appendChild(createUserItem('sl', 'SL (Keeper)', null, selectedSet, true));
        }
        // All option
        container.appendChild(createUserItem('all', 'All Users', null, selectedSet, false));

        if (users.length > 0) {
            var sep = document.createElement('div');
            sep.style.cssText = 'border-top: 1px solid var(--border-light); margin: 4px 0;';
            container.appendChild(sep);
        }

        var shownOffline = false;
        users.forEach(function (player) {
            if (!player.isOnline && !shownOffline) {
                shownOffline = true;
                var div = document.createElement('div');
                div.className = 'bc-offline-divider';
                div.textContent = 'Offline';
                container.appendChild(div);
            }
            var checkValue = player.loginUsername || player.targetSession;
            container.appendChild(createUserItem(checkValue, player.characterName, player, selectedSet, false));
        });

        if (users.length === 0) {
            var msg = document.createElement('div');
            msg.className = 'bc-empty-msg';
            msg.textContent = 'No players known yet';
            container.appendChild(msg);
        }
    }

    function createUserItem(value, displayName, player, selectedSet, isSpecial) {
        var label = document.createElement('label');
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = value;
        cb.checked = !!selectedSet[(value || '').toLowerCase()];
        label.appendChild(cb);

        // Avatar circle
        var avatar = document.createElement('span');
        avatar.className = 'bc-avatar';
        if (isSpecial && value === 'sl') {
            avatar.style.background = '#ff9800';
            avatar.textContent = 'K';
        } else if (value === 'all') {
            avatar.style.background = '#2196f3';
            avatar.textContent = 'A';
        } else {
            avatar.style.background = avatarColor(displayName);
            avatar.textContent = avatarInitial(displayName);
        }
        label.appendChild(avatar);

        // Online dot
        if (player) {
            var dot = document.createElement('span');
            dot.className = 'bc-online-dot ' + (player.isOnline ? 'online' : 'offline');
            label.appendChild(dot);
        }

        // Name
        var nameSpan = document.createElement('span');
        nameSpan.textContent = displayName;
        label.appendChild(nameSpan);

        // Login username
        if (player && player.loginUsername && player.loginUsername !== player.characterName) {
            var loginSpan = document.createElement('span');
            loginSpan.className = 'bc-login-user';
            loginSpan.textContent = player.loginUsername;
            label.appendChild(loginSpan);
        }

        return label;
    }

    function updateSelectAllState() {
        updateSelectAllCheckbox($fromUserList, $selectAllFrom);
        updateSelectAllCheckbox($toUserList, $selectAllTo);
    }

    function updateSelectAllCheckbox(container, selectAllCb) {
        var boxes = container.querySelectorAll('input[type="checkbox"]');
        var allChecked = boxes.length > 0;
        for (var i = 0; i < boxes.length; i++) {
            if (!boxes[i].checked) { allChecked = false; break; }
        }
        selectAllCb.checked = allChecked;
    }

    function renderManual() {
        if ($manualFrom.value !== (_state.manualValues.from || '')) {
            $manualFrom.value = _state.manualValues.from || '';
        }
        if ($manualTo.value !== (_state.manualValues.to || '')) {
            $manualTo.value = _state.manualValues.to || '';
        }
    }

    function renderAutoRenew() {
        $autoRenewRoll.checked = !!(_state.autoRenew && _state.autoRenew.beforeRoll);
        $autoRenewUser.checked = !!(_state.autoRenew && _state.autoRenew.onNewUser);
    }

    function renderGameName() {
        if ($gameName.value !== (_state.gameName || '')) {
            $gameName.value = _state.gameName || '';
        }
    }

    // ---- Collect checked users from a list ----
    function getCheckedValues(container) {
        var result = [];
        var boxes = container.querySelectorAll('input[type="checkbox"]');
        for (var i = 0; i < boxes.length; i++) {
            if (boxes[i].checked) result.push(boxes[i].value);
        }
        return result;
    }

    // ---- Event listeners ----

    // Game name
    var _gameNameTimer = null;
    $gameName.addEventListener('input', function () {
        clearTimeout(_gameNameTimer);
        _gameNameTimer = setTimeout(function () {
            sendAction('set-game-name', { gameName: $gameName.value.trim() });
        }, 500);
    });

    // Mode change
    $modeSelect.addEventListener('change', function () {
        _state.mode = $modeSelect.value;
        _selectionDirty = false;
        _manualDirty = false;
        renderMode();
        sendAction('change-mode', { mode: $modeSelect.value });
    });

    function rememberSelection() {
        _selectionDirty = true;
        _state.selections = { fromUsers: getCheckedValues($fromUserList), toUsers: getCheckedValues($toUserList) };
    }
    $fromUserList.addEventListener('change', rememberSelection);
    $toUserList.addEventListener('change', rememberSelection);
    function rememberManual() {
        _manualDirty = true;
        _state.manualValues = { from: $manualFrom.value, to: $manualTo.value };
    }
    $manualFrom.addEventListener('input', rememberManual);
    $manualTo.addEventListener('input', rememberManual);

    // Apply Selection
    document.getElementById('btnApplySelection').addEventListener('click', function () {
        _selectionDirty = false;
        sendAction('apply-selection', {
            fromUsers: getCheckedValues($fromUserList),
            toUsers: getCheckedValues($toUserList)
        });
    });

    // Apply Manual
    document.getElementById('btnApplyManual').addEventListener('click', function () {
        _manualDirty = false;
        sendAction('apply-manual', {
            from: $manualFrom.value.trim(),
            to: $manualTo.value.trim()
        });
    });

    // Select All FROM
    $selectAllFrom.addEventListener('change', function () {
        var boxes = $fromUserList.querySelectorAll('input[type="checkbox"]');
        for (var i = 0; i < boxes.length; i++) boxes[i].checked = this.checked;
        rememberSelection();
    });

    // Select All TO
    $selectAllTo.addEventListener('change', function () {
        var boxes = $toUserList.querySelectorAll('input[type="checkbox"]');
        for (var i = 0; i < boxes.length; i++) boxes[i].checked = this.checked;
        rememberSelection();
    });

    // Auto-renew checkboxes
    $autoRenewRoll.addEventListener('change', function () {
        sendAction('toggle-auto-renew-roll', { checked: this.checked });
    });
    $autoRenewUser.addEventListener('change', function () {
        sendAction('toggle-auto-renew-user', { checked: this.checked });
    });

    // Renew Now
    document.getElementById('btnRenew').addEventListener('click', function () {
        sendAction('renew-now');
    });

    // Refresh Users
    document.getElementById('btnRefresh').addEventListener('click', function () {
        sendAction('refresh');
        sendAction('refresh-users');
    });

    // ---- Handle host updates ----
    function handleHostUpdate(data) {
        if (data.gameName !== undefined && data.gameName !== _state.gameName) {
            _selectionDirty = false;
            _manualDirty = false;
        }
        if (data.mode !== undefined) _state.mode = data.mode;
        if (data.gameName !== undefined) _state.gameName = data.gameName;
        if (data.status) _state.status = data.status;
        if (data.userList) _state.userList = data.userList;
        if (data.selections && !_selectionDirty) _state.selections = data.selections;
        if (data.manualValues && !_manualDirty) _state.manualValues = data.manualValues;
        if (data.autoRenew) _state.autoRenew = data.autoRenew;
        if (data.isKeeperPort !== undefined) _state.isKeeperPort = data.isKeeperPort;

        renderAll();
        renderGameName();

        if (data.statusMessage) {
            showToast(data.statusMessage, data.statusType || 'success');
        }
    }

    // ---- IPC ----
    sdk.ipc.subscribe('keeper-broadcast').catch(function () {});

    sdk.on('channel', function (msg) {
        if (msg.channel === 'keeper-broadcast' && msg.data) {
            handleHostUpdate(msg.data);
        }
    });

    sdk.on('theme', function (theme) {
        document.body.classList.toggle('dark-mode', theme === 'dark');
    });

    // Request initial data
    sendAction('refresh');

})();
