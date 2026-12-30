// ===== DICE ROLLER MODULE =====
// Extracted from app.js for better code organization

(function () {
    'use strict';

    // Server configuration
    function getDiceServerURL() {
        // Use the current page host - works in development and production
        const protocol = window.location.protocol;
        const host = window.location.hostname;
        const port = window.location.port;

        if (port) {
            return `${protocol}//${host}:${port}/terning.html`;
        }
        return `${protocol}//${host}/terning.html`;
    }

    function isSameOrigin() {
        const currentPort = window.location.port;
        const runtimeConfig = window.TSIM_RUNTIME_CONFIG || {};
        if (runtimeConfig.playerPort || runtimeConfig.gmPort) {
            return currentPort === String(runtimeConfig.playerPort || '')
                || currentPort === String(runtimeConfig.gmPort || '');
        }
        // Offline/legacy fallback for the standard paired ports.
        return currentPort.endsWith('81') || currentPort.endsWith('82');
    }

    // Use the server's General system; CoC-specific result semantics are handled in the PWA.
    function getDiceSystem() {
        return 'general';
    }

    // Track transformed expressions so client display can preserve shorthand labels.
    const transportExpressionToDisplayExpression = new Map();

    function rememberExpressionMapping(transportExpression, displayExpression) {
        if (!transportExpression || !displayExpression || transportExpression === displayExpression) {
            return;
        }
        transportExpressionToDisplayExpression.set(transportExpression, displayExpression);
        // Keep map bounded.
        if (transportExpressionToDisplayExpression.size > 500) {
            const oldestKey = transportExpressionToDisplayExpression.keys().next().value;
            if (oldestKey) {
                transportExpressionToDisplayExpression.delete(oldestKey);
            }
        }
    }

    // Emulate Mutant shorthand on the General server:
    // "Skill"20 -> "Skill"20-d100
    function transformSkillShorthandForGeneral(expression) {
        const trimmed = String(expression || '').trim();
        if (!trimmed || getDiceSystem() !== 'general') {
            return trimmed;
        }

        const skillMatch = trimmed.match(/^"([^"]+)"\s*([+-]?\d+)\s*$/);
        if (!skillMatch) {
            return trimmed;
        }

        const targetValue = parseInt(skillMatch[2], 10);
        // Restrict to positive targets so control expressions like "ONLINE"0 are untouched.
        if (!Number.isFinite(targetValue) || targetValue < 1) {
            return trimmed;
        }

        const transformed = `"${skillMatch[1]}"${targetValue}-d100`;
        rememberExpressionMapping(transformed, trimmed);
        return transformed;
    }

    // Hide transport expressions in UI/history and restore shorthand display where possible.
    function restoreDisplayExpression(expression) {
        const trimmed = String(expression || '').trim();
        if (!trimmed) {
            return trimmed;
        }

        if (transportExpressionToDisplayExpression.has(trimmed)) {
            return transportExpressionToDisplayExpression.get(trimmed);
        }

        // Preferred format: "Skill"20-d100
        const preferredMatch = trimmed.match(/^"([^"]+)"\s*([+-]?\d+)\s*-\s*[dD]100\s*$/);
        if (preferredMatch) {
            const targetValue = parseInt(preferredMatch[2], 10);
            if (!Number.isFinite(targetValue) || targetValue < 1) {
                return trimmed;
            }
            return `"${preferredMatch[1]}"${targetValue}`;
        }

        // Backward compatibility: "Skill"-d100+20
        const legacyMatch = trimmed.match(/^"([^"]+)"\s*-\s*[dD]100\s*([+-])\s*(\d+)\s*$/);
        if (!legacyMatch) {
            return trimmed;
        }

        const magnitude = parseInt(legacyMatch[3], 10);
        if (!Number.isFinite(magnitude)) {
            return trimmed;
        }
        const targetValue = legacyMatch[2] === '-' ? -magnitude : magnitude;
        if (targetValue < 1) {
            return trimmed;
        }

        return `"${legacyMatch[1]}"${targetValue}`;
    }

    function normalizePercentileRoll(rawRoll) {
        if (!Number.isFinite(rawRoll)) {
            return NaN;
        }
        return rawRoll === 0 ? 100 : rawRoll;
    }

    // Mirror server Mutant special handling for D100 skill checks.
    function evaluateMutantSpecialOutcome(rawRoll, skillValue, isNegativeResult = false) {
        const roll = normalizePercentileRoll(rawRoll);
        const skill = Number(skillValue);
        if (!Number.isFinite(roll) || roll < 1 || roll > 100 || !Number.isFinite(skill) || skill <= 0) {
            return { critical: false, fumble: false, alwaysFail: false, roll };
        }

        const critical = !isNegativeResult && roll <= (skill / 10);
        const fumble = roll === 100 ||
            (roll === 96 && skill <= 15) ||
            (roll === 97 && skill <= 35) ||
            (roll === 98 && skill <= 55) ||
            (roll === 99 && skill <= 75);
        const alwaysFail = roll === 99 && skill > 75;

        return { critical, fumble, alwaysFail, roll };
    }

    // Get or create unique browser tag
    function getBrowserTag() {
        let tag = appStorage.getItem('dice_browser_tag');
        if (!tag) {
            tag = 'CoC_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);
            appStorage.setItem('dice_browser_tag', tag);
        }
        if (window.VellumInstanceCoordinator && typeof window.VellumInstanceCoordinator.getConnectionTag === 'function') {
            return window.VellumInstanceCoordinator.getConnectionTag(tag);
        }
        return tag;
    }

    // Get player name from character sheet - ALWAYS uses character name (not player name field)
    // Replace spaces with underscores for server compatibility
    const SESSION_NAME_KEY = 'coc_session_name';

    // Get sanitized player name from the character sheet field.
    // This reflects the live input value.
    function getCurrentSheetPlayerName() {
        const nameField = document.getElementById('name');
        let name = (nameField && nameField.value) || 'Investigator';

        // Clean the name
        name = name.trim();
        if (!name || name.length === 0) {
            name = 'Investigator';
        }

        // Replace spaces with underscores for server
        name = name.replace(/\s+/g, '_');
        // Remove special characters except underscore
        name = name.replace(/[^a-zA-Z0-9_æøåÆØÅ]/g, '');

        return name;
    }

    // Get committed session name for server identity.
    // While the name field is being edited, keep using the last committed value.
    function getCommittedPlayerName() {
        const nameField = document.getElementById('name');
        const isEditingNameField = !!(nameField && document.activeElement === nameField);

        let committed = '';
        try {
            committed = (appStorage.getItem(SESSION_NAME_KEY) || '').trim();
        } catch (e) { }

        if (committed) {
            committed = committed.replace(/\s+/g, '_');
            committed = committed.replace(/[^a-zA-Z0-9_æøåÆØÅ]/g, '');
        }

        // Keep stable identity while typing; don't emit partial keystrokes as names.
        if (isEditingNameField) {
            return committed;
        }

        const currentFromSheet = getCurrentSheetPlayerName();
        const rawValue = (nameField && typeof nameField.value === 'string') ? nameField.value.trim() : '';
        const hasRealSheetName = rawValue.length > 0 && currentFromSheet !== 'Investigator' && currentFromSheet !== 'Player';

        if (hasRealSheetName) {
            if (currentFromSheet !== committed) {
                try {
                    appStorage.setItem(SESSION_NAME_KEY, currentFromSheet);
                } catch (e) { }
            }
            return currentFromSheet;
        }

        // If user cleared the field and left it, clear committed session name too.
        if (nameField && !rawValue && committed) {
            try {
                appStorage.removeItem(SESSION_NAME_KEY);
            } catch (e) { }
            return '';
        }

        return committed;
    }

    // Player name used for server communication.
    // Prefer committed session name to avoid partial names while typing.
    function getPlayerName() {
        const nameField = document.getElementById('name');
        const isEditingNameField = !!(nameField && document.activeElement === nameField);
        const committed = getCommittedPlayerName();
        if (committed && committed.length > 0) {
            return committed;
        }
        // Avoid emitting partial keystrokes as server identities while typing.
        if (isEditingNameField) {
            return '';
        }
        return getCurrentSheetPlayerName();
    }
    // Get the character name (for display purposes)
    function getCharacterName() {
        const nameField = document.getElementById('name');
        let name = (nameField && nameField.value) || 'Investigator';

        // Clean the name
        name = name.trim();
        if (!name || name.length === 0) {
            name = 'Investigator';
        }

        return name;
    }

    // Extract clean display name from player name
    // Checks coc_session_to_char_* mappings (populated by keeper sheet sync or NAME_MAP broadcast)
    function getDisplayNameFromSessionId(playerName) {
        if (!playerName) return 'Unknown';

        // Look up the character name from the mapping (works for both keeper and player)
        const mappingKey = 'coc_session_to_char_' + playerName;
        const characterName = appStorage.getItem(mappingKey);
        if (characterName) {
            return characterName;
        }

        // Try case-insensitive lookup (WHO names may differ in case from stored keys)
        const upperKey = 'coc_session_to_char_' + playerName.toUpperCase();
        const upperMatch = appStorage.getItem(upperKey);
        if (upperMatch) {
            return upperMatch;
        }

        // Fallback: replace underscores with spaces
        return playerName.replace(/_/g, ' ');
    }

    function isKeeperIdentitySessionName(sessionName) {
        if (typeof window.isKeeperChatIdentity === 'function') {
            return !!window.isKeeperChatIdentity(sessionName);
        }
        const normalized = (sessionName || '').toString().trim().toUpperCase();
        return normalized === 'SL' || normalized === 'KEEPER';
    }

    function sanitizeRollDisplayName(name) {
        return (name || '').toString().replace(/_/g, ' ').trim();
    }

    function isGenericKeeperDisplayName(name) {
        const upper = sanitizeRollDisplayName(name).toUpperCase();
        if (!upper) return true;
        return (
            upper === 'SL' ||
            upper === 'KEEPER' ||
            upper === 'GM' ||
            upper === 'GAME MASTER' ||
            upper === 'GAMEMASTER' ||
            upper === 'INVESTIGATOR'
        );
    }

    function getKeeperNpcFallbackName(sessionName) {
        const normalizedSession = sanitizeRollDisplayName(sessionName).toUpperCase();
        if (!normalizedSession || !isKeeperIdentitySessionName(normalizedSession)) {
            return '';
        }

        // 1) Try persisted mapping first.
        try {
            const mappingKey = 'coc_session_to_char_' + normalizedSession;
            const mapped = sanitizeRollDisplayName(appStorage.getItem(mappingKey) || '');
            if (mapped && !isGenericKeeperDisplayName(mapped)) {
                return mapped;
            }
        } catch (e) { /* ignore */ }

        // 2) Keeper-side fallback: current sheet name.
        if (typeof window.isKeeperMode === 'function' && window.isKeeperMode() &&
            typeof getCharacterName === 'function') {
            const currentSheetName = sanitizeRollDisplayName(getCharacterName());
            if (currentSheetName && !isGenericKeeperDisplayName(currentSheetName)) {
                return currentSheetName;
            }
        }

        return '';
    }

    function extractKeeperNpcName(sessionName, displayName) {
        if (!isKeeperIdentitySessionName(sessionName)) return '';

        const cleanName = sanitizeRollDisplayName(displayName);
        if (!cleanName || isGenericKeeperDisplayName(cleanName)) {
            return getKeeperNpcFallbackName(sessionName);
        }

        const upper = cleanName.toUpperCase();
        if (
            upper === 'SL' ||
            upper === 'KEEPER' ||
            upper === 'GM' ||
            upper === 'GAME MASTER' ||
            upper === 'GAMEMASTER'
        ) {
            return '';
        }

        const alreadyTagged = cleanName.match(/^(?:KEEPER\s+)?NPC\s*[:\-]\s*(.+)$/i);
        if (alreadyTagged && alreadyTagged[1]) {
            return alreadyTagged[1].trim();
        }

        return cleanName;
    }

    function isKeeperNpcRoll(sessionName, displayName) {
        return !!extractKeeperNpcName(sessionName, displayName);
    }

    function getRollDisplayName(sessionName, displayName) {
        const fallbackName = getDisplayNameFromSessionId(sessionName);
        let baseName = sanitizeRollDisplayName(displayName) || sanitizeRollDisplayName(fallbackName) || 'Unknown';
        const suppliedName = sanitizeRollDisplayName(sessionName);
        // An old placeholder mapping must not hide a specific per-roll name.
        if (isGenericKeeperDisplayName(baseName) && suppliedName && !isGenericKeeperDisplayName(suppliedName)) {
            baseName = suppliedName;
        }

        if (!isKeeperIdentitySessionName(sessionName)) {
            return baseName;
        }

        const npcName = extractKeeperNpcName(sessionName, baseName);
        if (npcName) {
            return `Keeper NPC: ${npcName}`;
        }
        return 'Keeper';
    }

    // Core dice rolling function (local fallback)
    function rollDice(sides) {
        return Math.floor(Math.random() * sides) + 1;
    }

    // Skill base values (when skill field is empty, use these defaults)
    const SKILL_BASE_VALUES = {
        'accounting': 10,
        'bargain': 5,
        'camouflage': 0,
        'climb': 40,
        'creditrating': 15,
        'debate': 10,
        'diagnosedisease': 5,
        'dodge': 'dex*2',
        'driveauto': 20,
        'drivecarriage': 20,
        'electricalrepair': 10,
        'fasttalk': 4,
        'firstaid': 30,
        'hide': 10,
        'history': 20,
        'jump': 25,
        'law': 5,
        'libraryuse': 25,
        'listen': 25,
        'makemaps': 10,
        'mechanicalrepair': 20,
        'occult': 5,
        'oratory': 5,
        'photography': 10,
        'pickpocket': 5,
        'psychology': 5,
        'readwriteeng': 'edu*5',
        'ride': 5,
        'sing': 5,
        'sneak': 10,
        'spothidden': 25,
        'swim': 25,
        'throw': 25,
        'track': 10,
        'treatdisease': 5,
        'treatpoison': 5
    };

    // Get skill base value (delegated to active ruleset)
    function getSkillBaseValue(skillName) {
        // CRITICAL FIX: Ensure ruleset is initialized before trying to use it
        // This handles the case where the page loads with system-coc-4e class but ruleset isn't initialized yet
        if (!window.ruleset) {
            // Try to initialize based on body class
            if (document.body.classList.contains('system-coc-4e') && window.CoC4eRuleset) {
                window.ruleset = new window.CoC4eRuleset();
            } else if (document.body.classList.contains('system-cthulhu-now') && window.CoCNowRuleset) {
                window.ruleset = new window.CoCNowRuleset();
            } else if (document.body.classList.contains('system-coc-1990s') && window.CoC1990sRuleset) {
                window.ruleset = new window.CoC1990sRuleset();
            } else if (document.body.classList.contains('system-coc-5e-1890s') && window.CoC5e1890sRuleset) {
                window.ruleset = new window.CoC5e1890sRuleset();
            } else if ((document.body.classList.contains('system-coc-7e') ||
                document.body.classList.contains('system-coc-7e-1920') ||
                document.body.classList.contains('system-coc-7e-modern')) && window.CoC7eRuleset) {
                window.ruleset = new window.CoC7eRuleset();
            }
        }

        // Apply minimum 1% house rule consistently for numeric base chances.
        // This keeps double-click/right-click roll fallbacks in sync with ruleset logic.
        const applyMinSkillRule = (numericBase, resolvedSkillName = skillName) => {
            if (typeof numericBase !== 'number' || Number.isNaN(numericBase)) {
                return numericBase;
            }
            if (typeof window.applyMinSkill1PercentRule === 'function') {
                return window.applyMinSkill1PercentRule(numericBase, resolvedSkillName);
            }
            return numericBase;
        };

        // Custom skill handling: Check if this is a custom skill (custom0-custom6)
        // Use the skill_customX_default field value as base chance
        const customMatch = skillName.match(/^custom(\d+)$/i);
        if (customMatch) {
            const customNum = customMatch[1];
            const defaultField = document.getElementById('skill_custom' + customNum + '_default');
            if (defaultField && defaultField.value && defaultField.value.trim()) {
                const defaultValue = parseInt(defaultField.value.trim());
                if (!isNaN(defaultValue)) {
                    return defaultValue;
                }
            }
            // If no default is set, return 0 for custom skills
            return 0;
        }

        // Pilot skill handling: Use the skill_pilot_default field value as base chance
        if (skillName.toLowerCase() === 'pilot') {
            const defaultField = document.getElementById('skill_pilot_default');
            if (defaultField && defaultField.value && defaultField.value.trim()) {
                const defaultValue = parseInt(defaultField.value.trim());
                if (!isNaN(defaultValue)) {
                    return applyMinSkillRule(defaultValue, 'Pilot');
                }
            }
            // Default to 0 if no default is set
            return applyMinSkillRule(0, 'Pilot');
        }

        // Drive skill handling: Use the skill_drive_default field value as base chance
        if (skillName.toLowerCase() === 'drive') {
            const defaultField = document.getElementById('skill_drive_default');
            if (defaultField && defaultField.value && defaultField.value.trim()) {
                const defaultValue = parseInt(defaultField.value.trim());
                if (!isNaN(defaultValue)) {
                    return applyMinSkillRule(defaultValue, 'Drive');
                }
            }
            // Default to 0 if no default is set
            return applyMinSkillRule(0, 'Drive');
        }

        // Read/Write 1-3 skill handling: Use the skill_readWriteN_default field value as base chance
        const readWriteMatch = skillName.toLowerCase().match(/^readwrite(\d)$/);
        if (readWriteMatch) {
            const num = readWriteMatch[1];
            const defaultField = document.getElementById(`skill_readWrite${num}_default`);
            if (defaultField && defaultField.value && defaultField.value.trim()) {
                const defaultValue = parseInt(defaultField.value.trim());
                if (!isNaN(defaultValue)) {
                    return applyMinSkillRule(defaultValue, `Read/Write ${num}`);
                }
            }
            return applyMinSkillRule(0, `Read/Write ${num}`);
        }

        // Speak 1-2 skill handling: Use the skill_speakN_default field value as base chance
        const speakMatch = skillName.toLowerCase().match(/^speak(\d)$/);
        if (speakMatch) {
            const num = speakMatch[1];
            const defaultField = document.getElementById(`skill_speak${num}_default`);
            if (defaultField && defaultField.value && defaultField.value.trim()) {
                const defaultValue = parseInt(defaultField.value.trim());
                if (!isNaN(defaultValue)) {
                    return applyMinSkillRule(defaultValue, `Speak ${num}`);
                }
            }
            return applyMinSkillRule(0, `Speak ${num}`);
        }

        // Alias: Fighting (Brawl) rolls are labeled as "Brawling"
        // Also handle 'fighting_dup' from duplicate fighting fields
        const aliasBase = (skillName || '').toLowerCase().replace(/\s*\(.*?\)\s*$/, '').trim();
        if (aliasBase === 'brawling' || aliasBase === 'fighting_dup' || aliasBase === 'fightingdup' || aliasBase === 'fighting dup') {
            skillName = 'Fighting (Brawl)';
        }

        // Normalize skill name for lookup (handle camelCase and underscores)
        let normalizedName = skillName;

        // Convert camelCase to spaced words (e.g., "electricalRepair" -> "Electrical Repair")
        normalizedName = normalizedName.replace(/([a-z])([A-Z])/g, '$1 $2');

        // Replace underscores with spaces
        normalizedName = normalizedName.replace(/_/g, ' ');

        // Capitalize each word properly
        normalizedName = normalizedName.split(' ')
            .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
            .join(' ');

        // Handle known aliases/symbol differences (e.g., Read/Write English)
        const normalizedLower = normalizedName.toLowerCase().replace(/\s+/g, ' ');
        if (normalizedLower === 'read write eng' || normalizedLower === 'read write english') {
            normalizedName = 'Read/Write English';
        }

        // Get skill map and try case-insensitive match
        const activeRuleset = typeof window !== 'undefined' ? window.ruleset : null;
        const skillMap = activeRuleset && activeRuleset.getSkillMap ? activeRuleset.getSkillMap() : {};

        let baseValue;
        let matchedSkillName = null;
        let matched = false;

        // First try exact match
        if (Object.prototype.hasOwnProperty.call(skillMap, normalizedName)) {
            baseValue = skillMap[normalizedName];
            matchedSkillName = normalizedName;
            matched = true;
        } else {
            // If no match, try case-insensitive search
            const lowerName = normalizedName.toLowerCase();
            for (const key of Object.keys(skillMap)) {
                if (key.toLowerCase() === lowerName) {
                    baseValue = skillMap[key];
                    matchedSkillName = key;
                    matched = true;
                    break;
                }
            }
        }

        // Also try original name directly via ruleset method
        if (!matched && activeRuleset && activeRuleset.getSkillBaseChance) {
            const val = activeRuleset.getSkillBaseChance(skillName);
            if (val !== undefined && val !== null) {
                baseValue = val;
                matchedSkillName = skillName;
                matched = true;
            }
        }

        // Legacy fallback: look in the local SKILL_BASE_VALUES map if ruleset has no entry or failed to match
        if (!matched) {
            const normalizedFlat = normalizedName.toLowerCase().replace(/\s+/g, '');
            for (const key of Object.keys(SKILL_BASE_VALUES)) {
                const keyFlat = key.toLowerCase().replace(/\s+/g, '');
                if (keyFlat === normalizedFlat) {
                    baseValue = SKILL_BASE_VALUES[key];
                    matchedSkillName = key;
                    matched = true;
                    break;
                }
            }
        }

        if (baseValue === undefined || baseValue === null) {
            return 0;
        }

        if (typeof baseValue === 'number') {
            return applyMinSkillRule(baseValue, matchedSkillName || normalizedName || skillName);
        }

        // Handle characteristic-based values like "DEX*2" or "EDU*5"
        if (typeof baseValue === 'string' && baseValue.includes('*')) {
            const parts = baseValue.split('*');
            const characteristic = parts[0].trim().toLowerCase();
            const multiplier = parseInt(parts[1]);

            // Try getting characteristic from input fields
            const charField = document.getElementById(characteristic);
            if (charField && charField.value) {
                const charValue = parseInt(charField.value);
                if (!isNaN(charValue)) {
                    const result = charValue * multiplier;
                    return result;
                }
            }
        }

        // Handle characteristic-based values like "DEX/2"
        if (typeof baseValue === 'string' && baseValue.includes('/')) {
            const parts = baseValue.split('/');
            const characteristic = parts[0].trim().toLowerCase();
            const divisor = parseInt(parts[1]);

            // Try getting characteristic from input fields
            const charField = document.getElementById(characteristic);
            if (charField && charField.value) {
                const charValue = parseInt(charField.value);
                if (!isNaN(charValue)) {
                    const result = Math.floor(charValue / divisor);
                    return result;
                }
            }
        }

        // Handle single characteristic (e.g. "EDU")
        if (typeof baseValue === 'string' && /^(str|con|siz|int|pow|dex|app|edu)$/i.test(baseValue.trim())) {
            const characteristic = baseValue.trim().toLowerCase();
            const charField = document.getElementById(characteristic);
            if (charField && charField.value) {
                const val = parseInt(charField.value);
                if (!isNaN(val)) {
                    return val;
                }
            }
        }

        // Handle string numbers (e.g. "10")
        if (typeof baseValue === 'string' && !isNaN(parseInt(baseValue))) {
            const val = parseInt(baseValue);
            return applyMinSkillRule(val, matchedSkillName || normalizedName || skillName);
        }

        return 0;
    }

    // Substitute stat and skill variables in dice expressions
    // Example: "INT*3" with INT=11 becomes "INT"11*3
    function substituteVariables(expression) {
        // Skip substitution if expression already contains quotes (already formatted)
        if (expression.includes('"')) {
            return expression;
        }

        // Get all stats (STR, DEX, INT, CON, APP, POW, SIZ, SAN, EDU)
        const stats = {
            'STR': document.getElementById('str')?.value || '0',
            'DEX': document.getElementById('dex')?.value || '0',
            'INT': document.getElementById('int')?.value || '0',
            'CON': document.getElementById('con')?.value || '0',
            'APP': document.getElementById('app')?.value || '0',
            'POW': document.getElementById('pow')?.value || '0',
            'SIZ': document.getElementById('siz')?.value || '0',
            'SAN': document.getElementById('san')?.value || '0',
            'EDU': document.getElementById('edu')?.value || '0',
            'IDEA': document.getElementById('idea')?.value || '0',
            'LUCK': document.getElementById('luck')?.value || '0',
            'KNOW': document.getElementById('know')?.value || '0'
        };

        // Get all skills - look for all elements with IDs starting with 'skill_'
        const skillFields = document.querySelectorAll('[id^="skill_"]');
        const skills = {};
        skillFields.forEach(field => {
            if (field.id && field.value && !field.id.includes('_default') && !field.id.includes('_name')) {
                // Extract skill name from ID (e.g., 'skill_dodge' -> 'DODGE')
                let skillName = field.id.replace('skill_', '').toUpperCase();
                // Handle special cases like readWrite1, readWrite2, etc.
                skillName = skillName.replace(/READ\/?WRITE\d?/, match => match.replace('/', ''));
                skills[skillName] = field.value;
            }
        });

        // Combine stats and skills
        const variables = { ...stats, ...skills };

        let result = expression;

        // Replace variables (case-insensitive, word boundaries)
        // Sort by length (longest first) to handle multi-character variables correctly
        const sortedKeys = Object.keys(variables).sort((a, b) => b.length - a.length);

        for (const varName of sortedKeys) {
            const value = variables[varName];
            if (value && value !== '0') {
                // Match the variable name with word boundaries and capture the match
                const regex = new RegExp(`\\b(${varName})\\b`, 'gi');
                // Replace with quoted variable name + value (e.g., STR -> "STR"14)
                result = result.replace(regex, (match) => {
                    return `"${match.toUpperCase()}"${value}`;
                });
            }
        }

        return result;
    }

    // Global variables for managing concurrent rolls
    let rollInProgress = false;
    let rollInProgressCount = 0;
    let legacyRollInProgressCount = 0;
    let pausedRollInProgressCount = 0;
    let isDiceRollInProgress = false; // Flag to prevent message poll during dice rolls

    // Flags to prevent duplicate event listener attachment
    let skillRollListenersAttached = false;
    let weaponRollListenersAttached = false;
    let derivedStatRollListenersAttached = false;
    let characteristicRollListenersAttached = false;

    // Send dice roll to server and get result
    async function rollDiceOnServer(expression, pausePolling = true, rollOptions = {}) {
        // For players (not keepers): block ALL server access if no character name
        const keeperMode = typeof window.isKeeperMode === 'function' && window.isKeeperMode();
        if (!keeperMode) {
            const nameField = document.getElementById('name');
            const realName = nameField && nameField.value && nameField.value.trim();
            if (!realName || realName.length === 0) {
                // Player has no character name - block server access
                return {
                    success: false,
                    expression: expression,
                    error: 'Please enter a character name before rolling dice.',
                    isLocal: true,
                    noName: true
                };
            }
        }

        // Check if connected to server (using NetworkManager)
        // Skip this check for ONLINE pings - they're silent background operations
        const isOnlinePing = expression && expression.includes('"ONLINE"');
        const canWaitForCorrelatedRoll = !!(
            rollOptions.awaitDirectResult &&
            window.TSimWebSocket &&
            typeof window.TSimWebSocket.rollForResult === 'function'
        );
        if (
            !isOnlinePing &&
            window.networkManager &&
            !window.networkManager.isServerConnected() &&
            !canWaitForCorrelatedRoll
        ) {
            // Show disconnection modal and return
            window.networkManager.checkConnectionBeforeAction('roll dice');
            return {
                success: false,
                expression: expression,
                error: 'Not connected to dice server.',
                isLocal: true,
                disconnected: true
            };
        }

        const supportsConcurrentJournalRolls = !!(
            rollOptions.awaitDirectResult &&
            window.TSimWebSocket &&
            typeof window.TSimWebSocket.supportsCapability === 'function' &&
            window.TSimWebSocket.supportsCapability('roll-result-journal-v2')
        );

        // Legacy rolls rely on shared history state and must remain serial. Journal
        // rolls have an immutable rollId and can safely wait in parallel.
        if (rollInProgress && (!supportsConcurrentJournalRolls || legacyRollInProgressCount > 0)) {
            // Return a message to the user instead of queuing
            return {
                success: false,
                expression: expression,
                error: 'Please wait for the previous roll to complete...\n\n(Maximum wait: 35 seconds)',
                isLocal: false,
                waiting: true
            };
        }

        // Mark recent dice activity so background jobs can stay out of live play.
        try {
            window.lastDiceActivityTs = Date.now();
        } catch (eDiceActivity) { /* ignore */ }

        // Set a per-request lock so one completed journal roll cannot release a
        // second roll that is still waiting for its correlated result.
        let requestLockReleased = false;
        const releaseRequestLock = () => {
            if (requestLockReleased) return;
            requestLockReleased = true;
            rollInProgressCount = Math.max(0, rollInProgressCount - 1);
            if (!supportsConcurrentJournalRolls) {
                legacyRollInProgressCount = Math.max(0, legacyRollInProgressCount - 1);
            }
            if (pausePolling) {
                pausedRollInProgressCount = Math.max(0, pausedRollInProgressCount - 1);
            }
            rollInProgress = rollInProgressCount > 0;
            isDiceRollInProgress = pausedRollInProgressCount > 0;
        };
        rollInProgressCount += 1;
        if (!supportsConcurrentJournalRolls) legacyRollInProgressCount += 1;
        if (pausePolling) pausedRollInProgressCount += 1;
        rollInProgress = true;
        isDiceRollInProgress = pausedRollInProgressCount > 0;

        // Safety timeout to release lock after 35 seconds no matter what
        // (kom=T long-polling can take up to 30 seconds + processing time)
        const requestLockTimeout = setTimeout(releaseRequestLock, 35000);

        try {
            // Perform the roll
            const result = await performRoll(expression, rollOptions);
            return result;
        } finally {
            // Always release lock when done
            clearTimeout(requestLockTimeout);
            releaseRequestLock();
        }
    }

    // Wizard-specific roll function that waits for the actual result
    async function rollDiceForWizard(labeledExpression, timeoutMs = 10000, rollOptions = {}) {
        return new Promise(async (resolve, reject) => {
            // Extract label and dice expression
            // Format: "Label"DiceExpression (e.g., "Test116 STR (3D6)"3D6)
            const labelMatch = labeledExpression.match(/"([^"]+)"(.+)/);

            if (!labelMatch) {
                reject(new Error('Invalid labeled expression format'));
                return;
            }

            const label = labelMatch[1];
            const diceExpression = labelMatch[2];

            // Record the current dice log size BEFORE sending roll
            const diceLogSizeBefore = window.diceRollHistory ? window.diceRollHistory.length : 0;

            // Send the FULL labeled expression to server (including the label)
            try {
                const result = await rollDiceOnServer(labeledExpression, true, rollOptions);
                if (!result.success) {
                    reject(new Error(result.error || 'Roll failed'));
                    return;
                }

                // Now poll the dice log until we find a new matching roll
                const pollInterval = 200; // Check every 200ms
                const maxAttempts = timeoutMs / pollInterval;
                let attempts = 0;

                const checkForResult = () => {
                    attempts++;

                    // Check if dice log has grown
                    const diceRollHistory = window.diceRollHistory || [];
                    if (diceRollHistory.length > diceLogSizeBefore) {
                        // Look for newest rolls (ones added after we sent our roll)
                        const newRolls = diceRollHistory.slice(diceLogSizeBefore);

                        // Find a roll that matches our dice expression and is recent
                        for (const roll of newRolls) {
                            // Check if this roll's parsed expression matches ours (case-insensitive)
                            const rollExpr = roll.parsed?.expression || '';
                            const normalizedRollExpr = rollExpr.toLowerCase().replace(/\s/g, '');
                            const normalizedOurExpr = diceExpression.toLowerCase().replace(/\s/g, '');

                            if (normalizedRollExpr === normalizedOurExpr || normalizedRollExpr.includes(normalizedOurExpr)) {
                                // Found a match!
                                const numericResult = parseFloat(roll.result || roll.parsed?.result);

                                if (!isNaN(numericResult)) {
                                    resolve({ success: true, total: numericResult, rollData: roll });
                                    return;
                                }
                            }
                        }
                    }

                    // No match yet - continue polling if we haven't timed out
                    if (attempts < maxAttempts) {
                        setTimeout(checkForResult, pollInterval);
                    } else {
                        reject(new Error(`Timeout waiting for dice result (${label})`));
                    }
                };

                // Start polling
                setTimeout(checkForResult, pollInterval);

            } catch (error) {
                reject(error);
            }
        });
    }

    // Actual roll implementation — sends via WebSocket
    async function ensureDiceWebSocketReady(timeoutMs = 5000) {
        const api = window.TSimWebSocket;
        if (!api) return false;
        if (typeof api.isFullySubscribed === 'function' && api.isFullySubscribed()) return true;
        if (typeof api.connect === 'function') {
            try { api.connect(); } catch (e) { /* reconnect attempt best effort */ }
        }
        if (typeof api.waitForFullySubscribed === 'function') {
            try {
                await api.waitForFullySubscribed(timeoutMs);
            } catch (e) {
                return !!(typeof api.isFullySubscribed === 'function' && api.isFullySubscribed());
            }
            return !!(typeof api.isFullySubscribed === 'function' && api.isFullySubscribed());
        }
        return !!(typeof api.isConnected === 'function' && api.isConnected());
    }

    async function performRoll(expression, rollOptions = {}) {

        // Substitute stat and skill variables in the expression
        const originalExpression = expression;
        const displayExpression = substituteVariables(expression);
        const transportExpression = rollOptions.skipTransform
            ? displayExpression
            : transformSkillShorthandForGeneral(displayExpression);

        const keeperMode = typeof window.isKeeperMode === 'function' ? window.isKeeperMode() : false;
        const onKeeperPort = typeof window.isTsimGmPort === 'function'
            ? window.isTsimGmPort(window.location.port)
            : window.location.port === '8082' || window.location.port === '18082';

        // Get keeper password if on keeper port (SL identity only)
        let keeperPassword = '';
        if (onKeeperPort) {
            const passwordField = document.getElementById('keeperPassword');
            keeperPassword = passwordField ? passwordField.value : '';
        }

        if (onKeeperPort) {
            // Persist the current keeper character identity for SL roll display labelling.
            // ONLY on the actual keeper port (xxx82) where the user IS SL.
            // GM on the player port is NOT SL — do not write SL mapping.
            try {
                const keeperCharName = sanitizeRollDisplayName(getCharacterName());
                if (keeperCharName && !isGenericKeeperDisplayName(keeperCharName)) {
                    appStorage.setItem('coc_session_to_char_SL', keeperCharName);
                }
            } catch (e) { /* ignore */ }
        }

        try {
            // If keeper has broadcast mode enabled and auto-renew is on, apply settings before the roll
            if (keeperMode && typeof window.isBroadcastModeEnabled === 'function' && window.isBroadcastModeEnabled()) {
                if (typeof window.shouldAutoRenewBeforeRoll === 'function' && window.shouldAutoRenewBeforeRoll()) {
                    if (typeof window.applyBroadcastSettings === 'function') {
                        await window.applyBroadcastSettings(true);
                    }
                }
            }

            // Send roll via WebSocket — result comes back as QUEUE_MESSAGE broadcast
            // pid:9999, statestik:'ingen', passord only apply on keeper port (SL identity).
            // GM on player port uses normal player identity — no special pid/statestik.
            const rollTransportOptions = {
                navn: rollOptions.navn || undefined,
                pid: onKeeperPort ? 9999 : undefined,
                statestik: onKeeperPort ? 'ingen' : undefined,
                passord: keeperPassword || undefined,
                system: rollOptions.system
            };

            if (
                rollOptions.awaitDirectResult &&
                window.TSimWebSocket &&
                typeof window.TSimWebSocket.rollForResult === 'function'
            ) {
                try {
                    const directAttempt = await requestRollResultWhenReady(
                        transportExpression,
                        rollTransportOptions,
                        rollOptions.directResultTimeoutMs
                    );
                    if (directAttempt.supported) {
                        const directResponse = directAttempt.response;
                        if (!directResponse) throw new Error('WebSocket not connected');
                        const directPayload = String(directResponse.payload || '');
                        return {
                            success: true,
                            expression: displayExpression,
                            serverResponse: directPayload,
                            directPayload: directPayload,
                            directUserId: directResponse.userId || '',
                            isLocal: false,
                            isPending: false
                        };
                    }
                } catch (directError) {
                    const directErrorText = String(directError && directError.message || directError || '');
                    const directResultMayExist = !!(
                        directError &&
                        directError.recoveryToken &&
                        directError.requestSent !== false &&
                        /websocket disconnected|websocket closed|connection closed|socket closed/i.test(directErrorText)
                    );
                    if (/request timed out:\s*roll|roll_result_timeout|roll_result_missing/i.test(directErrorText) || directResultMayExist) {
                        // The server may be older or the result may still be in flight.
                        // The app host will continue with its existing history fallback.
                        return {
                            success: true,
                            expression: displayExpression,
                            serverResponse: `Roll sent: ${displayExpression}`,
                            directResultTimedOut: true,
                            recoveryToken: directError && directError.recoveryToken || '',
                            recoveryExpression: directError && directError.rollExpression || transportExpression,
                            recoverySupported: !!(directError && directError.recoverySupported),
                            isLocal: false,
                            isPending: true
                        };
                    }
                    throw directError;
                }
            }

            const sent = await sendRollWhenReady(transportExpression, rollTransportOptions);

            if (sent) {
                return {
                    success: true,
                    expression: displayExpression,
                    serverResponse: `🎲 Roll sent: ${displayExpression}\n\nResult will appear shortly...`,
                    isLocal: false,
                    isPending: true
                };
            } else {
                throw new Error('WebSocket not connected');
            }

        } catch (error) {
            const serverError = error && error.serverMessage;
            if (serverError && Number(serverError.status) === 400 && /^Syntax error\b/i.test(serverError.error)) {
                return {
                    success: false,
                    expression: displayExpression,
                    error: serverError.error,
                    isLocal: false
                };
            }
            // Don't show disconnection modal for ONLINE pings (silent background operations)
            const isOnlinePing = originalExpression && originalExpression.includes('"ONLINE"');
            if (!isOnlinePing && window.networkManager) {
                window.networkManager.reportDisconnection('roll dice');
            }

            return {
                success: false,
                expression: displayExpression,
                error: isOnlinePing ? 'Silent ping failed.' : 'WebSocket not connected. Cannot send dice roll.',
                isLocal: false,
                disconnected: true
            };
        }
    }

    async function sendRollWhenReady(transportExpression, rollTransportOptions) {
        const timeouts = [5000, 15000];
        for (let attempt = 0; attempt < timeouts.length; attempt++) {
            const wsReady = await ensureDiceWebSocketReady(timeouts[attempt]);
            if (wsReady && window.TSimWebSocket && typeof window.TSimWebSocket.roll === 'function') {
                const sent = window.TSimWebSocket.roll(transportExpression, rollTransportOptions);
                if (sent) return true;
            }
            if (attempt < timeouts.length - 1) {
                await new Promise(function (resolve) { setTimeout(resolve, 250); });
            }
        }
        return false;
    }

    async function requestRollResultWhenReady(transportExpression, rollTransportOptions, resultTimeoutMs) {
        const timeouts = [5000, 15000];
        for (let attempt = 0; attempt < timeouts.length; attempt++) {
            const wsReady = await ensureDiceWebSocketReady(timeouts[attempt]);
            if (wsReady && window.TSimWebSocket && typeof window.TSimWebSocket.rollForResult === 'function') {
                const capabilitySupported = (
                    typeof window.TSimWebSocket.supportsCapability !== 'function' ||
                    window.TSimWebSocket.supportsCapability('roll-result-v1')
                );
                if (!capabilitySupported) {
                    return { supported: false, response: null };
                }
                return {
                    supported: true,
                    response: await window.TSimWebSocket.rollForResult(
                        transportExpression,
                        rollTransportOptions,
                        Math.max(1000, Number(resultTimeoutMs) || 85000)
                    )
                };
            }
            if (attempt < timeouts.length - 1) {
                await new Promise(function (resolve) { setTimeout(resolve, 250); });
            }
        }
        return { supported: true, response: null };
    }

    // Substitute character variables in dice expressions (db, str, int, etc.)
    function substituteCharacterVariables(expression) {
        let result = expression.toLowerCase();

        // Get damage bonus - special handling since it can be dice notation
        const dbField = document.getElementById('damageBonus');
        if (dbField) {
            let dbValue = dbField.value.toLowerCase().trim();
            if (dbValue === 'none' || dbValue === '') {
                dbValue = '0';
            } else if (dbValue.startsWith('+')) {
                dbValue = dbValue.substring(1); // Remove leading +
            }
            // Replace 'db' with damage bonus value (could be dice like 1d4)
            result = result.replace(/\bdb\b/g, `(${dbValue})`);
        }

        // Character stats - replace with their numeric values
        const stats = {
            'str': 'str',
            'con': 'con',
            'siz': 'siz',
            'dex': 'dex',
            'app': 'app',
            'int': 'int',
            'pow': 'pow',
            'edu': 'edu',
            'san': 'san',
            'luck': 'luck',
            'idea': 'idea',
            'know': 'know',
            'hp': null,  // Special - get from checkboxes
            'mp': null   // Special - get from checkboxes
        };

        for (const [varName, fieldId] of Object.entries(stats)) {
            const pattern = new RegExp(`\\b${varName}\\b`, 'g');
            let value = 0;

            if (varName === 'hp') {
                value = typeof getCurrentHP === 'function' ? getCurrentHP() : 0;
            } else if (varName === 'mp') {
                value = typeof getCurrentMP === 'function' ? getCurrentMP() : 0;
            } else if (fieldId) {
                const field = document.getElementById(fieldId);
                if (field) {
                    value = parseInt(field.value) || 0;
                }
            }

            result = result.replace(pattern, value.toString());
        }

        return result;
    }

    // Local dice evaluation (fallback)
    function evaluateDiceExpressionLocal(expression) {
        expression = expression.toLowerCase().trim();

        const result = {
            expression: expression,
            rolls: [],
            calculations: [],
            total: 0,
            success: false,
            error: null,
            isLocal: true
        };

        try {
            // Replace character stat variables with their values
            let workingExpression = substituteCharacterVariables(expression);
            const dicePattern = /(\d+)d(\d+)/g;
            let match;

            while ((match = dicePattern.exec(expression)) !== null) {
                const numDice = parseInt(match[1]);
                const sides = parseInt(match[2]);

                if (numDice > 100) {
                    throw new Error('Too many dice (max 100)');
                }
                if (sides > 1000) {
                    throw new Error('Dice have too many sides (max 1000)');
                }

                const rolls = [];
                let sum = 0;
                for (let i = 0; i < numDice; i++) {
                    const roll = rollDice(sides);
                    rolls.push(roll);
                    sum += roll;
                }

                result.rolls.push({
                    notation: match[0],
                    numDice: numDice,
                    sides: sides,
                    rolls: rolls,
                    sum: sum
                });

                // Replace the dice notation with the sum
                workingExpression = workingExpression.replace(match[0], sum);
            }

            // Evaluate the mathematical expression
            // Safety: only allow numbers and basic operators
            if (/[^0-9+\-*/().\s]/g.test(workingExpression)) {
                throw new Error('Invalid characters in expression');
            }

            result.total = eval(workingExpression);
            result.calculations.push(`${expression} = ${workingExpression} = ${result.total}`);
            result.success = true;

        } catch (error) {
            result.error = error.message;
            result.success = false;
        }

        return result;
    }

    // Roll skill check on server (d100 vs skill percentage)
    async function rollSkillCheckOnServer(skillName, skillValue, rollOptions = {}) {
        let roll;
        let actualD100Roll;  // The actual D100 roll (for success level calculations)
        let labeledExpr;
        let diceRolls;
        let serverUsed = false;

        // Try to roll on server with label and wait for result
        try {
            // Format: "Label"DiceExpression
            // Sanitize label to remove quotes which would break the format
            let cleanLabel = skillName.replace(/"/g, "'"); // Replace double quotes with single

            // Specialized handling for Language (Other) and Language (Own)
            const lowerName = cleanLabel.toLowerCase().replace(/\s+/g, '');
            if (lowerName === 'language(other)' || lowerName === 'languageother') {
                const typeField = document.getElementById('skill_languageOther_type');
                if (typeField && typeField.value.trim()) {
                    cleanLabel += ` (${typeField.value.trim()})`;
                }
            } else if (lowerName === 'language(own)' || lowerName === 'languageown') {
                const typeField = document.getElementById('skill_languageOwn_type');
                if (typeField && typeField.value.trim()) {
                    cleanLabel += ` (${typeField.value.trim()})`;
                }
            }

            // Send the skill value itself (e.g. "50") to the server
            labeledExpr = `"${cleanLabel}"${skillValue}`;

            // Use wizard roller which handles waiting for the specific result
            const result = await rollDiceForWizard(labeledExpr, 15000, rollOptions); // 15s timeout
            roll = result.total;
            serverUsed = true;

            // Extract actual D100 roll from rollData if available
            diceRolls = result.rollData?.parsed?.diceRolls;
            if (diceRolls) {
                const match = diceRolls.match(/\d+:(\d+)/);
                if (match) {
                    actualD100Roll = parseInt(match[1]);
                }
            }
        } catch (e) {
            // Fallback to local roll
            roll = rollDice(100);
            actualD100Roll = roll;  // For local rolls, roll IS the D100 result
            diceRolls = `100:${roll}`;
            serverUsed = false;
        }

        const houseRules = window.getHouseRulesSettings?.() || {};
        const rules5e = window.Coc5eRules;
        const is7eMode = /\bsystem-coc-7e(?:\b|$)/.test(document.body.className);
        const check5e = houseRules.difficultyModifiers1990s === true && !is7eMode &&
            rules5e?.readCheck(labeledExpr, diceRolls);
        if (check5e && check5e.target > 0 &&
            (typeof getWeaponDatabase !== 'function' || !getWeaponDatabase()[check5e.label]) &&
            (typeof getMalfFromFormFields !== 'function' || !(getMalfFromFormFields(check5e.label) > 0))) {
            const grade = rules5e.classify(check5e.roll, check5e.target, check5e.die, houseRules, check5e.difficulty);
            const criticalSuccess = grade.label === 'CRIT';
            const criticalFailure = grade.label === 'FUMBLE';
            return {
                skillName, skillValue, roll: check5e.roll, success: grade.success,
                criticalSuccess, criticalFailure, result: grade.label, serverUsed,
                resultClass: criticalSuccess ? 'critical-success' : criticalFailure ? 'critical-failure' :
                    grade.success ? 'success' : 'failure'
            };
        }

        // Server returns: positive = success (the roll), negative = failure (the margin)
        let success;
        let displayRoll;

        if (serverUsed) {
            // Server result: negative means failure, positive/zero means success
            success = roll >= 0;
            // Use actual D100 roll if available, otherwise use absolute value of result
            displayRoll = actualD100Roll || Math.abs(roll);
        } else {
            // Local roll: compare directly
            success = roll <= skillValue;
            displayRoll = roll;
        }

        // For critical calculations, use the actual D100 roll and server-equivalent thresholds.
        const rollForCritCalc = normalizePercentileRoll(actualD100Roll || displayRoll);
        const specialOutcome = evaluateMutantSpecialOutcome(rollForCritCalc, skillValue, !success);
        const criticalSuccess = specialOutcome.critical;
        const criticalFailure = specialOutcome.fumble;
        const alwaysFail = specialOutcome.alwaysFail;
        if (alwaysFail) {
            success = false;
        }

        let result = 'Success';
        let resultClass = 'success';

        if (criticalSuccess) {
            result = 'Critical Success!';
            resultClass = 'critical-success';
        } else if (criticalFailure) {
            result = 'Critical Failure!';
            resultClass = 'critical-failure';
            success = false;  // Critical failure always fails
        } else if (alwaysFail || !success) {
            result = 'Failure';
            resultClass = 'failure';
        }

        return {
            skillName: skillName,
            skillValue: skillValue,
            roll: displayRoll,  // The actual D100 roll for display
            success: success,
            criticalSuccess: criticalSuccess,
            criticalFailure: criticalFailure,
            result: result,
            resultClass: resultClass,
            serverUsed: serverUsed
        };
    }

    // Add result to the log
    function addDiceResult(resultHTML, timestamp = null) {
        const log = document.getElementById('diceResultsLog');
        if (!log) {
            return; // Dice log not available
        }

        // Skip empty results (e.g., pending messages that return '')
        if (!resultHTML || resultHTML.trim() === '') {
            return;
        }

        let normalizedTs = null;
        if (timestamp !== null && timestamp !== undefined && timestamp !== '') {
            try {
                if (timestamp instanceof Date) {
                    if (!isNaN(timestamp.getTime())) {
                        normalizedTs = timestamp.toISOString();
                    }
                } else if (typeof timestamp === 'number') {
                    const dateObj = new Date(timestamp);
                    if (!isNaN(dateObj.getTime())) {
                        normalizedTs = dateObj.toISOString();
                    }
                } else {
                    // Normalize timestamp to ISO string to ensure matches between
                    // Restore (ISO) and Polling (Server Raw: dd/MM/yyyy HH:mm:ss,SSS)
                    let tsStr = String(timestamp).trim();

                    // If it looks like server format: dd/MM/yyyy
                    if (tsStr.match(/^\d{1,2}\/\d{1,2}\/\d{4}/)) {
                        tsStr = tsStr.replace(',', '.'); // Handle comma decimal
                        const [datePart, timePart] = tsStr.split(' ');
                        const [d, m, y] = datePart.split('/');
                        tsStr = `${y}-${m}-${d} ${timePart || ''}`;
                    }

                    const dateObj = new Date(tsStr);
                    if (!isNaN(dateObj.getTime())) {
                        normalizedTs = dateObj.toISOString();
                    }
                }
            } catch (e) {
                console.warn("Error normalizing timestamp:", timestamp, e);
            }
        }

        const htmlSignature = String(resultHTML).replace(/\s+/g, ' ').trim();

        // Check for duplicate roll entry. Timestamp alone is too broad.
        if (normalizedTs) {
            const existingEntries = Array.from(log.children);
            const duplicate = existingEntries.find(entry => {
                if (entry.dataset.timestamp !== normalizedTs) return false;
                const existingSig = entry.dataset.htmlSignature || String(entry.innerHTML || '').replace(/\s+/g, ' ').trim();
                return existingSig === htmlSignature;
            });
            if (duplicate) {
                return; // Don't add duplicates
            }
        }

        const entry = document.createElement('div');
        entry.className = 'dice-result-entry';
        entry.innerHTML = resultHTML;

        // Store timestamp as data attribute
        if (normalizedTs) {
            entry.dataset.timestamp = normalizedTs;
        } else {
            entry.dataset.timestamp = new Date().toISOString();
        }
        if (htmlSignature) {
            entry.dataset.htmlSignature = htmlSignature;
        }

        // Append at bottom (chronological order - newest at bottom)
        log.appendChild(entry);

        // Auto-scroll to bottom to show newest roll
        log.scrollTop = log.scrollHeight;
    }

    // Parse server response
    // Format: 3#16/10/2025 01:33:10,163 -  "Psychology"35=-93+35 = -58 #100:93|1t100:93 # Harvey_Duncan_Allen
    function parseServerResponse(serverResponse) {
        if (!serverResponse || serverResponse === 'OK') return null;

        const parsed = {
            system: '',
            timestamp: '',
            request: '',
            expression: '',  // Alias for request for consistency
            calculation: '',
            result: '',
            diceRolls: '',
            player: '',
            playerName: ''  // Alias for player for consistency
        };

        // Split by #
        const parts = serverResponse.split('#');

        if (parts.length >= 4) {
            // System number
            parsed.system = parts[0].trim();

            // Timestamp and request (part 1: "16/10/2025 01:33:10,163 -  "Psychology"35=-93+35 = -58 ")
            const requestPart = parts[1];
            const dashIndex = requestPart.indexOf(' - ');
            if (dashIndex > 0) {
                parsed.timestamp = requestPart.substring(0, dashIndex).trim();
                const afterDash = requestPart.substring(dashIndex + 3).trim();

                // Split by '=' to get request and calculation
                const equalParts = afterDash.split('=');
                if (equalParts.length >= 2) {
                    const rawRequest = equalParts[0].trim();
                    // Decode URL encoding if present
                    let decodedRequest = rawRequest;
                    try { decodedRequest = decodeURIComponent(rawRequest); } catch (_) { /* Literal percent in a label or expression. */ }
                    const displayRequest = restoreDisplayExpression(decodedRequest);
                    parsed.request = displayRequest;
                    parsed.expression = displayRequest;  // Alias for request
                    parsed.calculation = equalParts.slice(1, -1).join('=').trim();
                    parsed.result = equalParts[equalParts.length - 1].trim();
                }
            }

            // Dice rolls (part 2: "100:93|1t100:93 ")
            parsed.diceRolls = parts[2].trim();

            // Player name (part 3)
            parsed.player = parts[3].trim();
            parsed.playerName = parts[3].trim();  // Alias for player
        }

        return parsed;
    }

    // The log and its history share HTML templates. Encode only at the text boundary.
    function rollText(value) {
        return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    // Format dice result for display
    function formatDiceResult(result) {
        // Skip pending messages - actual result will come via polling
        if (result.isPending ||
            (result.serverResponse && (
                result.serverResponse.includes('Result will appear shortly') ||
                result.serverResponse.includes('Roll sent:') ||
                result.serverResponse.includes('Result fetch timed out')
            ))) {
            return ''; // Return empty - don't display placeholder
        }

        if (result.error) {
            // Error format - matching popup style with warning emoji (compact)
            return `<div style="padding: 6px 10px; background: #ffebee; color: #c62828; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); font-size: 12px; font-weight: 500; margin: 1px 0; border-left: 3px solid #f44336; line-height: 1.1;">
                ⚠️ ${rollText(result.expression)}: ${rollText(result.error)}
            </div>`;
        }

        // Show server response if available
        if (result.serverResponse && result.serverResponse !== 'OK' && !result.isLocal) {
            const parsed = parseServerResponse(result.serverResponse);

            if (parsed && parsed.result) {
                // Parse dice rolls: "5:1.5:4.5:3|3t5:1,4,3" or "100:93|1t100:93"
                let roll = '?';
                if (parsed.diceRolls) {
                    const rollParts = parsed.diceRolls.split('|');
                    const firstPart = rollParts[0];

                    // Check if multiple dice (contains dots: "5:1.5:4.5:3")
                    if (firstPart.includes('.')) {
                        const diceValues = [];
                        const individualRolls = firstPart.split('.');
                        for (const dieRoll of individualRolls) {
                            const match = dieRoll.match(/\d+:(\d+)/);
                            if (match) {
                                diceValues.push(match[1]);
                            }
                        }
                        if (diceValues.length > 0) {
                            // Extract operators from expression to properly display subtraction
                            let operators = [];
                            const expression = parsed.expression || parsed.request || result.expression;
                            if (expression) {
                                const formulaMatch = expression.match(/"[^"]*"(.+)/);
                                if (formulaMatch) {
                                    const formula = formulaMatch[1];
                                    const opMatches = formula.match(/[+-](?=\d*[Dd])/g);
                                    if (opMatches) {
                                        operators = opMatches;
                                    }
                                }
                            }

                            // Build display string with correct operators
                            let displayParts = [diceValues[0]];
                            for (let i = 1; i < diceValues.length; i++) {
                                const op = operators[i - 1] || '+';
                                displayParts.push(op + diceValues[i]);
                            }
                            roll = displayParts.join('');
                        }
                    } else {
                        // Single die: "100:93" or "100:00" (00 means 100 on percentile dice)
                        const match = firstPart.match(/(\d+):(\d+)/);
                        if (match) {
                            const dieSize = parseInt(match[1]);
                            let dieResult = match[2];
                            // Handle 00 as 100 for d100 rolls (percentile dice notation)
                            if (dieSize === 100 && (dieResult === '00' || dieResult === '0')) {
                                dieResult = '100';
                            }
                            roll = dieResult;
                        }
                    }
                }

                // Extract constant modifiers from expression and append to roll breakdown
                const expression = parsed.expression || parsed.request || result.expression;
                if (expression && roll !== '?') {
                    const formulaMatch = expression.match(/"[^"]*"(.+)/);
                    if (formulaMatch) {
                        const formula = formulaMatch[1];

                        // Check for leading constant (number at start followed by +/- operator)
                        // e.g., "16+1D6" -> leading constant is 16 with operator +
                        // e.g., "15-1D20" -> leading constant is 15 with operator - (D20 stat rolls)
                        // ONLY apply if formula contains dice notation (d/D) - skip for pure skill checks like "94"
                        const hasDiceNotation = /[dD]\d+/.test(formula);
                        if (hasDiceNotation) {
                            const leadingConstantMatch = formula.match(/^(\d+)([+-])/);
                            if (leadingConstantMatch) {
                                const leadingValue = leadingConstantMatch[1];
                                const operator = leadingConstantMatch[2];
                                // Prepend leading constant with correct operator
                                roll = leadingValue + ' ' + operator + ' ' + roll;
                            }
                        }

                        // Match constants but exclude dice notation (d/D) and token notation (t/T)
                        const constantMatches = formula.match(/(?<![Dd])([+-]\d+)(?![DdTt])/g);
                        if (constantMatches) {
                            for (const constant of constantMatches) {
                                roll += constant;
                            }
                        }
                    }
                }

                // BONUS/PENALTY DICE DETECTION (7e)
                let isBonusPenaltyRoll = false;
                let bonusPenaltyFinalRoll = null;
                let bonusPenaltyDisplayValue = null;
                let bonusPenaltyResult = null;
                let skillValue = 0;

                if (expression && parsed.diceRolls) {
                    const bonusMatch = expression.match(/\[([+-])(\d+)([BP])@(\d+)\]/);

                    if (bonusMatch) {
                        const sign = bonusMatch[1];
                        const count = parseInt(bonusMatch[2]);
                        const type = bonusMatch[3];
                        const bpSkillValue = parseInt(bonusMatch[4]);
                        const isBonus = (sign === '+' && type === 'B');
                        const netDice = isBonus ? count : -count;

                        // Parse individual dice values
                        const firstPart = parsed.diceRolls.split('|')[0];
                        const diceValues = [];

                        if (firstPart.includes('.')) {
                            const individualRolls = firstPart.split('.');
                            for (const dieRoll of individualRolls) {
                                const dieMatch = dieRoll.match(/\d+:(\d+)/);
                                if (dieMatch) {
                                    diceValues.push(parseInt(dieMatch[1]));
                                }
                            }
                        } else {
                            const dieMatch = firstPart.match(/\d+:(\d+)/);
                            if (dieMatch) {
                                diceValues.push(parseInt(dieMatch[1]));
                            }
                        }

                        // Need at least 2 dice (1 for tens, 1 for units)
                        if (diceValues.length >= 2) {
                            isBonusPenaltyRoll = true;
                            const tensCount = diceValues.length - 1;

                            // Adjust d10 values (10 becomes 0 for percentile)
                            const adjustDie = (val) => val === 10 ? 0 : val;
                            const tensDice = diceValues.slice(0, tensCount).map(adjustDie);
                            const unitsDie = adjustDie(diceValues[tensCount]);

                            // Select appropriate tens die
                            let selectedTens;
                            if (netDice > 0) {
                                selectedTens = Math.min(...tensDice); // Bonus: lowest
                            } else {
                                selectedTens = Math.max(...tensDice); // Penalty: highest
                            }

                            // Calculate final roll
                            bonusPenaltyFinalRoll = selectedTens * 10 + unitsDie;
                            if (bonusPenaltyFinalRoll === 0) bonusPenaltyFinalRoll = 100;

                            // Calculate result (skill - roll)
                            bonusPenaltyResult = bpSkillValue - bonusPenaltyFinalRoll;

                            // Build display string with spaces AND result
                            const tensDisplay = tensDice.map((d, i) => {
                                const tensValue = d * 10;
                                const displayVal = tensValue === 0 ? '00' : tensValue.toString();
                                if (d === selectedTens && tensDice.indexOf(selectedTens) === i) {
                                    return `[${displayVal}]`;
                                }
                                return displayVal;
                            }).join(' ');

                            bonusPenaltyDisplayValue = `${tensDisplay} + ${unitsDie}`;
                            roll = bonusPenaltyDisplayValue;
                            skillValue = bpSkillValue;
                        }
                    }
                }

                // Determine success/failure and styling
                const resultText = parsed.result;
                const normalizedResultText = String(resultText || '')
                    .replace(/Impail!/gi, '')
                    .replace(/Fummel!/gi, '')
                    .trim();
                const hasServerCriticalText = /Impail!/i.test(resultText || '');
                const hasServerFumbleText = /Fummel!/i.test(resultText || '');
                const resultNumber = parseFloat(normalizedResultText || resultText);
                const normalizedResultLower = (normalizedResultText || '').toLowerCase();
                const isNegativeResult = !isNaN(resultNumber) && resultNumber < 0;
                const isTechnicalError = typeof isRollTechnicalError === 'function' ? isRollTechnicalError(resultText) : false;
                const houseRulesForCrit = typeof window.getHouseRulesSettings === 'function' ? window.getHouseRulesSettings() : {};
                const enableCritFumble = houseRulesForCrit.enableCritFumble === true;
                const extractResultMargin = (text) => {
                    const raw = String(text || '').trim();
                    if (!raw) return null;

                    // Prefer trailing "= -56" style margin.
                    const eqMatch = raw.match(/=\s*(-?\d+)\s*$/);
                    if (eqMatch) {
                        const val = parseInt(eqMatch[1], 10);
                        return Number.isFinite(val) ? val : null;
                    }

                    // Fallback for simple numeric strings.
                    const firstVal = parseFloat(raw);
                    return Number.isFinite(firstVal) ? firstVal : null;
                };

                let emoji = '';
                let bgColor = '#4CAF50';
                let textColor = 'white';
                let displayResult = normalizedResultText || resultText;

                // Check for impale and malfunction
                let isImpale = false;
                let isMalfunction = false;
                let isWeaponRoll = false;
                let difficultyTag1990s = '';
                const isDamageRoll = /"[^"]+\s+Damage"/i.test(expression || '');
                const weaponMatch = !isDamageRoll ? expression?.match(/"([^"]+)"\s*(\d+)/) : null;

                if (weaponMatch) {
                    const weaponName = weaponMatch[1].trim();
                    const difficultyMatch = weaponName.match(/\[([^\]]+)\]/);
                    if (difficultyMatch) {
                        difficultyTag1990s = difficultyMatch[1].trim().toLowerCase();
                    }
                    if (!isBonusPenaltyRoll) {
                        skillValue = parseInt(weaponMatch[2]);
                    }

                    // Check weapon databases
                    // Check for all 7e variants
                    const is7e = document.body.classList.contains('system-coc-7e') ||
                        document.body.classList.contains('system-coc-7e-1920') ||
                        document.body.classList.contains('system-coc-7e-modern');
                    const weaponDB = typeof getWeaponDatabase === 'function' ? getWeaponDatabase() : {};

                    if (weaponDB[weaponName]) {
                        isWeaponRoll = true;
                        const weaponData = weaponDB[weaponName];

                        // Impale detection only for 4e/Now mode (not 7e)
                        if (!is7e) {
                            const canImpale = weaponData.impale && weaponData.impale !== '-' && weaponData.impaling !== false;

                            if (canImpale && roll !== '?') {
                                const impaleThreshold = Math.floor(skillValue * 0.20);
                                const actualRoll = parseInt(roll);
                                isImpale = actualRoll <= impaleThreshold;
                            }
                        }

                        // Check for malfunction
                        let malfValue = typeof getMalfFromFormFields === 'function' ? getMalfFromFormFields(weaponName) : null;
                        if (malfValue === null) {
                            malfValue = parseInt(weaponData.malfunction || weaponData.malf);
                            if ((weaponData.malfunction === '00' || weaponData.malf === '00') && malfValue === 0) {
                                malfValue = 100;
                            }
                        }
                        if (!isNaN(malfValue) && malfValue > 0 && roll !== '?') {
                            const actualRoll = parseInt(roll);
                            if (actualRoll >= malfValue) {
                                isMalfunction = true;
                            }
                        }
                    }

                    // Check for malfunction on custom weapons
                    if (!isWeaponRoll && roll !== '?' && typeof getMalfFromFormFields === 'function') {
                        const formMalf = getMalfFromFormFields(weaponName);
                        if (formMalf !== null && formMalf > 0) {
                            isWeaponRoll = true;
                            const actualRoll = parseInt(roll);
                            if (actualRoll >= formMalf) {
                                isMalfunction = true;
                            }
                        }
                    }
                }

                const actualRollForSpecial = normalizePercentileRoll(isBonusPenaltyRoll ? bonusPenaltyFinalRoll : parseInt(roll, 10));
                const isPercentileSkillRoll = isBonusPenaltyRoll ||
                    (/^100:\d+$/.test((parsed.diceRolls || '').split('|')[0] || '') &&
                        /^\s*"[^"]+"\s*\d+(?:\s*[+-]\s*\d+)*\s*$/.test(expression || ''));
                const isSkillOutcomeRoll = isPercentileSkillRoll && !isDamageRoll && skillValue > 0;
                const localSpecialOutcome = evaluateMutantSpecialOutcome(actualRollForSpecial, skillValue, isNegativeResult);
                const localCritical = enableCritFumble &&
                    isSkillOutcomeRoll &&
                    localSpecialOutcome.critical;
                const localFumble = enableCritFumble &&
                    isSkillOutcomeRoll &&
                    localSpecialOutcome.fumble;
                const localAlwaysFail = enableCritFumble &&
                    isSkillOutcomeRoll &&
                    localSpecialOutcome.alwaysFail;

                // Determine display based on result type
                if (isTechnicalError) {
                    emoji = '⚠️';
                    bgColor = '#ff9800';
                    textColor = 'black';
                    displayResult = resultText || 'Syntax error';
                } else if (isMalfunction && isWeaponRoll) {
                    emoji = '💥🔧';
                    bgColor = '#8B0000';
                    textColor = 'white';
                    displayResult = 'MALFUNCTION';
                } else if (isImpale && isWeaponRoll) {
                    emoji = '🎯💥';
                    bgColor = '#FFD700';
                    textColor = 'black';
                    displayResult = 'IMPALE';
                } else if (enableCritFumble && (hasServerCriticalText || localCritical)) {
                    emoji = '🎯💥';
                    bgColor = '#FFD700';
                    textColor = 'black';
                    const critBase = normalizedResultText || resultText || '';
                    displayResult = `${critBase} CRIT`.trim();
                } else if (enableCritFumble && (hasServerFumbleText || localFumble)) {
                    emoji = '💀🔥';
                    bgColor = '#000000';
                    textColor = 'white';
                    const fumbleBase = normalizedResultText || resultText || '';
                    displayResult = `${fumbleBase} FUMBLE`.trim();
                } else if (localAlwaysFail || isNegativeResult || normalizedResultLower.includes('fail') || normalizedResultLower.includes('miss') || normalizedResultLower.includes('misslyket') || normalizedResultLower.includes('uansett')) {
                    emoji = '❌';
                    bgColor = '#f44336';
                    textColor = 'white';
                    displayResult = (normalizedResultText || resultText)
                        .replace('Misslyket', 'Failed')
                        .replace('misslyket', 'failed')
                        .replace('uansett', 'anyway');
                    if (localAlwaysFail && !/fail|miss|uansett/i.test(displayResult)) {
                        displayResult = `${displayResult} FAILED ANYWAY`.trim();
                    }
                } else {
                    emoji = '✅';
                    bgColor = '#4CAF50';
                    textColor = 'white';
                }

                // 7e Success Levels
                // Check for all 7e variants
                const is7eMode = document.body.classList.contains('system-coc-7e') ||
                    document.body.classList.contains('system-coc-7e-1920') ||
                    document.body.classList.contains('system-coc-7e-modern');
                if (is7eMode && isSkillOutcomeRoll && roll !== '?' && !isTechnicalError && !isMalfunction) {
                    const actualRoll = isBonusPenaltyRoll ? bonusPenaltyFinalRoll : parseInt(roll);
                    const halfSkill = Math.floor(skillValue / 2);
                    const fifthSkill = Math.floor(skillValue / 5);

                    let isSuccessRoll;
                    if (isBonusPenaltyRoll) {
                        isSuccessRoll = actualRoll <= skillValue && !localAlwaysFail;
                        if (isSuccessRoll) {
                            emoji = '✅';
                            bgColor = '#4CAF50';
                            textColor = 'white';
                        } else {
                            emoji = '❌';
                            bgColor = '#f44336';
                            textColor = 'white';
                        }
                        displayResult = `${bonusPenaltyResult}`;
                    } else {
                        isSuccessRoll = !localAlwaysFail && !isNegativeResult && !normalizedResultLower.includes('fail') && !normalizedResultLower.includes('miss');
                    }

                    // 7e Crit/Fumble (only when house rules checkbox is disabled)
                    if (!enableCritFumble) {
                        if (actualRoll === 1) {
                            emoji = '🎯💥';
                            bgColor = '#FFD700';
                            textColor = 'black';
                            displayResult = isBonusPenaltyRoll ? `${bonusPenaltyResult} CRITICAL` : actualRoll + ' CRITICAL';
                        } else if (actualRoll >= 96) {
                            emoji = '💀🔥';
                            bgColor = '#000000';
                            textColor = 'white';
                            displayResult = isBonusPenaltyRoll ? `${bonusPenaltyResult} FUMBLE` : actualRoll + ' FUMBLE';
                        }
                    }

                    // 7e Success Levels
                    if (isSuccessRoll && actualRoll !== 1 && !displayResult.includes('CRITICAL')) {
                        if (actualRoll <= fifthSkill) {
                            emoji = '⭐💥';
                            bgColor = '#9C27B0';
                            textColor = 'white';
                            displayResult = displayResult + ' EXTREME';
                        } else if (actualRoll <= halfSkill) {
                            emoji = '💪✅';
                            bgColor = '#2196F3';
                            textColor = 'white';
                            displayResult = displayResult + ' HARD';
                        }
                    }
                }

                // 1990s/1890s Success Levels (only when difficultyModifiers1990s is enabled)
                // The active embedded sheet can differ from the host page's edition.
                const use1990sDifficulty = houseRulesForCrit.difficultyModifiers1990s === true;
                const rules5e = window.Coc5eRules;
                const check5e = !is7eMode && !isTechnicalError && !isDamageRoll && !isWeaponRoll &&
                    rules5e?.readCheck(expression, parsed.diceRolls);
                const outcome5e = check5e && (use1990sDifficulty || check5e.difficulty ||
                    /\bsystem-coc-(?:5e-|1990s)/.test(document.body.className)) &&
                    (typeof getWeaponDatabase !== 'function' || !getWeaponDatabase()[check5e.label]) &&
                    (typeof getMalfFromFormFields !== 'function' || !(getMalfFromFormFields(check5e.label) > 0)) &&
                    rules5e.classify(check5e.roll, check5e.target, check5e.die, houseRulesForCrit, check5e.difficulty);

                if (!outcome5e && use1990sDifficulty && !is7eMode && isSkillOutcomeRoll && roll !== '?' && !isTechnicalError && !isMalfunction) {
                    const actualRoll = parseInt(roll);
                    const halfSkill = Math.floor(skillValue / 2);
                    const fifthSkill = Math.floor(skillValue / 5);

                    // Check if roll was successful (not negative result, not explicit fail)
                    const isSuccessRoll = !localAlwaysFail && !isNegativeResult && !normalizedResultLower.includes('fail') && !normalizedResultLower.includes('miss');

                    // Don't show HARD/EXTREME if IMPALE, CRIT, or FUMBLE is already displayed
                    const hasSpecialResult = displayResult.includes('IMPALE') || displayResult.includes('CRIT') ||
                        displayResult.includes('FUMBLE') || displayResult.includes('Impail') ||
                        displayResult.includes('Fummel');

                    // Fallback extraction from full expression.
                    if (!difficultyTag1990s && expression) {
                        const diffMatch = expression.match(/"[^"]*?\[([^\]]+)\][^"]*?"/) ||
                            expression.match(/\[([^\]]+)\]/);
                        if (diffMatch) {
                            difficultyTag1990s = diffMatch[1].trim().toLowerCase();
                        }
                    }

                    // Add HARD/EXTREME labels based on difficulty tag or roll thresholds
                    // Show for both successes AND failures with different icons
                    if (!hasSpecialResult && !isNaN(actualRoll)) {
                        const isSuperDifficulty = difficultyTag1990s.includes('super');
                        const isExtremeDifficultyTag = difficultyTag1990s.includes('extreme');
                        const isHardDifficultyTag = difficultyTag1990s.includes('hard') || difficultyTag1990s.includes('easy');

                        // Use difficulty tag if present (and not super difficulty)
                        if (difficultyTag1990s && !isSuperDifficulty) {
                            if (isExtremeDifficultyTag) {
                                // Icons match right-click difficulty menu (extra-help-listeners.js)
                                emoji = isSuccessRoll ? '🤩' : '😱';
                                displayResult = displayResult + ' EXTREME';
                            } else if (isHardDifficultyTag) {
                                emoji = isSuccessRoll ? '😎' : '😓';
                                displayResult = displayResult + ' HARD';
                            }
                        }
                        // Fallback to roll-based thresholds for normal difficulty rolls
                        else if (!difficultyTag1990s || difficultyTag1990s === 'normal') {
                            if (actualRoll <= fifthSkill) {
                                emoji = isSuccessRoll ? '🤩' : '😱';
                                displayResult = displayResult + ' EXTREME';
                            } else if (actualRoll <= halfSkill) {
                                emoji = isSuccessRoll ? '😎' : '😓';
                                displayResult = displayResult + ' HARD';
                            }
                        }
                    }

                    // Failure severity fallback (fraction-based):
                    // If no difficulty label was added, classify miss level from margin.
                    if (!hasSpecialResult && !isSuccessRoll &&
                        !displayResult.includes(' EXTREME') && !displayResult.includes(' HARD')) {
                        const missMargin = extractResultMargin(resultText);
                        if (Number.isFinite(missMargin)) {
                            const missBy = Math.abs(missMargin);
                            const hardMissThreshold = Math.max(1, Math.floor(skillValue / 5));
                            const extremeMissThreshold = Math.max(1, Math.floor(skillValue / 2));

                            if (missBy >= extremeMissThreshold) {
                                emoji = '\uD83D\uDE31';
                                displayResult = displayResult + ' EXTREME';
                            } else if (missBy >= hardMissThreshold) {
                                emoji = '\uD83D\uDE13';
                                displayResult = displayResult + ' HARD';
                            }
                        }
                    }
                }

                // Ensure every entry has an explicit level label and emoji.
                const isFailureText = isNegativeResult ||
                    localAlwaysFail ||
                    normalizedResultLower.includes('fail') ||
                    normalizedResultLower.includes('miss') ||
                    normalizedResultLower.includes('misslyket') ||
                    normalizedResultLower.includes('uansett');

                const hasLevelLabel = /(CRITICAL|CRIT|FUMBLE|IMPALE|MALFUNCTION|SUCCESS|FAILURE|FAILED)/i.test(displayResult) ||
                    (!use1990sDifficulty && /(EXTREME|HARD)/i.test(displayResult));

                if (!isTechnicalError && isSkillOutcomeRoll && !hasLevelLabel) {
                    displayResult = displayResult + (isFailureText ? ' FAILURE' : ' SUCCESS');
                }

                if (outcome5e && (check5e.die === 100 || /^(CRIT|FUMBLE)$/.test(outcome5e.label))) {
                    const critical = outcome5e.label === 'CRIT';
                    const fumble = outcome5e.label === 'FUMBLE';
                    const margin = normalizedResultText.replace(/misslyket uansett\.?/ig, '').trim();
                    displayResult = (margin + ' ' + outcome5e.label).trim();
                    bgColor = critical ? '#FFD700' : fumble ? '#000000' : outcome5e.success ? '#4CAF50' : '#f44336';
                    textColor = critical ? 'black' : 'white';
                    emoji = critical ? '\uD83C\uDFAF\uD83D\uDCA5' : fumble ? '\uD83D\uDC80\uD83D\uDD25' :
                        outcome5e.success ? '\u2705' : '\u274C';
                }

                if (!emoji) {
                    if (isTechnicalError) {
                        emoji = '\u26A0\uFE0F';
                    } else {
                        emoji = isFailureText ? '\u274C' : '\u2705';
                    }
                }

                const skillName = parsed.expression || parsed.request || result.expression;
                // Use passed playerName/displayName first, fall back to parsed values
                const playerName = result.playerName || parsed.playerName || parsed.player;
                const rawDisplayName = result.displayName || getDisplayNameFromSessionId(playerName);
                const displayName = getRollDisplayName(playerName, rawDisplayName);
                const isKeeperNpc = isKeeperNpcRoll(playerName, rawDisplayName);
                const isKeeperIdentityRoll = isKeeperIdentitySessionName(playerName);

                // Only show player name prefix if it's someone else's roll
                // For keeper: SL rolls are own rolls (no prefix)
                // For player: compare with player name (case-insensitive)
                const isKeeper = typeof window.isKeeperMode === 'function' && window.isKeeperMode();
                const rollNameNormalized = (playerName || '').toUpperCase().trim();
                let isOwnRoll = false;
                if (isKeeper) {
                    // Keeper's own rolls have playerName 'SL'
                    isOwnRoll = isKeeperIdentityRoll || rollNameNormalized === 'SL';
                } else {
                    // Player's own rolls match their player name
                    const currentPlayerName = getPlayerName();
                    const currentNameNormalized = (currentPlayerName || '').toUpperCase().trim();
                    isOwnRoll = rollNameNormalized === currentNameNormalized;
                }
                const shouldShowPrefix = (!isOwnRoll || isKeeperNpc);
                const playerPrefix = shouldShowPrefix && displayName && displayName !== 'Unknown' ? `[${displayName}] ` : '';

                return `<div style="padding: 6px 10px; background: ${bgColor}; color: ${textColor}; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.2); font-size: 12px; font-weight: 500; margin: 1px 0; line-height: 1.1;">
                    ${emoji} ${rollText(playerPrefix)}${rollText(skillName)}: ${rollText(roll)} → ${rollText(displayResult)}
                </div>`;
            } else {
                // Fallback to displaying raw response
                let cleanResponse = result.serverResponse
                    .replace(/<BR>/gi, '\n')
                    .replace(/<HR>/gi, '\n---\n')
                    .trim();

                if (cleanResponse && cleanResponse !== 'Roll sent to server (check server for results)') {
                    cleanResponse = rollText(cleanResponse);

                    return `<div style="padding: 6px 10px; background: #f0f0f0; color: #333; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); font-size: 11px; font-family: 'Courier New', monospace; margin: 1px 0; white-space: pre-wrap; border-left: 3px solid #999; line-height: 1.1;">
                        ${cleanResponse}
                    </div>`;
                }
            }
        }

        // Handle local rolls (fallback generator)
        if (result.isLocal && result.rolls && result.rolls.length > 0) {
            const expression = result.expression || 'Roll';
            let rollDetails = [];
            let total = result.total;

            result.rolls.forEach(rollGroup => {
                const diceResults = rollGroup.rolls.join('+');
                rollDetails.push(`${diceResults}`);
            });

            let modifierString = '';
            if (expression) {
                const formulaPart = expression.replace(/"[^"]*"/g, '').trim();
                // Match constants but exclude dice notation (d/D) and token notation (t/T)
                const constantMatches = formulaPart.match(/(?<![Dd])([+-]\d+)(?![DdTt])/g);
                if (constantMatches) {
                    modifierString = constantMatches.join('');
                }
            }

            const detailsText = rollDetails.join(' + ') + modifierString;
            return `<div style="padding: 6px 10px; background: #2196F3; color: white; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.2); font-size: 12px; font-weight: 500; margin: 1px 0; line-height: 1.1;">
                🎲 ${rollText(expression)}: ${rollText(detailsText)}${total !== undefined ? ` → ${rollText(total)}` : ''}
            </div>`;
        }

        // Generic fallback
        return `<div style="padding: 6px 10px; background: #9E9E9E; color: white; border-radius: 4px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); font-size: 12px; margin: 1px 0; line-height: 1.1;">
            ${rollText(result.expression || 'Roll')}: Result unavailable
        </div>`;
    }

    // Format skill check result for display
    function formatSkillResult(result) {
        let html = `<div class="expression">Skill: ${rollText(result.skillName)} (${rollText(result.skillValue)}%)</div>`;
        const source = result.serverUsed ? ' (Server)' : ' (Local)';
        html += `<div class="details" style="font-size: 10px; color: #999;">${source}</div>`;
        html += `<div class="details">Roll: ${rollText(result.roll)}</div>`;
        const kind = ['success', 'failure', 'critical-success', 'critical-failure'].includes(result.resultClass)
            ? ' ' + result.resultClass : '';
        html += `<div class="result${kind}">${rollText(result.result)}</div>`;
        return html;
    }

    // Toggle dice roller panel (smart: close if at front, bring to front if behind, open if closed)
    function toggleDiceRoller() {
        const panel = document.getElementById('diceRollerPanel');
        if (!panel) return;

        if (typeof window.smartTogglePanel === 'function') {
            window.smartTogglePanel(panel,
                // onOpen callback
                () => {
                    const content = panel.querySelector('.dice-roller-content');
                    if (content) content.style.display = '';
                    setTimeout(() => ensurePanelVisible(panel), 10);
                },
                // onClose callback
                () => {
                    panel.style.left = '';
                    panel.style.top = '';
                }
            );
        } else {
            // Fallback to simple toggle if smartTogglePanel not available
            panel.classList.toggle('open');
            if (panel.classList.contains('open') && window.bringToFront) {
                window.bringToFront(panel);
            }
        }
    }

    // Toggle chat panel (smart: close if at front, bring to front if behind, open if closed)
    function toggleChat() {
        const panel = document.getElementById('chatPanel');
        if (!panel) return;

        if (typeof window.smartTogglePanel === 'function') {
            window.smartTogglePanel(panel,
                // onOpen callback
                () => {
                    const content = panel.querySelector('.chat-content');
                    if (content) content.style.display = '';

                    // Scroll chat messages container to bottom when opening
                    const chatMessages = panel.querySelector('.chat-messages');
                    if (chatMessages) {
                        setTimeout(() => {
                            chatMessages.scrollTop = chatMessages.scrollHeight;
                        }, 50);
                    }

                    setTimeout(() => ensurePanelVisible(panel), 10);
                },
                // onClose callback (no special cleanup needed)
                null
            );
        } else {
            // Fallback to simple toggle if smartTogglePanel not available
            panel.classList.toggle('open');
            if (panel.classList.contains('open') && window.bringToFront) {
                window.bringToFront(panel);
            }
        }
    }

    // Ensure a panel is within the visible viewport
    function ensurePanelVisible(panel) {
        if (!panel) return;
        if (panel.classList.contains('panel-maximized')) return;

        const computedDisplay = window.getComputedStyle(panel).display;
        if (computedDisplay === 'none') return;

        let rect = panel.getBoundingClientRect();
        if ((rect.width === 0 || rect.height === 0) && !panel.dataset.ensureVisibleRetry) {
            panel.dataset.ensureVisibleRetry = '1';
            setTimeout(() => {
                delete panel.dataset.ensureVisibleRetry;
                ensurePanelVisible(panel);
            }, 50);
            return;
        }

        const viewportWidth = window.innerWidth;
        const viewportHeight = window.innerHeight;

        let needsUpdate = false;
        const parsedLeft = parseInt(panel.style.left, 10);
        const parsedTop = parseInt(panel.style.top, 10);
        let newLeft = Number.isNaN(parsedLeft) ? rect.left : parsedLeft;
        let newTop = Number.isNaN(parsedTop) ? rect.top : parsedTop;

        const minTop = Math.max(70, document.querySelector('.app-header')?.offsetHeight || 0);
        const minLeft = 10;
        const padding = 20;

        if (rect.right > viewportWidth - padding) {
            newLeft = Math.max(minLeft, viewportWidth - rect.width - padding);
            needsUpdate = true;
        }

        if (rect.bottom > viewportHeight - padding) {
            const maxTop = Math.max(minTop, viewportHeight - rect.height - padding);
            newTop = maxTop;
            needsUpdate = true;
        }

        if (rect.left < minLeft) {
            newLeft = minLeft;
            needsUpdate = true;
        }

        if (rect.top < minTop) {
            newTop = minTop;
            needsUpdate = true;
        }

        if (needsUpdate) {
            // Clamp again using current rect width to avoid overflow
            newLeft = Math.max(minLeft, Math.min(newLeft, viewportWidth - rect.width - padding));
            newTop = Math.max(minTop, Math.min(newTop, viewportHeight - rect.height - padding));

            panel.style.left = newLeft + 'px';
            panel.style.top = newTop + 'px';
            panel.style.transform = 'none';
            panel.style.bottom = 'auto';
            panel.style.right = 'auto';

            if (panel.id && typeof window.saveWindowState === 'function') {
                window.saveWindowState(panel.id);
            }
        }
    }

    // Ensure other modules can reuse the same clamp logic
    window.ensurePanelVisible = ensurePanelVisible;

    // Toggle calculator panel (smart: close if at front, bring to front if behind, open if closed)
    function toggleCalculatorPanel() {
        const panel = document.getElementById('calculatorPanel');
        if (!panel) return;

        if (typeof window.smartTogglePanel === 'function') {
            window.smartTogglePanel(panel,
                // onOpen callback
                () => {
                    const content = panel.querySelector('.calculator-content');
                    if (content) content.style.display = '';
                    refreshHistory();
                    setTimeout(() => ensurePanelVisible(panel), 10);
                    setTimeout(() => {
                        if (typeof updateScrollableArea === 'function') {
                            updateScrollableArea();
                        }
                    }, 100);
                },
                // onClose callback (no special cleanup needed)
                null
            );
        } else {
            // Fallback to simple toggle if smartTogglePanel not available
            panel.classList.toggle('open');
            if (panel.classList.contains('open')) {
                const content = panel.querySelector('.calculator-content');
                if (content) content.style.display = '';
                refreshHistory();
                ensurePanelVisible(panel);
                if (window.bringToFront) window.bringToFront(panel);
            }
            if (window.saveWindowState) window.saveWindowState('calculatorPanel');
        }
    }

    // Calculator functions
    let calcHistory = [];

    // Get calculator stat values directly from character sheet
    function getCalculatorStats() {
        return {
            STR: parseInt(document.getElementById('str')?.value) || 0,
            DEX: parseInt(document.getElementById('dex')?.value) || 0,
            INT: parseInt(document.getElementById('int')?.value) || 0,
            CON: parseInt(document.getElementById('con')?.value) || 0,
            APP: parseInt(document.getElementById('app')?.value) || 0,
            POW: parseInt(document.getElementById('pow')?.value) || 0,
            SIZ: parseInt(document.getElementById('siz')?.value) || 0,
            SAN: parseInt(document.getElementById('san')?.value) || 0,
            EDU: parseInt(document.getElementById('edu')?.value) || 0,
            CM: parseInt(document.getElementById('skill_cthulhu')?.value) || 0
        };
    }

    // Evaluate mathematical expression with stat substitution
    function evaluateExpression(expr) {
        try {
            const stats = getCalculatorStats();

            let processedExpr = expr.toUpperCase();

            const statNames = ['STR', 'DEX', 'INT', 'CON', 'APP', 'POW', 'SIZ', 'SAN', 'EDU', 'CM'];
            for (const stat of statNames) {
                const regex = new RegExp('\\b' + stat + '\\b', 'g');
                processedExpr = processedExpr.replace(regex, stats[stat].toString());
            }

            if (!/^[\d\s+\-*/().]+$/.test(processedExpr)) {
                throw new Error('Invalid characters in expression');
            }

            const result = new Function('return ' + processedExpr)();

            if (typeof result !== 'number' || !isFinite(result)) {
                throw new Error('Invalid result');
            }

            return Math.round(result * 100) / 100;
        } catch (error) {
            throw new Error('Invalid expression: ' + error.message);
        }
    }

    // Calculate expression
    function calculateExpression() {
        const exprInput = document.getElementById('calcExpression');
        const resultDiv = document.getElementById('calcExpressionResult');
        const resultValue = document.getElementById('calcResultValue');

        const expression = exprInput.value.trim();
        if (!expression) {
            resultDiv.style.display = 'none';
            return;
        }

        try {
            const result = evaluateExpression(expression);
            resultValue.textContent = result;
            resultDiv.style.display = 'block';

            addToHistory(expression, result);
        } catch (error) {
            resultValue.textContent = 'Error: ' + error.message;
            resultDiv.style.display = 'block';
        }
    }

    // Add calculation to history
    function addToHistory(expr, result) {
        calcHistory.unshift({ expr, result, timestamp: new Date() });

        if (calcHistory.length > 20) {
            calcHistory = calcHistory.slice(0, 20);
        }

        refreshHistory();
    }

    // Refresh history display
    function refreshHistory() {
        const historyDiv = document.getElementById('calcHistory');
        if (!historyDiv) return;

        if (calcHistory.length === 0) {
            historyDiv.innerHTML = '<div style="color: #999; font-style: italic; padding: 8px;">No calculations yet</div>';
            return;
        }

        historyDiv.innerHTML = calcHistory.map(item => `
            <div class="calc-history-item" onclick="document.getElementById('calcExpression').value = '${item.expr.replace(/'/g, "\\'")}'; calculateExpression();">
                <div class="calc-history-expr">${item.expr}</div>
                <div class="calc-history-result">= ${item.result}</div>
            </div>
        `).join('');
    }

    // Clear history
    function clearHistory() {
        calcHistory = [];
        refreshHistory();
    }

    // Expose functions to window for global access
    window.getDiceServerURL = getDiceServerURL;
    window.isSameOrigin = isSameOrigin;
    window.getDiceSystem = getDiceSystem;
    window.getBrowserTag = getBrowserTag;
    window.getCommittedPlayerName = getCommittedPlayerName;
    window.getPlayerName = getPlayerName;
    window.getCharacterName = getCharacterName;
    window.getDisplayNameFromSessionId = getDisplayNameFromSessionId;
    window.isKeeperIdentitySessionName = isKeeperIdentitySessionName;
    window.isKeeperNpcRoll = isKeeperNpcRoll;
    window.getRollDisplayName = getRollDisplayName;
    window.rollDice = rollDice;
    window.SKILL_BASE_VALUES = SKILL_BASE_VALUES;
    window.getSkillBaseValue = getSkillBaseValue;
    window.substituteVariables = substituteVariables;
    window.rollDiceOnServer = rollDiceOnServer;
    window.rollDiceForWizard = rollDiceForWizard;
    window.performRoll = performRoll;
    window.substituteCharacterVariables = substituteCharacterVariables;
    window.evaluateDiceExpressionLocal = evaluateDiceExpressionLocal;
    window.rollSkillCheckOnServer = rollSkillCheckOnServer;
    window.addDiceResult = addDiceResult;
    window.parseServerResponse = parseServerResponse;
    window.formatDiceResult = formatDiceResult;
    window.formatSkillResult = formatSkillResult;
    window.toggleDiceRoller = toggleDiceRoller;
    window.toggleChat = toggleChat;
    window.toggleCalculatorPanel = toggleCalculatorPanel;
    window.calcHistory = calcHistory;
    window.getCalculatorStats = getCalculatorStats;
    window.evaluateExpression = evaluateExpression;
    window.calculateExpression = calculateExpression;
    window.addToHistory = addToHistory;
    window.refreshHistory = refreshHistory;
    window.clearHistory = clearHistory;

    // Expose state variables needed by other modules
    Object.defineProperty(window, 'rollInProgress', {
        get: () => rollInProgress,
        set: (val) => {
            rollInProgress = !!val;
            if (!rollInProgress) {
                rollInProgressCount = 0;
                legacyRollInProgressCount = 0;
            } else if (rollInProgressCount === 0) {
                rollInProgressCount = 1;
                legacyRollInProgressCount = 1;
            }
        }
    });
    Object.defineProperty(window, 'isDiceRollInProgress', {
        get: () => isDiceRollInProgress,
        set: (val) => {
            isDiceRollInProgress = !!val;
            pausedRollInProgressCount = isDiceRollInProgress ? Math.max(1, pausedRollInProgressCount) : 0;
        }
    });
    Object.defineProperty(window, 'skillRollListenersAttached', {
        get: () => skillRollListenersAttached,
        set: (val) => { skillRollListenersAttached = val; }
    });
    Object.defineProperty(window, 'weaponRollListenersAttached', {
        get: () => weaponRollListenersAttached,
        set: (val) => { weaponRollListenersAttached = val; }
    });
    Object.defineProperty(window, 'derivedStatRollListenersAttached', {
        get: () => derivedStatRollListenersAttached,
        set: (val) => { derivedStatRollListenersAttached = val; }
    });
    Object.defineProperty(window, 'characteristicRollListenersAttached', {
        get: () => characteristicRollListenersAttached,
        set: (val) => { characteristicRollListenersAttached = val; }
    });

})();
