(function () {
    "use strict";

    var SYSTEM_NAMES = ["General", "D6", "GURPS", "Mutant", "TL", "B5", "WoD", "WoDv2", "Loop", "Mutant0", "Labyrinth", "SS"];
    var COMMANDS = ["GAMELIST", "GAMEINFO", "GAMECREATE", "GAMEDELETE", "GAMEINVITE", "GAMEUNINVITE", "GAMEACCEPT", "GAMEDECLINE", "GAMEENTER", "GAMEEXIT", "GAMEBROADCAST", "GAMESETSHEET"];

    var state = {
        user: null,
        games: [],
        selectedGame: "",
        selectedInfo: null,
        activeGame: "",
        loginUsername: "",
        detailsVisible: false,
        browserTag: getBrowserTag()
    };

    var els = {
        roleBadge: document.getElementById("roleBadge"),
        btnRefreshAll: document.getElementById("btnRefreshAll"),
        showAllGames: document.getElementById("showAllGames"),
        createGameForm: document.getElementById("createGameForm"),
        newGameName: document.getElementById("newGameName"),
        newGameSystem: document.getElementById("newGameSystem"),
        gameList: document.getElementById("gameList"),
        detailTitle: document.getElementById("detailTitle"),
        detailBody: document.getElementById("detailBody"),
        notice: document.getElementById("notice"),
        advancedForm: document.getElementById("advancedForm"),
        advancedCommand: document.getElementById("advancedCommand"),
        advancedParams: document.getElementById("advancedParams"),
        advancedOutput: document.getElementById("advancedOutput")
    };

    function init() {
        restoreState();
        bindEvents();
        if (window.GameCommandHost) {
            window.GameCommandHost.setTitle("Game Lobby");
            window.GameCommandHost.getTheme().then(applyTheme).catch(function () {
                applyTheme(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
            });
            window.GameCommandHost.on("theme", function (data) {
                applyTheme(data.theme || "light");
            });
            window.GameCommandHost.on("session-context", function (data) {
                var status = String(data && data.status || "");
                if (status === "preparing" || status === "committing") {
                    showNotice(String(data.phase || "Switching game session") + "...", "busy");
                }
            });
        }
        loadIdentity().then(function () {
            if (!currentNavn()) {
                els.gameList.innerHTML = '<div class="empty">Could not read the login user from VellumOS.</div>';
                return null;
            }
            return loadGames();
        }).catch(showError);
    }

    function getBrowserTag() {
        var key = "game_lobby_browsertag";
        try {
            var existing = sessionStorage.getItem(key);
            if (existing) return existing;
            var created = "gamelobby_" + Date.now() + "_" + Math.floor(Math.random() * 100000);
            sessionStorage.setItem(key, created);
            return created;
        } catch (e) {
            return "gamelobby_" + Date.now();
        }
    }

    function restoreState() {
        try {
            var raw = localStorage.getItem("vellum_game_lobby_state");
            if (!raw) return;
            var saved = JSON.parse(raw);
            if (saved && typeof saved === "object") {
                if (saved.selectedGame) state.selectedGame = saved.selectedGame;
                els.showAllGames.checked = !!saved.showAllGames;
            }
        } catch (e) { /* ignore */ }
    }

    function saveState() {
        try {
            localStorage.setItem("vellum_game_lobby_state", JSON.stringify({
                selectedGame: state.selectedGame || "",
                showAllGames: !!els.showAllGames.checked
            }));
        } catch (e) { /* ignore */ }
    }

    function bindEvents() {
        els.btnRefreshAll.addEventListener("click", function () {
            refreshAll().catch(showError);
        });
        els.showAllGames.addEventListener("change", function () {
            saveState();
            loadGames().catch(showError);
        });
        els.createGameForm.addEventListener("submit", function (event) {
            event.preventDefault();
            createGame().catch(showError);
        });
        els.gameList.addEventListener("click", function (event) {
            var button = event.target.closest("[data-action]");
            var row = event.target.closest("[data-game]");
            if (button) {
                event.preventDefault();
                handleGameAction(button.dataset.action, button.dataset.game || "").catch(showError);
                return;
            }
            if (row) {
                selectGame(row.dataset.game || "", false).catch(showError);
            }
        });
        els.detailBody.addEventListener("submit", handleDetailSubmit);
        els.detailBody.addEventListener("click", handleDetailClick);
        els.detailBody.addEventListener("change", function (event) {
            if (event.target && event.target.name === "broadcastPreset") {
                updateBroadcastManualVisibility();
            }
        });
        els.advancedForm.addEventListener("submit", function (event) {
            event.preventDefault();
            runAdvanced().catch(showError);
        });
    }

    function applyTheme(theme) {
        document.body.classList.toggle("dark-mode", theme === "dark");
    }

    async function refreshAll() {
        await loadIdentity();
        if (!currentNavn()) {
            els.gameList.innerHTML = '<div class="empty">Could not read the login user from VellumOS.</div>';
            return [];
        }
        return loadGames({ refreshVisibleInfo: state.detailsVisible });
    }

    async function loadIdentity() {
        setRole("loading", "");
        if (!window.GameCommandHost) {
            state.user = null;
            state.loginUsername = "";
            setRole("direct", "");
            showNotice("VellumOS identity is unavailable.", "error");
            return null;
        }
        try {
            var info = await window.GameCommandHost.getUserInfo();
            var login = trim(info && info.loginUsername);
            state.user = Object.assign({}, info || {}, {
                loginUsername: login,
                aliasName: trim(info && (info.sessionName || info.playerName))
            });
            state.loginUsername = login;
            if (login) {
                showNotice("Identity refreshed.", "ok");
            } else {
                showNotice("Could not read the login username from VellumOS.", "error");
            }
            if (state.user.isSL || state.user.isGM) {
                setRole(state.user.isSL ? "SL" : "GM", "gm");
            } else {
                setRole("player", "");
            }
            saveState();
            return info;
        } catch (e) {
            state.user = null;
            state.loginUsername = "";
            setRole("direct", "");
            showNotice("Could not read VellumOS identity.", "error");
            return null;
        }
    }

    function setRole(text, mode) {
        els.roleBadge.textContent = text;
        els.roleBadge.className = "pill" + (mode ? " " + mode : "");
    }

    async function loadGames(options) {
        var opts = options || {};
        els.gameList.innerHTML = '<div class="empty">Loading games...</div>';
        var params = els.showAllGames.checked ? { all: "1" } : {};
        var result = await sendGameCommand("GAMELIST", params);
        showCommandResults([result], result.ok ? "Game list updated." : "");
        if (!result.ok) {
            els.gameList.innerHTML = '<div class="empty">Could not load games.</div>';
            return [];
        }
        state.games = parseGameList(result.text, !!els.showAllGames.checked);
        state.activeGame = findActiveGameName(state.games);
        if (state.selectedGame && !hasGame(state.selectedGame)) state.selectedGame = "";
        renderGameList();
        if (state.detailsVisible && state.selectedInfo && state.selectedGame && hasGame(state.selectedGame)) {
            if (opts.refreshVisibleInfo) {
                await loadInfo(state.selectedGame);
            } else {
                renderDetails(state.selectedInfo);
            }
        } else {
            state.selectedInfo = null;
            renderDetails(null);
        }
        return state.games;
    }

    function parseGameList(text, allMode) {
        return String(text || "").split(/\r?\n/).map(function (line) {
            var parts = line.trim().split("|");
            if (!parts[0]) return null;
            if (allMode) {
                return {
                    name: parts[0],
                    gm: parts[1] || "",
                    role: parts[1] ? ("GM: " + parts[1]) : "",
                    system: parts[2] || "",
                    playerCount: parts[3] || "0",
                    status: parts[4] || "",
                    allMode: true
                };
            }
            return {
                name: parts[0],
                role: parts[1] || "",
                system: parts[2] || "",
                playerCount: parts[3] || "0",
                status: parts[4] || "",
                sheetUrl: parts[5] || "",
                sheetProtect: parts[6] || "",
                allMode: false
            };
        }).filter(Boolean);
    }

    function renderGameList() {
        els.gameList.innerHTML = "";
        if (!state.games.length) {
            els.gameList.innerHTML = '<div class="empty">No games returned.</div>';
            return;
        }
        state.games.forEach(function (game) {
            var row = document.createElement("div");
            row.className = "game-row" + (game.name === state.selectedGame ? " selected" : "");
            if (isActiveGame(game)) row.className += " active";
            row.dataset.game = game.name;

            var main = document.createElement("div");
            main.className = "game-main";
            var name = document.createElement("div");
            name.className = "game-name";
            name.textContent = game.name;
            var meta = document.createElement("div");
            meta.className = "game-meta";
            meta.textContent = gameMetaText(game);
            main.appendChild(name);
            main.appendChild(meta);

            var actions = document.createElement("div");
            actions.className = "row-actions";
            appendGameButtons(actions, game);

            row.appendChild(main);
            row.appendChild(actions);
            els.gameList.appendChild(row);
        });
    }

    function gameMetaText(game) {
        var parts = [];
        if (game.role) parts.push(game.role);
        parts.push(systemName(game.system));
        parts.push(game.playerCount + " players");
        if (isActiveGame(game)) {
            parts.push("active");
        } else if (game.status) {
            parts.push(game.status);
        }
        if (game.sheetUrl) parts.push("default sheet");
        return parts.join(", ");
    }

    function findActiveGameName(games) {
        for (var i = 0; i < games.length; i++) {
            if (String(games[i].status || "").toLowerCase() === "entered") return games[i].name;
        }
        return state.activeGame || "";
    }

    function isActiveGame(game) {
        if (!game) return false;
        if (String(game.status || "").toLowerCase() === "entered") return true;
        return !!(state.activeGame && game.name && game.name.toLowerCase() === state.activeGame.toLowerCase());
    }

    function getGameByName(name) {
        var lower = String(name || "").toLowerCase();
        if (!lower) return null;
        for (var i = 0; i < state.games.length; i++) {
            if (state.games[i].name.toLowerCase() === lower) return state.games[i];
        }
        return null;
    }

    async function resolveGameSheetUrl(name) {
        if (!name) return "";
        var row = getGameByName(name);
        var rowSheet = trim(row && row.sheetUrl);
        if (rowSheet) return rowSheet;
        if (state.selectedInfo && String(state.selectedInfo.name || "").toLowerCase() === String(name).toLowerCase()) {
            var selectedSheet = trim(state.selectedInfo.sheeturl);
            if (selectedSheet) return selectedSheet;
        }
        var info = await fetchGameInfo(name, true).catch(function () { return null; });
        return trim(info && info.sheeturl);
    }

    function normalizeSheetUrl(value) {
        var text = trim(value);
        if (!text) return "";
        try {
            var url = new URL(text, window.location.href);
            url.hash = "";
            return url.href.replace(/[?&]tid=[^&]+/i, "").replace(/[?&]dt=[^&]+/i, "");
        } catch (e) {
            return text;
        }
    }

    function describeSheetTarget(sheetUrl) {
        var text = trim(sheetUrl);
        if (!text) return "the configured sheet";
        try {
            var url = new URL(text, window.location.href);
            var roomId = url.searchParams.get("room") || "";
            var roomManifest = url.searchParams.get("room_manifest") ||
                url.searchParams.get("roomManifest") ||
                url.searchParams.get("room-manifest") ||
                "";
            if (roomId) return 'room "' + roomId + '"';
            if (roomManifest) return "a room link";
            return url.pathname.split("/").filter(Boolean).pop() || url.hostname || text;
        } catch (e) {
            return text;
        }
    }

    function shouldOpenSheetForGame(gameName, targetSheet, previousSheet) {
        var target = normalizeSheetUrl(targetSheet);
        if (!target) return false;
        var previous = normalizeSheetUrl(previousSheet);
        if (previous && previous === target) return false;

        var label = describeSheetTarget(targetSheet);
        return window.confirm(
            'Game "' + gameName + '" uses a different sheet/room (' + label + '). Open it now?'
        );
    }

    function appendGameButtons(container, game) {
        if (game.role === "invited") {
            container.appendChild(actionButton("Accept", "accept", game.name, "success-button"));
            container.appendChild(actionButton("Decline", "decline", game.name, "warning-button"));
            return;
        }
        container.appendChild(actionButton(isActiveGame(game) ? "Active" : "Enter", isActiveGame(game) ? "active" : "enter", game.name, isActiveGame(game) ? "success-button" : "primary-button"));
        container.appendChild(actionButton("Info", "info", game.name, "secondary-button"));
        if (canManageGameRow(game)) {
            container.appendChild(actionButton("Invite", "invite", game.name, "secondary-button"));
            container.appendChild(actionButton("Sheet", "sheet", game.name, "secondary-button"));
            container.appendChild(actionButton("Broadcast", "broadcast", game.name, "secondary-button"));
            container.appendChild(actionButton("Delete", "delete", game.name, "danger-button"));
        } else if (!game.allMode) {
            container.appendChild(actionButton("Leave", "leave", game.name, "danger-button"));
        }
    }

    function actionButton(label, action, game, className) {
        var button = document.createElement("button");
        button.type = "button";
        button.className = className || "secondary-button";
        button.dataset.action = action;
        button.dataset.game = game;
        button.textContent = label;
        return button;
    }

    function canManageGameRow(game) {
        if (!game) return false;
        if (game.role === "GM") return true;
        var login = currentLoginName().toLowerCase();
        return !!(game.gm && login && game.gm.toLowerCase() === login);
    }

    async function selectGame(name, refreshInfo) {
        state.selectedGame = name || "";
        saveState();
        renderGameList();
        if (!state.selectedGame) {
            renderDetails(null);
            return null;
        }
        if (refreshInfo !== false) {
            return loadInfo(state.selectedGame);
        }
        if (state.selectedInfo && state.selectedInfo.name === state.selectedGame) {
            renderDetails(state.selectedInfo);
            return state.selectedInfo;
        }
        state.selectedInfo = null;
        renderDetails(null);
        renderGameList();
        return null;
    }

    async function loadInfo(name) {
        els.detailTitle.textContent = name ? ("Game: " + name) : "Game Details";
        els.detailBody.innerHTML = '<div class="empty">Loading details...</div>';
        var info = await fetchGameInfo(name, false);
        if (!info) {
            state.selectedInfo = null;
            els.detailBody.innerHTML = '<div class="empty">Could not load details.</div>';
            return null;
        }
        state.selectedGame = info.name || name;
        state.selectedInfo = info;
        renderDetails(state.selectedInfo);
        return state.selectedInfo;
    }

    async function fetchGameInfo(name, quiet) {
        var result = await sendGameCommand("GAMEINFO", { name: name });
        if (!quiet) showCommandResults([result], result.ok ? "Details loaded for " + name + "." : "");
        if (!result.ok) return null;
        var info = parseGameInfo(result.text);
        if (!info.name) info.name = name || "";
        return info;
    }

    function parseGameInfo(text) {
        var data = {};
        String(text || "").split("|").forEach(function (part) {
            var idx = part.indexOf("=");
            if (idx < 0) return;
            data[part.slice(0, idx)] = part.slice(idx + 1);
        });
        data.playersList = parsePlayers(data.players || "");
        return data;
    }

    function parsePlayers(text) {
        if (!text) return [];
        return text.split(",").map(function (entry) {
            var match = entry.match(/^(.+):([^*]+)(\*)?$/);
            if (!match) return null;
            return { name: match[1], status: match[2], active: !!match[3] };
        }).filter(Boolean);
    }

    function renderDetails(info) {
        els.detailBody.innerHTML = "";
        if (!info) {
            state.detailsVisible = false;
            els.detailTitle.textContent = "Game Details";
            els.detailBody.innerHTML = '<div class="empty">Click Info on a game to show details.</div>';
            return;
        }
        state.detailsVisible = true;
        els.detailTitle.textContent = "Game: " + (info.name || state.selectedGame);
        appendSummary(info);
        appendPlayers(info);
        if (canManageInfo(info)) appendGmTools(info);
    }

    function appendSummary(info) {
        var section = div("detail-section");
        var grid = div("detail-grid");
        grid.appendChild(detailCell("GM", info.gm || ""));
        grid.appendChild(detailCell("System", systemName(info.system)));
        grid.appendChild(detailCell("Default Sheet", info.sheeturl || ""));
        grid.appendChild(detailCell("Broadcast", info.broadcast || "hidden/off"));
        section.appendChild(grid);
        els.detailBody.appendChild(section);
    }

    function appendPlayers(info) {
        var section = div("detail-section");
        var heading = document.createElement("h2");
        heading.textContent = "Players";
        section.appendChild(heading);
        if (!info.playersList.length) {
            var empty = div("empty");
            empty.textContent = "No players yet.";
            section.appendChild(empty);
        } else {
            info.playersList.forEach(function (player) {
                var row = div("player-row");
                var main = div("");
                var name = div("player-name");
                name.textContent = player.name;
                var meta = div("player-meta");
                meta.textContent = player.status + (player.active ? ", active" : "");
                main.appendChild(name);
                main.appendChild(meta);
                row.appendChild(main);
                if (canManageInfo(info)) {
                    var remove = actionButton("Remove", "remove-player", info.name || state.selectedGame, "danger-button");
                    remove.dataset.player = player.name;
                    row.appendChild(remove);
                } else {
                    row.appendChild(document.createElement("span"));
                }
                section.appendChild(row);
            });
        }
        els.detailBody.appendChild(section);
    }

    function appendGmTools(info) {
        var section = div("detail-section");
        var heading = document.createElement("h2");
        heading.textContent = "GM Actions";
        section.appendChild(heading);

        var stack = div("form-stack");
        stack.appendChild(formInvite());
        stack.appendChild(formSheet(info));
        stack.appendChild(formBroadcast(info));
        section.appendChild(stack);
        els.detailBody.appendChild(section);
        updateBroadcastManualVisibility();
    }

    function formInvite() {
        var form = document.createElement("form");
        form.className = "form-stack two-cols";
        form.dataset.form = "invite";
        form.innerHTML =
            '<label><span>Invite player</span><input name="player" type="text" placeholder="login or session name"></label>' +
            '<label><span>&nbsp;</span><button class="secondary-button" type="submit">Send Invite</button></label>';
        return form;
    }

    function formSheet(info) {
        var form = document.createElement("form");
        form.className = "form-stack";
        form.dataset.form = "sheet";
        form.innerHTML =
            '<label><span>Default sheet URL</span><input name="sheeturl" type="text" value="' + escapeAttr(info.sheeturl || "") + '" placeholder="blank clears default"></label>' +
            '<label><span>Protect</span><input name="sheetprotect" type="text" value="' + escapeAttr(info.sheetprotect || "") + '" placeholder="optional"></label>' +
            '<div class="detail-actions"><button class="secondary-button" type="submit">Set Sheet</button><button class="warning-button" type="button" data-detail-action="clear-sheet">Clear Sheet</button></div>';
        return form;
    }

    function parseBroadcastFormState(info) {
        var broadcast = trim(info && info.broadcast);
        if (!broadcast || broadcast === "hidden/off" || broadcast.toLowerCase() === "off") {
            return { preset: "off", from: "all", to: "all" };
        }
        var routes = broadcast.split(";").map(function (route) { return trim(route); }).filter(Boolean);
        if (routes.length === 1) {
            var parts = routes[0].split(">");
            var from = trim(parts[0]);
            var to = trim(parts.slice(1).join(">"));
            if (from.toLowerCase() === "all" && to.toLowerCase() === "all") {
                return { preset: "all_all", from: "all", to: "all" };
            }
            if (from.toLowerCase() === "gm" && to.toLowerCase() === "all") {
                return { preset: "gm_all", from: "gm", to: "all" };
            }
            return { preset: "manual", from: from || "all", to: to || "all" };
        }
        var fromValues = {};
        var toValues = {};
        routes.forEach(function (route) {
            var parts = route.split(">");
            var from = trim(parts[0]);
            var to = trim(parts.slice(1).join(">"));
            if (from) fromValues[from.toLowerCase()] = from;
            if (to) toValues[to.toLowerCase()] = to;
        });
        return {
            preset: "manual",
            from: Object.keys(fromValues).map(function (key) { return fromValues[key]; }).join("+") || "all",
            to: Object.keys(toValues).map(function (key) { return toValues[key]; }).join("+") || "all"
        };
    }

    function formBroadcast(info) {
        var current = parseBroadcastFormState(info || {});
        var form = document.createElement("form");
        form.className = "form-stack";
        form.dataset.form = "broadcast";
        form.innerHTML =
            '<label><span>Broadcast</span><select name="broadcastPreset">' +
            '<option value="all_all"' + (current.preset === "all_all" ? " selected" : "") + '>All -> All</option>' +
            '<option value="gm_all"' + (current.preset === "gm_all" ? " selected" : "") + '>GM -> All</option>' +
            '<option value="off"' + (current.preset === "off" ? " selected" : "") + '>Off</option>' +
            '<option value="manual"' + (current.preset === "manual" ? " selected" : "") + '>Manual</option>' +
            '</select></label>' +
            '<div class="form-stack two-cols broadcast-manual hidden">' +
            '<label><span>FROM</span><input name="from" type="text" value="' + escapeAttr(current.from || "all") + '"></label>' +
            '<label><span>TO</span><input name="to" type="text" value="' + escapeAttr(current.to || "all") + '"></label>' +
            '</div>' +
            '<div class="detail-actions"><button class="secondary-button" type="submit">Apply Broadcast</button></div>';
        return form;
    }

    function detailCell(key, value) {
        var cell = div("detail-cell");
        var k = document.createElement("span");
        k.textContent = key;
        var v = document.createElement("strong");
        v.textContent = value || "(empty)";
        cell.appendChild(k);
        cell.appendChild(v);
        return cell;
    }

    function handleDetailSubmit(event) {
        var form = event.target.closest("form[data-form]");
        if (!form) return;
        event.preventDefault();
        var type = form.dataset.form;
        if (type === "invite") {
            invitePlayer(form).catch(showError);
        } else if (type === "sheet") {
            setSheet(form).catch(showError);
        } else if (type === "broadcast") {
            setBroadcast(form).catch(showError);
        }
    }

    function handleDetailClick(event) {
        var action = event.target.closest("[data-detail-action], [data-action]");
        if (!action) return;
        if (action.dataset.detailAction === "clear-sheet") {
            event.preventDefault();
            clearSheet().catch(showError);
            return;
        }
        if (action.dataset.action === "remove-player") {
            event.preventDefault();
            removePlayer(action.dataset.player || "").catch(showError);
        }
    }

    async function createGame() {
        var name = trim(els.newGameName.value);
        if (!name) throw new Error("Game name is required.");
        var result = await runSteps([{ kom: "GAMECREATE", params: { name: name, system: els.newGameSystem.value || "0" } }]);
        if (lastOk(result)) {
            els.newGameName.value = "";
            state.selectedGame = name.toLowerCase();
            await loadGames();
            showNotice("Created game: " + name, "ok");
        }
    }

    async function handleGameAction(action, gameName) {
        if (!gameName) return;
        if (action === "active") {
            await selectGame(gameName, false);
            showNotice(gameName + " is already active.", "ok");
            return;
        }
        if (action === "info") {
            await selectGame(gameName, true);
            showNotice("Showing details for " + gameName + ".", "ok");
            return;
        }
        if (action === "invite" || action === "sheet" || action === "broadcast") {
            await selectGame(gameName, true);
            focusGmTool(action);
            showNotice("Ready to " + action + " for " + gameName + ".", "ok");
            return;
        }
        if (action === "enter") {
            await enterGameSession(gameName);
            return;
        }
        if (action === "accept") {
            var acceptResults = await runSteps([{ kom: "GAMEACCEPT", params: { name: gameName } }]);
            if (lastOk(acceptResults)) {
                await loadGames();
                showNotice("Accepted invite to " + gameName + ".", "ok");
            }
            return;
        }
        if (action === "decline") {
            var declineResults = await runSteps([{ kom: "GAMEDECLINE", params: { name: gameName } }]);
            if (lastOk(declineResults)) {
                await loadGames();
                showNotice("Declined invite to " + gameName + ".", "ok");
            }
            return;
        }
        if (action === "leave") {
            if (!window.confirm('Leave game "' + gameName + '"?')) return;
            var leaveResults = await runSteps([{ kom: "GAMEDELETE", params: { name: gameName } }]);
            if (lastOk(leaveResults)) {
                if (state.activeGame.toLowerCase() === gameName.toLowerCase()) state.activeGame = "";
                await loadGames();
                showNotice("Left game: " + gameName, "ok");
            }
            return;
        }
        if (action === "delete") {
            if (!window.confirm('Delete game "' + gameName + '"? This cannot be undone.')) return;
            var deleteResults = await runSteps([{ kom: "GAMEDELETE", params: { name: gameName } }]);
            if (lastOk(deleteResults)) {
                if (state.activeGame.toLowerCase() === gameName.toLowerCase()) state.activeGame = "";
                await loadGames();
                showNotice("Deleted game: " + gameName, "ok");
            }
        }
    }

    async function enterGameSession(gameName) {
        showNotice("Preparing " + gameName + "...", "busy");
        var previousSheet = await resolveGameSheetUrl(state.activeGame);
        var targetSheet = await resolveGameSheetUrl(gameName);
        var openSheet = shouldOpenSheetForGame(gameName, targetSheet, previousSheet);
        if (!(window.GameCommandHost && typeof window.GameCommandHost.switchGameSession === "function")) {
            throw new Error("Atomic game/room switching is unavailable in this VellumOS build.");
        }
        showNotice("Entering " + gameName + "...", "busy");
        var switchResult = await window.GameCommandHost.switchGameSession({
            gameName: gameName,
            sheetUrl: targetSheet,
            openSheet: openSheet,
            browserTag: state.browserTag,
            loginUsername: requireLoginUser()
        });
        state.selectedGame = gameName;
        state.activeGame = gameName;
        try {
            await loadGames({ keepDetails: true });
        } catch (refreshError) {
            console.warn("Game entered, but lobby refresh failed:", refreshError);
        }
        if (switchResult && switchResult.roomApplied) {
            showNotice("Entered " + gameName + " and activated its room.", "ok");
        } else if (switchResult && switchResult.openedUrl) {
            showNotice("Entered " + gameName + " and opened the sheet.", "ok");
        } else {
            showNotice("Entered game: " + gameName, "ok");
        }
        return switchResult;
    }

    function focusGmTool(action) {
        var selector = action === "invite" ? 'form[data-form="invite"] input[name="player"]'
            : action === "sheet" ? 'form[data-form="sheet"] input[name="sheeturl"]'
            : 'form[data-form="broadcast"] select[name="broadcastPreset"]';
        var el = els.detailBody.querySelector(selector);
        if (el) {
            el.scrollIntoView({ block: "center" });
            el.focus();
        }
    }

    async function invitePlayer(form) {
        var player = trim(form.elements.player && form.elements.player.value);
        if (!player) throw new Error("Player is required.");
        var results = await runWithEnter("GAMEINVITE", { player: player });
        if (lastOk(results)) {
            form.reset();
            await loadInfo(state.selectedGame);
            await loadGames();
            showNotice("Invite sent to " + player + ".", "ok");
        }
    }

    async function removePlayer(player) {
        if (!player) return;
        if (!window.confirm('Remove "' + player + '" from this game?')) return;
        var results = await runWithEnter("GAMEUNINVITE", { player: player });
        if (lastOk(results)) {
            await loadInfo(state.selectedGame);
            await loadGames();
            showNotice("Removed " + player + " from " + state.selectedGame + ".", "ok");
        }
    }

    async function setSheet(form) {
        var params = {
            sheeturl: trim(form.elements.sheeturl && form.elements.sheeturl.value),
            sheetprotect: trim(form.elements.sheetprotect && form.elements.sheetprotect.value)
        };
        var results = await runWithEnter("GAMESETSHEET", params);
        if (lastOk(results)) {
            await loadInfo(state.selectedGame);
            await loadGames();
            showNotice("Default sheet updated for " + state.selectedGame + ".", "ok");
        }
    }

    async function clearSheet() {
        var results = await runWithEnter("GAMESETSHEET", { sheeturl: "", sheetprotect: "" });
        if (lastOk(results)) {
            await loadInfo(state.selectedGame);
            await loadGames();
            showNotice("Default sheet cleared for " + state.selectedGame + ".", "ok");
        }
    }

    async function setBroadcast(form) {
        var mode = form.elements.broadcastPreset.value;
        var params = { name: state.selectedGame, FROM: "all", TO: "all", ON: "TRUE" };
        var clearParams = { name: state.selectedGame, FROM: "off", TO: "", ON: "FALSE" };
        if (mode === "gm_all") {
            params.FROM = "gm";
            params.TO = "all";
        } else if (mode === "off") {
            params.FROM = "off";
            params.TO = "";
            params.ON = "FALSE";
        } else if (mode === "manual") {
            params.FROM = trim(form.elements.from && form.elements.from.value);
            params.TO = trim(form.elements.to && form.elements.to.value);
            params.ON = "TRUE";
            if (!params.FROM) throw new Error("FROM is required.");
            if (params.FROM.toLowerCase() !== "off" && !params.TO) throw new Error("TO is required.");
        }
        if (String(state.activeGame || "").toLowerCase() !== String(state.selectedGame || "").toLowerCase()) {
            await enterGameSession(state.selectedGame);
        }
        var steps = [{ kom: "GAMEBROADCAST", params: clearParams }];
        if (mode !== "off" && params.FROM.toLowerCase() !== "off") {
            steps.push({ kom: "GAMEBROADCAST", params: params });
        }
        var results = await runSteps(steps);
        if (lastOk(results)) {
            await loadInfo(state.selectedGame);
            showNotice("Broadcast updated for " + state.selectedGame + ".", "ok");
        }
    }

    function updateBroadcastManualVisibility() {
        var form = els.detailBody.querySelector('form[data-form="broadcast"]');
        if (!form) return;
        var manual = form.querySelector(".broadcast-manual");
        var visible = form.elements.broadcastPreset && form.elements.broadcastPreset.value === "manual";
        if (manual) manual.classList.toggle("hidden", !visible);
    }

    async function runWithEnter(kom, params) {
        if (!state.selectedGame) throw new Error("Select a game first.");
        if (String(state.activeGame || "").toLowerCase() !== String(state.selectedGame || "").toLowerCase()) {
            await enterGameSession(state.selectedGame);
        }
        return runSteps([{ kom: kom, params: params || {} }]);
    }

    async function runAdvanced() {
        var kom = trim(els.advancedCommand.value).toUpperCase();
        if (COMMANDS.indexOf(kom) === -1) throw new Error("Unsupported command.");
        var params = parseParams(els.advancedParams.value);
        if (kom === "GAMEENTER") {
            var targetGameName = trim(params.name);
            if (!targetGameName) throw new Error("GAMEENTER requires name.");
            var atomicResult = await enterGameSession(targetGameName);
            var atomicResults = [{
                kom: kom,
                status: 200,
                statusText: "OK",
                ok: true,
                text: "Atomic session switch completed (epoch " + String(atomicResult && atomicResult.sessionEpoch || "") + ").",
                url: "vellumos:game-session-switch"
            }];
            renderAdvancedOutput(atomicResults);
            return;
        }
        var results = await runSteps([{ kom: kom, params: params }]);
        renderAdvancedOutput(results);
        if (lastOk(results) && (kom === "GAMELIST" || kom === "GAMECREATE" || kom === "GAMEDELETE" || kom === "GAMEACCEPT" || kom === "GAMEDECLINE")) {
            await loadGames();
        }
        if (lastOk(results)) showNotice("Advanced command completed: " + kom, "ok");
    }

    async function runSteps(steps) {
        showNotice("Running command...", "busy");
        var results = [];
        for (var i = 0; i < steps.length; i++) {
            var result = await sendGameCommand(steps[i].kom, steps[i].params || {});
            results.push(result);
            if (!result.ok) break;
            if (
                steps[i].kom === "GAMEENTER" &&
                window.GameCommandHost &&
                typeof window.GameCommandHost.setActiveGame === "function"
            ) {
                try {
                    await window.GameCommandHost.setActiveGame(steps[i].params && steps[i].params.name || "");
                } catch (activeGameError) {
                    console.warn("Could not synchronize the active VellumOS game:", activeGameError);
                }
            }
        }
        showCommandResults(results, "");
        return results;
    }

    async function sendGameCommand(kom, params) {
        var query = new URLSearchParams();
        query.set("kom", kom);
        query.set("navn", requireLoginUser());
        query.set("system", "generelt");
        query.set("browsertag", state.browserTag);
        query.set("tid", String(Date.now()));
        Object.keys(params || {}).forEach(function (key) {
            if (params[key] === undefined || params[key] === null) return;
            query.set(key, String(params[key]));
        });
        var url = "/terning.html?" + query.toString();
        var controller = typeof AbortController === "function" ? new AbortController() : null;
        var timeout = controller ? setTimeout(function () { controller.abort(); }, 12000) : 0;
        var response;
        try {
            var readOnly = kom === "GAMELIST" || kom === "GAMEINFO";
            response = await fetch(url, {
                method: readOnly ? "GET" : "POST",
                headers: readOnly ? undefined : { "X-TSim-Request": "1" },
                credentials: "include",
                cache: "no-store",
                signal: controller ? controller.signal : undefined
            });
        } catch (error) {
            if (controller && controller.signal.aborted) {
                throw new Error(kom + " timed out after 12 seconds.");
            }
            throw error;
        } finally {
            if (timeout) clearTimeout(timeout);
        }
        var text = await response.text();
        var result = {
            kom: kom,
            status: response.status,
            statusText: response.statusText || "",
            ok: response.ok,
            text: text,
            url: url
        };
        return result;
    }

    function showCommandResults(results, successMessage) {
        if (!results || !results.length) return;
        var last = results[results.length - 1];
        var text = String(last.text || "").replace(/\s+/g, " ").trim();
        var message = successMessage || text || ((last.ok ? "OK: " : "Error: ") + last.kom);
        showNotice(message, last.ok ? "ok" : "error");
        if (!last.ok && window.GameCommandHost) {
            window.GameCommandHost.notify(last.text || ("Command failed: " + last.kom), "error");
        }
    }

    function renderAdvancedOutput(results) {
        if (!els.advancedOutput) return;
        els.advancedOutput.textContent = (results || []).map(function (result) {
            return "[" + result.status + "] " + result.kom + "\n" + scrubUrl(result.url) + "\n\n" + (result.text || "");
        }).join("\n\n");
    }

    function parseParams(text) {
        var params = {};
        String(text || "").split(/[&\n]/).forEach(function (part) {
            var raw = trim(part);
            if (!raw) return;
            var idx = raw.indexOf("=");
            var key = idx >= 0 ? raw.slice(0, idx) : raw;
            var value = idx >= 0 ? raw.slice(idx + 1) : "";
            key = decodeSafe(key);
            if (!key || key === "kom" || key === "navn") return;
            params[key] = decodeSafe(value);
        });
        return params;
    }

    function decodeSafe(value) {
        try { return decodeURIComponent(String(value || "").replace(/\+/g, " ")); } catch (e) { return value; }
    }

    function currentNavn() {
        return trim(state.loginUsername);
    }

    function currentLoginName() {
        return trim(state.loginUsername) || trim(state.user && state.user.loginUsername);
    }

    function requireLoginUser() {
        var navn = currentLoginName();
        if (!navn) throw new Error("User identity is required. Refresh in VellumOS.");
        return navn;
    }

    function hasGame(name) {
        var lower = String(name || "").toLowerCase();
        return state.games.some(function (game) { return game.name.toLowerCase() === lower; });
    }

    function canManageInfo(info) {
        if (!info || !info.gm) return false;
        return info.gm.toLowerCase() === currentLoginName().toLowerCase();
    }

    function systemName(value) {
        var index = Number(value);
        if (Number.isFinite(index) && SYSTEM_NAMES[index]) return SYSTEM_NAMES[index];
        return value ? ("System " + value) : "General";
    }

    function scrubUrl(url) {
        return String(url || "").replace(/([?&]tid=)[^&]+/, "$1...");
    }

    function lastOk(results) {
        return !!(results && results.length && results[results.length - 1].ok);
    }

    function showError(error) {
        var message = error && error.message ? error.message : String(error || "Error");
        showNotice(message, "error");
        if (window.GameCommandHost) window.GameCommandHost.notify(message, "error");
    }

    function showNotice(message, mode) {
        if (!els.notice) return;
        els.notice.textContent = message || "Ready";
        els.notice.className = "notice" + (mode ? " " + mode : "");
    }

    function div(className) {
        var node = document.createElement("div");
        if (className) node.className = className;
        return node;
    }

    function trim(value) {
        return String(value || "").trim();
    }

    function escapeAttr(value) {
        return String(value || "")
            .replace(/&/g, "&amp;")
            .replace(/"/g, "&quot;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;");
    }

    init();
})();
