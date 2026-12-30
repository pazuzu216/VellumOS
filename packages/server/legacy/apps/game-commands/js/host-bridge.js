(function (root) {
    "use strict";

    var requestSeq = 0;
    var pending = {};
    var listeners = {};
    var hostWindow = (root.parent && root.parent !== root) ? root.parent : (root.opener || null);
    var REQUEST_TIMEOUT = 12000;

    function requestId() {
        requestSeq += 1;
        return "gamecmd_" + requestSeq + "_" + Date.now();
    }

    function send(type, payload) {
        if (!hostWindow) return false;
        try {
            hostWindow.postMessage(Object.assign({ type: type }, payload || {}), "*");
            return true;
        } catch (e) {
            return false;
        }
    }

    function request(type, payload, timeout) {
        return new Promise(function (resolve, reject) {
            if (!hostWindow) {
                reject(new Error("No host window"));
                return;
            }
            var rid = requestId();
            var timer = setTimeout(function () {
                delete pending[rid];
                reject(new Error("Request timeout: " + type));
            }, timeout || REQUEST_TIMEOUT);
            pending[rid] = { resolve: resolve, reject: reject, timer: timer };
            send(type, Object.assign({ requestId: rid }, payload || {}));
        });
    }

    function emit(type, data) {
        var list = listeners[type] || [];
        for (var i = 0; i < list.length; i++) {
            try { list[i](data); } catch (e) { /* ignore listener errors */ }
        }
    }

    function on(type, callback) {
        if (!listeners[type]) listeners[type] = [];
        listeners[type].push(callback);
    }

    function handleMessage(event) {
        var data = event.data || {};
        if (!data || typeof data.type !== "string") return;
        if (data.type.indexOf("coc-host-") !== 0) return;
        if (data.requestId && pending[data.requestId]) {
            var entry = pending[data.requestId];
            delete pending[data.requestId];
            clearTimeout(entry.timer);
            entry.resolve(data);
            return;
        }
        emit(data.type.replace(/^coc-host-/, ""), data);
    }

    function getDirectLoginUsername() {
        var seen = [];
        var candidates = [hostWindow, root.parent, root.top, root.opener];
        for (var i = 0; i < candidates.length; i++) {
            var win = candidates[i];
            if (!win || seen.indexOf(win) !== -1) continue;
            seen.push(win);
            try {
                if (win.loginManager && typeof win.loginManager.getUsername === "function") {
                    var login = String(win.loginManager.getUsername() || "").trim();
                    if (login) return login;
                }
            } catch (e) { /* cross-origin or unavailable */ }
        }
        return "";
    }

    function getHostCandidateWith(predicate) {
        var seen = [];
        var candidates = [hostWindow, root.parent, root.top, root.opener];
        for (var i = 0; i < candidates.length; i++) {
            var win = candidates[i];
            if (!win || seen.indexOf(win) !== -1) continue;
            seen.push(win);
            try {
                if (predicate(win)) return win;
            } catch (e) { /* cross-origin or unavailable */ }
        }
        return null;
    }

    function resolveUrl(input) {
        try {
            return new URL(String(input || ""), root.location.href);
        } catch (e) {
            return null;
        }
    }

    function getRoomTargetFromUrl(input) {
        var url = resolveUrl(input);
        if (!url) return null;
        var roomId = url.searchParams.get("room") || "";
        var manifestUrl = url.searchParams.get("room_manifest") ||
            url.searchParams.get("roomManifest") ||
            url.searchParams.get("room-manifest") ||
            "";
        roomId = String(roomId || "").trim();
        manifestUrl = String(manifestUrl || "").trim();
        if (!roomId && !manifestUrl) return null;
        return {
            roomId: roomId,
            manifestUrl: manifestUrl
        };
    }

    function openUrlInHost(input) {
        var url = String(input || "").trim();
        if (!url) return false;
        var win = getHostCandidateWith(function (candidate) {
            return typeof candidate.openWebBrowserUrl === "function";
        });
        if (win) {
            win.openWebBrowserUrl(url);
            return true;
        }
        try {
            root.open(url, "_blank", "noopener");
            return true;
        } catch (e) {
            return false;
        }
    }

    function applyInstalledRoom(win, roomId) {
        return Promise.resolve(win.rooms.apply(roomId, {
            fullReload: true,
            persistCurrentBeforeSwitch: true,
            showProgress: true
        })).then(function () {
            return { success: true, roomApplied: true, roomId: roomId };
        });
    }

    function roomExists(win, roomId) {
        if (!win || !win.rooms || !roomId) return false;
        try {
            if (typeof win.rooms.get === "function" && win.rooms.get(roomId)) return true;
        } catch (e) { /* ignore */ }
        try {
            if (typeof win.rooms.listCached === "function") {
                var rooms = win.rooms.listCached() || [];
                for (var i = 0; i < rooms.length; i++) {
                    if (String(rooms[i] && rooms[i].id || "").toLowerCase() === String(roomId).toLowerCase()) return true;
                }
            }
        } catch (e2) { /* ignore */ }
        return false;
    }

    function resolveRequestedRoom(win, target) {
        if (!win || !win.rooms || typeof win.rooms.resolveInitialRoom !== "function") {
            return Promise.resolve(null);
        }
        return Promise.resolve(win.rooms.resolveInitialRoom({
            roomId: target.roomId || "",
            roomManifestUrl: target.manifestUrl || "",
            manifestUrl: target.manifestUrl || "",
            readFromUrl: false,
            tryManifestInstall: true,
            tryCatalogInstall: true,
            promptManifestInstall: true,
            promptCatalogInstall: true,
            autoInstallRequired: true,
            silentWarning: false
        })).then(function (room) {
            return room || null;
        });
    }

    function applyRoomTarget(target) {
        var win = getHostCandidateWith(function (candidate) {
            return candidate.rooms && (
                (target.roomId && typeof candidate.rooms.apply === "function") ||
                (target.manifestUrl && (
                    typeof candidate.rooms.resolveInitialRoom === "function" ||
                    typeof candidate.rooms.installFromManifest === "function"
                ))
            );
        });
        if (!win) return Promise.resolve({ success: false, reason: "rooms-api-unavailable" });
        if (target.roomId && roomExists(win, target.roomId) && typeof win.rooms.apply === "function") {
            return applyInstalledRoom(win, target.roomId);
        }
        if (typeof win.rooms.resolveInitialRoom === "function") {
            return resolveRequestedRoom(win, target).then(function (room) {
                var resolvedId = room && room.id ? String(room.id || "") : "";
                if (target.roomId && !target.manifestUrl && resolvedId.toLowerCase() !== String(target.roomId || "").toLowerCase()) {
                    return {
                        success: false,
                        reason: "requested-room-not-resolved",
                        roomId: target.roomId || "",
                        resolvedRoomId: resolvedId || ""
                    };
                }
                if (resolvedId && typeof win.rooms.apply === "function") {
                    return applyInstalledRoom(win, resolvedId).then(function (result) {
                        result.resolvedFromCatalog = !!(target.roomId && resolvedId !== target.roomId);
                        result.requestedRoomId = target.roomId || "";
                        result.manifestUrl = target.manifestUrl || "";
                        return result;
                    });
                }
                return { success: false, reason: "room-not-resolved", roomId: target.roomId || "", manifestUrl: target.manifestUrl || "" };
            }).catch(function (error) {
                return {
                    success: false,
                    reason: "room-resolve-failed",
                    error: error && error.message ? error.message : String(error || "Room resolve failed"),
                    roomId: target.roomId || "",
                    manifestUrl: target.manifestUrl || ""
                };
            });
        }
        if (!target.manifestUrl || typeof win.rooms.installFromManifest !== "function") {
            return Promise.resolve({ success: false, reason: "room-install-unavailable", roomId: target.roomId || "" });
        }
        return Promise.resolve(win.rooms.installFromManifest(target.manifestUrl, {
            makeActive: false
        })).then(function (room) {
            var roomId = room && room.id ? room.id : "";
            if (roomId && typeof win.rooms.apply === "function") {
                return applyInstalledRoom(win, roomId).then(function (result) {
                    result.manifestUrl = target.manifestUrl;
                    return result;
                });
            }
            return { success: true, roomInstalled: true, roomId: roomId, manifestUrl: target.manifestUrl };
        });
    }

    root.addEventListener("message", handleMessage);

    root.GameCommandHost = {
        getUserInfo: function () {
            return request("coc-app-get-user-info", {}, 6000).then(function (info) {
                var directLogin = getDirectLoginUsername();
                if (directLogin) {
                    info.loginUsername = directLogin;
                    info.loginUsernameSource = "host-loginManager";
                }
                return info;
            });
        },
        getTheme: function () {
            return request("coc-app-getTheme", {}, 5000).then(function (resp) {
                return resp.theme || "light";
            });
        },
        setTitle: function (title) {
            send("coc-app-setTitle", { title: title });
        },
        setActiveGame: function (gameName) {
            var normalizedGameName = String(gameName || "").trim();
            var win = getHostCandidateWith(function (candidate) {
                return (
                    candidate.loginManager &&
                    (
                        typeof candidate.loginManager.confirmActiveGameContext === "function" ||
                        typeof candidate.loginManager.setActiveGameContext === "function"
                    )
                ) || typeof candidate.setBroadcastGameName === "function";
            });
            if (win) {
                if (win.loginManager && typeof win.loginManager.confirmActiveGameContext === "function") {
                    return Promise.resolve(win.loginManager.confirmActiveGameContext(normalizedGameName, {
                        source: "game-lobby",
                        reason: "game-enter-completed"
                    })).then(function (result) {
                        if (!result || result.success !== true) {
                            throw new Error("TSim did not confirm the selected game.");
                        }
                        return { success: true, gameName: result.gameName || normalizedGameName };
                    });
                } else if (win.loginManager && typeof win.loginManager.setActiveGameContext === "function") {
                    win.loginManager.setActiveGameContext(normalizedGameName, {
                        source: "game-lobby",
                        reason: "game-enter-completed"
                    });
                } else {
                    win.setBroadcastGameName(normalizedGameName, {
                        source: "game-lobby",
                        sendEnter: false
                    });
                }
                return Promise.resolve({ success: true, gameName: normalizedGameName });
            }
            return request("coc-app-set-active-game", {
                gameName: normalizedGameName
            }, 6000);
        },
        switchGameSession: function (options) {
            var payload = Object.assign({}, options || {});
            payload.gameName = String(payload.gameName || "").trim();
            var win = getHostCandidateWith(function (candidate) {
                return candidate.VellumSessionContext &&
                    typeof candidate.VellumSessionContext.switchGameSession === "function";
            });
            if (win) {
                return Promise.resolve(win.VellumSessionContext.switchGameSession(payload));
            }
            return request("coc-app-switch-game-session", payload, 310000).then(function (result) {
                if (!result || result.success !== true) {
                    var error = new Error(result && result.error || "Atomic game/room switch failed.");
                    error.code = result && result.code || "SESSION_SWITCH_FAILED";
                    throw error;
                }
                return result;
            });
        },
        notify: function (message, type) {
            send("coc-app-toast", { message: message, type: type || "info", duration: 3000 });
        },
        openGameSheet: function (url) {
            var target = getRoomTargetFromUrl(url);
            if (target) {
                return applyRoomTarget(target).then(function (result) {
                    if (result && result.success) return result;
                    return { success: openUrlInHost(url), openedUrl: true };
                });
            }
            return Promise.resolve({ success: openUrlInHost(url), openedUrl: true });
        },
        on: on
    };
})(window);
