// lock-screen.js — Lock overlay with OS user password auth
// Loaded AFTER window-manager.js (needs stopScreensaver for hooking)

(function () {
    'use strict';

    var SETTINGS_KEY = 'coc_lock_settings';
    var _locked = false;
    var _clockInterval = null;
    var _idleTimer = null;
    var _idleTimeout = 15 * 60 * 1000; // 15 min default
    var _enabled = false;
    var _failedAttempts = 0;
    var MAX_FAILED = 5;
    var LOCKOUT_MS = 5 * 60 * 1000;
    var _lockedUntil = 0;

    function _currentUser() {
        return window.userManager ? window.userManager.getCurrentUser() : null;
    }

    function _userHasPassword() {
        var username = _currentUser();
        if (!username || !window.userManager) return false;
        var user = window.userManager.getUser(username);
        // getUser doesn't expose hasPassword — check via listUsers
        var users = window.userManager.listUsers();
        for (var i = 0; i < users.length; i++) {
            if (users[i].username === username) return users[i].hasPassword;
        }
        return false;
    }

    function loadSettings() {
        try {
            var raw = appStorage.getItem(SETTINGS_KEY);
            if (raw) {
                var s = JSON.parse(raw);
                _enabled = !!s.enabled;
                if (typeof s.idleTimeout === 'number') _idleTimeout = s.idleTimeout;
            }
        } catch (e) { /* defaults */ }
    }

    function saveSettings() {
        try {
            appStorage.setItem(SETTINGS_KEY, JSON.stringify({
                enabled: _enabled,
                idleTimeout: _idleTimeout
            }));
        } catch (e) { /* quota */ }
    }

    // --- Clock rendering ---

    function updateClock() {
        var clockEl = document.getElementById('lsClock');
        if (!clockEl) return;
        var now = new Date();
        var h = now.getHours().toString().padStart(2, '0');
        var m = now.getMinutes().toString().padStart(2, '0');
        clockEl.textContent = h + ':' + m;

        var dateEl = document.getElementById('lsDate');
        if (dateEl) {
            dateEl.textContent = now.toLocaleDateString(undefined, {
                weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
            });
        }
    }

    // --- Lock / Unlock ---

    function activateLockScreen() {
        if (_locked) return;
        var overlay = document.getElementById('lockScreenOverlay');
        if (!overlay) return;

        // Copy desktop wallpaper to lock screen for blur effect
        var desktopBg = document.getElementById('desktopBackground');
        if (desktopBg) {
            var cs = window.getComputedStyle(desktopBg);
            overlay.style.backgroundImage = cs.backgroundImage;
            overlay.style.backgroundSize = cs.backgroundSize || 'cover';
            overlay.style.backgroundPosition = cs.backgroundPosition || 'center';
            overlay.style.backgroundRepeat = cs.backgroundRepeat || 'no-repeat';
            if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') {
                overlay.style.backgroundColor = cs.backgroundColor;
            }
        }

        // Stop screensaver if running
        if (window.stopScreensaver) window.stopScreensaver();

        _locked = true;
        _failedAttempts = 0;
        overlay.style.display = 'flex';
        updateClock();
        _clockInterval = setInterval(updateClock, 1000);

        // Populate user avatar and name
        var username = _currentUser();
        var avatarEl = document.getElementById('lsUserAvatar');
        var nameEl = document.getElementById('lsUserName');
        if (avatarEl && window.userManager && username) {
            avatarEl.innerHTML = '';
            avatarEl.appendChild(window.userManager.getAvatarHTML(username, 64));
        }
        if (nameEl && window.userManager && username) {
            var user = window.userManager.getUser(username);
            nameEl.textContent = (user && user.displayName) || username;
        }

        var hasPassword = _userHasPassword();

        var pinInput = document.getElementById('lsPinInput');
        if (pinInput) { pinInput.value = ''; }
        var errorEl = document.getElementById('lsError');
        if (errorEl) errorEl.textContent = '';

        // Show/hide password area based on whether user has a password
        var pinArea = document.getElementById('lsPinArea');
        if (pinArea) {
            pinArea.style.display = hasPassword ? '' : 'none';
        }
        var noPinMsg = document.getElementById('lsNoPinMsg');
        if (noPinMsg) {
            noPinMsg.style.display = hasPassword ? 'none' : '';
        }

        if (hasPassword && pinInput) {
            setTimeout(function () { pinInput.focus(); }, 50);
        }

        if (window.systemSounds) window.systemSounds.play('lock');
        if (window.activityLog) window.activityLog.log('system', 'Screen locked');
    }

    function deactivateLockScreen() {
        _locked = false;
        _failedAttempts = 0;
        var overlay = document.getElementById('lockScreenOverlay');
        if (overlay) overlay.style.display = 'none';
        if (_clockInterval) { clearInterval(_clockInterval); _clockInterval = null; }
        resetIdleTimer();
        if (window.systemSounds) window.systemSounds.play('unlock');
        if (window.activityLog) window.activityLog.log('system', 'Screen unlocked');
    }

    function attemptUnlock(password) {
        var errorEl = document.getElementById('lsError');

        // If no password set, just unlock
        if (!_userHasPassword()) {
            deactivateLockScreen();
            return;
        }

        // Check lockout
        if (_lockedUntil && Date.now() < _lockedUntil) {
            var remaining = Math.ceil((_lockedUntil - Date.now()) / 60000);
            if (errorEl) errorEl.textContent = 'Too many failed attempts. Try again in ' + remaining + ' min.';
            return;
        }

        if (!password) {
            if (errorEl) errorEl.textContent = 'Enter your password.';
            return;
        }

        var username = _currentUser();
        if (!username || !window.userManager) {
            if (errorEl) errorEl.textContent = 'No user session found.';
            return;
        }

        // Use OS user authenticate
        window.userManager.authenticate(username, password).then(function (result) {
            if (result.success) {
                deactivateLockScreen();
            } else {
                _failedAttempts++;
                if (window.systemSounds) window.systemSounds.play('error');
                if (_failedAttempts >= MAX_FAILED) {
                    _lockedUntil = Date.now() + LOCKOUT_MS;
                    if (errorEl) errorEl.textContent = 'Too many failed attempts. Locked for 5 minutes.';
                } else {
                    if (errorEl) errorEl.textContent = result.error || 'Incorrect password.';
                }
                var pinInput = document.getElementById('lsPinInput');
                if (pinInput) { pinInput.value = ''; pinInput.focus(); }
            }
        }).catch(function () {
            if (errorEl) errorEl.textContent = 'Error verifying password.';
        });
    }

    // --- Idle timer ---

    function resetIdleTimer() {
        if (_idleTimer) clearTimeout(_idleTimer);
        if (!_enabled || _locked) return;
        // Only auto-lock if user has a password set
        if (!_userHasPassword()) return;
        _idleTimer = setTimeout(function () {
            activateLockScreen();
        }, _idleTimeout);
    }

    function setupIdleListeners() {
        var events = ['mousemove', 'keydown', 'mousedown', 'touchstart', 'scroll'];
        for (var i = 0; i < events.length; i++) {
            document.addEventListener(events[i], resetIdleTimer, { passive: true });
        }
    }

    // --- Init ---

    function init() {
        loadSettings();

        var unlockBtn = document.getElementById('lsUnlockBtn');
        if (unlockBtn) {
            unlockBtn.addEventListener('click', function () {
                var pinInput = document.getElementById('lsPinInput');
                attemptUnlock(pinInput ? pinInput.value : '');
            });
        }

        var pinInput = document.getElementById('lsPinInput');
        if (pinInput) {
            pinInput.addEventListener('keydown', function (e) {
                if (e.key === 'Enter') {
                    attemptUnlock(this.value);
                }
            });

            // Show/hide toggle
            var toggleBtn = document.createElement('button');
            toggleBtn.type = 'button';
            toggleBtn.className = 'pw-toggle-btn';
            toggleBtn.textContent = 'Show';
            toggleBtn.setAttribute('tabindex', '-1');
            toggleBtn.addEventListener('click', function (e) {
                e.preventDefault();
                if (pinInput.type === 'password') {
                    pinInput.type = 'text';
                    toggleBtn.textContent = 'Hide';
                } else {
                    pinInput.type = 'password';
                    toggleBtn.textContent = 'Show';
                }
            });
            pinInput.parentNode.style.position = 'relative';
            pinInput.parentNode.appendChild(toggleBtn);

            // Capslock warning
            var capsWarn = document.createElement('div');
            capsWarn.className = 'capslock-warning';
            capsWarn.textContent = 'Caps Lock is on';
            capsWarn.style.display = 'none';
            pinInput.parentNode.appendChild(capsWarn);
            function checkCaps(e) {
                capsWarn.style.display = e.getModifierState && e.getModifierState('CapsLock') ? '' : 'none';
            }
            pinInput.addEventListener('keydown', checkCaps);
            pinInput.addEventListener('keyup', checkCaps);
        }

        // Dismiss button (when no password set)
        var dismissBtn = document.getElementById('lsDismissBtn');
        if (dismissBtn) {
            dismissBtn.addEventListener('click', function () {
                deactivateLockScreen();
            });
        }

        // Switch User button
        var switchBtn = document.getElementById('lsSwitchUserBtn');
        if (switchBtn) {
            switchBtn.addEventListener('click', function () {
                deactivateLockScreen();
                if (window.userManager) window.userManager.logout();
            });
        }

        // Lock from Start Menu
        var lockMenuBtn = document.getElementById('startMenuLockBtn');
        if (lockMenuBtn) {
            lockMenuBtn.addEventListener('click', function () {
                activateLockScreen();
            });
        }

        var enableCb = document.getElementById('lsEnableIdle');
        if (enableCb) {
            enableCb.checked = _enabled;
            enableCb.addEventListener('change', function () {
                _enabled = this.checked;
                saveSettings();
                resetIdleTimer();
            });
        }

        var timeoutSelect = document.getElementById('lsIdleTimeout');
        if (timeoutSelect) {
            timeoutSelect.value = String(_idleTimeout);
            timeoutSelect.addEventListener('change', function () {
                _idleTimeout = parseInt(this.value, 10) || 900000;
                saveSettings();
                resetIdleTimer();
            });
        }

        setupIdleListeners();
        resetIdleTimer();

        // Hook screensaver: when screensaver stops, activate lock if enabled
        if (window.stopScreensaver) {
            var _origStop = window.stopScreensaver;
            window.stopScreensaver = function () {
                _origStop();
                if (_enabled && _userHasPassword() && !_locked) {
                    activateLockScreen();
                }
            };
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }

    window.lockScreen = {
        lock: activateLockScreen,
        unlock: deactivateLockScreen,
        isLocked: function () { return _locked; }
    };
})();
