/**
 * Combat Panel — shows front-page groups in a draggable panel with tabs.
 * Works by moving the actual .sheet-fields element into the panel viewport,
 * then filtering and scaling to show only the selected tab's groups.
 *
 * Non-skill tabs show group bounding boxes scaled to fit.
 * Skill tabs collect ALL skills from 3 groups, sort alphabetically,
 * and display 10 slots per column with adaptive column count.
 * Skills with _type variants (Art/Craft, Language, Pilot) occupy 2 slots.
 * Named custom skills are placed alphabetically; unnamed customs go to end.
 * Skill tab labels show letter ranges (e.g. A-F, G-L).
 * Columns are equally spaced across the viewport width.
 * Skills expand vertically on partial pages to fill available space.
 */
(function () {
    'use strict';

    var EXCLUDED_GROUPS = { 'group_playerName': true };
    var SKILL_GROUP_IDS = ['group_skill01', 'group_skill02', 'group_skill03'];
    var SKILL_CELL_HEIGHT = 39;   // matches original row spacing on sheet
    var SKILL_CELL_WIDTH = 500;   // width per skill column (content area)
    var SLOTS_PER_COL = 10;       // max slot count per column (2-slot skills use 2)
    var SKILL_BOTTOM_PAD = 10;    // bottom padding below last skill in column

    // Non-skill tab definitions (skills are generated dynamically)
    var TAB_DEFINITIONS = [
        { label: 'ID',        groupIds: ['group_ID'] },
        { label: 'Stats',     groupIds: ['Characteristics'] },
        { label: 'Sanity',    groupIds: ['group_san'] },
        { label: 'Points',    groupIds: ['group_magicPoints', 'group_hitPoints'] },
        { label: 'Melee',     groupIds: ['group_hth'] },
        { label: 'Firearms',  groupIds: ['group_firearms'] }
    ];

    var isOpen = false;
    var currentTabIndex = 0;
    var tabs = [];
    var sheetFieldsEl = null;
    var originalParent = null;
    var originalNextSibling = null;
    var originalTransform = '';
    var originalTransformOrigin = '';
    var originalParentHeight = '';
    var resizeObserver = null;
    var mutationObserver = null;

    // Skill grid state
    var skillRows = [];
    var skillPositionsSaved = false;
    var lastSkillLayout = null;
    var skillPageBounds = [];      // [{startIdx, endIdx}] per page

    function getViewport() {
        return document.getElementById('combatViewport');
    }

    /** Calculate actual available height for skills from panel dimensions. */
    function getAvailableHeight() {
        var panel = document.getElementById('combatPanel');
        if (!panel) return 400;
        var panelH = panel.offsetHeight;
        if (panelH < 50) return 400;
        var header = panel.querySelector('.combat-panel-header');
        var tabBar = panel.querySelector('.combat-panel-tabs');
        var overhead = 0;
        if (header) overhead += header.offsetHeight;
        if (tabBar) overhead += tabBar.offsetHeight;
        var avail = panelH - overhead;
        return avail > 50 ? avail : 400;
    }

    function isSkillGroup(gid) {
        return SKILL_GROUP_IDS.indexOf(gid) !== -1;
    }

    // ========================
    // SHEET CONTAINER CLOSE
    // ========================

    /** Close front and back sheet containers properly via window manager. */
    function closeSheetContainers() {
        ['sheetContainerFront', 'sheetContainerBack'].forEach(function (id) {
            var el = document.getElementById(id);
            if (el && typeof window.closePanel === 'function') {
                // Only close if currently visible
                if (el.classList.contains('open') || (el.style.display !== 'none' && el.offsetParent !== null)) {
                    window.closePanel(el);
                }
            }
        });
    }

    // ========================
    // SKILL ID EXTRACTION
    // ========================

    function getSkillId(elemId) {
        var id = elemId;
        if (id.indexOf('label_skill_') === 0) id = id.substring(12);
        else if (id.indexOf('check_') === 0) id = id.substring(6);
        else if (id.indexOf('skill_') === 0) id = id.substring(6);
        else if (id.indexOf('line_') === 0) id = id.substring(5);
        else return null;
        id = id.replace(/_name$/, '').replace(/_type$/, '');
        return id || null;
    }

    // ========================
    // SKILL COLLECTION & SORTING
    // ========================

    function collectSkills() {
        if (!sheetFieldsEl) return [];

        var children = sheetFieldsEl.children;
        var skillMap = {};

        for (var i = 0; i < children.length; i++) {
            var pg = children[i].getAttribute('data-parent-group');
            if (!isSkillGroup(pg)) continue;

            var elemId = children[i].id || '';
            if (!elemId) continue;

            var skillId = getSkillId(elemId);
            if (!skillId) continue;

            if (!skillMap[skillId]) {
                skillMap[skillId] = { id: skillId, elements: [], name: '' };
            }

            skillMap[skillId].elements.push({
                el: children[i],
                top: parseFloat(children[i].style.top) || 0,
                left: parseFloat(children[i].style.left) || 0,
                id: elemId
            });
        }

        var rows = [];
        for (var sid in skillMap) {
            if (!skillMap.hasOwnProperty(sid)) continue;
            var skill = skillMap[sid];

            var anchorLeft = Infinity, anchorTop = Infinity;
            for (var e = 0; e < skill.elements.length; e++) {
                anchorLeft = Math.min(anchorLeft, skill.elements[e].left);
                anchorTop = Math.min(anchorTop, skill.elements[e].top);
            }

            var hasType = false;
            for (var et = 0; et < skill.elements.length; et++) {
                if (skill.elements[et].id.indexOf('_type') !== -1) {
                    hasType = true;
                    break;
                }
            }

            var hasCheckbox = false;
            for (var ec = 0; ec < skill.elements.length; ec++) {
                if (skill.elements[ec].id.indexOf('check_') === 0) {
                    hasCheckbox = true;
                    break;
                }
            }

            var name = '';
            for (var e2 = 0; e2 < skill.elements.length; e2++) {
                var el = skill.elements[e2];
                if (el.id.indexOf('label_skill_') === 0 && el.id.indexOf('_type') === -1) {
                    var text = el.el.textContent || el.el.innerText || '';
                    var match = text.match(/^([^(]+)/);
                    if (match) name = match[1].trim();
                    if (!name) name = text.trim();
                }
            }

            var customHasName = false;
            if (/^custom\d+$/.test(sid)) {
                for (var e3 = 0; e3 < skill.elements.length; e3++) {
                    if (/^skill_custom\d+_name$/.test(skill.elements[e3].id)) {
                        var val = skill.elements[e3].el.value || '';
                        if (val.trim()) {
                            name = val.trim();
                            customHasName = true;
                        }
                        break;
                    }
                }
            }

            if (!name) {
                name = sid.replace(/([A-Z])/g, ' $1').trim();
                name = name.charAt(0).toUpperCase() + name.slice(1);
            }

            for (var e4 = 0; e4 < skill.elements.length; e4++) {
                skill.elements[e4].relLeft = skill.elements[e4].left - anchorLeft;
                skill.elements[e4].relTop = skill.elements[e4].top - anchorTop;
            }

            rows.push({
                id: sid,
                name: name,
                elements: skill.elements,
                anchorLeft: anchorLeft,
                anchorTop: anchorTop,
                slotHeight: hasType ? 2 : 1,
                hasCheckbox: hasCheckbox,
                customHasName: customHasName
            });
        }

        // Determine checkbox column width
        var checkboxColumnWidth = 0;
        for (var r = 0; r < rows.length; r++) {
            if (!rows[r].hasCheckbox) continue;
            for (var e5 = 0; e5 < rows[r].elements.length; e5++) {
                var eid = rows[r].elements[e5].id;
                if (eid.indexOf('label_skill_') === 0 && eid.indexOf('_type') === -1) {
                    checkboxColumnWidth = Math.max(checkboxColumnWidth, rows[r].elements[e5].relLeft);
                    break;
                }
                if (/^skill_custom\d+_name$/.test(eid)) {
                    checkboxColumnWidth = Math.max(checkboxColumnWidth, rows[r].elements[e5].relLeft);
                    break;
                }
            }
            if (checkboxColumnWidth > 0) break;
        }

        if (checkboxColumnWidth > 0) {
            for (var r2 = 0; r2 < rows.length; r2++) {
                if (!rows[r2].hasCheckbox) {
                    for (var e6 = 0; e6 < rows[r2].elements.length; e6++) {
                        rows[r2].elements[e6].relLeft += checkboxColumnWidth;
                    }
                }
            }
        }

        rows.sort(function (a, b) {
            var aIsCustom = /^custom\d+$/.test(a.id);
            var bIsCustom = /^custom\d+$/.test(b.id);
            var aUnnamed = aIsCustom && !a.customHasName;
            var bUnnamed = bIsCustom && !b.customHasName;
            if (aUnnamed && !bUnnamed) return 1;
            if (!aUnnamed && bUnnamed) return -1;
            return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
        });

        return rows;
    }

    // ========================
    // SKILL PAGE LABELS
    // ========================

    /**
     * Generate a letter-range label for a skill page tab.
     * E.g. "A-F", "G-L", or just "A" if all skills start with the same letter.
     * Single page returns "Skills". Unnamed custom skills are excluded from the range.
     */
    function getSkillPageLabel(pageIndex) {
        if (skillPageBounds.length <= 1) return 'Skills';
        if (pageIndex < 0 || pageIndex >= skillPageBounds.length) return 'Skills';
        var bounds = skillPageBounds[pageIndex];
        if (bounds.startIdx >= skillRows.length) return '?';

        // Find first and last NAMED skill (skip unnamed customs)
        var firstNamed = null, lastNamed = null;
        for (var i = bounds.startIdx; i < bounds.endIdx && i < skillRows.length; i++) {
            var row = skillRows[i];
            var isUnnamedCustom = /^custom\d+$/.test(row.id) && !row.customHasName;
            if (isUnnamedCustom) continue;
            if (!firstNamed) firstNamed = row;
            lastNamed = row;
        }
        if (!firstNamed) return 'Other';
        var firstLetter = firstNamed.name.charAt(0).toUpperCase();
        var lastLetter = lastNamed.name.charAt(0).toUpperCase();
        if (firstLetter === lastLetter) return firstLetter;
        return firstLetter + '\u2013' + lastLetter;
    }

    // ========================
    // SKILL LAYOUT & PAGING
    // ========================

    function computeSkillPages(columns) {
        skillPageBounds = [];
        var idx = 0;
        while (idx < skillRows.length) {
            var startIdx = idx;
            var col = 0;
            var slotInCol = 0;
            while (idx < skillRows.length && col < columns) {
                var h = skillRows[idx].slotHeight || 1;
                if (slotInCol + h > SLOTS_PER_COL) {
                    col++;
                    slotInCol = 0;
                    if (col >= columns) break;
                }
                slotInCol += h;
                idx++;
            }
            if (idx > startIdx) {
                skillPageBounds.push({ startIdx: startIdx, endIdx: idx });
            } else {
                break;
            }
        }
    }

    function getSkillLayout(vpW, vpH) {
        if (skillRows.length === 0) return { scale: 1, columns: 1, pages: 0, virtualHeight: SLOTS_PER_COL * SKILL_CELL_HEIGHT };

        var virtualHeight = SLOTS_PER_COL * SKILL_CELL_HEIGHT;
        var scale = vpH / virtualHeight;
        var columns = Math.max(1, Math.floor(vpW / (SKILL_CELL_WIDTH * scale)));

        computeSkillPages(columns);

        return {
            scale: scale,
            columns: columns,
            pages: skillPageBounds.length,
            virtualHeight: virtualHeight
        };
    }

    // ========================
    // SKILL POSITION SAVE/RESTORE
    // ========================

    function saveSkillPositions() {
        if (skillPositionsSaved) return;
        for (var r = 0; r < skillRows.length; r++) {
            for (var e = 0; e < skillRows[r].elements.length; e++) {
                var elem = skillRows[r].elements[e];
                elem.savedLeft = elem.left;
                elem.savedTop = elem.top;
            }
        }
        skillPositionsSaved = true;
    }

    function restoreSkillPositions() {
        if (!skillPositionsSaved) return;
        for (var r = 0; r < skillRows.length; r++) {
            for (var e = 0; e < skillRows[r].elements.length; e++) {
                var elem = skillRows[r].elements[e];
                elem.el.style.left = elem.savedLeft + 'px';
                elem.el.style.top = elem.savedTop + 'px';
            }
        }
        skillPositionsSaved = false;
    }

    // ========================
    // TAB BUILDING
    // ========================

    function buildTabData(groupDefs) {
        var groupMap = {};
        groupDefs.forEach(function (g) { groupMap[g.id] = g; });

        var result = [];
        TAB_DEFINITIONS.forEach(function (def) {
            var validIds = def.groupIds.filter(function (id) { return !!groupMap[id]; });
            if (validIds.length === 0) return;

            var minLeft = Infinity, minTop = Infinity;
            var maxRight = -Infinity, maxBottom = -Infinity;
            validIds.forEach(function (id) {
                var g = groupMap[id];
                minLeft = Math.min(minLeft, g.left);
                minTop = Math.min(minTop, g.top);
                maxRight = Math.max(maxRight, g.left + g.width);
                maxBottom = Math.max(maxBottom, g.top + g.height);
            });

            result.push({
                label: def.label,
                groupIds: validIds,
                isSkill: false,
                bounds: {
                    left: minLeft, top: minTop,
                    width: maxRight - minLeft, height: maxBottom - minTop
                }
            });
        });

        // Collect and sort skills
        skillRows = collectSkills();
        if (skillRows.length > 0) {
            var viewport = getViewport();
            var vpW = 500;
            if (viewport) {
                vpW = viewport.clientWidth || 500;
            }
            if (vpW < 10) vpW = 500;
            var vpH = getAvailableHeight();

            var layout = getSkillLayout(vpW, vpH);
            lastSkillLayout = layout;

            // Insert skill page tabs before Melee
            var meleeIdx = -1;
            for (var i = 0; i < result.length; i++) {
                if (result[i].label === 'Melee') { meleeIdx = i; break; }
            }
            var insertAt = meleeIdx >= 0 ? meleeIdx : result.length;

            for (var p = 0; p < layout.pages; p++) {
                result.splice(insertAt + p, 0, {
                    label: getSkillPageLabel(p),
                    isSkill: true,
                    skillPage: p
                });
            }
        }

        return result;
    }

    function rebuildSkillTabs(layout) {
        var currentTab = tabs[currentTabIndex];
        var wasSkill = currentTab && currentTab.isSkill;
        var currentSkillPage = wasSkill ? currentTab.skillPage : -1;
        var currentLabel = currentTab ? currentTab.label : '';

        var newTabs = tabs.filter(function (t) { return !t.isSkill; });

        var meleeIdx = -1;
        for (var i = 0; i < newTabs.length; i++) {
            if (newTabs[i].label === 'Melee') { meleeIdx = i; break; }
        }
        var insertAt = meleeIdx >= 0 ? meleeIdx : newTabs.length;

        for (var p = 0; p < layout.pages; p++) {
            newTabs.splice(insertAt + p, 0, {
                label: getSkillPageLabel(p),
                isSkill: true,
                skillPage: p
            });
        }

        tabs = newTabs;

        // Preserve tab position
        if (wasSkill) {
            var clampedPage = Math.min(currentSkillPage, layout.pages - 1);
            currentTabIndex = 0;
            for (var j = 0; j < tabs.length; j++) {
                if (tabs[j].isSkill && tabs[j].skillPage === clampedPage) {
                    currentTabIndex = j;
                    break;
                }
            }
        } else {
            for (var k = 0; k < tabs.length; k++) {
                if (!tabs[k].isSkill && tabs[k].label === currentLabel) {
                    currentTabIndex = k;
                    break;
                }
            }
        }

        buildTabButtons();
    }

    // ========================
    // PANEL OPEN / CLOSE
    // ========================

    function openCombatPanel() {
        if (isOpen) return;

        if (!window.SheetGenerator5e1920s || typeof window.SheetGenerator5e1920s.getGroupDefinitions !== 'function') {
            return;
        }

        var allGroups = window.SheetGenerator5e1920s.getGroupDefinitions().filter(function (g) {
            return !EXCLUDED_GROUPS[g.id];
        });
        if (allGroups.length === 0) return;

        sheetFieldsEl = document.querySelector('#frontPage .sheet-fields');
        if (!sheetFieldsEl || sheetFieldsEl.children.length === 0) return;

        originalParent = sheetFieldsEl.parentElement;
        originalNextSibling = sheetFieldsEl.nextSibling;
        originalTransform = sheetFieldsEl.style.transform;
        originalTransformOrigin = sheetFieldsEl.style.transformOrigin;
        originalParentHeight = originalParent ? originalParent.style.getPropertyValue('height') : '';

        closeSheetContainers();

        var viewport = getViewport();
        if (viewport) {
            viewport.appendChild(sheetFieldsEl);
        }

        tabs = buildTabData(allGroups);
        if (tabs.length === 0) return;

        buildTabButtons();

        var saved = parseInt(appStorage.getItem('coc_combat_tab_index'), 10);
        if (!isNaN(saved) && saved >= 0 && saved < tabs.length) {
            currentTabIndex = saved;
        } else {
            currentTabIndex = 0;
        }

        isOpen = true;
        showTab(currentTabIndex);

        if (viewport && window.ResizeObserver) {
            var panel = document.getElementById('combatPanel');
            var observeTarget = panel || viewport;
            resizeObserver = new ResizeObserver(function () {
                if (!isOpen) return;

                var tab = tabs[currentTabIndex];
                if (tab && tab.isSkill && viewport) {
                    var w = viewport.clientWidth || 500;
                    var h = getAvailableHeight();
                    var newLayout = getSkillLayout(w, h);
                    if (lastSkillLayout &&
                        (newLayout.columns !== lastSkillLayout.columns ||
                         newLayout.pages !== lastSkillLayout.pages)) {
                        lastSkillLayout = newLayout;
                        rebuildSkillTabs(newLayout);
                    }
                }

                showTab(currentTabIndex);
            });
            resizeObserver.observe(observeTarget);
        }
    }

    function closeCombatPanel() {
        if (!isOpen) return;

        if (resizeObserver) {
            resizeObserver.disconnect();
            resizeObserver = null;
        }

        restoreSkillPositions();

        if (sheetFieldsEl) {
            var children = sheetFieldsEl.children;
            for (var i = 0; i < children.length; i++) {
                children[i].style.removeProperty('display');
            }

            sheetFieldsEl.style.transform = originalTransform;
            sheetFieldsEl.style.transformOrigin = originalTransformOrigin;

            if (originalParent) {
                if (originalNextSibling && originalNextSibling.parentNode === originalParent) {
                    originalParent.insertBefore(sheetFieldsEl, originalNextSibling);
                } else {
                    originalParent.appendChild(sheetFieldsEl);
                }
                if (originalParentHeight) {
                    originalParent.style.setProperty('height', originalParentHeight, 'important');
                }
            }

            if (window.SheetGenerator5e1920s && typeof window.SheetGenerator5e1920s.updateScaling === 'function') {
                var frontContainer = document.querySelector('#frontPage');
                if (frontContainer) {
                    window.SheetGenerator5e1920s.updateScaling(frontContainer);
                }
            }
        }

        isOpen = false;
        sheetFieldsEl = null;
        originalParent = null;
        originalNextSibling = null;
        skillRows = [];
        skillPositionsSaved = false;
        lastSkillLayout = null;
        skillPageBounds = [];
    }

    function closeCombatPanelFull() {
        closeCombatPanel();
        var panel = document.getElementById('combatPanel');
        if (panel && typeof window.closePanel === 'function') {
            window.closePanel(panel);
        }
    }

    // ========================
    // TAB DISPLAY
    // ========================

    function showTab(index) {
        if (!sheetFieldsEl || index < 0 || index >= tabs.length) return;

        var tab = tabs[index];
        var viewport = getViewport();
        if (!viewport) return;

        if (tab.isSkill) {
            showSkillTab(tab, viewport);
        } else {
            restoreSkillPositions();
            showRegularTab(tab, viewport);
        }

        var tabBtns = document.querySelectorAll('.combat-tab');
        for (var t = 0; t < tabBtns.length; t++) {
            if (t === index) {
                tabBtns[t].classList.add('active');
            } else {
                tabBtns[t].classList.remove('active');
            }
        }
        if (tabBtns[index]) {
            tabBtns[index].scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }

        var prevBtn = document.getElementById('combatPrevGroup');
        var nextBtn = document.getElementById('combatNextGroup');
        if (prevBtn) prevBtn.disabled = (index === 0);
        if (nextBtn) nextBtn.disabled = (index === tabs.length - 1);

        appStorage.setItem('coc_combat_tab_index', String(index));
        currentTabIndex = index;
    }

    function showRegularTab(tab, viewport) {
        var viewportWidth = viewport.clientWidth || 500;
        if (viewportWidth < 10) viewportWidth = 500;

        var bounds = tab.bounds;
        var scaleFactor = viewportWidth / bounds.width;

        var availableHeight = getAvailableHeight();
        var scaleByHeight = availableHeight / bounds.height;
        scaleFactor = Math.min(scaleFactor, scaleByHeight);

        var visibleGroups = {};
        tab.groupIds.forEach(function (id) { visibleGroups[id] = true; });

        var children = sheetFieldsEl.children;
        for (var i = 0; i < children.length; i++) {
            var pg = children[i].getAttribute('data-parent-group');
            if (visibleGroups[pg]) {
                children[i].style.removeProperty('display');
            } else {
                children[i].style.setProperty('display', 'none', 'important');
            }
        }

        var scaledWidth = Math.ceil(bounds.width * scaleFactor);
        var scaledHeight = Math.ceil(bounds.height * scaleFactor);
        var offsetX = Math.max(0, Math.floor((viewportWidth - scaledWidth) / 2));

        sheetFieldsEl.style.transformOrigin = '0 0';
        sheetFieldsEl.style.transform = 'translate(' + offsetX + 'px, 0px) scale(' + scaleFactor + ') translate(' + (-bounds.left) + 'px, ' + (-bounds.top) + 'px)';

        viewport.style.height = scaledHeight + 'px';
        var contentEl = viewport.parentElement;
        if (contentEl) contentEl.scrollTop = 0;
    }

    function showSkillTab(tab, viewport) {
        var vpW = viewport.clientWidth || 500;
        var vpH = getAvailableHeight();
        if (vpW < 10) vpW = 500;

        saveSkillPositions();

        // Use paging layout (based on SLOTS_PER_COL) to get page bounds
        var layout = getSkillLayout(vpW, vpH);
        lastSkillLayout = layout;

        var pageIndex = tab.skillPage || 0;
        if (pageIndex >= skillPageBounds.length) pageIndex = skillPageBounds.length - 1;
        if (pageIndex < 0) return;

        var bounds = skillPageBounds[pageIndex];
        var startIdx = bounds.startIdx;
        var endIdx = bounds.endIdx;

        // Compute actual columns and max slots on this page
        var colSlots = [];
        var tmpCol = 0, tmpSlot = 0;
        for (var s0 = startIdx; s0 < endIdx; s0++) {
            var h0 = skillRows[s0].slotHeight || 1;
            if (tmpSlot + h0 > SLOTS_PER_COL) {
                colSlots.push(tmpSlot);
                tmpCol++;
                tmpSlot = 0;
            }
            tmpSlot += h0;
        }
        colSlots.push(tmpSlot);
        var numCols = colSlots.length;
        var maxSlotsUsed = Math.max.apply(null, colSlots);
        if (maxSlotsUsed < 1) maxSlotsUsed = 1;

        // Virtual height from actual content + bottom padding
        var virtualHeight = maxSlotsUsed * SKILL_CELL_HEIGHT + SKILL_BOTTOM_PAD;

        // Scale: fit content vertically AND ensure columns fit horizontally
        var scaleV = vpH / virtualHeight;
        var scaleH = vpW / (numCols * SKILL_CELL_WIDTH);
        var scale = Math.min(scaleV, scaleH);

        // Column spacing: distribute equally, centered within slots
        var virtualWidth = vpW / scale;
        var colWidth = numCols > 1 ? virtualWidth / numCols : SKILL_CELL_WIDTH;
        colWidth = Math.max(colWidth, SKILL_CELL_WIDTH);
        var colInset = (colWidth - SKILL_CELL_WIDTH) / 2;  // center content in each slot

        // Vertical centering when width limits the scale (content shorter than viewport)
        var renderedHeight = virtualHeight * scale;
        var topOffset = 0;
        if (renderedHeight < vpH - 1) {
            topOffset = (vpH - renderedHeight) / (2 * scale);
        }

        // Hide all elements (use setProperty with !important to override CSS !important rules
        // like body.json-sheet #birthplace { display: block !important })
        var children = sheetFieldsEl.children;
        for (var i = 0; i < children.length; i++) {
            children[i].style.setProperty('display', 'none', 'important');
        }

        // Position and show skills
        var col = 0;
        var slotInCol = 0;
        for (var s = startIdx; s < endIdx; s++) {
            var row = skillRows[s];
            var h = row.slotHeight || 1;

            if (slotInCol + h > SLOTS_PER_COL) {
                col++;
                slotInCol = 0;
            }

            var gridLeft = col * colWidth + colInset;
            var gridTop = topOffset + slotInCol * SKILL_CELL_HEIGHT;

            for (var e = 0; e < row.elements.length; e++) {
                var elem = row.elements[e];
                elem.el.style.left = (gridLeft + elem.relLeft) + 'px';
                elem.el.style.top = (gridTop + elem.relTop) + 'px';
                elem.el.style.removeProperty('display');
            }

            slotInCol += h;
        }

        // Scale and center horizontally
        var totalWidth = numCols > 1 ? numCols * colWidth : SKILL_CELL_WIDTH;
        var scaledTotalWidth = Math.ceil(totalWidth * scale);
        var offsetX = Math.max(0, Math.floor((vpW - scaledTotalWidth) / 2));

        sheetFieldsEl.style.transformOrigin = '0 0';
        sheetFieldsEl.style.transform = 'translate(' + offsetX + 'px, 0px) scale(' + scale + ')';

        viewport.style.height = Math.ceil(Math.max(renderedHeight, vpH)) + 'px';
        var contentEl = viewport.parentElement;
        if (contentEl) contentEl.scrollTop = 0;
    }

    // ========================
    // TAB BUTTONS & NAVIGATION
    // ========================

    function buildTabButtons() {
        var container = document.getElementById('combatTabsScroll');
        if (!container) return;
        container.innerHTML = '';

        for (var i = 0; i < tabs.length; i++) {
            var btn = document.createElement('button');
            btn.className = 'combat-tab';
            btn.textContent = tabs[i].label;
            btn.setAttribute('data-index', String(i));
            btn.addEventListener('click', function () {
                selectTab(parseInt(this.getAttribute('data-index'), 10));
            });
            container.appendChild(btn);
        }
    }

    function selectTab(index) {
        if (index >= 0 && index < tabs.length) {
            showTab(index);
        }
    }

    function prevTab() {
        if (currentTabIndex > 0) selectTab(currentTabIndex - 1);
    }

    function nextTab() {
        if (currentTabIndex < tabs.length - 1) selectTab(currentTabIndex + 1);
    }

    // ========================
    // PANEL TOGGLE & STATE
    // ========================

    function toggleCombatPanel() {
        var panel = document.getElementById('combatPanel');
        if (!panel) return;

        if (typeof window.smartTogglePanel === 'function') {
            window.smartTogglePanel(panel, openCombatPanel, closeCombatPanel);
        } else {
            if (panel.classList.contains('open')) {
                closeCombatPanel();
                panel.classList.remove('open');
                panel.style.setProperty('display', 'none', 'important');
                if (typeof window.removeTaskbarEntry === 'function') {
                    window.removeTaskbarEntry('combatPanel');
                }
            } else {
                panel.classList.add('open');
                panel.style.removeProperty('display');
                panel.style.display = '';
                if (typeof window.bringToFront === 'function') {
                    window.bringToFront(panel);
                }
                if (typeof window.updateTaskbarEntry === 'function') {
                    window.updateTaskbarEntry('combatPanel', false);
                }
                openCombatPanel();
            }
        }
    }

    function isPanelVisible(panel) {
        return panel.classList.contains('open') ||
               panel.style.display === 'block' ||
               (panel.style.display !== 'none' && panel.offsetParent !== null);
    }

    function tryOpenWhenReady() {
        var retryCount = 0;
        var tryOpen = function () {
            if (isOpen) return;
            var sf = document.querySelector('#frontPage .sheet-fields');
            if (sf && sf.children.length > 0 &&
                window.SheetGenerator5e1920s &&
                typeof window.SheetGenerator5e1920s.getGroupDefinitions === 'function') {
                openCombatPanel();
            } else if (retryCount < 40) {
                retryCount++;
                setTimeout(tryOpen, 500);
            }
        };
        setTimeout(tryOpen, 300);
    }

    function watchForRestore() {
        var panel = document.getElementById('combatPanel');
        if (!panel) return;

        if (isPanelVisible(panel)) {
            tryOpenWhenReady();
            return;
        }

        mutationObserver = new MutationObserver(function () {
            if (!isOpen && isPanelVisible(panel)) {
                mutationObserver.disconnect();
                mutationObserver = null;
                tryOpenWhenReady();
            }
        });
        mutationObserver.observe(panel, { attributes: true, attributeFilter: ['class', 'style'] });
    }

    // ========================
    // INITIALIZATION
    // ========================

    function init() {
        ['toggleCombatPanel'].forEach(function (id) {
            var btn = document.getElementById(id);
            if (btn) {
                btn.addEventListener('click', function () {
                    toggleCombatPanel();
                });
            }
        });

        var closeBtn = document.getElementById('closeCombat');
        if (closeBtn) {
            closeBtn.addEventListener('click', function (e) {
                e.stopPropagation();
                closeCombatPanelFull();
            });
        }

        var prevBtn = document.getElementById('combatPrevGroup');
        var nextBtn = document.getElementById('combatNextGroup');
        if (prevBtn) prevBtn.addEventListener('click', prevTab);
        if (nextBtn) nextBtn.addEventListener('click', nextTab);

        var panel = document.getElementById('combatPanel');
        if (panel) {
            panel.addEventListener('keydown', function (e) {
                if (!isOpen) return;
                if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    prevTab();
                } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    nextTab();
                } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    if (e.key === 'ArrowUp') prevTab();
                    else nextTab();
                }
            });
        }

        watchForRestore();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        setTimeout(init, 100);
    }

    window.toggleCombatPanel = toggleCombatPanel;
    window.openCombatPanel = openCombatPanel;
    window.closeCombatPanel = closeCombatPanel;
    window.closeCombatPanelFull = closeCombatPanelFull;
})();
